import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { Queue } from 'bull';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { In, Repository } from 'typeorm';
import { randomUUID } from 'crypto';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { DiscoverPublicService } from '../../discover/service/discover-public.service';
import { AdvertPublicService } from '../../adverts/service/advert-public.service';
import { GivingCheckoutService } from '../../giving-checkout/service/giving-checkout.service';
import { GivingProviderRegistryService } from '../../giving-checkout/service/giving-provider-registry.service';
import { PaymentPurpose } from '../../giving-checkout/entity/tenant-giving-provider-config.entity';
import { NormalizedGivingEvent } from '../../giving-checkout/interface/giving-provider.interface';
import { PlanFeatureResolverService } from '../../billing/service/plan-feature-resolver.service';
import { PlanFeature } from '../../billing/enum/plan-feature.enum';
import { ConnectionHealthService } from '../../connection-health/service/connection-health.service';
import { ConnectionKind } from '../../connection-health/connection-health.constants';
import { EmailCredentialResolverService } from '../../communication-provider/service/email-credential-resolver.service';
import { EmailQueueService } from '../../utility/service/email-queue.service';
import { UtilityService } from '../../utility/service/utility.service';
import { Admin } from '../../admin/entity/admin.entity';
import { AdminAccessService } from '../../admin/service/admin-access.service';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { adminsWithPermission } from '../../admin/utility/admins-with-permission';
import { EventTicketSettings } from '../entity/event-ticket-settings.entity';
import { EventTicketType } from '../entity/event-ticket-type.entity';
import { TicketOrder } from '../entity/ticket-order.entity';
import { TicketOrderItem } from '../entity/ticket-order-item.entity';
import { BuyTicketsDto } from '../dto/buy-tickets.dto';
import { SelfCheckInDto } from '../dto/checkin.dto';
import { TicketCheckinService } from './ticket-checkin.service';
import { TicketLinkService } from './ticket-link.service';
import { TicketNoticeService } from './ticket-notice.service';
import {
  HELD_EMAIL_HOURS,
  HOLD_MINUTES,
  TICKETS_QUEUE,
  SelfCheckin,
  TicketJob,
  TicketOrderStatus,
} from '../tickets.constants';
import {
  conflictOnDuplicate,
  uniqueReference,
} from '../../utility/unique-reference';
import { formatMoney, hashToken, ticketReference } from '../util/ticket-code';
import { eventWhen } from '../util/event-when';
import { TicketAdminService } from './ticket-admin.service';
import { isRefundEvent } from '../../giving-checkout/interface/giving-provider.interface';

type Church = Pick<
  Tenant,
  | 'id'
  | 'schemaName'
  | 'subdomain'
  | 'name'
  | 'timezone'
  | 'supportEmail'
  | 'currency'
>;

export type SaleBlock =
  'NOT_SELLING' | 'EMAIL_NOT_READY' | 'PAYMENTS_NOT_READY' | 'NOT_ON_PLAN';

const MAX_TICKETS_PER_ORDER = 50;

