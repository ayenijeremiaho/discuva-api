import { Injectable, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository, SelectQueryBuilder } from 'typeorm';
import { createHash } from 'crypto';
import { CacheService } from '../../utility/service/cache.service';
import { PlatformSettingsService } from '../../platform-admin/service/platform-settings.service';
import { PlatformSettingKey } from '../../platform-admin/enum/platform-setting-key.enum';
import {
  AccountMode,
  DiscuvaAccountService,
} from '../../discuva-account/service/discuva-account.service';
import { OrganisationTypeEnum } from '../../tenant/enum/organisation-type.enum';
import {
  DiscoverListing,
  MeetingTime,
} from '../entity/discover-listing.entity';
import { DiscoverEvent } from '../entity/discover-event.entity';
import { describeMeeting } from '../meeting-text';

export const DISCOVER_PAGE_SIZE = 20;
export const DISCOVER_MAP_PINS = 200;
// Near me: how far to look. Callers that don't say get the widest.
export const NEAR_KM_CHOICES = [5, 10, 25, 50, 100] as const;
const NEAR_KM = 100;
const CACHE_SECONDS = 300;
// Church and event pages change only when a rebuild or staff clear them, so crawlers are answered from Redis.
const PAGE_CACHE_SECONDS = 3600;
const KM_PER_DEG = 111.32;

export type DiscoverType = 'church' | 'group';

export interface DiscoverSearch {
  q?: string;
  type?: DiscoverType;
  lat?: number;
  lng?: number;
  km?: number;
  page?: number;
}

export interface DiscoverEventSearch {
  q?: string;
  lat?: number;
  lng?: number;
  km?: number;
  from?: Date;
  to?: Date;
  includeServices?: boolean;
  page?: number;
  // A church's address: only its events.
  church?: string;
}

const DAY_MS = 86_400_000;
const MAX_WINDOW_DAYS = 62;
const SERVICES_SHOWN = 10;

export interface DiscoverBox {
  south: number;
  west: number;
  north: number;
  east: number;
  type?: DiscoverType;
}

const CARD_COLUMNS = [
  'l.address',
  'l.name',
  'l.orgType',
  'l.logoUrl',
  'l.tagline',
  'l.town',
  'l.region',
  'l.latitude',
  'l.longitude',
  'l.approximate',
  'l.venueName',
  'l.meetingTimes',
];

type NetworkSibling = {
  tenantId: string;
  address: string;
  name: string;
  town: string | null;
};
type CachedListing =
  | (ReturnType<DiscoverPublicService['full']> & {
      timezone: string;
      network: NetworkSibling[];
      events: ListingEvent[];
      eventCount: number;
    })
  | { missing: true };

export interface ListingEvent {
  eventId: string;
  title: string;
  startsAt: Date;
  endsAt: Date;
  posterUrl: string | null;
  posterStyle: string | null;
  venueName: string | null;
  streetAddress: string | null;
  town: string | null;
  // The start of the description, for the wide card when a church has only one or two events.
  summary: string | null;
  tickets: boolean;
}

// The church page's poster row; a few spare so events ending within the cache hour don't empty it.
const LISTING_EVENTS = 8;
const LISTING_EVENTS_SPARE = 4;

export const listingCacheKey = (address: string) =>
  `discover:listing:${address}`;
export const eventPageCacheKey = (eventId: string) =>
  `discover:event-page:${eventId}`;

type EventPage = Awaited<ReturnType<DiscoverPublicService['loadEvent']>>;

// The public directory. Reads only the shared table, so no church's own schema is touched per request.
@Injectable()
export class DiscoverPublicService {
  constructor(
    @InjectRepository(DiscoverListing)
    private readonly listingRepo: Repository<DiscoverListing>,
    @InjectRepository(DiscoverEvent)
    private readonly eventRepo: Repository<DiscoverEvent>,
    private readonly cache: CacheService,
    private readonly settings: PlatformSettingsService,
    private readonly accounts: DiscuvaAccountService,
  ) {}

