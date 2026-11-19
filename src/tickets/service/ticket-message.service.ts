import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { Repository } from 'typeorm';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { buildJobEnvelope } from '../../tenant/utility/job-envelope';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { Event } from '../../event/entity/event.entity';
import { Admin } from '../../admin/entity/admin.entity';
import { EmailQueueService } from '../../utility/service/email-queue.service';
import { EmailCredentialResolverService } from '../../communication-provider/service/email-credential-resolver.service';
import { SmsCredentialResolverService } from '../../communication-provider/service/sms-credential-resolver.service';
import { SmsService } from '../../sms/service/sms.service';
import { PushNotificationService } from '../../push-notification/service/push-notification.service';
import { ConnectionHealthService } from '../../connection-health/service/connection-health.service';
import { ConnectionKind } from '../../connection-health/connection-health.constants';
import {
  TicketAudience,
  TicketChannel,
  TicketMessage,
  TicketMessageKind,
} from '../entity/ticket-message.entity';
import { TicketOrder } from '../entity/ticket-order.entity';
import {
  SendTicketMessageDto,
  TicketAudienceDto,
} from '../dto/ticket-admin.dto';
import { TICKETS_QUEUE, TicketJob } from '../tickets.constants';
import { eventWhen } from './ticket-sale.service';
import { TicketLinkService } from './ticket-link.service';

interface Recipient {
  orderId: string;
  name: string;
  email: string;
  phone: string | null;
  reference: string;
}

const KIND_SUBJECT: Record<TicketMessageKind, string> = {
  [TicketMessageKind.UPDATE]: 'update',
  [TicketMessageKind.REMINDER]: 'reminder',
  [TicketMessageKind.CHANGE]: 'change of time or place',
  [TicketMessageKind.CANCELLED]: 'event cancelled',
  [TicketMessageKind.PROMOTION]: 'news',
};

// Messages from the Tickets tab to ticket holders, through the church's own email and SMS, plus push for app users.
@Injectable()
export class TicketMessageService {
  private readonly logger = new Logger(TicketMessageService.name);

  constructor(
    @InjectRepository(TicketMessage)
    private readonly messageRepo: Repository<TicketMessage>,
    @InjectRepository(TicketOrder)
    private readonly orderRepo: Repository<TicketOrder>,
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectQueue(TICKETS_QUEUE)
    private readonly queue: Queue<TicketJob>,
    private readonly links: TicketLinkService,
    private readonly email: EmailQueueService,
    private readonly emailConfig: EmailCredentialResolverService,
    private readonly smsConfig: SmsCredentialResolverService,
    private readonly sms: SmsService,
    private readonly push: PushNotificationService,
    private readonly health: ConnectionHealthService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
  ) {}

  // Counts for the Message buyers form: people, and how many each channel reaches.
  async audience(eventId: string, dto: TicketAudienceDto) {
    await this.event(eventId);
    const people = await this.recipients(eventId, dto, dto.kind);
    const tenantId = this.cls.get('tenantId');
    const [emailOk, sms, app] = await Promise.all([
      this.emailReady(tenantId),
      this.smsConfig.resolveConfig(),
      this.appUsers(people.map((p) => p.email)),
    ]);
    return {
      people: people.length,
      email: emailOk ? people.length : 0,
      emailReady: emailOk,
      sms: sms ? people.filter((p) => p.phone).length : 0,
      smsReady: !!sms,
      push: app.length,
      byType: await this.typeCounts(eventId),
    };
  }

  async send(eventId: string, dto: SendTicketMessageDto, admin: Admin) {
    await this.event(eventId);
    if (!dto.channels.length)
      throw new BadRequestException('Choose at least one way to send it.');
    if (dto.who === 'types' && !dto.typeIds?.length)
      throw new BadRequestException('Choose at least one ticket type.');
    const message = await this.messageRepo.save(
      this.messageRepo.create({
        eventId,
        kind: dto.kind,
        subject: dto.subject.trim(),
        body: dto.body.trim(),
        audience: { who: dto.who, typeIds: dto.typeIds },
        channels: [...new Set(dto.channels)],
        sentBy: adminName(admin),
      }),
    );
    await this.queue.add(
      {
        kind: 'message',
        messageId: message.id,
        ...(buildJobEnvelope(this.cls) as {
          tenantId: string;
          schemaName: string;
        }),
      },
      { removeOnComplete: true, removeOnFail: true, attempts: 1 },
    );
    return { id: message.id, queued: true };
  }

