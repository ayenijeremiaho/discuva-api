import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { Brackets, Repository } from 'typeorm';
import { randomInt } from 'crypto';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { Event } from '../../event/entity/event.entity';
import { TicketNoticeService } from './ticket-notice.service';
import { GivingCheckoutService } from '../../giving-checkout/service/giving-checkout.service';
import { ConnectionHealthService } from '../../connection-health/service/connection-health.service';
import { ConnectionKind } from '../../connection-health/connection-health.constants';
import { EmailCredentialResolverService } from '../../communication-provider/service/email-credential-resolver.service';
import { SmsCredentialResolverService } from '../../communication-provider/service/sms-credential-resolver.service';
import { PlanFeatureResolverService } from '../../billing/service/plan-feature-resolver.service';
import { PlanFeature } from '../../billing/enum/plan-feature.enum';
import { EventTicketSettings } from '../entity/event-ticket-settings.entity';
import { EventTicketType } from '../entity/event-ticket-type.entity';
import { TicketOrder } from '../entity/ticket-order.entity';
import {
  MAX_TYPES_PER_EVENT,
  SelfCheckin,
  TicketOrderStatus,
} from '../tickets.constants';
import {
  TicketOrdersQueryDto,
  TicketTypeDto,
  UpdateTicketSettingsDto,
  UpdateTicketTypeDto,
} from '../dto/ticket-admin.dto';
import { TenantCurrencyService } from '../../utility/service/tenant-currency.service';
import { REFUND_IN_PROGRESS } from '../dto/ticket-admin.dto';
import { DiscoverTermsService } from '../../discover-terms/service/discover-terms.service';

type Ready = 'working' | 'not_working' | 'not_connected';

const ISSUED = [TicketOrderStatus.PAID, TicketOrderStatus.FREE];

// The event's Tickets tab: settings, ticket types and limits, sales so far and the transactions list.
@Injectable()
export class TicketAdminService {
  constructor(
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(EventTicketSettings)
    private readonly settingsRepo: Repository<EventTicketSettings>,
    @InjectRepository(EventTicketType)
    private readonly typeRepo: Repository<EventTicketType>,
    @InjectRepository(TicketOrder)
    private readonly orderRepo: Repository<TicketOrder>,
    private readonly giving: GivingCheckoutService,
    private readonly notices: TicketNoticeService,
    private readonly health: ConnectionHealthService,
    private readonly emailConfig: EmailCredentialResolverService,
    private readonly smsConfig: SmsCredentialResolverService,
    private readonly plans: PlanFeatureResolverService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly tenantCurrency: TenantCurrencyService,
    private readonly terms: DiscoverTermsService,
  ) {}

