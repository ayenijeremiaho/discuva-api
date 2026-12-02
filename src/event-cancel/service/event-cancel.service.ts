import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { In, IsNull, MoreThanOrEqual, Repository } from 'typeorm';
import { formatInTimeZone } from 'date-fns-tz';
import { Event } from '../../event/entity/event.entity';
import { EventAudienceEnum } from '../../event/enums/event-audience.enum';
import {
  effectiveAudience,
  scopeToAudience,
} from '../../event/utility/event-audience';
import { EventSeriesService } from '../../event/service/event-series.service';
import { Member } from '../../member/entity/member.entity';
import { MemberStatusEnum } from '../../member/enums/member-status.enum';
import { Announcement } from '../../announcement/entity/announcement.entity';
import { AnnouncementAudienceEnum } from '../../announcement/enum/announcement-audience.enum';
import { Group } from '../../group/entity/group.entity';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { afterCommit } from '../../tenant/utility/after-commit';
import { TicketNoticeService } from '../../tickets/service/ticket-notice.service';
import { DiscoverVisitService } from '../../discover/service/discover-visit.service';
import { AdvertService } from '../../adverts/service/advert.service';
import { NotificationDispatchService } from '../../utility/service/notification-dispatch.service';
import { AuditLogService } from '../../utility/service/audit-log.service';
import { ChurchTimezoneService } from '../../utility/service/church-timezone.service';
import { EmailCategory } from '../../utility/email-provider/email-category.enum';
import { PushNotificationKey } from '../../notification-catalogue/push-catalogue';
import { CancelEventDto, CancelScope } from '../dto/cancel-event.dto';

type Target = Pick<
  Event,
  | 'id'
  | 'name'
  | 'startTime'
  | 'endTime'
  | 'audience'
  | 'audienceGroupId'
  | 'recurringEventId'
  | 'showOnDiscover'
>;

interface Counts {
  paidOrders: number;
  paidMinor: number;
  currency: string | null;
  freeOrders: number;
  plannedVisits: number;
}

interface People {
  audience: Set<string>;
  serving: Set<string>;
  programme: Set<string>;
  departments: number;
}

// Cancelling keeps the event on record and tells everyone who was coming; every reminder job skips
// cancelled events, so nothing further goes out for it.
@Injectable()
export class EventCancelService {
  constructor(
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(Announcement)
    private readonly announcementRepo: Repository<Announcement>,
    private readonly series: EventSeriesService,
    private readonly tickets: TicketNoticeService,
    private readonly visits: DiscoverVisitService,
    private readonly adverts: AdvertService,
    private readonly dispatch: NotificationDispatchService,
    private readonly audit: AuditLogService,
    private readonly churchTimezone: ChurchTimezoneService,
    private readonly cls: ClsService<AppClsStore>,
  ) {}

  async preview(eventId: string, scope: CancelScope = 'date') {
    const events = await this.targets(eventId, scope);
    const ids = events.map((e) => e.id);
    const [counts, people] = await Promise.all([
      this.counts(ids),
      this.people(events),
    ]);
    const adverts = { adverts: 0, credits: 0 };
    for (const id of ids) {
      const r = await this.adverts.returnableForEvent(id);
      adverts.adverts += r.adverts;
      adverts.credits += r.credits;
    }
    const members = union(people);
    const told =
      members.size +
      counts.paidOrders +
      counts.freeOrders +
      counts.plannedVisits;
    return {
      event: {
        id: events[0].id,
        name: events[0].name,
        startTime: events[0].startTime,
        repeats: !!events[0].recurringEventId,
        onDiscover: events.some((e) => e.showOnDiscover),
      },
      dates: events.length,
      ...counts,
      adverts,
      members: people.audience.size,
      serving: people.serving.size,
      programme: people.programme.size,
      departments: people.departments,
      told,
      nobodyToTell: told === 0 && adverts.adverts === 0,
    };
  }