  // "Send me a test": the email alone, to the admin who's writing it.
  async test(eventId: string, dto: SendTicketMessageDto, admin: Admin) {
    const event = await this.event(eventId);
    const to = admin.member?.email;
    if (!to)
      throw new BadRequestException('Your account has no email address.');
    if (!(await this.emailReady(this.cls.get('tenantId'))))
      throw new BadRequestException(
        "Connect your church's own email account to send messages to buyers.",
      );
    const church = await this.church();
    this.queueEmail(church, event, dto.kind, dto.subject, dto.body, {
      orderId: '',
      name: admin.member?.firstname ?? 'Admin',
      email: to,
      phone: null,
      reference: 'TKT-TEST',
    });
    return { sent: true };
  }

  history(eventId: string) {
    return this.messageRepo.find({
      where: { eventId },
      order: { createdAt: 'DESC' },
      take: 20,
    });
  }

  // Bull job: send one message to everyone it's for, then record how many went each way.
  async deliver(tenantId: string, schemaName: string, messageId: string) {
    await runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId, schemaName },
      async () => {
        const message = await this.messageRepo.findOneBy({ id: messageId });
        if (!message || message.sentAt) return;
        const event = await this.event(message.eventId);
        const church = await this.church();
        const people = await this.recipients(
          message.eventId,
          message.audience,
          message.kind,
        );
        let emailSent = 0;
        let smsSent = 0;
        let pushSent = 0;
        if (
          message.channels.includes(TicketChannel.EMAIL) &&
          (await this.emailReady(tenantId))
        ) {
          for (const p of people)
            this.queueEmail(
              church,
              event,
              message.kind,
              message.subject,
              message.body,
              p,
            );
          emailSent = people.length;
        }
        if (message.channels.includes(TicketChannel.SMS)) {
          const phones = people
            .map((p) => p.phone)
            .filter((p): p is string => !!p);
          if (phones.length && (await this.smsConfig.resolveConfig())) {
            const outcome = await this.sms
              .send(phones, this.smsText(event, message), {
                sourceType: 'ticket_message',
                sourceId: message.id,
                sourceLabel: event.name,
              })
              .catch((err: Error) => {
                this.logger.warn(`Ticket SMS not sent: ${err.message}`);
                return { acceptedCount: 0 };
              });
            smsSent = outcome.acceptedCount;
          }
        }
        if (message.channels.includes(TicketChannel.PUSH)) {
          const members = await this.appUsers(people.map((p) => p.email));
          await this.push
            .dispatchToMemberIds(members, {
              idempotencyKey: `ticket-message:${message.id}`,
              title: `${event.name} · ${KIND_SUBJECT[message.kind]}`.slice(
                0,
                60,
              ),
              body: message.body.slice(0, 150),
              url: '/events',
            })
            .catch((err: Error) =>
              this.logger.warn(`Ticket push not sent: ${err.message}`),
            );
          pushSent = members.length;
        }
        await this.messageRepo.update(message.id, {
          recipients: people.length,
          emailSent,
          smsSent,
          pushSent,
          sentAt: new Date(),
        });
      },
    );
  }

  private queueEmail(
    church: Pick<Tenant, 'subdomain' | 'timezone'>,
    event: Pick<Event, 'name' | 'startTime'>,
    kind: TicketMessageKind,
    subject: string,
    body: string,
    to: Recipient,
  ) {
    const ticketUrl = to.orderId
      ? this.links.pageUrl(church.subdomain, to.orderId)
      : '';
    this.email
      .queueEmailWithTemplate(
        to.email,
        `${event.name}: ${subject}`,
        'ticket-buyer-message',
        {
          firstName: to.name.split(' ')[0],
          eventTitle: event.name,
          eventDate: eventWhen(event.startTime, church.timezone),
          messageSubject: subject,
          messageBody: body,
          reference: to.reference,
          ticketUrl,
          unsubscribeUrl:
            kind === TicketMessageKind.PROMOTION && ticketUrl
              ? `${ticketUrl}?stop=promotions`
              : '',
        },
        undefined,
        undefined,
        'tenant',
      )
      .catch(this.email.logFailure);
  }

  private smsText(event: Pick<Event, 'name'>, message: TicketMessage): string {
    const text = `${event.name}: ${message.body}`;
    return message.kind === TicketMessageKind.PROMOTION
      ? `${text.slice(0, 280)} Reply STOP to opt out.`
      : text.slice(0, 300);
  }

  // One message per person: issued tickets only (never refunded), promotions only to people who agreed.
  private async recipients(
    eventId: string,
    audience: TicketAudience,
    kind?: TicketMessageKind,
  ): Promise<Recipient[]> {
    const qb = this.orderRepo
      .createQueryBuilder('o')
      .select([
        'DISTINCT ON (lower(o.email)) o.id AS "orderId"',
        'o.buyer_name AS name',
        'o.email AS email',
        'o.phone AS phone',
        'o.reference AS reference',
      ])
      .where('o.event_id = :eventId', { eventId })
      .andWhere("o.status IN ('paid', 'free')");
    if (kind === TicketMessageKind.PROMOTION)
      qb.andWhere('o.keep_in_touch = true AND o.promo_opt_out_at IS NULL');
    if (audience.who === 'types' && audience.typeIds?.length)
      qb.andWhere(
        'EXISTS (SELECT 1 FROM ticket_order_items i WHERE i.order_id = o.id AND i.ticket_type_id IN (:...typeIds))',
        { typeIds: audience.typeIds },
      );
    if (audience.who === 'in')
      qb.andWhere(
        'EXISTS (SELECT 1 FROM ticket_order_items i WHERE i.order_id = o.id AND i.checked_in > 0)',
      );
    if (audience.who === 'not_in')
      qb.andWhere(
        'NOT EXISTS (SELECT 1 FROM ticket_order_items i WHERE i.order_id = o.id AND i.checked_in > 0)',
      );
    return qb
      .orderBy('lower(o.email)')
      .addOrderBy('o.created_at', 'DESC')
      .getRawMany<Recipient>();
  }

  private async typeCounts(eventId: string) {
    return this.orderRepo.query(
      `SELECT i.ticket_type_id AS "typeId", count(DISTINCT lower(o.email))::int AS people
       FROM ticket_order_items i JOIN ticket_orders o ON o.id = i.order_id
       WHERE o.event_id = $1 AND o.status IN ('paid', 'free')
       GROUP BY i.ticket_type_id`,
      [eventId],
    ) as Promise<{ typeId: string; people: number }[]>;
  }

  // Buyers who are members using the Discuva app, matched by email.
  private async appUsers(emails: string[]): Promise<string[]> {
    if (!emails.length) return [];
    const rows: { id: string }[] = await this.orderRepo.query(
      `SELECT m.id FROM members m
       WHERE lower(m.email) = ANY($1::text[])
         AND EXISTS (SELECT 1 FROM push_subscriptions s WHERE s.member_id = m.id)`,
      [emails.map((e) => e.toLowerCase())],
    );
    return rows.map((r) => r.id);
  }

  private async emailReady(tenantId: string): Promise<boolean> {
    return (
      !!(await this.emailConfig.resolveConfig()) &&
      (await this.health.isUsable(ConnectionKind.EMAIL, { tenantId }))
    );
  }

  private async church() {
    const church = await this.tenantRepo.findOne({
      where: { id: this.cls.get('tenantId') },
      select: { id: true, subdomain: true, timezone: true },
    });
    if (!church) throw new NotFoundException('Church not found.');
    return church;
  }

  private async event(eventId: string) {
    const event = await this.eventRepo.findOne({
      where: { id: eventId },
      select: { id: true, name: true, startTime: true },
    });
    if (!event) throw new NotFoundException('Event not found.');
    return event;
  }
}

const adminName = (admin: Admin) =>
  [admin.member?.firstname, admin.member?.lastname].filter(Boolean).join(' ') ||
  'Admin';
