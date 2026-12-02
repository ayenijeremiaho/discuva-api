import {
  churchPhoneRegion,
  normalizePhoneNumber,
} from '../../utility/decorators/normalize-phone.decorator';
import { AdvertPublicService } from '../../adverts/service/advert-public.service';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { InjectQueue } from '@nestjs/bull';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bull';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { MoreThanOrEqual, Repository } from 'typeorm';
import { createHash, randomBytes } from 'crypto';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { OrganisationTypeEnum } from '../../tenant/enum/organisation-type.enum';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { afterCommit } from '../../tenant/utility/after-commit';
import { EventSeries } from '../../event/entity/event-series.entity';
import { Event } from '../../event/entity/event.entity';
import { EventAudienceEnum } from '../../event/enums/event-audience.enum';
import { addDays, localDate } from '../../event/types/slot-blueprint';
import { Admin } from '../../admin/entity/admin.entity';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { AdminAccessService } from '../../admin/service/admin-access.service';
import { adminsWithPermission } from '../../admin/utility/admins-with-permission';
import { EmailQueueService } from '../../utility/service/email-queue.service';
import { CacheService } from '../../utility/service/cache.service';
import { EmailCategory } from '../../utility/email-provider/email-category.enum';
import { DiscoverListing } from '../entity/discover-listing.entity';
import { PlannedVisit } from '../entity/planned-visit.entity';
import {
  DISCOVER_SETTINGS_ID,
  DiscoverSettings,
} from '../entity/discover-settings.entity';
import {
  PlannedVisitKind,
  PlannedVisitSource,
  PlannedVisitStatus,
} from '../enum/planned-visit.enum';
import { PlanVisitDto } from '../dto/plan-visit.dto';
import { DISCOVER_QUEUE, DiscoverJob } from '../discover.constants';
import { clock, describeMeeting, longDate } from '../meeting-text';
import { DiscoverPublicService } from './discover-public.service';

const PLAN_AHEAD_DAYS = 60;
const OPEN_VISITS_PER_EMAIL = 3;
const VISITS_PER_CHURCH_PER_DAY = 100;
const REMINDER_HOUR = '18:00';
const MISSED_EMAIL_HOUR = '10:00';
const OPEN = [PlannedVisitStatus.EXPECTED, PlannedVisitStatus.REQUESTED];

type Church = Pick<
  Tenant,
  | 'id'
  | 'schemaName'
  | 'subdomain'
  | 'name'
  | 'timezone'
  | 'address'
  | 'orgType'
  | 'currency'
>;

const hash = (token: string) =>
  createHash('sha256').update(token).digest('hex');