  // The website shows Discover in its menu only once it's open to everyone; testers go to /discover directly.
  async available(): Promise<{ on: boolean }> {
    return {
      on:
        (await this.settings.getNumber(PlatformSettingKey.DISCOVER_MODE)) ===
        AccountMode.ON,
    };
  }

  async search(s: DiscoverSearch) {
    const scope = await this.scope();
    const page = Math.max(1, Math.min(50, Math.floor(s.page ?? 1)));
    const near = s.lat !== undefined && s.lng !== undefined;
    const q = s.q?.trim().slice(0, 80) || '';
    return this.cached(
      'search',
      { ...s, q, page, scope: scope.key },
      async () => {
        const qb = this.base(scope.ids, s.type).select(CARD_COLUMNS);
        if (q) {
          qb.andWhere('(l.name ILIKE :p OR l.town ILIKE :p)', {
            p: `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
          });
        }
        if (near) {
          this.within(qb, s.lat!, s.lng!, s.km ?? NEAR_KM);
          qb.addSelect(this.distanceSql(), 'distance')
            .setParameters({
              lat: s.lat,
              lng: s.lng,
              cos: Math.cos((s.lat! * Math.PI) / 180),
            })
            .orderBy('distance', 'ASC');
        } else {
          qb.orderBy('l.name', 'ASC');
        }
        qb.addOrderBy('l.tenantId', 'ASC')
          .offset((page - 1) * DISCOVER_PAGE_SIZE)
          .limit(DISCOVER_PAGE_SIZE);
        const [{ entities, raw }, total] = await Promise.all([
          qb.getRawAndEntities(),
          this.countOf(qb),
        ]);
        return {
          data: entities.map((l, i) => ({
            ...this.card(l),
            distanceKm: near
              ? Math.round(Number(raw[i]?.distance) * 10) / 10
              : null,
          })),
          page,
          total,
          totalPages: Math.ceil(total / DISCOVER_PAGE_SIZE),
        };
      },
    );
  }

  // Events near me: public, upcoming events from listed churches, soonest first; regular services optional.
  async events(s: DiscoverEventSearch) {
    const scope = await this.scope();
    const page = Math.max(1, Math.min(50, Math.floor(s.page ?? 1)));
    const near = s.lat !== undefined && s.lng !== undefined;
    const q = s.q?.trim().slice(0, 80) || '';
    const now = new Date();
    const from = s.from && s.from > now ? s.from : now;
    const latest = new Date(from.getTime() + MAX_WINDOW_DAYS * DAY_MS);
    const to =
      s.to && s.to > from
        ? s.to < latest
          ? s.to
          : latest
        : new Date(from.getTime() + 30 * DAY_MS);
    const hour = (d: Date) => Math.floor(d.getTime() / 3_600_000);
    return this.cached(
      'events',
      {
        q,
        lat: s.lat,
        lng: s.lng,
        km: s.km ?? null,
        from: hour(from),
        to: hour(to),
        services: !!s.includeServices,
        page,
        church: s.church ?? null,
        scope: scope.key,
      },
      async () => {
        const qb = this.eventRepo
          .createQueryBuilder('e')
          .innerJoin(
            'discover_listings',
            'l',
            'l.tenant_id = e.tenant_id AND l.hidden_at IS NULL',
          )
          .innerJoin(
            'tenants',
            't',
            't.id = e.tenant_id AND t.is_active = true AND t.archived_at IS NULL AND t.closed_at IS NULL AND t.verified_at IS NOT NULL',
          )
          .select([
            'e.eventId',
            'e.title',
            'e.startsAt',
            'e.endsAt',
            'e.posterUrl',
            'e.posterStyle',
            'e.ministers',
            'e.latitude',
            'e.longitude',
            'e.approximate',
            'e.venueName',
            'e.town',
          ])
          .addSelect('l.address', 'churchAddress')
          .addSelect('l.name', 'churchName')
          .addSelect('t.timezone', 'timezone')
          .where('e.hidden_at IS NULL')
          .andWhere('e.cancelled_at IS NULL')
          .andWhere('e.starts_at < :to AND e.ends_at >= :from', { from, to });
        if (scope.ids)
          qb.andWhere('e.tenant_id IN (:...ids)', {
            ids: scope.ids.size
              ? [...scope.ids]
              : ['00000000-0000-0000-0000-000000000000'],
          });
        if (s.church) qb.andWhere('l.address = :church', { church: s.church });
        if (q)
          qb.andWhere('e.search_text ILIKE :p', {
            p: `%${q.toLowerCase().replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
          });
        if (near) {
          this.withinBox(qb, 'e', s.lat!, s.lng!, s.km ?? NEAR_KM);
          qb.addSelect(this.distanceSql('e'), 'distance').setParameters({
            lat: s.lat,
            lng: s.lng,
            cos: Math.cos((s.lat! * Math.PI) / 180),
          });
        }
        qb.orderBy('e.startsAt', 'ASC')
          .addOrderBy('e.eventId', 'ASC')
          .offset((page - 1) * DISCOVER_PAGE_SIZE)
          .limit(DISCOVER_PAGE_SIZE);
        const [{ entities, raw }, total] = await Promise.all([
          qb.getRawAndEntities(),
          this.countOf(qb),
        ]);
        const byId = new Map(raw.map((r) => [r.e_event_id, r]));
        return {
          data: entities.map((e) => {
            const r = byId.get(e.eventId) ?? {};
            return {
              eventId: e.eventId,
              title: e.title,
              startsAt: e.startsAt,
              endsAt: e.endsAt,
              posterUrl: e.posterUrl,
              posterStyle: e.posterStyle,
              ministers: (e.ministers ?? [])
                .slice(0, 3)
                .map((m) => ({ name: m.name, role: m.role })),
              latitude: e.latitude,
              longitude: e.longitude,
              approximate: e.approximate,
              venueName: e.venueName,
              town: e.town,
              church: { address: r.churchAddress, name: r.churchName },
              timezone: r.timezone || 'UTC',
              distanceKm:
                near && r.distance != null
                  ? Math.round(Number(r.distance) * 10) / 10
                  : null,
            };
          }),
          services:
            s.includeServices && page === 1
              ? await this.servicesIn(scope.ids, q, s, from, to)
              : [],
          page,
          total,
          totalPages: Math.ceil(total / DISCOVER_PAGE_SIZE),
        };
      },
    );
  }

  async event(eventId: string) {
    const scope = await this.scope();
    const key = eventPageCacheKey(eventId);
    let page = await this.cache.getGlobal<EventPage>(key);
    if (page === undefined) {
      page = await this.loadEvent(eventId);
      this.cache.setGlobal(
        key,
        page,
        page.missing ? CACHE_SECONDS : PAGE_CACHE_SECONDS,
      );
    }
    if (
      page.missing ||
      new Date(page.event.endsAt).getTime() < Date.now() ||
      (scope.ids && !scope.ids.has(page.tenantId))
    )
      throw new NotFoundException('This event is not on Discover.');
    return page.event;
  }

  private async loadEvent(eventId: string) {
    const row = await this.eventRepo
      .createQueryBuilder('e')
      .innerJoin(
        'discover_listings',
        'l',
        'l.tenant_id = e.tenant_id AND l.hidden_at IS NULL',
      )
      .innerJoin(
        'tenants',
        't',
        't.id = e.tenant_id AND t.is_active = true AND t.archived_at IS NULL AND t.closed_at IS NULL AND t.verified_at IS NOT NULL',
      )
      .addSelect('l.address', 'churchAddress')
      .addSelect('l.name', 'churchName')
      .addSelect('l.logo_url', 'churchLogo')
      .addSelect('l.org_type', 'orgType')
      .addSelect('t.timezone', 'timezone')
      .where('e.event_id = :eventId', { eventId })
      .andWhere('e.hidden_at IS NULL')
      .andWhere('e.ends_at >= now()')
      .getRawAndEntities();
    const e = row.entities[0];
    const r = row.raw[0];
    if (!e) return { missing: true as const };
    return {
      missing: false as const,
      tenantId: e.tenantId,
      event: {
        eventId: e.eventId,
        title: e.title,
        description: e.description,
        startsAt: e.startsAt,
        endsAt: e.endsAt,
        posterUrl: e.posterUrl,
        posterStyle: e.posterStyle,
        ministers: e.ministers ?? [],
        cancelledAt: e.cancelledAt,
        cancelReason: e.cancelReason,
        latitude: e.latitude,
        longitude: e.longitude,
        approximate: e.approximate,
        venueName: e.venueName,
        streetAddress: e.streetAddress,
        town: e.town,
        timezone: r.timezone || 'UTC',
        church: {
          address: r.churchAddress,
          name: r.churchName,
          logoUrl: r.churchLogo,
          orgType: r.orgType,
        },
        updatedAt: e.updatedAt,
      },
    };
  }

  // "Include regular services": each nearby church's next service inside the window, from its listing's dates.
  private async servicesIn(
    ids: Set<string> | null,
    q: string,
    s: DiscoverEventSearch,
    from: Date,
    to: Date,
  ) {
    const qb = this.base(ids, 'church').select([
      'l.address',
      'l.name',
      'l.town',
      'l.latitude',
      'l.longitude',
      'l.approximate',
      'l.meetingTimes',
      'l.tenantId',
    ]);
    if (q)
      qb.andWhere('(l.name ILIKE :p OR l.town ILIKE :p)', {
        p: `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`,
      });
    const near = s.lat !== undefined && s.lng !== undefined;
    if (near) {
      this.within(qb, s.lat!, s.lng!, s.km ?? NEAR_KM);
      qb.addSelect(this.distanceSql(), 'distance')
        .setParameters({
          lat: s.lat,
          lng: s.lng,
          cos: Math.cos((s.lat! * Math.PI) / 180),
        })
        .orderBy('distance', 'ASC');
    } else {
      qb.orderBy('l.name', 'ASC');
    }
    const { entities, raw } = await qb
      .limit(SERVICES_SHOWN * 3)
      .getRawAndEntities();
    const fromYmd = from.toISOString().slice(0, 10);
    const toYmd = to.toISOString().slice(0, 10);
    const out: {
      address: string;
      name: string;
      town: string | null;
      date: string;
      when: string;
      distanceKm: number | null;
      latitude: number | null;
      longitude: number | null;
      approximate: boolean;
    }[] = [];
    entities.forEach((l, i) => {
      const next = (l.meetingTimes ?? [])
        .map((m: MeetingTime) => ({
          m,
          date: m.dates.find((d) => d >= fromYmd && d <= toYmd),
        }))
        .filter((x) => x.date)
        .sort((a, b) => a.date!.localeCompare(b.date!))[0];
      if (!next || out.length >= SERVICES_SHOWN) return;
      out.push({
        address: l.address,
        name: l.name,
        town: l.town,
        date: next.date!,
        when: describeMeeting(next.m),
        latitude: l.latitude ?? null,
        longitude: l.longitude ?? null,
        approximate: !!l.approximate,
        distanceKm:
          near && raw[i]?.distance != null
            ? Math.round(Number(raw[i].distance) * 10) / 10
            : null,
      });
    });
    return out;
  }

  async map(box: DiscoverBox) {
    const scope = await this.scope();
    const r = (n: number) => Math.round(n * 100) / 100;
    const key = {
      s: r(box.south),
      w: r(box.west),
      n: r(box.north),
      e: r(box.east),
      t: box.type,
      scope: scope.key,
    };
    return this.cached('map', key, async () => {
      const rows = await this.base(scope.ids, box.type)
        .select([
          'l.address',
          'l.name',
          'l.orgType',
          'l.latitude',
          'l.longitude',
          'l.approximate',
        ])
        .andWhere('l.latitude BETWEEN :south AND :north', box)
        .andWhere('l.longitude BETWEEN :west AND :east', box)
        .orderBy('l.name', 'ASC')
        .limit(DISCOVER_MAP_PINS)
        .getMany();
      return rows.map((l) => ({
        address: l.address,
        name: l.name,
        orgType: l.orgType,
        latitude: l.latitude,
        longitude: l.longitude,
        approximate: l.approximate,
      }));
    });
  }

  async listing(address: string) {
    const scope = await this.scope();
    const key = listingCacheKey(address.toLowerCase());
    const cached = await this.cache.getGlobal<CachedListing>(key);
    let found: CachedListing | undefined = cached;
    if (!found) {
      const row = await this.base(null)
        .addSelect('t.network_root_id', 'networkRootId')
        .addSelect('t.timezone', 'timezone')
        .addSelect('t.schema_name', 'schemaName')
        .andWhere('l.address = :address', { address: address.toLowerCase() })
        .getRawAndEntities();
      const listing = row.entities[0];
      found = listing
        ? {
            ...this.full(listing),
            timezone: (row.raw[0]?.timezone as string | undefined) || 'UTC',
            network: await this.networkOf(
              listing.tenantId,
              row.raw[0]?.networkRootId ?? null,
            ),
            ...(await this.listingEvents(
              listing.tenantId,
              row.raw[0]?.schemaName ?? null,
            )),
          }
        : { missing: true };
      this.cache.setGlobal(key, found, PAGE_CACHE_SECONDS);
    }
    if ('missing' in found || (scope.ids && !scope.ids.has(found.tenantId))) {
      throw new NotFoundException('This listing is not on Discover.');
    }
    const { tenantId: _t, ...listing } = found;
    const now = Date.now();
    const live = (listing.events ?? []).filter(
      (e) => new Date(e.endsAt).getTime() >= now,
    );
    return {
      ...listing,
      events: live.slice(0, LISTING_EVENTS),
      eventCount: Math.max(
        live.length,
        (listing.eventCount ?? 0) -
          ((listing.events?.length ?? 0) - live.length),
      ),
      network: this.publicNetwork(listing.network, scope.ids),
    };
  }

  // The church's events that haven't ended, soonest first, with whether tickets are on sale.
  private async listingEvents(
    tenantId: string,
    schemaName: string | null,
  ): Promise<{ events: ListingEvent[]; eventCount: number }> {
    const qb = this.eventRepo
      .createQueryBuilder('e')
      .where('e.tenant_id = :tenantId', { tenantId })
      .andWhere('e.hidden_at IS NULL')
      .andWhere('e.cancelled_at IS NULL')
      .andWhere('e.ends_at >= now()');
    const [rows, eventCount] = await Promise.all([
      qb
        .clone()
        .select([
          'e.eventId',
          'e.title',
          'e.startsAt',
          'e.endsAt',
          'e.posterUrl',
          'e.posterStyle',
          'e.venueName',
          'e.streetAddress',
          'e.town',
          'e.description',
        ])
        .orderBy('e.startsAt', 'ASC')
        .limit(LISTING_EVENTS + LISTING_EVENTS_SPARE)
        .getMany(),
      qb.getCount(),
    ]);
    const selling = new Set<string>();
    if (rows.length && schemaName && /^[a-z0-9_]+$/.test(schemaName)) {
      const sold = (await this.eventRepo.query(
        `SELECT event_id FROM "${schemaName}".event_ticket_settings WHERE selling AND event_id = ANY($1::uuid[])`,
        [rows.map((r) => r.eventId)],
      )) as { event_id: string }[];
      sold.forEach((r) => selling.add(r.event_id));
    }
    return {
      events: rows.map((r) => ({
        eventId: r.eventId,
        title: r.title,
        startsAt: r.startsAt,
        endsAt: r.endsAt,
        posterUrl: r.posterUrl,
        posterStyle: r.posterStyle,
        venueName: r.venueName,
        streetAddress: r.streetAddress,
        town: r.town,
        summary: r.description ? r.description.slice(0, 240) : null,
        tickets: selling.has(r.eventId),
      })),
      eventCount,
    };
  }

  // Other listed churches in the same network, for "Part of a network".
  private async networkOf(tenantId: string, rootId: string | null) {
    if (!rootId) return [];
    const rows = await this.base(null)
      .select(['l.tenantId', 'l.address', 'l.name', 'l.town'])
      .andWhere('t.network_root_id = :rootId', { rootId })
      .andWhere('l.tenant_id != :tenantId', { tenantId })
      .orderBy('l.name', 'ASC')
      .limit(12)
      .getMany();
    return rows.map((r) => ({
      tenantId: r.tenantId,
      address: r.address,
      name: r.name,
      town: r.town,
    }));
  }

  private publicNetwork(
    rows: {
      tenantId: string;
      address: string;
      name: string;
      town: string | null;
    }[],
    ids: Set<string> | null,
  ) {
    return rows
      .filter((r) => !ids || ids.has(r.tenantId))
      .map(({ tenantId: _t, ...r }) => r);
  }

  // Every listed address and upcoming public event with its last change, for the website's sitemap.
  async sitemap() {
    const scope = await this.scope();
    return this.cached('sitemap', { scope: scope.key }, async () => {
      const [rows, events] = await Promise.all([
        this.base(scope.ids)
          .select(['l.address', 'l.updatedAt'])
          .orderBy('l.address', 'ASC')
          .limit(50_000)
          .getMany(),
        this.eventRepo
          .createQueryBuilder('e')
          .innerJoin(
            'discover_listings',
            'l',
            'l.tenant_id = e.tenant_id AND l.hidden_at IS NULL',
          )
          .select(['e.eventId', 'e.updatedAt', 'e.tenantId'])
          .where('e.hidden_at IS NULL')
          .andWhere('e.cancelled_at IS NULL')
          .andWhere('e.ends_at >= now()')
          .orderBy('e.startsAt', 'ASC')
          .limit(10_000)
          .getMany(),
      ]);
      return {
        listings: rows.map((l) => ({
          address: l.address,
          updatedAt: l.updatedAt,
        })),
        events: events
          .filter((e) => !scope.ids || scope.ids.has(e.tenantId))
          .map((e) => ({ eventId: e.eventId, updatedAt: e.updatedAt })),
      };
    });
  }

  // Every join here is one-to-one on a primary key, so a plain count is exact and skips TypeORM's DISTINCT.
  private async countOf(qb: SelectQueryBuilder<any>): Promise<number> {
    const row = await qb
      .clone()
      .select('COUNT(*)', 'n')
      .orderBy()
      .offset(undefined)
      .limit(undefined)
      .getRawOne<{ n: string }>();
    return Number(row?.n ?? 0);
  }

  // Whose listings, events and adverts the public sees: everyone (null), the test churches, or nobody when Discover is off.
  async shownTenants(): Promise<Set<string> | null> {
    const mode = await this.settings.getNumber(
      PlatformSettingKey.DISCOVER_MODE,
    );
    if (mode === AccountMode.OFF) return new Set();
    if (mode === AccountMode.ON) return null;
    return this.accounts.testTenantIds();
  }

  // Listings stay in the table at Off; this decides who is shown.
  private async scope(): Promise<{ ids: Set<string> | null; key: string }> {
    const mode = await this.settings.getNumber(
      PlatformSettingKey.DISCOVER_MODE,
    );
    if (mode === AccountMode.OFF)
      throw new NotFoundException('Discover is not available.');
    if (mode === AccountMode.ON) return { ids: null, key: 'all' };
    const ids = await this.accounts.testTenantIds();
    return { ids, key: `test:${[...ids].sort().join(',')}` };
  }

  // Hidden listings never show, and a church that stopped being eligible since its last rebuild drops out at once.
  private base(
    ids: Set<string> | null,
    type?: DiscoverType,
  ): SelectQueryBuilder<DiscoverListing> {
    const qb = this.listingRepo
      .createQueryBuilder('l')
      .innerJoin(
        'tenants',
        't',
        't.id = l.tenant_id AND t.is_active = true AND t.archived_at IS NULL AND t.closed_at IS NULL AND t.verified_at IS NOT NULL',
      )
      .where('l.hidden_at IS NULL');
    if (ids)
      qb.andWhere('l.tenant_id IN (:...ids)', {
        ids: ids.size ? [...ids] : ['00000000-0000-0000-0000-000000000000'],
      });
    if (type)
      qb.andWhere('l.org_type = :type', {
        type:
          type === 'group'
            ? OrganisationTypeEnum.GROUP
            : OrganisationTypeEnum.CHURCH,
      });
    return qb;
  }

  // A box first, so the (latitude, longitude) index narrows the rows before distances are worked out.
  private within(
    qb: SelectQueryBuilder<DiscoverListing>,
    lat: number,
    lng: number,
    km: number,
  ) {
    this.withinBox(qb, 'l', lat, lng, km);
  }

  private withinBox(
    qb: SelectQueryBuilder<any>,
    alias: string,
    lat: number,
    lng: number,
    km: number,
  ) {
    const dLat = km / KM_PER_DEG;
    const dLng =
      km / (KM_PER_DEG * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
    qb.andWhere(`${alias}.latitude BETWEEN :minLat AND :maxLat`, {
      minLat: lat - dLat,
      maxLat: lat + dLat,
    }).andWhere(`${alias}.longitude BETWEEN :minLng AND :maxLng`, {
      minLng: lng - dLng,
      maxLng: lng + dLng,
    });
    // The box's corners reach past the circle shown on the map; keep only what's inside it.
    qb.andWhere(`${this.distanceSql(alias)} <= :nearKm`, {
      nearKm: km,
      lat,
      lng,
      cos: Math.cos((lat * Math.PI) / 180),
    });
  }

  // Equirectangular distance in km: accurate enough within the 100 km search circle.
  private distanceSql(alias = 'l'): string {
    return `${KM_PER_DEG} * sqrt(power(${alias}.latitude - :lat, 2) + power((${alias}.longitude - :lng) * :cos, 2))`;
  }

  private card(l: DiscoverListing) {
    return {
      address: l.address,
      name: l.name,
      orgType: l.orgType,
      logoUrl: l.logoUrl,
      tagline: l.tagline,
      town: l.town,
      region: l.region,
      latitude: l.latitude,
      longitude: l.longitude,
      approximate: l.approximate,
      venueName: l.venueName,
      meetingTimes: (l.meetingTimes ?? []).slice(0, 2),
    };
  }

  private full(l: DiscoverListing) {
    return {
      tenantId: l.tenantId,
      address: l.address,
      name: l.name,
      orgType: l.orgType,
      logoUrl: l.logoUrl,
      tagline: l.tagline,
      streetAddress: l.streetAddress,
      town: l.town,
      region: l.region,
      countryCode: l.countryCode,
      latitude: l.latitude,
      longitude: l.longitude,
      approximate: l.approximate,
      venueName: l.venueName,
      meetingTimes: l.meetingTimes ?? [],
      supportEmail: l.supportEmail,
      pageSlug: l.pageSlug,
      updatedAt: l.updatedAt,
    };
  }

  private async cached<T>(
    kind: string,
    params: object,
    load: () => Promise<T>,
  ): Promise<T> {
    const hash = createHash('sha1')
      .update(JSON.stringify(params))
      .digest('hex')
      .slice(0, 20);
    const key = `discover:${kind}:${hash}`;
    const hit = await this.cache.getGlobal<T>(key);
    if (hit !== undefined) return hit;
    const value = await load();
    this.cache.setGlobal(key, value, CACHE_SECONDS);
    return value;
  }
}