  async view(eventId: string) {
    const event = await this.event(eventId);
    const tenantId = this.cls.get('tenantId');
    const [
      settings,
      types,
      byStatus,
      byType,
      latest,
      account,
      emailOk,
      sms,
      plan,
    ] = await Promise.all([
      this.settingsRepo.findOneBy({ eventId }),
      this.typeRepo.find({
        where: { eventId, isActive: true },
        order: { position: 'ASC', createdAt: 'ASC' },
      }),
      this.orderRepo.query(
        `SELECT status, count(*)::int AS orders, COALESCE(sum(amount_minor), 0)::bigint AS amount,
                  COALESCE(sum(fee_minor), 0)::bigint AS fees,
                  count(*) FILTER (WHERE refund_started_at IS NOT NULL)::int AS started
           FROM ticket_orders WHERE event_id = $1 GROUP BY status`,
        [eventId],
      ) as Promise<
        {
          status: string;
          orders: number;
          amount: string;
          fees: string;
          started: number;
        }[]
      >,
      this.orderRepo.query(
        `SELECT o.status, i.ticket_type_id AS "typeId", sum(i.quantity)::int AS qty,
                  sum(i.checked_in)::int AS "checkedIn"
           FROM ticket_order_items i JOIN ticket_orders o ON o.id = i.order_id
           WHERE o.event_id = $1 AND o.status IN ('paid', 'free', 'refunded')
           GROUP BY o.status, i.ticket_type_id`,
        [eventId],
      ) as Promise<
        { status: string; typeId: string; qty: number; checkedIn: number }[]
      >,
      this.orderRepo.find({
        where: [
          { eventId, status: TicketOrderStatus.PAID },
          { eventId, status: TicketOrderStatus.FREE },
          { eventId, status: TicketOrderStatus.REFUNDED },
        ],
        relations: ['items', 'items.ticketType'],
        order: { createdAt: 'DESC' },
        take: 4,
      }),
      this.giving.resolveTicketsAccount(tenantId),
      this.emailReady(tenantId),
      this.smsConfig.resolveConfig(),
      this.plans.gateReason(tenantId, PlanFeature.EVENT_TICKETS),
    ]);
    const sum = (status: string, key: 'orders' | 'amount' | 'fees') =>
      Number(byStatus.find((r) => r.status === status)?.[key] ?? 0);
    const qty = (status: string) =>
      byType.filter((r) => r.status === status).reduce((n, r) => n + r.qty, 0);
    const typeName = new Map(types.map((t) => [t.id, t.name]));
    const paidMinor = sum(TicketOrderStatus.PAID, 'amount');
    const feesMinor = sum(TicketOrderStatus.PAID, 'fees');
    const paymentReady: Ready = !account
      ? 'not_connected'
      : (await this.health.isUsable(account.healthKind, { tenantId }))
        ? 'working'
        : 'not_working';
    return {
      event: {
        id: event.id,
        name: event.name,
        startTime: event.startTime,
        showOnDiscover: event.showOnDiscover,
        cancelledAt: event.cancelledAt,
        cancelReason: event.cancelReason,
      },
      currency: await this.currency(),
      settings: settings ?? this.defaultSettings(eventId),
      types: types.map((t) => ({
        ...t,
        priceMinor: Number(t.priceMinor),
        left: Math.max(0, t.quantity - t.sold),
      })),
      placesTaken: types.reduce((n, t) => n + t.sold, 0),
      checkedIn: byType
        .filter((r) => r.status !== TicketOrderStatus.REFUNDED)
        .reduce((n, r) => n + r.checkedIn, 0),
      summary: {
        ticketsSold: qty(TicketOrderStatus.PAID),
        freeRegistrations: qty(TicketOrderStatus.FREE),
        paidMinor,
        feesMinor,
        netMinor: paidMinor - feesMinor,
        refunded: byType
          .filter((r) => r.status === TicketOrderStatus.REFUNDED)
          .map((r) => ({
            name: typeName.get(r.typeId) ?? 'Ticket',
            quantity: r.qty,
          })),
        orders: ISSUED.reduce((n, s) => n + sum(s, 'orders'), 0),
        toRefund: sum(TicketOrderStatus.PAID, 'orders'),
        toRefundMinor: sum(TicketOrderStatus.PAID, 'amount'),
        refundedOrders: sum(TicketOrderStatus.REFUNDED, 'orders'),
        refundsInProgress:
          byStatus.find((r) => r.status === TicketOrderStatus.PAID)?.started ??
          0,
      },
      latest: latest.map((o) => ({
        id: o.id,
        name: o.buyerName,
        status: o.status,
        createdAt: o.createdAt,
        lines: o.items.map(
          (i) => `${i.quantity} × ${i.ticketType?.name ?? 'Ticket'}`,
        ),
      })),
      // "Needed to sell": the church's own payment account and email; SMS is optional.
      ready: {
        payment: paymentReady,
        paymentProvider: account?.providerId ?? null,
        paymentAccount: account?.purpose ?? null,
        email: emailOk,
        sms: !!sms,
        paidTicketsOnPlan: !plan,
      },
    };
  }

  async updateSettings(eventId: string, dto: UpdateTicketSettingsDto) {
    await this.event(eventId);
    const current =
      (await this.settingsRepo.findOneBy({ eventId })) ??
      this.settingsRepo.create(this.defaultSettings(eventId));
    if (dto.selling === true && !current.selling) await this.terms.require();
    Object.assign(current, dto);
    if (current.selfCheckin !== SelfCheckin.OFF && !current.venueCode)
      current.venueCode = String(randomInt(1000, 10000));
    return this.settingsRepo.save(current);
  }

  async createType(eventId: string, dto: TicketTypeDto) {
    await this.event(eventId);
    const count = await this.typeRepo.count({
      where: { eventId, isActive: true },
    });
    if (count >= MAX_TYPES_PER_EVENT)
      throw new BadRequestException(
        `An event can have up to ${MAX_TYPES_PER_EVENT} ticket types.`,
      );
    this.checkLow(dto.lowAt ?? null, dto.quantity);
    return this.typeRepo.save(
      this.typeRepo.create({
        eventId,
        name: dto.name.trim(),
        note: dto.note?.trim() || null,
        priceMinor: String(dto.priceMinor),
        quantity: dto.quantity,
        maxPerOrder: dto.maxPerOrder ?? 10,
        salesCloseAt: dto.salesCloseAt ?? null,
        lowAt: dto.lowAt ?? null,
        lowNotify: dto.lowNotify ?? true,
        lowShowBuyers: dto.lowShowBuyers ?? false,
        position: count,
      }),
    );
  }

