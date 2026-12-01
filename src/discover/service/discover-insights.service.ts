import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { InjectQueue } from '@nestjs/bull';
import { Queue } from 'bull';
import { DataSource, Repository } from 'typeorm';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { CacheService } from '../../utility/service/cache.service';
import { PlanFeatureResolverService } from '../../billing/service/plan-feature-resolver.service';
import { PlanFeature } from '../../billing/enum/plan-feature.enum';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { DiscoverListing } from '../entity/discover-listing.entity';
import { DiscoverEvent } from '../entity/discover-event.entity';
import { DiscoverInsightsMonth } from '../entity/discover-insights-month.entity';
import { PlannedVisit } from '../entity/planned-visit.entity';
import { DISCOVER_QUEUE, DiscoverJob } from '../discover.constants';
import { AdvertPublicService } from '../../adverts/service/advert-public.service';
import { advertCountKey } from '../../adverts/adverts.constants';

const MONTH_TTL_SECONDS = 75 * 86_400;
const OWNER_TTL_SECONDS = 86_400;
const MONTHS_SHOWN = 12;
const ADVERTS_SHOWN = 20;
const WEEKS = 5;

type Owner = { id: string; tz: string } | null;
type Totals = {
  views: number;
  listingViews: number;
  eventViews: number;
  weeks: number[];
};

const monthKey = (month: string, tenantId: string) =>
  `discover:insights:${month}:${tenantId}`;
const monthIndex = (month: string) => `discover:insights:${month}:churches`;
const nextMonth = (month: string) => {
  const [y, m] = month.split('-').map(Number);
  return m === 12 ? `${y + 1}-01` : `${y}-${String(m + 1).padStart(2, '0')}`;
};
// Days 1–7, 8–14, 15–21, 22–28, then the rest.
const weekOf = (day: number) => Math.min(WEEKS - 1, Math.floor((day - 1) / 7));

// Discover views counted in Redis per church and month (no database write per view); a delayed job writes one
// row per church when the month closes. The insights page adds visits, tickets and advert results from the database.
@Injectable()
export class DiscoverInsightsService {
  private readonly logger = new Logger(DiscoverInsightsService.name);

  constructor(
    @InjectRepository(DiscoverListing)
    private readonly listingRepo: Repository<DiscoverListing>,
    @InjectRepository(DiscoverEvent)
    private readonly eventRepo: Repository<DiscoverEvent>,
    @InjectRepository(DiscoverInsightsMonth)
    private readonly monthRepo: Repository<DiscoverInsightsMonth>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(PlannedVisit)
    private readonly visitRepo: Repository<PlannedVisit>,
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectQueue(DISCOVER_QUEUE) private readonly queue: Queue<DiscoverJob>,
    private readonly cache: CacheService,
    private readonly plans: PlanFeatureResolverService,
    private readonly adverts: AdvertPublicService,
  ) {}

  // One page view from the web: a listing or an event, plus any adverts shown and the one tapped.
  async seen(input: {
    listing?: string;
    event?: string;
    shown?: string[];
    tapped?: string;
  }) {
    const owner = input.listing
      ? await this.listingOwner(input.listing)
      : input.event
        ? await this.eventOwner(input.event)
        : null;
    await Promise.all([
      owner
        ? this.countView(owner, input.listing ? 'listing' : 'event')
        : undefined,
      this.adverts.count(input.shown ?? [], input.tapped),
    ]);
  }