  async cancel(eventId: string, dto: CancelEventDto, actorId: string) {
    const scope = dto.scope ?? 'date';
    const events = await this.targets(eventId, scope);
    const ids = events.map((e) => e.id);
    const first = events[0];
    const reason = dto.reason.trim();
    const [counts, people] = await Promise.all([
      this.counts(ids),
      this.people(events),
    ]);

    const { affected } = await this.eventRepo.update(
      { id: In(ids), cancelledAt: IsNull() },
      { cancelledAt: new Date(), cancelReason: reason, cancelledBy: actorId },
    );
    // Another request cancelled it first: everyone has already been told.
    if (!affected)
      throw new BadRequestException('This event is already cancelled.');
    if (scope === 'following' && first.recurringEventId)
      await this.series.deactivate(first.recurringEventId);

    let visitors = 0;
    for (const id of ids) visitors += await this.visits.eventCancelled(id);

    const timezone = await this.churchTimezone.get();
    const when = this.when(events, timezone);
    await this.announce(first, events[events.length - 1], reason, when);

    const members = [...union(people)];
    afterCommit(this.cls, async () => {
      for (const id of ids) {
        await this.tickets.cancelled(id);
        await this.adverts.endForEvent(id);
      }
      if (members.length)
        await this.notifyMembers(
          first,
          members,
          reason,
          when,
          !!dto.emailMembers,
        );
    });

    this.audit.log('EVENT_CANCELLED', {
      actorId,
      targetId: first.id,
      targetName: first.name,
      metadata: {
        reason,
        dates: ids.length,
        paidOrders: counts.paidOrders,
        freeOrders: counts.freeOrders,
        plannedVisits: visitors,
        members: members.length,
        emailMembers: !!dto.emailMembers,
      },
    });
    return {
      cancelled: ids.length,
      told: members.length + counts.paidOrders + counts.freeOrders + visitors,
      toRefund: counts.paidOrders,
    };
  }

  // Cancelled events whose paid orders aren't all marked refunded yet, for the dashboard.
  async refundsDue() {
    const rows = (await this.eventRepo.query(
      `SELECT e.id, e.name, e.start_time AS "startTime", count(o.id)::int AS "toRefund"
         FROM events e JOIN ticket_orders o ON o.event_id = e.id AND o.status = 'paid'
        WHERE e.cancelled_at IS NOT NULL
        GROUP BY e.id ORDER BY e.start_time ASC LIMIT 20`,
    )) as { id: string; name: string; startTime: Date; toRefund: number }[];
    return rows;
  }

  private async targets(
    eventId: string,
    scope: CancelScope,
  ): Promise<Target[]> {
    const select = {
      id: true,
      name: true,
      startTime: true,
      endTime: true,
      audience: true,
      audienceGroupId: true,
      recurringEventId: true,
      showOnDiscover: true,
      cancelledAt: true,
    } as const;
    const event = await this.eventRepo.findOne({
      where: { id: eventId },
      select,
    });
    if (!event) throw new NotFoundException('Event not found');
    if (event.cancelledAt)
      throw new BadRequestException('This event is already cancelled.');
    if (new Date(event.endTime) <= new Date())
      throw new BadRequestException("Past events can't be cancelled.");
    if (scope !== 'following' || !event.recurringEventId) return [event];
    return this.eventRepo.find({
      where: {
        recurringEventId: event.recurringEventId,
        startTime: MoreThanOrEqual(event.startTime),
        cancelledAt: IsNull(),
      },
      select,
      order: { startTime: 'ASC' },
    });
  }

  private async counts(ids: string[]): Promise<Counts> {
    const [row] = (await this.eventRepo.query(
      `SELECT
         (SELECT count(*) FROM ticket_orders WHERE event_id = ANY($1) AND status = 'paid')::int AS "paidOrders",
         (SELECT COALESCE(sum(amount_minor), 0) FROM ticket_orders WHERE event_id = ANY($1) AND status = 'paid')::bigint AS "paidMinor",
         (SELECT currency FROM ticket_orders WHERE event_id = ANY($1) AND status = 'paid' LIMIT 1) AS currency,
         (SELECT count(*) FROM ticket_orders WHERE event_id = ANY($1) AND status = 'free')::int AS "freeOrders",
         (SELECT count(*) FROM planned_visits WHERE event_id = ANY($1) AND status IN ('EXPECTED', 'REQUESTED'))::int AS "plannedVisits"`,
      [ids],
    )) as (Omit<Counts, 'paidMinor'> & { paidMinor: string })[];
    return { ...row, paidMinor: Number(row.paidMinor) };
  }