// Selling tickets for a Discover event through the church's own payment account and email.
@Injectable()
export class TicketSaleService implements OnModuleInit {
  private readonly logger = new Logger(TicketSaleService.name);

  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(EventTicketSettings)
    private readonly settingsRepo: Repository<EventTicketSettings>,
    @InjectRepository(EventTicketType)
    private readonly typeRepo: Repository<EventTicketType>,
    @InjectRepository(TicketOrder)
    private readonly orderRepo: Repository<TicketOrder>,
    @InjectRepository(TicketOrderItem)
    private readonly itemRepo: Repository<TicketOrderItem>,
    @InjectRepository(Admin)
    private readonly adminRepo: Repository<Admin>,
    @InjectQueue(TICKETS_QUEUE)
    private readonly queue: Queue<TicketJob>,
    private readonly discover: DiscoverPublicService,
    private readonly giving: GivingCheckoutService,
    private readonly gateways: GivingProviderRegistryService,
    private readonly plans: PlanFeatureResolverService,
    private readonly health: ConnectionHealthService,
    private readonly emailConfig: EmailCredentialResolverService,
    private readonly email: EmailQueueService,
    private readonly utility: UtilityService,
    private readonly adminAccess: AdminAccessService,
    private readonly checkin: TicketCheckinService,
    private readonly links: TicketLinkService,
    private readonly notices: TicketNoticeService,
    private readonly config: ConfigService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
    private readonly adverts: AdvertPublicService,
    private readonly admin: TicketAdminService,
  ) {}

  onModuleInit(): void {
    this.giving.onReference(
      'TKT-',
      (tenantId, providerId, rawBody, signature) =>
        this.handleWebhook(tenantId, providerId, rawBody, signature),
    );
    this.health.onRecovered(
      ConnectionKind.EMAIL,
      async (tenantId, _ref, since) => {
        await this.resendHeld(tenantId, since);
      },
    );
  }

  // What the event page shows: ticket types, places left and whether sales are open.
  async publicView(eventId: string) {
    const event = await this.discover.event(eventId);
    const church = await this.church(event.church.address);
    return this.inChurch(church, async () => {
      const settings = await this.settingsRepo.findOneBy({ eventId });
      if (!settings?.selling || event.cancelledAt)
        return { selling: false as const };
      const types = await this.activeTypes(eventId);
      const block = await this.saleBlock(church, types);
      const now = new Date();
      const eventLeft = this.eventPlacesLeft(settings, types);
      return {
        selling: true as const,
        open: !block,
        block,
        churchName: church.name,
        currency: this.currency(church),
        refundPolicy: settings.refundPolicy,
        types: types.map((t) => {
          const left = Math.max(
            0,
            Math.min(t.quantity - t.sold, eventLeft ?? Infinity),
          );
          const closed =
            (t.salesCloseAt && t.salesCloseAt <= now) || event.startsAt <= now;
          return {
            id: t.id,
            name: t.name,
            note: t.note,
            priceMinor: Number(t.priceMinor),
            maxPerOrder: t.maxPerOrder,
            left,
            soldOut: left === 0,
            salesClosed: !!closed,
            lowLabel:
              t.lowShowBuyers && t.lowAt !== null && left > 0 && left <= t.lowAt
                ? `Only ${left} left`
                : null,
          };
        }),
      };
    });
  }

  // Holds the places, records the order and, for paid tickets, opens the church's own checkout.
  async buy(eventId: string, dto: BuyTicketsDto) {
    if (dto.website) return { reference: null, token: null, checkoutUrl: null };
    const event = await this.discover.event(eventId);
    if (event.cancelledAt)
      throw new BadRequestException('This event was cancelled.');
    const church = await this.church(event.church.address);
    const orderId = randomUUID();
    const token = this.links.token(church.subdomain, orderId);
    const advertId = await this.adverts.creditFor(church.id, dto.advertId);

    const created = await this.inChurch(church, async () => {
      // The Discover copy can lag a cancellation by up to a minute; the church's own row can't.
      if (await this.cancelled(eventId))
        throw new BadRequestException('This event was cancelled.');
      const settings = await this.settingsRepo.findOneBy({ eventId });
      if (!settings?.selling)
        throw new BadRequestException(
          'Tickets for this event are not on sale.',
        );
      const types = await this.activeTypes(eventId);
      const wanted = this.validateItems(dto, types, event.startsAt);
      const paid = wanted.some(({ type }) => Number(type.priceMinor) > 0);
      const block = await this.saleBlock(
        church,
        wanted.map((w) => w.type),
      );
      if (block) throw new BadRequestException(blockMessage(block));
      const account = paid
        ? await this.giving.resolveTicketsAccount(church.id)
        : null;

      const reference = await uniqueReference(
        () => ticketReference(event.title),
        (r) => this.orderRepo.exists({ where: { reference: r } }),
      );
      const order = await this.hold(eventId, settings, wanted, async () =>
        this.orderRepo.save(
          this.orderRepo.create({
            id: orderId,
            eventId,
            reference,
            accessHash: hashToken(token),
            buyerName: dto.name.trim(),
            email: dto.email.trim().toLowerCase(),
            phone: dto.phone.trim(),
            keepInTouch: !!dto.keepInTouch,
            advertId,
            status: paid ? TicketOrderStatus.PENDING : TicketOrderStatus.FREE,
            amountMinor: String(
              wanted.reduce(
                (sum, w) => sum + Number(w.type.priceMinor) * w.quantity,
                0,
              ),
            ),
            currency: this.currency(church),
            provider: account?.providerId ?? null,
            paymentPurpose: account?.purpose ?? null,
            holdExpiresAt: paid
              ? new Date(Date.now() + HOLD_MINUTES * 60_000)
              : null,
            items: wanted.map((w) =>
              this.itemRepo.create({
                ticketTypeId: w.type.id,
                quantity: w.quantity,
                unitPriceMinor: w.type.priceMinor,
              }),
            ),
          }),
        ),
      );
      return { order, account, wanted };
    });

    const { order, account, wanted } = created;
    if (!account) {
      await this.afterIssued(church, order.id, token);
      return { reference: order.reference, token, checkoutUrl: null };
    }

    const label = `Event ticket · ${event.title} · ${wanted
      .map((w) => `${w.quantity} × ${w.type.name}`)
      .join(', ')}`;
    try {
      const session = await this.gateways
        .get(account.providerId)
        .createCheckoutSession({
          amountCents: Number(order.amountMinor),
          currency: order.currency,
          payerEmail: order.email,
          payerName: order.buyerName,
          reference: order.reference,
          successUrl: this.links.urlFor(token),
          cancelUrl: this.links.urlFor(token),
          credentials: account.credentials,
          label: label.slice(0, 200),
        });
      this.health.succeeded(account.healthKind, {
        tenantId: church.id,
        provider: account.providerId,
      });
      await this.queue.add(
        {
          kind: 'expire-hold',
          tenantId: church.id,
          schemaName: church.schemaName,
          orderId: order.id,
        },
        {
          delay: HOLD_MINUTES * 60_000,
          jobId: `ticket-hold:${order.id}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
      return {
        reference: order.reference,
        token,
        checkoutUrl: session.checkoutUrl,
      };
    } catch (err) {
      this.health.failed(account.healthKind, err, {
        tenantId: church.id,
        provider: account.providerId,
      });
      await this.inChurch(church, () => this.fail(order.id));
      throw new BadRequestException(
        "We couldn't open the payment page. Please try again in a little while.",
      );
    }
  }

  // The buyer's ticket page, from the link in their email.
  async view(token: string) {
    const { church, order } = await this.byToken(token);
    const event = await this.discover.event(order.eventId).catch(() => null);
    const settings = await this.inChurch(church, () =>
      this.settingsRepo.findOneBy({ eventId: order.eventId }),
    );
    const mode = settings?.selfCheckin ?? SelfCheckin.OFF;
    const selfAllowed =
      mode === SelfCheckin.ALL ||
      (mode === SelfCheckin.FREE &&
        order.items.every((i) => Number(i.unitPriceMinor) === 0));
    return {
      reference: order.reference,
      status: order.status,
      buyerName: order.buyerName,
      churchName: church.name,
      churchAddress: church.subdomain,
      event: event && {
        eventId: event.eventId,
        title: event.title,
        startsAt: event.startsAt,
        endsAt: event.endsAt,
        venueName: event.venueName,
        streetAddress: event.streetAddress,
        timezone: event.timezone,
      },
      cancelled: event?.cancelledAt
        ? { at: event.cancelledAt, reason: event.cancelReason }
        : null,
      refundedAt: order.refundedAt,
      contactEmail: church.supportEmail,
      lines: order.items.map((i) => ({
        name: i.ticketType?.name ?? 'Ticket',
        quantity: i.quantity,
        checkedIn: i.checkedIn,
      })),
      total:
        Number(order.amountMinor) > 0
          ? formatMoney(order.amountMinor, order.currency)
          : null,
      checkedInAt: order.checkedInAt,
      promotions: order.keepInTouch && !order.promoOptOutAt,
      // Self check-in opens an hour before the start, at the venue or with the code shown at the entrance.
      selfCheckIn:
        selfAllowed && event && !event.cancelledAt
          ? {
              opensAt: new Date(new Date(event.startsAt).getTime() - 3_600_000),
              endsAt: event.endsAt,
            }
          : null,
    };
  }

  // "I'm here" on the buyer's own ticket page, when the church allows self check-in.
  async selfCheckIn(token: string, dto: SelfCheckInDto) {
    const { church, order } = await this.byToken(token);
    return this.inChurch(church, () =>
      this.checkin.selfCheckIn(order, dto, dto.venueCode),
    );
  }

  // The unsubscribe link in promotions: stops promotions only, never updates about their tickets.
  async stopPromotions(token: string): Promise<{ stopped: true }> {
    const { church, order } = await this.byToken(token);
    await this.inChurch(church, () =>
      this.orderRepo
        .createQueryBuilder()
        .update()
        .set({ promoOptOutAt: () => 'now()' })
        .where('lower(email) = lower(:email)', { email: order.email })
        .andWhere('promo_opt_out_at IS NULL')
        .execute(),
    );
    return { stopped: true };
  }

  async handleWebhook(
    tenantId: string,
    providerId: string,
    rawBody: Buffer,
    signature: string,
  ): Promise<void> {
    const church = await this.church(undefined, tenantId);
    const gateway = this.gateways.get(providerId);
    let parsed: {
      event: NormalizedGivingEvent;
      purpose: PaymentPurpose;
    } | null = null;
    for (const c of await this.giving.ticketWebhookCredentials(
      tenantId,
      providerId,
    )) {
      try {
        parsed = {
          event: gateway.verifyAndParseWebhook(
            rawBody,
            signature,
            c.credentials,
          ),
          purpose: c.purpose,
        };
        break;
      } catch {
        // Not signed by this account; try the next one.
      }
    }
    if (!parsed) throw new NotFoundException('Unknown ticket webhook.');
    const { event, purpose } = parsed;
    const refund = isRefundEvent(event.type);
    if (
      !event.providerReference?.startsWith('TKT-') &&
      !(refund && event.providerTransactionId)
    )
      return;
    const kind =
      purpose === PaymentPurpose.TICKETS
        ? ConnectionKind.PAYMENT_TICKETS
        : ConnectionKind.PAYMENT_GIVING;

    if (refund) {
      await this.inChurch(church, () => this.applyRefund(event));
      return;
    }

    if (event.type === 'charge.failed') {
      await this.inChurch(church, async () => {
        const order = await this.orderRepo.findOneBy({
          reference: event.providerReference,
        });
        if (order?.status === TicketOrderStatus.PENDING)
          await this.fail(order.id);
      });
      return;
    }

    const paidId = await this.inChurch(church, async () => {
      await this.lockOrder('reference', event.providerReference!);
      const order = await this.orderRepo.findOne({
        where: { reference: event.providerReference },
        relations: ['items'],
      });
      if (!order) return null;
      if (
        order.status === TicketOrderStatus.PAID ||
        order.status === TicketOrderStatus.REFUNDED
      )
        return null;
      const mismatch = GivingCheckoutService.chargeMismatch(
        { amountCents: Number(order.amountMinor), currency: order.currency },
        event.payment,
      );
      if (mismatch) {
        this.logger.error(
          `Ticket order ${order.reference} (tenant ${tenantId}) not confirmed: ${mismatch}.`,
        );
        return null;
      }
      // Paid after the hold ran out: take the places back so the counts stay right.
      if (order.status === TicketOrderStatus.FAILED)
        await this.retake(order.items);
      const p = event.payment;
      await this.orderRepo.update(order.id, {
        status: TicketOrderStatus.PAID,
        paidAt: p?.paidAt ?? new Date(),
        feeMinor: p?.feesCents != null ? String(p.feesCents) : null,
        paymentChannel: p?.channel ?? null,
        providerTransactionId: p?.transactionId ?? null,
        holdExpiresAt: null,
      });
      return order.id;
    });
    this.health.succeeded(kind, { tenantId, provider: providerId });
    if (paidId) await this.afterIssued(church, paidId, null);
  }

  // Hold ran out without a payment: the places go back.
  async expireHold(tenantId: string, schemaName: string, orderId: string) {
    await runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId, schemaName },
      async () => {
        const order = await this.orderRepo.findOneBy({ id: orderId });
        if (order?.status === TicketOrderStatus.PENDING)
          await this.fail(orderId);
      },
    );
  }

  // The church's email works again: send the ticket emails that waited (72 hours at most).
  async resendHeld(tenantId: string, since: Date | null): Promise<number> {
    const church = await this.church(undefined, tenantId);
    const cutoff = new Date(Date.now() - HELD_EMAIL_HOURS * 3_600_000);
    const from =
      since && since > cutoff
        ? new Date(since.getTime() - 30 * 60_000)
        : cutoff;
    const ids = await this.inChurch(church, async () =>
      (
        await this.orderRepo
          .createQueryBuilder('o')
          .select('o.id', 'id')
          .where('o.status IN (:...done)', {
            done: [TicketOrderStatus.PAID, TicketOrderStatus.FREE],
          })
          .andWhere('o.created_at >= :cutoff', { cutoff })
          .andWhere(
            // No known outage start (e.g. leaving a warning): only orders whose email never went.
            since
              ? '(o.confirmation_sent_at IS NULL OR o.confirmation_sent_at >= :from)'
              : 'o.confirmation_sent_at IS NULL',
            { from },
          )
          .getRawMany<{ id: string }>()
      ).map((r) => r.id),
    );
    for (const id of ids) await this.afterIssued(church, id, null);
    return ids.length;
  }

  // Confirmation email (only from the church's own account) and the running-low check.
  private async afterIssued(
    church: Church,
    orderId: string,
    token: string | null,
  ): Promise<void> {
    await this.inChurch(church, async () => {
      const order = await this.orderRepo.findOne({
        where: { id: orderId },
        relations: ['items', 'items.ticketType'],
      });
      if (!order) return;
      // Paid after the event was cancelled: the buyer gets the cancellation (with the refund note) instead.
      if (await this.cancelled(order.eventId)) {
        await this.notices.cancelled(order.eventId);
        return;
      }
      await this.sendConfirmation(church, order, token);
      await this.notices
        .ensureReminder(order.eventId)
        .catch((err: Error) =>
          this.logger.warn(`Ticket reminder not booked: ${err.message}`),
        );
      await this.checkRunningLow(
        church,
        order.items.map((i) => i.ticketTypeId),
      );
    });
  }

  private async sendConfirmation(
    church: Church,
    order: TicketOrder,
    token: string | null,
  ): Promise<void> {
    if (!(await this.churchEmailReady(church.id))) return;
    const event = await this.discover.event(order.eventId).catch(() => null);
    const settings = await this.settingsRepo.findOneBy({
      eventId: order.eventId,
    });
    const link = token ?? this.links.token(church.subdomain, order.id);
    const firstName = order.buyerName.split(' ')[0];
    await this.email
      .queueEmailWithTemplate(
        order.email,
        `Your tickets for ${event?.title ?? 'the event'}`,
        'ticket-confirmed',
        {
          firstName,
          eventTitle: event?.title ?? '',
          eventDate: event ? eventWhen(event.startsAt, event.timezone) : '',
          venue: [event?.venueName, event?.streetAddress]
            .filter(Boolean)
            .join(', '),
          reference: order.reference,
          lines: order.items.map(
            (i) => `${i.quantity} × ${i.ticketType?.name ?? 'Ticket'}`,
          ),
          total:
            Number(order.amountMinor) > 0
              ? formatMoney(order.amountMinor, order.currency)
              : '',
          ticketUrl: this.links.urlFor(link),
          refundPolicy: settings?.refundPolicy ?? '',
        },
        undefined,
        undefined,
        'tenant',
      )
      .catch(this.email.logFailure);
    await this.orderRepo.update(order.id, { confirmationSentAt: new Date() });
  }

  // Tells admins with Events access once, when a ticket type reaches its running-low level.
  private async checkRunningLow(church: Church, typeIds: string[]) {
    if (!typeIds.length) return;
    const types = await this.typeRepo.findBy({ id: In(typeIds) });
    for (const t of types) {
      const left = t.quantity - t.sold;
      if (!t.lowNotify || t.lowAt === null || left > t.lowAt || t.lowNotifiedAt)
        continue;
      await this.typeRepo.update(t.id, { lowNotifiedAt: new Date() });
      const admins = await adminsWithPermission(
        this.adminRepo,
        this.adminAccess,
        AdminPermission.EVENTS_WRITE,
      );
      const heading = `${t.name} tickets are running low`;
      const message = `${left === 0 ? 'None' : `Only ${left}`} of ${t.quantity} left for ${t.name}. Raise the number available on the event's Tickets tab if you have room.`;
      admins
        .filter((a) => a.member?.email)
        .forEach((a) =>
          this.utility.sendSystemEmailWithTemplate(
            a.member.email,
            heading,
            'admin-security-notice',
            { name: a.member.firstname ?? 'Admin', heading, message },
          ),
        );
    }
  }

  // Locks the event's settings row so two buyers can't both take the last places.
  private async hold(
    eventId: string,
    settings: EventTicketSettings,
    wanted: { type: EventTicketType; quantity: number }[],
    save: () => Promise<TicketOrder>,
  ): Promise<TicketOrder> {
    await this.settingsRepo.query(
      `SELECT event_id FROM event_ticket_settings WHERE event_id = $1 FOR UPDATE`,
      [eventId],
    );
    const total = wanted.reduce((sum, w) => sum + w.quantity, 0);
    if (settings.eventLimit !== null) {
      const [{ taken }] = await this.typeRepo.query(
        `SELECT COALESCE(sum(sold), 0)::int AS taken FROM event_ticket_types WHERE event_id = $1`,
        [eventId],
      );
      if (taken + total > settings.eventLimit)
        throw new ConflictException(
          'Sorry, the event is full. Try fewer tickets.',
        );
    }
    for (const w of wanted) {
      const rows = await this.typeRepo.query(
        `UPDATE event_ticket_types SET sold = sold + $2, updated_at = now()
         WHERE id = $1 AND sold + $2 <= quantity RETURNING id`,
        [w.type.id, w.quantity],
      );
      if (!(Array.isArray(rows[0]) ? rows[0].length : rows.length))
        throw new ConflictException(
          `Sorry, there aren't enough ${w.type.name} tickets left.`,
        );
    }
    return conflictOnDuplicate(save());
  }

  // Row lock: a payment, an expiring hold and a repeated webhook for one order run one after another.
  private async lockOrder(by: 'id' | 'reference', value: string) {
    await this.orderRepo.query(
      `SELECT id FROM ticket_orders WHERE ${by} = $1 FOR UPDATE`,
      [value],
    );
  }

  private async cancelled(eventId: string): Promise<boolean> {
    const [ev] = (await this.orderRepo.query(
      `SELECT cancelled_at FROM events WHERE id = $1`,
      [eventId],
    )) as { cancelled_at: Date | null }[];
    return !!ev?.cancelled_at;
  }

  private async fail(orderId: string): Promise<void> {
    await this.lockOrder('id', orderId);
    const order = await this.orderRepo.findOne({
      where: { id: orderId },
      relations: ['items'],
    });
    if (!order || order.status !== TicketOrderStatus.PENDING) return;
    await this.orderRepo.update(orderId, {
      status: TicketOrderStatus.FAILED,
      holdExpiresAt: null,
    });
    for (const item of order.items)
      await this.typeRepo.query(
        `UPDATE event_ticket_types SET sold = GREATEST(sold - $2, 0), updated_at = now() WHERE id = $1`,
        [item.ticketTypeId, item.quantity],
      );
  }

  private async retake(items: TicketOrderItem[]): Promise<void> {
    for (const item of items)
      await this.typeRepo.query(
        `UPDATE event_ticket_types SET sold = LEAST(sold + $2, quantity), updated_at = now() WHERE id = $1`,
        [item.ticketTypeId, item.quantity],
      );
  }

  private validateItems(
    dto: BuyTicketsDto,
    types: EventTicketType[],
    startsAt: Date,
  ): { type: EventTicketType; quantity: number }[] {
    const now = new Date();
    if (startsAt <= now)
      throw new BadRequestException('This event has already started.');
    const byId = new Map(types.map((t) => [t.id, t]));
    const merged = new Map<string, number>();
    for (const i of dto.items)
      merged.set(
        i.ticketTypeId,
        (merged.get(i.ticketTypeId) ?? 0) + i.quantity,
      );
    const wanted = [...merged].map(([id, quantity]) => {
      const type = byId.get(id);
      if (!type) throw new BadRequestException('That ticket is not available.');
      if (type.salesCloseAt && type.salesCloseAt <= now)
        throw new BadRequestException(
          `${type.name} tickets are no longer on sale.`,
        );
      if (quantity > type.maxPerOrder)
        throw new BadRequestException(
          `You can buy up to ${type.maxPerOrder} ${type.name} tickets at a time.`,
        );
      return { type, quantity };
    });
    if (wanted.reduce((s, w) => s + w.quantity, 0) > MAX_TICKETS_PER_ORDER)
      throw new BadRequestException('Too many tickets in one order.');
    return wanted;
  }

  // Sales pause when the church's own email or payment account isn't working.
  private async saleBlock(
    church: Church,
    types: Pick<EventTicketType, 'priceMinor'>[],
  ): Promise<SaleBlock | null> {
    if (!types.length) return 'NOT_SELLING';
    if (!(await this.churchEmailReady(church.id))) return 'EMAIL_NOT_READY';
    if (!types.some((t) => Number(t.priceMinor) > 0)) return null;
    const reason = await this.plans.gateReason(
      church.id,
      PlanFeature.EVENT_TICKETS,
    );
    if (reason) return 'NOT_ON_PLAN';
    const account = await this.giving.resolveTicketsAccount(church.id);
    if (
      !account ||
      !(await this.health.isUsable(account.healthKind, { tenantId: church.id }))
    )
      return 'PAYMENTS_NOT_READY';
    return null;
  }

  private async churchEmailReady(tenantId: string): Promise<boolean> {
    return (
      !!(await this.emailConfig.resolveConfig()) &&
      (await this.health.isUsable(ConnectionKind.EMAIL, { tenantId }))
    );
  }

  private eventPlacesLeft(
    settings: EventTicketSettings,
    types: EventTicketType[],
  ): number | null {
    if (settings.eventLimit === null) return null;
    const taken = types.reduce((sum, t) => sum + t.sold, 0);
    return Math.max(0, settings.eventLimit - taken);
  }

  private activeTypes(eventId: string): Promise<EventTicketType[]> {
    return this.typeRepo.find({
      where: { eventId, isActive: true },
      order: { position: 'ASC', createdAt: 'ASC' },
    });
  }

  private async byToken(
    token: string,
  ): Promise<{ church: Church; order: TicketOrder }> {
    const [address, secret] = token.split('.');
    if (!address || !secret)
      throw new NotFoundException('This link is not valid.');
    const church = await this.church(address).catch(() => null);
    if (!church) throw new NotFoundException('This link is not valid.');
    const order = await this.inChurch(church, () =>
      this.orderRepo.findOne({
        where: { accessHash: hashToken(token) },
        relations: ['items', 'items.ticketType'],
      }),
    );
    if (!order) throw new NotFoundException('This link is not valid.');
    return { church, order };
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
        supportEmail: true,
        currency: true,
      },
    });
    if (!church) throw new NotFoundException('This event is not on Discover.');
    return church;
  }

  // The church refunded in its payment provider: on its way, done (as Mark refunded) or failed. Part refunds are left for staff.
  private async applyRefund(event: NormalizedGivingEvent): Promise<void> {
    const order = await this.orderRepo.findOneBy(
      event.providerReference?.startsWith('TKT-')
        ? { reference: event.providerReference }
        : { providerTransactionId: event.providerTransactionId },
    );
    if (order?.status !== TicketOrderStatus.PAID) return;
    const amount = event.refundedMinor ?? 0;
    if (event.type === 'refund.started') {
      await this.orderRepo.update(
        { id: order.id, status: TicketOrderStatus.PAID },
        {
          refundStartedAt: order.refundStartedAt ?? new Date(),
          refundFailedAt: null,
          refundedMinor: amount ? String(amount) : order.refundedMinor,
        },
      );
      return;
    }
    if (event.type === 'refund.failed') {
      await this.orderRepo.update(
        { id: order.id, status: TicketOrderStatus.PAID },
        { refundStartedAt: null, refundFailedAt: new Date() },
      );
      return;
    }
    if (amount < Number(order.amountMinor)) {
      await this.orderRepo.update(
        { id: order.id, status: TicketOrderStatus.PAID },
        { refundStartedAt: null, refundedMinor: String(amount) },
      );
      this.logger.warn(
        `Part refund on ${order.reference}: left for staff to finish.`,
      );
      return;
    }
    await this.orderRepo.update(order.id, { refundedMinor: String(amount) });
    await this.admin.markRefunded(order.eventId, order.id);
  }

  private inChurch<T>(church: Church, fn: () => Promise<T>): Promise<T> {
    if (this.cls.isActive() && this.cls.get('tenantId') === church.id)
      return fn();
    return runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId: church.id, schemaName: church.schemaName },
      fn,
    );
  }

  private currency(church: Church): string {
    return church.currency || this.config.get<string>('CURRENCY_CODE', 'NGN');
  }
}

export function blockMessage(block: SaleBlock): string {
  switch (block) {
    case 'EMAIL_NOT_READY':
    case 'PAYMENTS_NOT_READY':
      return 'Ticket sales for this event are paused for now. Please try again later.';
    case 'NOT_ON_PLAN':
      return 'Paid tickets are not available for this event.';
    default:
      return 'Tickets for this event are not on sale.';
  }
}