  private async countView(
    owner: NonNullable<Owner>,
    kind: 'listing' | 'event',
  ) {
    const now = new Date();
    const month = formatInTimeZone(now, owner.tz, 'yyyy-MM');
    const day = Number(formatInTimeZone(now, owner.tz, 'd'));
    await this.cache.countGlobal(
      monthKey(month, owner.id),
      { [kind]: 1, [`w${weekOf(day)}`]: 1 },
      MONTH_TTL_SECONDS,
      { key: monthIndex(month), member: owner.id },
    );
    if (
      await this.cache.setGlobalIfAbsent(
        `discover:insights:close:${month}`,
        MONTH_TTL_SECONDS,
      )
    ) {
      // A day after the month ends in UTC, so every time zone has finished it.
      const closeAt = new Date(`${nextMonth(month)}-02T00:00:00Z`).getTime();
      await this.queue.add(
        { kind: 'insights-close', tenantId: '', month },
        {
          delay: Math.max(0, closeAt - Date.now()),
          jobId: `insights-close:${month}`,
          attempts: 6,
          backoff: { type: 'exponential', delay: 60_000 },
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    }
  }

  // Delayed job: every church counted this month gets its row. Each church's counts move to a holding key first,
  // so late views aren't lost; one church failing doesn't stop the rest, and the job retries what's left.
  async closeMonth(month: string): Promise<void> {
    const churches = await this.cache.membersGlobal(monthIndex(month));
    let failed = 0;
    for (const tenantId of churches) {
      const held = `${monthKey(month, tenantId)}:closing`;
      try {
        await this.closeChurch(month, tenantId, held);
      } catch (err) {
        failed++;
        this.logger.error(
          `Discover insights for ${tenantId} (${month}) not saved yet: ${(err as Error).message}`,
        );
      }
    }
    if (failed)
      throw new Error(`${failed} church(es) not saved for ${month}; retrying.`);
    await this.cache.delGlobal(monthIndex(month));
  }

  private async closeChurch(month: string, tenantId: string, held: string) {
    const t = this.fromHash(
      await this.cache.hashTakeGlobal(
        monthKey(month, tenantId),
        held,
        MONTH_TTL_SECONDS,
      ),
    );
    await this.dataSource.query(
      `INSERT INTO discover_insights_monthly (tenant_id, month, listing_views, event_views, weeks)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (tenant_id, month) DO UPDATE SET
         listing_views = discover_insights_monthly.listing_views + EXCLUDED.listing_views,
         event_views = discover_insights_monthly.event_views + EXCLUDED.event_views,
         weeks = ARRAY(SELECT a + b FROM unnest(discover_insights_monthly.weeks, EXCLUDED.weeks) AS x(a, b)),
         updated_at = now()`,
      [tenantId, `${month}-01`, t.listingViews, t.eventViews, t.weeks],
    );
    await this.cache.delGlobal(held);
  }

  // The admin page. Free plans get this month's totals only; paid plans pick a month and see weeks and adverts.
  async insights(tenantId: string, month?: string) {
    const church = await this.tenantRepo.findOne({
      where: { id: tenantId },
      select: { id: true, timezone: true },
    });
    const tz = church?.timezone || 'UTC';
    const current = formatInTimeZone(new Date(), tz, 'yyyy-MM');
    const full = !(await this.plans.gateReason(
      tenantId,
      PlanFeature.DISCOVER_INSIGHTS,
    ));
    if (month && !/^\d{4}-(0[1-9]|1[0-2])$/.test(month))
      throw new BadRequestException('Pick a month.');
    const chosen = full && month && month <= current ? month : current;
    const from = fromZonedTime(`${chosen}-01T00:00:00`, tz);
    const to = fromZonedTime(`${nextMonth(chosen)}-01T00:00:00`, tz);

    const [views, people, tickets, months] = await Promise.all([
      this.views(tenantId, chosen),
      this.visitRepo.query(
        `SELECT count(*)::int AS planned, count(*) FILTER (WHERE status = 'CAME')::int AS came
           FROM planned_visits WHERE created_at >= $1 AND created_at < $2`,
        [from, to],
      ) as Promise<{ planned: number; came: number }[]>,
      this.ticketsTaken(from, to),
      full
        ? this.monthsWithData(tenantId, current)
        : Promise.resolve([current]),
    ]);
    return {
      month: chosen,
      full,
      months,
      totals: {
        views: views.views,
        planned: people[0]?.planned ?? 0,
        came: people[0]?.came ?? 0,
        tickets,
      },
      weeks: full ? this.weekRows(chosen, views.weeks) : [],
      adverts: full ? await this.advertResults(tenantId, chosen) : [],
    };
  }

  private async views(tenantId: string, month: string): Promise<Totals> {
    const [row, live, closing] = await Promise.all([
      this.monthRepo.findOne({ where: { tenantId, month: `${month}-01` } }),
      this.cache.hashGetAllGlobal(monthKey(month, tenantId)),
      this.cache.hashGetAllGlobal(`${monthKey(month, tenantId)}:closing`),
    ]);
    // Counts mid-close (moved to the holding key, not yet written) still show.
    const t = this.fromHash(live);
    const held = this.fromHash(closing);
    t.listingViews += held.listingViews;
    t.eventViews += held.eventViews;
    t.weeks = t.weeks.map((n, i) => n + held.weeks[i]);
    t.views = t.listingViews + t.eventViews;
    if (row) {
      t.listingViews += row.listingViews;
      t.eventViews += row.eventViews;
      t.weeks = t.weeks.map((n, i) => n + (row.weeks[i] ?? 0));
      t.views = t.listingViews + t.eventViews;
    }
    return t;
  }

  private fromHash(h: Record<string, string>): Totals {
    const listingViews = Number(h.listing ?? 0);
    const eventViews = Number(h.event ?? 0);
    return {
      listingViews,
      eventViews,
      views: listingViews + eventViews,
      weeks: Array.from({ length: WEEKS }, (_, i) => Number(h[`w${i}`] ?? 0)),
    };
  }

  private weekRows(month: string, weeks: number[]) {
    const [y, m] = month.split('-').map(Number);
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    return weeks.map((views, i) => ({
      from: i * 7 + 1,
      to: i === WEEKS - 1 ? last : i * 7 + 7,
      views,
    }));
  }

  private async monthsWithData(
    tenantId: string,
    current: string,
  ): Promise<string[]> {
    const rows = await this.monthRepo.find({
      where: { tenantId },
      select: { month: true },
      order: { month: 'DESC' },
      take: MONTHS_SHOWN - 1,
    });
    return [
      current,
      ...rows
        .map((r) => String(r.month).slice(0, 7))
        .filter((m) => m !== current),
    ];
  }

  // Paid tickets by when they were paid, free registrations by when they were made.
  private async ticketsTaken(from: Date, to: Date): Promise<number> {
    const [row]: { n: number }[] = await this.visitRepo.query(
      `SELECT COALESCE(sum(i.quantity), 0)::int AS n FROM ticket_orders o
         JOIN ticket_order_items i ON i.order_id = o.id
        WHERE (o.paid_at >= $1 AND o.paid_at < $2 AND o.status = 'paid')
           OR (o.status = 'free' AND o.created_at >= $1 AND o.created_at < $2)`,
      [from, to],
    );
    return row?.n ?? 0;
  }

  // Each advert running in the month, with what it led to. "Came" counts visitors who came and ticket holders checked in.
  private async advertResults(tenantId: string, month: string) {
    const ads: {
      id: string;
      reference: string;
      headline: string;
      area: string;
      credits: number;
      firstDay: string;
      lastDay: string;
      status: string;
      views: number;
      taps: number;
      places: string[];
    }[] = await this.dataSource.query(
      `SELECT a.id, a.reference, a.headline, a.area, a.credits, a.first_day::text AS "firstDay", a.last_day::text AS "lastDay",
              a.status, a.views, a.taps,
              ARRAY(SELECT DISTINCT d.place_code FROM advert_days d WHERE d.advert_id = a.id ORDER BY 1) AS places
         FROM adverts a
        WHERE a.tenant_id = $1 AND a.status IN ('approved', 'stopped')
          AND a.first_day < $3::date AND a.last_day >= $2::date
        ORDER BY a.first_day DESC
        LIMIT ${ADVERTS_SHOWN}`,
      [tenantId, `${month}-01`, `${nextMonth(month)}-01`],
    );
    if (!ads.length) return [];
    const ids = ads.map((a) => a.id);
    const [visits, orders, live] = await Promise.all([
      this.visitRepo.query(
        `SELECT advert_id AS id, count(*)::int AS planned, count(*) FILTER (WHERE status = 'CAME')::int AS came
           FROM planned_visits WHERE advert_id = ANY($1) GROUP BY advert_id`,
        [ids],
      ) as Promise<{ id: string; planned: number; came: number }[]>,
      this.visitRepo.query(
        `SELECT o.advert_id AS id, COALESCE(sum(i.quantity), 0)::int AS tickets, COALESCE(sum(i.checked_in), 0)::int AS came
           FROM ticket_orders o JOIN ticket_order_items i ON i.order_id = o.id
          WHERE o.advert_id = ANY($1) AND o.status IN ('paid', 'free') GROUP BY o.advert_id`,
        [ids],
      ) as Promise<{ id: string; tickets: number; came: number }[]>,
      Promise.all(
        ids.map((id) => this.cache.hashGetAllGlobal(advertCountKey(id))),
      ),
    ]);
    return ads.map((a, i) => {
      const v = visits.find((x) => x.id === a.id);
      const o = orders.find((x) => x.id === a.id);
      const came = (v?.came ?? 0) + (o?.came ?? 0);
      return {
        id: a.id,
        reference: a.reference,
        headline: a.headline,
        area: a.area,
        places: a.places,
        firstDay: a.firstDay,
        lastDay: a.lastDay,
        status: a.status,
        credits: a.credits,
        views: a.views + Number(live[i].views ?? 0),
        taps: a.taps + Number(live[i].taps ?? 0),
        planned: v?.planned ?? 0,
        came,
        tickets: o?.tickets ?? 0,
        creditsPerPerson: came ? Math.round(a.credits / came) : null,
      };
    });
  }

  // Who owns a listing or event, cached a day so a view costs one Redis call.
  private async listingOwner(address: string): Promise<Owner> {
    return this.owner(`l:${address}`, async () => {
      const row = await this.listingRepo.findOne({
        where: { address },
        select: { tenantId: true, hiddenAt: true },
      });
      return row && !row.hiddenAt ? row.tenantId : null;
    });
  }

  private async eventOwner(eventId: string): Promise<Owner> {
    return this.owner(`e:${eventId}`, async () => {
      const row = await this.eventRepo.findOne({
        where: { eventId },
        select: { tenantId: true, eventId: true },
      });
      return row?.tenantId ?? null;
    });
  }

  private async owner(
    key: string,
    find: () => Promise<string | null>,
  ): Promise<Owner> {
    const cacheKey = `discover:owner:${key}`;
    const hit = await this.cache.getGlobal<Owner | 0>(cacheKey);
    if (hit !== undefined) return hit || null;
    const tenantId = await find();
    const tenant = tenantId
      ? await this.tenantRepo.findOne({
          where: { id: tenantId },
          select: { id: true, timezone: true },
        })
      : null;
    const owner: Owner = tenant
      ? { id: tenant.id, tz: tenant.timezone || 'UTC' }
      : null;
    // Unknown addresses expire sooner, so made-up ones can't pile up in Redis.
    this.cache.setGlobal(cacheKey, owner ?? 0, owner ? OWNER_TTL_SECONDS : 600);
    return owner;
  }
}