  async updateType(eventId: string, typeId: string, dto: UpdateTicketTypeDto) {
    const type = await this.type(eventId, typeId);
    if (
      dto.priceMinor !== undefined &&
      String(dto.priceMinor) !== type.priceMinor &&
      type.sold > 0
    )
      throw new BadRequestException(
        "The price can't change once tickets are sold. Add a new ticket type instead.",
      );
    if (dto.quantity !== undefined && dto.quantity < type.sold)
      throw new BadRequestException(
        `${type.sold} are already sold, so ${type.sold} is the lowest you can set.`,
      );
    const quantity = dto.quantity ?? type.quantity;
    const lowAt = dto.lowAt !== undefined ? dto.lowAt : type.lowAt;
    this.checkLow(lowAt, quantity);
    // A new limit or level means the running-low alert can go out again.
    const resetLow =
      (dto.lowAt !== undefined && dto.lowAt !== type.lowAt) ||
      (dto.quantity !== undefined && dto.quantity > type.quantity);
    const priceChanges =
      dto.priceMinor !== undefined &&
      String(dto.priceMinor) !== type.priceMinor;
    // Only the edited columns are written, guarded on the live sold count: sales carry on while this runs.
    const { affected } = await this.typeRepo
      .createQueryBuilder()
      .update()
      .set({
        ...dto,
        ...(dto.name !== undefined && { name: dto.name.trim() }),
        ...(dto.note !== undefined && { note: dto.note?.trim() || null }),
        ...(dto.priceMinor !== undefined && {
          priceMinor: String(dto.priceMinor),
        }),
        ...(resetLow && { lowNotifiedAt: null }),
      })
      .where('id = :id', { id: type.id })
      .andWhere('sold <= :quantity', { quantity })
      .andWhere(priceChanges ? 'sold = 0' : 'TRUE')
      .execute();
    if (!affected)
      throw new ConflictException(
        'Tickets sold while you were editing. Reload and try again.',
      );
    return this.typeRepo.findOneByOrFail({ id: type.id });
  }

  // Unsold types go; sold ones are only taken off sale, so past orders keep their names.
  async removeType(eventId: string, typeId: string) {
    const type = await this.type(eventId, typeId);
    if (type.sold > 0) {
      await this.typeRepo.update(type.id, { isActive: false });
      return { removed: false, offSale: true };
    }
    await this.typeRepo.delete(type.id);
    return { removed: true, offSale: false };
  }

  async orders(eventId: string, q: TicketOrdersQueryDto) {
    await this.event(eventId);
    const limit = q.limit ?? 20;
    const page = Math.max(q.page ?? 1, 1);
    const qb = this.orderRepo
      .createQueryBuilder('o')
      .leftJoinAndSelect('o.items', 'i')
      .leftJoinAndSelect('i.ticketType', 't')
      .where('o.event_id = :eventId', { eventId });
    if (q.status === REFUND_IN_PROGRESS)
      qb.andWhere('o.status = :status AND o.refund_started_at IS NOT NULL', {
        status: TicketOrderStatus.PAID,
      });
    else if (q.status) qb.andWhere('o.status = :status', { status: q.status });
    if (q.typeId)
      qb.andWhere(
        'EXISTS (SELECT 1 FROM ticket_order_items x WHERE x.order_id = o.id AND x.ticket_type_id = :typeId)',
        { typeId: q.typeId },
      );
    if (q.search?.trim()) {
      const term = `%${q.search.trim()}%`;
      qb.andWhere(
        new Brackets((w) =>
          w
            .where('o.buyer_name ILIKE :term', { term })
            .orWhere('o.email ILIKE :term', { term })
            .orWhere('o.reference ILIKE :term', { term }),
        ),
      );
    }
    const [rows, total] = await qb
      .orderBy('o.createdAt', 'DESC')
      .skip((page - 1) * limit)
      .take(limit)
      .getManyAndCount();
    return {
      items: rows.map((o) => this.row(o)),
      total,
      page,
      limit,
    };
  }

  async csv(eventId: string): Promise<string> {
    await this.event(eventId);
    const rows = await this.orderRepo.find({
      where: { eventId },
      relations: ['items', 'items.ticketType'],
      order: { createdAt: 'DESC' },
      take: 5000,
    });
    const head = [
      'Reference',
      'Date',
      'Name',
      'Email',
      'Phone',
      'Tickets',
      'Amount',
      'Fee',
      'Paid via',
      'Status',
      'Checked in',
      'Keep in touch',
    ];
    const lines = rows.map((o) => {
      const r = this.row(o);
      return [
        r.reference,
        o.createdAt.toISOString(),
        r.name,
        r.email,
        r.phone ?? '',
        r.lines.map((l) => `${l.quantity} x ${l.name}`).join('; '),
        (r.amountMinor / 100).toFixed(2),
        r.feeMinor === null ? '' : (r.feeMinor / 100).toFixed(2),
        r.paidVia ?? '',
        r.status,
        String(r.checkedIn),
        r.keepInTouch ? 'yes' : 'no',
      ];
    });
    return [head, ...lines]
      .map((cols) => cols.map(csvCell).join(','))
      .join('\r\n');
  }