// Plan a visit (or ask to join a group) from Discover, and the two emails that follow it. Nothing scans:
// each visit books at most two delayed jobs that read that one visit when they run.
@Injectable()
export class DiscoverVisitService {
  private readonly logger = new Logger(DiscoverVisitService.name);

  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(DiscoverListing)
    private readonly listingRepo: Repository<DiscoverListing>,
    @InjectRepository(PlannedVisit)
    private readonly visitRepo: Repository<PlannedVisit>,
    @InjectRepository(EventSeries)
    private readonly seriesRepo: Repository<EventSeries>,
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(DiscoverSettings)
    private readonly settingsRepo: Repository<DiscoverSettings>,
    @InjectRepository(Admin)
    private readonly adminRepo: Repository<Admin>,
    @InjectQueue(DISCOVER_QUEUE)
    private readonly queue: Queue<DiscoverJob>,
    private readonly listings: DiscoverPublicService,
    private readonly adminAccess: AdminAccessService,
    private readonly email: EmailQueueService,
    private readonly cache: CacheService,
    private readonly config: ConfigService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
    private readonly adverts: AdvertPublicService,
  ) {}

  async plan(address: string, dto: PlanVisitDto) {
    // Throws not found when the listing isn't on Discover (hidden, unverified, switched off, or Discover off).
    const listing = await this.listings.listing(address);
    if (dto.website) return { token: null, ok: true };
    const church = await this.church(listing.address);
    const tz = church.timezone || 'UTC';
    const today = localDate(new Date(), tz);
    const event = dto.eventId ? await this.listings.event(dto.eventId) : null;
    if (event && event.church.address !== listing.address) {
      throw new BadRequestException('That event belongs to another church.');
    }
    if (event) dto.date = localDate(new Date(event.startsAt), tz);
    if (
      !event &&
      (dto.date < today || dto.date > addDays(today, PLAN_AHEAD_DAYS))
    ) {
      throw new BadRequestException('Pick a date in the next two months.');
    }
    const perDay = await this.cache.incrGlobal(
      `discover:visits:${church.id}:${today}`,
      86_400,
    );
    if (perDay > VISITS_PER_CHURCH_PER_DAY) {
      throw new BadRequestException(
        'This church is getting a lot of visit plans today. Please try again tomorrow.',
      );
    }
    const isGroup = church.orgType === OrganisationTypeEnum.GROUP;
    const advertId = await this.adverts.creditFor(church.id, dto.advertId);
    const token = `${church.subdomain}.${randomBytes(24).toString('base64url')}`;
    const phone = dto.phone
      ? (normalizePhoneNumber(
          dto.phone,
          churchPhoneRegion({
            requestDetails: { countryCode: listing.countryCode },
            currency: church.currency,
          }),
        ) ?? dto.phone)
      : null;

    const visit = await this.inChurch(church, async () => {
      const open = await this.visitRepo
        .createQueryBuilder('v')
        .where('lower(v.email) = lower(:email)', { email: dto.email })
        .andWhere('v.status IN (:...open)', { open: OPEN })
        .andWhere('v.visit_date >= :today', { today })
        .getCount();
      if (open >= OPEN_VISITS_PER_EMAIL) {
        throw new BadRequestException(
          "You've already planned visits here. Check your email for the details.",
        );
      }
      const serviceLabel = event
        ? `${event.title} · ${clock(formatInTimeZone(new Date(event.startsAt), tz, 'HH:mm'))}`
        : await this.serviceLabel(dto);
      return this.visitRepo.save(
        this.visitRepo.create({
          kind: isGroup
            ? PlannedVisitKind.JOIN_REQUEST
            : PlannedVisitKind.VISIT,
          status: isGroup
            ? PlannedVisitStatus.REQUESTED
            : PlannedVisitStatus.EXPECTED,
          source: advertId
            ? PlannedVisitSource.ADVERT
            : PlannedVisitSource.DISCUVA_LISTING,
          advertId,
          name: dto.name,
          email: dto.email.toLowerCase(),
          phone,
          visitDate: dto.date,
          series:
            !event && dto.seriesId && serviceLabel
              ? ({ id: dto.seriesId } as EventSeries)
              : null,
          event: event ? ({ id: event.eventId } as Event) : null,
          serviceLabel,
          note: isGroup ? (dto.note ?? null) : null,
          cancelTokenHash: hash(token),
        }),
      );
    });

    const details = this.emailDetails(church, listing, visit, token);
    await this.inChurch(church, async () => {
      if (!isGroup) {
        this.sendVisitor(
          visit.email,
          'discover-visit-confirmed',
          `You're expected at ${church.name}`,
          details,
        );
      }
      await this.notifyStaff(visit);
    });
    await this.schedule(church, visit, token);
    return { token, ok: true };
  }

  async view(token: string) {
    const { church, visit } = await this.byToken(token);
    const listing = await this.listingRepo.findOne({
      where: { tenantId: church.id },
      select: {
        tenantId: true,
        address: true,
        name: true,
        streetAddress: true,
        venueName: true,
        latitude: true,
        longitude: true,
        approximate: true,
      },
    });
    const approved =
      visit.kind === PlannedVisitKind.VISIT ||
      visit.status === PlannedVisitStatus.EXPECTED;
    return {
      kind: visit.kind,
      status: visit.status,
      firstName: visit.name.split(/\s+/)[0],
      email: visit.email,
      date: visit.visitDate,
      service: visit.serviceLabel,
      church: {
        address: church.subdomain,
        name: listing?.name ?? church.name,
        timezone: church.timezone || 'UTC',
        // A group's address stays private until its leaders say yes.
        streetAddress:
          approved && !listing?.approximate
            ? (listing?.streetAddress ?? church.address)
            : null,
        venueName:
          approved && !listing?.approximate
            ? (listing?.venueName ?? null)
            : null,
        latitude:
          approved && !listing?.approximate
            ? (listing?.latitude ?? null)
            : null,
        longitude:
          approved && !listing?.approximate
            ? (listing?.longitude ?? null)
            : null,
      },
    };
  }

  async cancel(token: string) {
    const { church, visit } = await this.byToken(token);
    if (!OPEN.includes(visit.status)) return { status: visit.status };
    await this.inChurch(church, () =>
      this.visitRepo.update(visit.id, { status: PlannedVisitStatus.CANCELLED }),
    );
    await this.unschedule(visit.id);
    return { status: PlannedVisitStatus.CANCELLED };
  }

  // Group leaders, from Expected visitors (current church context).
  async decide(visitId: string, accept: boolean) {
    const visit = await this.visitRepo.findOne({ where: { id: visitId } });
    if (!visit || visit.kind !== PlannedVisitKind.JOIN_REQUEST)
      throw new NotFoundException('Request not found');
    if (visit.status !== PlannedVisitStatus.REQUESTED) {
      throw new BadRequestException('This request has already been answered.');
    }
    if (
      visit.visitDate <
      localDate(
        new Date(),
        (await this.church(undefined, this.cls.get('tenantId'))).timezone ||
          'UTC',
      )
    ) {
      throw new BadRequestException(
        'That date has passed, so the request has expired.',
      );
    }
    const church = await this.church(undefined, this.cls.get('tenantId'));
    const status = accept
      ? PlannedVisitStatus.EXPECTED
      : PlannedVisitStatus.DECLINED;
    // The link from their request keeps working; it travels with the booked job, never stored in the clear.
    const token =
      (await this.queue.getJob(`visit-after:${visit.id}`))?.data.token ?? null;
    await this.visitRepo.update(visit.id, { status, decidedAt: new Date() });
    const firstName = visit.name.split(/\s+/)[0];
    if (accept) {
      const listing = await this.listingRepo.findOne({
        where: { tenantId: church.id },
      });
      this.sendVisitor(
        visit.email,
        'discover-join-approved',
        `You're welcome at ${church.name}`,
        {
          ...this.emailDetails(church, listing, visit, token),
          address: await this.meetingAddress(visit, church),
        },
      );
      await this.schedule(church, { ...visit, status }, token);
    } else {
      this.sendVisitor(
        visit.email,
        'discover-join-declined',
        `About your request to join ${church.name}`,
        { firstName },
      );
      await this.unschedule(visit.id);
    }
    return { id: visit.id, status };
  }

  // Delayed job: 6 pm the evening before.
  async remind(
    tenantId: string,
    visitId: string,
    token: string | null,
  ): Promise<void> {
    const church = await this.church(undefined, tenantId);
    await this.inChurch(church, async () => {
      const visit = await this.visitRepo.findOne({ where: { id: visitId } });
      if (
        !visit ||
        visit.status !== PlannedVisitStatus.EXPECTED ||
        visit.remindedAt
      )
        return;
      const listing = await this.listingRepo.findOne({ where: { tenantId } });
      await this.visitRepo.update(visit.id, { remindedAt: new Date() });
      const details = this.emailDetails(church, listing, visit, token);
      if (visit.kind === PlannedVisitKind.JOIN_REQUEST)
        details.address = await this.meetingAddress(visit, church);
      this.sendVisitor(
        visit.email,
        'discover-visit-reminder',
        `See you tomorrow at ${church.name}`,
        details,
      );
    });
  }

  // Delayed job: the morning after. One kind email if they weren't recorded as coming.
  async afterVisit(tenantId: string, visitId: string): Promise<void> {
    const church = await this.church(undefined, tenantId);
    await this.inChurch(church, async () => {
      const visit = await this.visitRepo.findOne({ where: { id: visitId } });
      if (
        !visit ||
        visit.status !== PlannedVisitStatus.EXPECTED ||
        visit.missedEmailSentAt
      )
        return;
      const listing = await this.listingRepo.findOne({ where: { tenantId } });
      await this.visitRepo.update(visit.id, { missedEmailSentAt: new Date() });
      this.sendVisitor(
        visit.email,
        'discover-visit-missed',
        'Sorry we missed you',
        {
          firstName: visit.name.split(/\s+/)[0],
          visitDate: longDate(visit.visitDate),
          nextMeetings: (listing?.meetingTimes ?? []).map(describeMeeting),
          listingUrl: listing
            ? `${this.webUrl()}/discover/${listing.address}`
            : null,
        },
      );
    });
  }

  // The event was cancelled: each expected visitor is told once, and their reminder and follow-up are dropped.
  async eventCancelled(eventId: string): Promise<number> {
    const tenantId = this.cls.get('tenantId');
    const church = await this.church(undefined, tenantId);
    const event = await this.eventRepo.findOne({
      where: { id: eventId },
      select: { id: true, name: true, startTime: true, cancelReason: true },
    });
    if (!event) return 0;
    const visits = await this.visitRepo
      .createQueryBuilder('v')
      .select(['v.id', 'v.name', 'v.email'])
      .where('v.event_id = :eventId', { eventId })
      .andWhere('v.status IN (:...open)', {
        open: [PlannedVisitStatus.EXPECTED, PlannedVisitStatus.REQUESTED],
      })
      .getMany();
    if (!visits.length) return 0;
    await this.visitRepo.update(
      visits.map((v) => v.id),
      { status: PlannedVisitStatus.CANCELLED, decidedAt: new Date() },
    );
    const listing = await this.listingRepo.findOne({
      where: { tenantId },
      select: { tenantId: true, address: true },
    });
    afterCommit(this.cls, () =>
      this.toldCancelled(visits, event, church, listing),
    );
    return visits.length;
  }

  private async toldCancelled(
    visits: Pick<PlannedVisit, 'id' | 'name' | 'email'>[],
    event: Pick<Event, 'name' | 'startTime' | 'cancelReason'>,
    church: Church,
    listing: Pick<DiscoverListing, 'address'> | null,
  ): Promise<void> {
    for (const v of visits) {
      await this.unschedule(v.id);
      this.sendVisitor(
        v.email,
        'discover-visit-event-cancelled',
        `Cancelled: ${event.name}`,
        {
          firstName: v.name.split(/\s+/)[0],
          eventTitle: event.name,
          eventDate: formatInTimeZone(
            event.startTime,
            church.timezone || 'UTC',
            'EEEE d MMMM · h:mm aaa',
          ),
          reason: event.cancelReason ?? '',
          churchName: church.name,
          listingUrl: listing
            ? `${this.webUrl()}/discover/${listing.address}`
            : null,
        },
      );
    }
  }

  // Expired visits drop out of the list; the expiry is a church setting.
  async expiryDays(): Promise<number> {
    const settings = await this.settingsRepo.findOne({
      where: { id: DISCOVER_SETTINGS_ID },
      select: { id: true, visitExpiryDays: true },
    });
    return settings?.visitExpiryDays ?? 7;
  }

  private async schedule(
    church: Church,
    visit: Pick<PlannedVisit, 'id' | 'visitDate' | 'status'>,
    token: string | null,
  ): Promise<void> {
    if (visit.status !== PlannedVisitStatus.EXPECTED) {
      await this.addJob(
        'visit-after',
        church,
        visit.id,
        this.at(addDays(visit.visitDate, 1), MISSED_EMAIL_HOUR, church),
        token,
      );
      return;
    }
    const remindAt = this.at(
      addDays(visit.visitDate, -1),
      REMINDER_HOUR,
      church,
    );
    // Planned less than a day ahead: no reminder.
    if (remindAt.getTime() - Date.now() > 0)
      await this.addJob('visit-remind', church, visit.id, remindAt, token);
    await this.addJob(
      'visit-after',
      church,
      visit.id,
      this.at(addDays(visit.visitDate, 1), MISSED_EMAIL_HOUR, church),
      token,
    );
  }

  async unschedule(visitId: string): Promise<void> {
    await Promise.all(
      ['visit-remind', 'visit-after'].map(async (kind) =>
        (await this.queue.getJob(`${kind}:${visitId}`))?.remove(),
      ),
    );
  }

  private async addJob(
    kind: 'visit-remind' | 'visit-after',
    church: Church,
    visitId: string,
    at: Date,
    token: string | null,
  ) {
    await this.unscheduleOne(kind, visitId);
    await this.queue.add(
      {
        kind,
        tenantId: church.id,
        schemaName: church.schemaName,
        visitId,
        token,
      },
      {
        jobId: `${kind}:${visitId}`,
        delay: Math.max(0, at.getTime() - Date.now()),
        attempts: 3,
        backoff: { type: 'exponential', delay: 60_000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }

  private async unscheduleOne(kind: string, visitId: string) {
    await (await this.queue.getJob(`${kind}:${visitId}`))?.remove();
  }

  private at(date: string, hhmm: string, church: Church): Date {
    return fromZonedTime(`${date}T${hhmm}:00`, church.timezone || 'UTC');
  }

  private async serviceLabel(dto: PlanVisitDto): Promise<string | null> {
    if (!dto.seriesId) return null;
    const series = await this.seriesRepo.findOne({
      where: {
        id: dto.seriesId,
        isActive: true,
        audience: EventAudienceEnum.EVERYONE,
      },
      select: { id: true, name: true },
    });
    if (!series) return null;
    return dto.time ? `${series.name} · ${clock(dto.time)}` : series.name;
  }

  // Where a group meets: the venue of that day's meeting, else the group's own address.
  private async meetingAddress(
    visit: PlannedVisit,
    church: Church,
  ): Promise<string | null> {
    const event = visit.series
      ? await this.eventRepo.findOne({
          where: {
            recurringEventId: visit.series.id,
            startTime: MoreThanOrEqual(
              new Date(`${visit.visitDate}T00:00:00Z`),
            ),
          },
          relations: {
            serviceSlots: {
              venueOverride: true,
              config: { defaultVenue: true },
            },
          },
          order: { startTime: 'ASC' },
        })
      : null;
    const venue = event?.serviceSlots
      ?.map((s) => s.venueOverride ?? s.config?.defaultVenue)
      .find(Boolean);
    return (
      [venue?.name, venue?.address].filter(Boolean).join(', ') ||
      church.address ||
      null
    );
  }

  private emailDetails(
    church: Church,
    listing: {
      address: string;
      streetAddress: string | null;
      latitude: number | null;
      longitude: number | null;
      approximate: boolean;
      town?: string | null;
    } | null,
    visit: Pick<PlannedVisit, 'name' | 'visitDate' | 'serviceLabel'>,
    token: string | null,
  ): Record<string, unknown> {
    const showPlace = listing && !listing.approximate;
    return {
      firstName: visit.name.split(/\s+/)[0],
      visitDate: longDate(visit.visitDate),
      service: visit.serviceLabel,
      address: showPlace ? (listing.streetAddress ?? church.address) : null,
      directionsUrl:
        showPlace && listing.latitude !== null && listing.longitude !== null
          ? `https://www.openstreetmap.org/directions?to=${listing.latitude}%2C${listing.longitude}`
          : null,
      cancelUrl: token ? `${this.webUrl()}/discover/visits/${token}` : null,
    };
  }

  private sendVisitor(
    to: string,
    template: string,
    subject: string,
    data: Record<string, unknown>,
  ): void {
    this.email
      .queueEmailWithTemplate(to, subject, template, data)
      .catch(this.email.logFailure);
  }

  private async notifyStaff(visit: PlannedVisit): Promise<void> {
    const admins = await adminsWithPermission(
      this.adminRepo,
      this.adminAccess,
      AdminPermission.FOLLOW_UP_WRITE,
    );
    const isRequest = visit.kind === PlannedVisitKind.JOIN_REQUEST;
    for (const admin of admins) {
      if (!admin.member?.email) continue;
      this.email
        .queueEmailWithTemplate(
          admin.member.email,
          `${visit.name} ${isRequest ? 'asks to join' : 'plans to visit'} on ${longDate(visit.visitDate)}`,
          'discover-visit-staff',
          {
            adminName: admin.member.firstname,
            visitorName: visit.name,
            visitDate: longDate(visit.visitDate),
            service: visit.serviceLabel,
            email: visit.email,
            phone: visit.phone,
            note: visit.note,
            isRequest,
          },
          undefined,
          EmailCategory.FOLLOW_UP,
        )
        .catch(this.email.logFailure);
    }
  }

  private async byToken(
    token: string,
  ): Promise<{ church: Church; visit: PlannedVisit }> {
    const [address, secret] = token.split('.');
    if (!address || !secret)
      throw new NotFoundException('This link is not valid.');
    const church = await this.church(address).catch(() => null);
    if (!church) throw new NotFoundException('This link is not valid.');
    const visit = await this.inChurch(church, () =>
      this.visitRepo.findOne({ where: { cancelTokenHash: hash(token) } }),
    );
    if (!visit) throw new NotFoundException('This link is not valid.');
    return { church, visit };
  }

  private async church(address?: string, id?: string): Promise<Church> {
    const church = await this.tenantRepo.findOne({
      where: address ? { subdomain: address.toLowerCase() } : { id },
      select: {
        id: true,
        schemaName: true,
        subdomain: true,
        name: true,
        timezone: true,
        address: true,
        orgType: true,
        currency: true,
      },
    });
    if (!church)
      throw new NotFoundException('This listing is not on Discover.');
    return church;
  }

  private inChurch<T>(church: Church, fn: () => Promise<T>): Promise<T> {
    if (this.cls.get('tenantId') === church.id) return fn();
    return runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId: church.id, schemaName: church.schemaName },
      fn,
    );
  }

  private webUrl(): string {
    return (
      this.config.get<string>('WEB_APP_URL') ?? 'https://discuva.org'
    ).replace(/\/$/, '');
  }
}