  // The people an event is for, everyone serving at it and anyone with a part in its programme.
  private async people(events: Target[]): Promise<People> {
    const ids = events.map((e) => e.id);
    const audience = new Set<string>();
    const seen = new Set<string>();
    for (const e of events) {
      const key = `${effectiveAudience(e)}:${e.audienceGroupId ?? ''}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const qb = this.memberRepo
        .createQueryBuilder('m')
        .select('m.id')
        .where('m.status = :status', { status: MemberStatusEnum.ACTIVE });
      scopeToAudience(qb, 'm', e);
      for (const m of await qb.getMany()) audience.add(m.id);
    }
    const rows = (await this.eventRepo.query(
      `SELECT a.member_id AS id, 'serving' AS kind, NULL::uuid AS dept
         FROM rota_assignments a JOIN service_slots ss ON ss.id = a.service_slot_id
         JOIN members m ON m.id = a.member_id AND m.status = 'ACTIVE'
        WHERE ss.event_id = ANY($1)
       UNION
       SELECT x.id, 'programme', NULL
         FROM service_programme_slots ps JOIN service_programmes p ON p.id = ps.programme_id
         JOIN service_slots ss ON ss.id = p.service_slot_id
         CROSS JOIN LATERAL (VALUES (ps.member_id), (ps.backup_member_id)) x(id)
         JOIN members m ON m.id = x.id AND m.status = 'ACTIVE'
        WHERE ss.event_id = ANY($1)
       UNION
       SELECT wp.member_id, 'programme', wp.department_id
         FROM service_programme_slots ps JOIN service_programmes p ON p.id = ps.programme_id
         JOIN service_slots ss ON ss.id = p.service_slot_id
         JOIN worker_profiles wp ON wp.department_id IN (ps.department_id, ps.backup_department_id)
         JOIN members m ON m.id = wp.member_id AND m.status = 'ACTIVE'
        WHERE ss.event_id = ANY($1)`,
      [ids],
    )) as { id: string; kind: 'serving' | 'programme'; dept: string | null }[];
    const serving = new Set<string>();
    const programme = new Set<string>();
    const departments = new Set<string>();
    for (const r of rows) {
      (r.kind === 'serving' ? serving : programme).add(r.id);
      if (r.dept) departments.add(r.dept);
    }
    return { audience, serving, programme, departments: departments.size };
  }

  // The in-app notice for everyone the event is for, including members without push.
  private async announce(
    first: Target,
    last: Target,
    reason: string,
    when: string,
  ): Promise<void> {
    const audience = effectiveAudience(first);
    await this.announcementRepo.save(
      this.announcementRepo.create({
        title: `${first.name} is cancelled`,
        body: `<strong>${escapeHtml(first.name)}</strong> (${escapeHtml(when)}) is cancelled. ${escapeHtml(reason)}`,
        audience:
          audience === EventAudienceEnum.GROUP
            ? AnnouncementAudienceEnum.GROUP
            : audience === EventAudienceEnum.WORKERS
              ? AnnouncementAudienceEnum.WORKERS_ONLY
              : AnnouncementAudienceEnum.ALL,
        author: null,
        department: null,
        group:
          audience === EventAudienceEnum.GROUP
            ? ({ id: first.audienceGroupId } as Group)
            : null,
        targetMember: null,
        publishedAt: new Date(),
        expiresAt: last.endTime,
      }),
    );
  }

  private async notifyMembers(
    event: Target,
    memberIds: string[],
    reason: string,
    when: string,
    withEmail: boolean,
  ): Promise<void> {
    const emails = withEmail
      ? await this.memberRepo.find({
          where: { id: In(memberIds) },
          select: { id: true, email: true },
        })
      : [];
    const withAddress = emails.filter((m) => !!m.email);
    await this.dispatch.notifyMember({
      category: EmailCategory.EVENT_REMINDER,
      push: {
        memberIds,
        key: PushNotificationKey.EVENT_CANCELLED,
        vars: { event_name: event.name, event_date: when, reason },
        idempotencyKey: `event-cancelled:${event.id}`,
      },
      email: withAddress.length
        ? {
            to: withAddress.map((m) => m.email),
            recipientMemberIds: withAddress.map((m) => m.id),
            subject: `Cancelled: ${event.name}`,
            template: 'event-cancelled',
            data: { eventName: event.name, eventDate: when, reason },
          }
        : undefined,
    });
  }

  private when(events: Target[], timezone: string): string {
    const first = formatInTimeZone(
      events[0].startTime,
      timezone,
      'EEE d MMM, h:mm aaa',
    );
    const more = events.length - 1;
    if (!more) return first;
    return `${first} and ${more} later ${more === 1 ? 'date' : 'dates'}`;
  }
}

function union(p: People): Set<string> {
  return new Set([...p.audience, ...p.serving, ...p.programme]);
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}