  // After refunding in the gateway's dashboard: the order shows Refunded and its places go back on sale.
  async markRefunded(eventId: string, orderId: string) {
    const order = await this.orderRepo.findOne({
      where: { id: orderId, eventId },
      relations: ['items'],
    });
    if (!order) throw new NotFoundException('Order not found.');
    if (order.status !== TicketOrderStatus.PAID)
      throw new BadRequestException('Only paid orders can be marked refunded.');
    // Conditional on PAID: a double click hands the places back once.
    const { affected } = await this.orderRepo.update(
      { id: order.id, status: TicketOrderStatus.PAID },
      { status: TicketOrderStatus.REFUNDED, refundedAt: new Date() },
    );
    if (!affected) return { status: TicketOrderStatus.REFUNDED };
    for (const item of order.items)
      await this.typeRepo.query(
        `UPDATE event_ticket_types SET sold = GREATEST(sold - $2, 0), updated_at = now() WHERE id = $1`,
        [item.ticketTypeId, item.quantity],
      );
    // After a cancellation the buyer was promised word when their refund goes.
    if ((await this.event(eventId)).cancelledAt)
      await this.notices.refundSent(order.id);
    return { status: TicketOrderStatus.REFUNDED };
  }

  private row(o: TicketOrder) {
    const lines = (o.items ?? []).map((i) => ({
      name: i.ticketType?.name ?? 'Ticket',
      quantity: i.quantity,
      checkedIn: i.checkedIn,
    }));
    return {
      id: o.id,
      reference: o.reference,
      createdAt: o.createdAt,
      name: o.buyerName,
      email: o.email,
      phone: o.phone,
      lines,
      amountMinor: Number(o.amountMinor),
      feeMinor: o.feeMinor === null ? null : Number(o.feeMinor),
      currency: o.currency,
      paidVia: o.provider
        ? [o.provider, o.paymentChannel].filter(Boolean).join(' · ')
        : null,
      paymentAccount: o.paymentPurpose,
      status: o.status,
      checkedIn: lines.reduce((n, l) => n + l.checkedIn, 0),
      checkedInAt: o.checkedInAt,
      checkedInBy: o.checkedInBy,
      keepInTouch: o.keepInTouch && !o.promoOptOutAt,
      refundedAt: o.refundedAt,
      refundStartedAt: o.refundStartedAt,
      refundFailedAt: o.refundFailedAt,
      refundedMinor: o.refundedMinor === null ? null : Number(o.refundedMinor),
    };
  }

  private checkLow(lowAt: number | null, quantity: number) {
    if (lowAt !== null && lowAt >= quantity)
      throw new BadRequestException(
        'The running-low level must be below the number available.',
      );
  }

  private async emailReady(tenantId: string): Promise<Ready> {
    if (!(await this.emailConfig.resolveConfig())) return 'not_connected';
    return (await this.health.isUsable(ConnectionKind.EMAIL, { tenantId }))
      ? 'working'
      : 'not_working';
  }

  private defaultSettings(eventId: string) {
    return {
      eventId,
      selling: false,
      eventLimit: null,
      refundPolicy: null,
      selfCheckin: SelfCheckin.OFF,
      fundId: null,
      venueCode: null,
    };
  }

  private async event(eventId: string): Promise<Event> {
    const event = await this.eventRepo.findOne({
      where: { id: eventId },
      select: {
        id: true,
        name: true,
        startTime: true,
        showOnDiscover: true,
        cancelledAt: true,
        cancelReason: true,
      },
    });
    if (!event) throw new NotFoundException('Event not found.');
    return event;
  }

  private async type(eventId: string, typeId: string) {
    const type = await this.typeRepo.findOneBy({ id: typeId, eventId });
    if (!type) throw new NotFoundException('Ticket type not found.');
    return type;
  }

  private currency(): Promise<string> {
    return this.tenantCurrency.resolveCurrencyCode();
  }
}

// Buyer-typed text that starts like a formula is kept as text when the file opens in a spreadsheet.
const csvCell = (raw: string) => {
  const v = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return /[",\r\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v;
};
