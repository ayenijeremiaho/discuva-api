import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { IsNull, Repository } from 'typeorm';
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
  HELD_EMAIL_HOURS,
  REMINDER_BEFORE_MS,
  TICKETS_QUEUE,
  TicketJob,
  TicketOrderStatus,
} from '../tickets.constants';
import { formatMoney } from '../util/ticket-code';
import { eventWhen } from '../util/event-when';
import { TicketLinkService } from './ticket-link.service';

type Church = Pick<Tenant, 'subdomain' | 'timezone' | 'name' | 'supportEmail'>;

// The automatic emails to ticket holders: the reminder the day before, a notice when the time changes,
// and, when the event is cancelled, the cancellation and later each "refund sent".
@Injectable()
export class TicketNoticeService implements OnModuleInit {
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

  onModuleInit(): void {
    this.health.onRecovered(ConnectionKind.EMAIL, (tenantId) =>
      this.resendWaiting(tenantId),
    );
  }

  // One job per cancelled event; each order is claimed before its email, so a rerun never sends twice.
  async cancelled(eventId: string): Promise<void> {
    await this.queue.add(
      { kind: 'event-cancelled', ...this.envelope(), eventId },
      {
        jobId: `ticket-cancel:${eventId}:${Date.now()}`,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }

  async refundSent(orderId: string): Promise<void> {
    await this.queue.add(
      { kind: 'refund-sent', ...this.envelope(), orderId },
      {
        jobId: `ticket-refund:${orderId}`,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }

  async sendCancelled(job: Extract<TicketJob, { kind: 'event-cancelled' }>) {
    await this.inChurch(job, async (church) => {
      const event = await this.eventRepo.findOne({
        where: { id: job.eventId },
        select: {
          id: true,
          name: true,
          startTime: true,
          cancelledAt: true,
          cancelReason: true,
        },
      });
      if (!event?.cancelledAt) return;
      // Held: the email-recovered hook sends these once the church's email works again.
      if (!(await this.emailReady(job.tenantId))) return;
      const orders = await this.orderRepo.find({
        where: [
          {
            eventId: job.eventId,
            status: TicketOrderStatus.PAID,
            cancelNoticeSentAt: IsNull(),
          },
          {
            eventId: job.eventId,
            status: TicketOrderStatus.FREE,
            cancelNoticeSentAt: IsNull(),
          },
        ],
        select: {
          id: true,
          email: true,
          buyerName: true,
          reference: true,
          status: true,
          amountMinor: true,
          currency: true,
        },
      });
      for (const o of orders) {
        if (!(await this.claim(o.id, 'cancelNoticeSentAt'))) continue;
        const paid = o.status === TicketOrderStatus.PAID;
        this.queueEmail(
          'ticket-event-cancelled',
          `Cancelled: ${event.name}`,
          o,
          church,
          event,
          {
            reason: event.cancelReason ?? '',
            churchName: church.name,
            contactEmail: church.supportEmail ?? '',
            amountPaid: paid ? formatMoney(o.amountMinor, o.currency) : '',
            paid: paid ? 'yes' : '',
          },
        );
      }
    });
  }

  async sendRefundSent(job: Extract<TicketJob, { kind: 'refund-sent' }>) {
    await this.inChurch(job, async (church) => {
      const order = await this.orderRepo.findOne({
        where: { id: job.orderId },
        select: {
          id: true,
          eventId: true,
          email: true,
          buyerName: true,
          reference: true,
          status: true,
          amountMinor: true,
          currency: true,
          refundNoticeSentAt: true,
        },
      });
      if (
        !order ||
        order.status !== TicketOrderStatus.REFUNDED ||
        order.refundNoticeSentAt
      )
        return;
      const event = await this.event(order.eventId);
      if (!event) return;
      if (!(await this.emailReady(job.tenantId))) return;
      if (!(await this.claim(order.id, 'refundNoticeSentAt'))) return;
      this.queueEmail(
        'ticket-refund-sent',
        `Your refund for ${event.name}`,
        order,
        church,
        event,
        {
          churchName: church.name,
          contactEmail: church.supportEmail ?? '',
          amountPaid: formatMoney(order.amountMinor, order.currency),
        },
      );
    });
  }

  // The church's email works again: cancellation and refund notices that waited (72 hours at most).
  async resendWaiting(tenantId: string): Promise<void> {
    const church = await this.tenantRepo.findOne({
      where: { id: tenantId },
      select: { id: true, schemaName: true },
    });
    if (!church) return;
    const envelope = { tenantId, schemaName: church.schemaName };
    const since = new Date(Date.now() - HELD_EMAIL_HOURS * 3_600_000);
    const rows = (await runInTenantContext(
      this.cls,
      this.txHost,
      envelope,
      () =>
        this.orderRepo.query(
          `SELECT DISTINCT o.event_id AS "eventId", NULL::uuid AS "orderId"
           FROM ticket_orders o JOIN events e ON e.id = o.event_id
          WHERE e.cancelled_at >= $1 AND o.status IN ('paid','free') AND o.cancel_notice_sent_at IS NULL
         UNION ALL
         SELECT NULL::uuid, o.id FROM ticket_orders o JOIN events e ON e.id = o.event_id
          WHERE e.cancelled_at IS NOT NULL AND o.status = 'refunded' AND o.refunded_at >= $1
            AND o.refund_notice_sent_at IS NULL`,
          [since],
        ),
    )) as { eventId: string | null; orderId: string | null }[];
    for (const r of rows) {
      if (r.eventId)
        await this.sendCancelled({
          kind: 'event-cancelled',
          ...envelope,
          eventId: r.eventId,
        });
      if (r.orderId)
        await this.sendRefundSent({
          kind: 'refund-sent',
          ...envelope,
          orderId: r.orderId,
        });
    }
  }

  private async claim(
    orderId: string,
    field: 'cancelNoticeSentAt' | 'refundNoticeSentAt',
  ): Promise<boolean> {
    const res = await this.orderRepo.update(
      { id: orderId, [field]: IsNull() },
      { [field]: new Date() },
    );
    return !!res.affected;
  }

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
      if (
        !event ||
        event.cancelledAt ||
        new Date(event.startTime).getTime() !== job.startMs
      )
        return;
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
      if (!event || event.cancelledAt || !settings?.notifiedStartTime) return;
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
    church: Church,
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
      select: { id: true, name: true, startTime: true, cancelledAt: true },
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
    fn: (church: Church) => Promise<void>,
  ) {
    const church = await this.tenantRepo.findOne({
      where: { id: job.tenantId },
      select: {
        id: true,
        subdomain: true,
        timezone: true,
        name: true,
        supportEmail: true,
      },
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
