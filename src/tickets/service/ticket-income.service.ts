import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ClsService } from 'nestjs-cls';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { TicketOrder } from '../entity/ticket-order.entity';

interface Row {
  eventId: string;
  event: string;
  fund: string | null;
  orders: number;
  paid: string;
  fees: string;
  refunded: string;
}

const major = (minor: string | number) => Number(minor) / 100;

// Ticket money by event and by the fund each event reports under. Like online gifts, nothing is posted to the
// journal: the treasurer brings payouts into the books through the bank import, matched by TKT- references.
@Injectable()
export class TicketIncomeService {
  constructor(
    @InjectRepository(TicketOrder)
    private readonly orderRepo: Repository<TicketOrder>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    private readonly cls: ClsService<AppClsStore>,
  ) {}

  async report(fromDate?: string, toDate?: string) {
    // Days are the church's own days, not UTC.
    const church = await this.tenantRepo.findOne({
      where: { id: this.cls.get('tenantId') },
      select: { id: true, timezone: true },
    });
    const tz = church?.timezone || 'UTC';
    const today = formatInTimeZone(new Date(), tz, 'yyyy-MM-dd');
    const startDay = fromDate ?? `${today.slice(0, 8)}01`;
    const endDay = toDate ?? today;
    const from = fromZonedTime(`${startDay}T00:00:00`, tz);
    const to = new Date(
      fromZonedTime(`${endDay}T00:00:00`, tz).getTime() + 86_400_000,
    );
    if (to <= from)
      throw new BadRequestException(
        'The end date must be after the start date.',
      );

    // Refunded orders were paid first, so they count in paid and again under refunded; gateways keep their fee.
    const rows: Row[] = await this.orderRepo.query(
      `SELECT o.event_id AS "eventId", e.name AS event, f.name AS fund,
              count(*)::int AS orders,
              COALESCE(sum(o.amount_minor), 0)::bigint AS paid,
              COALESCE(sum(o.fee_minor), 0)::bigint AS fees,
              COALESCE(sum(o.amount_minor) FILTER (WHERE o.status = 'refunded'), 0)::bigint AS refunded
       FROM ticket_orders o
       JOIN events e ON e.id = o.event_id
       LEFT JOIN event_ticket_settings s ON s.event_id = o.event_id
       LEFT JOIN finance_funds f ON f.id = s.fund_id
       WHERE o.paid_at IS NOT NULL AND o.paid_at >= $1 AND o.paid_at < $2
         AND o.status IN ('paid', 'refunded')
       GROUP BY o.event_id, e.name, f.name
       ORDER BY paid DESC`,
      [from, to],
    );

    const byEvent = rows.map((r) => ({
      id: r.eventId,
      event: r.event,
      reportedUnder: r.fund ?? 'No fund chosen',
      // Text, so the report table shows a count rather than money.
      orders: String(r.orders),
      paid: major(r.paid),
      fees: major(r.fees),
      refunded: major(r.refunded),
      net: major(Number(r.paid) - Number(r.fees) - Number(r.refunded)),
    }));
    const funds = new Map<
      string,
      { paid: number; fees: number; refunded: number }
    >();
    for (const r of byEvent) {
      const f = funds.get(r.reportedUnder) ?? { paid: 0, fees: 0, refunded: 0 };
      f.paid += r.paid;
      f.fees += r.fees;
      f.refunded += r.refunded;
      funds.set(r.reportedUnder, f);
    }
    const sum = (k: 'paid' | 'fees' | 'refunded') =>
      byEvent.reduce((n, r) => n + r[k], 0);
    const round = (n: number) => Math.round(n * 100) / 100;
    return {
      from: startDay,
      to: endDay,
      paid: round(sum('paid')),
      fees: round(sum('fees')),
      refunded: round(sum('refunded')),
      net: round(sum('paid') - sum('fees') - sum('refunded')),
      byFund: [...funds].map(([fund, f]) => ({
        id: fund,
        fund,
        paid: round(f.paid),
        fees: round(f.fees),
        refunded: round(f.refunded),
        net: round(f.paid - f.fees - f.refunded),
      })),
      byEvent,
      generatedAt: new Date(),
    };
  }
}
