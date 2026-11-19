import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { Repository } from 'typeorm';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { Event } from '../../event/entity/event.entity';
import { EmailQueueService } from '../../utility/service/email-queue.service';
import { EmailCredentialResolverService } from '../../communication-provider/service/email-credential-resolver.service';
import { ConnectionHealthService } from '../../connection-health/service/connection-health.service';
import { ConnectionKind } from '../../connection-health/connection-health.constants';
import { EventTicketSettings } from '../entity/event-ticket-settings.entity';
import { TicketOrder } from '../entity/ticket-order.entity';
import {
  CHANGE_NOTICE_DELAY_MS,
  REMINDER_BEFORE_MS,
  TICKETS_QUEUE,
  TicketJob,
} from '../tickets.constants';
import { eventWhen } from './ticket-sale.service';
import { TicketLinkService } from './ticket-link.service';

// The automatic emails to ticket holders: the reminder the day before and a notice when the time changes.
@Injectable()
export class TicketNoticeService {
  private readonly logger = new Logger(TicketNoticeService.name);

  constructor(
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(EventTicketSettings)
    private readonly settingsRepo: Repository<EventTicketSettings>,
    @InjectRepository(TicketOrder)
    private readonly orderRepo: Repository<TicketOrder>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectQueue(TICKETS_QUEUE)
    private readonly queue: Queue<TicketJob>,
    private readonly links: TicketLinkService,
    private readonly email: EmailQueueService,
    private readonly emailConfig: EmailCredentialResolverService,
    private readonly health: ConnectionHealthService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
  ) {}

  // Called on every issued ticket; the job id per start time means one reminder however many sell.
  async ensureReminder(eventId: string): Promise<void> {
    const event = await this.eventRepo.findOne({
      where: { id: eventId },
      select: { id: true, startTime: true },
    });
    if (!event) return;
    const startMs = new Date(event.startTime).getTime();
    const settings = await this.settingsRepo.findOneBy({ eventId });
    if (settings && !settings.notifiedStartTime)
      await this.settingsRepo.update(eventId, {
        notifiedStartTime: event.startTime,
      });
    const delay = startMs - REMINDER_BEFORE_MS - Date.now();
    if (delay <= 0) return;
    await this.queue.add(
      { kind: 'reminder', ...this.envelope(), eventId, startMs },
      {
        delay,
        jobId: `ticket-reminder:${eventId}:${startMs}`,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }

  // From the Event subscriber; waits a few minutes so a burst of edits sends one notice.
  async eventMoved(eventId: string): Promise<void> {
    const settings = await this.settingsRepo.findOne({
      where: { eventId },
      select: { eventId: true, notifiedStartTime: true },
    });
    if (!settings?.notifiedStartTime) return;
    await this.queue.add(
      { kind: 'event-changed', ...this.envelope(), eventId },
      {
        delay: CHANGE_NOTICE_DELAY_MS,
        jobId: `ticket-change:${eventId}`,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }

  async sendReminder(job: Extract<TicketJob, { kind: 'reminder' }>) {
    await this.inChurch(job, async (church) => {
      const event = await this.event(job.eventId);
      // The event moved since this was booked; the new time has its own reminder.
      if (!event || new Date(event.startTime).getTime() !== job.startMs) return;
      if (!(await this.emailReady(job.tenantId))) return;
      for (const o of await this.holders(job.eventId))
        this.queueEmail(
          'ticket-reminder',
          `Tomorrow: ${event.name}`,
          o,
          church,
          event,
        );
    });
  }

  async sendChange(job: Extract<TicketJob, { kind: 'event-changed' }>) {
    await this.inChurch(job, async (church) => {
      const [event, settings] = await Promise.all([
        this.event(job.eventId),
        this.settingsRepo.findOneBy({ eventId: job.eventId }),
      ]);
      if (!event || !settings?.notifiedStartTime) return;
      const was = new Date(settings.notifiedStartTime).getTime();
      const now = new Date(event.startTime).getTime();
      if (was === now) return;
      await this.settingsRepo.update(job.eventId, {
        notifiedStartTime: event.startTime,
      });
      await this.ensureReminder(job.eventId);
      if (!(await this.emailReady(job.tenantId))) return;
      const when = eventWhen(event.startTime, church.timezone);
      for (const o of await this.holders(job.eventId))
        this.queueEmail(
          'ticket-buyer-message',
          `${event.name}: new date or time`,
          o,
          church,
          event,
          {
            messageSubject: 'new date or time',
            messageBody: `${event.name} now starts ${when}. Your ticket stays the same.`,
          },
        );
    });
  }

  private queueEmail(
    template: string,
    subject: string,
    o: Pick<TicketOrder, 'id' | 'email' | 'buyerName' | 'reference'>,
    church: Pick<Tenant, 'subdomain' | 'timezone'>,
    event: Pick<Event, 'name' | 'startTime'>,
    extra: Record<string, string> = {},
  ) {
    this.email
      .queueEmailWithTemplate(
        o.email,
        subject,
        template,
        {
          firstName: o.buyerName.split(' ')[0],
          eventTitle: event.name,
          eventDate: eventWhen(event.startTime, church.timezone),
          reference: o.reference,
          ticketUrl: this.links.pageUrl(church.subdomain, o.id),
          ...extra,
        },
        undefined,
        undefined,
        'tenant',
      )
      .catch(this.email.logFailure);
  }

  // One email per order still valid (paid or free, never refunded).
  private holders(eventId: string) {
    return this.orderRepo
      .createQueryBuilder('o')
      .select(['o.id', 'o.email', 'o.buyerName', 'o.reference'])
      .where('o.event_id = :eventId', { eventId })
      .andWhere("o.status IN ('paid', 'free')")
      .getMany();
  }

  private event(eventId: string) {
    return this.eventRepo.findOne({
      where: { id: eventId },
      select: { id: true, name: true, startTime: true },
    });
  }

  private async emailReady(tenantId: string): Promise<boolean> {
    return (
      !!(await this.emailConfig.resolveConfig()) &&
      (await this.health.isUsable(ConnectionKind.EMAIL, { tenantId }))
    );
  }

  private envelope(): { tenantId: string; schemaName: string } {
    return {
      tenantId: this.cls.get('tenantId'),
      schemaName: this.cls.get('schemaName'),
    };
  }

  private async inChurch(
    job: { tenantId: string; schemaName: string },
    fn: (church: Pick<Tenant, 'subdomain' | 'timezone'>) => Promise<void>,
  ) {
    const church = await this.tenantRepo.findOne({
      where: { id: job.tenantId },
      select: { id: true, subdomain: true, timezone: true },
    });
    if (!church) return;
    await runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId: job.tenantId, schemaName: job.schemaName },
      () => fn(church),
    ).catch((err: Error) =>
      this.logger.warn(
        `Ticket notice for ${job.tenantId} failed: ${err.message}`,
      ),
    );
  }
}
