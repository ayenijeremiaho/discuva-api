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
import { DiscoverListing } from '../entity/discover-listing.entity';

export const DISCOVER_PAGE_SIZE = 20;
export const DISCOVER_MAP_PINS = 200;
const NEAR_KM = 100;
const CACHE_SECONDS = 300;
const KM_PER_DEG = 111.32;

export type DiscoverType = 'church' | 'group';

export interface DiscoverSearch {
  q?: string;
  type?: DiscoverType;
  lat?: number;
  lng?: number;
  page?: number;
}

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
    })
  | { missing: true };

export const listingCacheKey = (address: string) =>
  `discover:listing:${address}`;

// The public directory. Reads only the shared table, so no church's own schema is touched per request.
@Injectable()
export class DiscoverPublicService {
  constructor(
    @InjectRepository(DiscoverListing)
    private readonly listingRepo: Repository<DiscoverListing>,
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
          this.within(qb, s.lat!, s.lng!, NEAR_KM);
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
          qb.clone().offset(undefined).limit(undefined).orderBy().getCount(),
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
          }
        : { missing: true };
      this.cache.setGlobal(key, found, CACHE_SECONDS);
    }
    if ('missing' in found || (scope.ids && !scope.ids.has(found.tenantId))) {
      throw new NotFoundException('This listing is not on Discover.');
    }
    const { tenantId: _t, ...listing } = found;
    return {
      ...listing,
      network: this.publicNetwork(listing.network, scope.ids),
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

  // Every listed address with its last change, for the website's sitemap.
  async sitemap() {
    const scope = await this.scope();
    return this.cached('sitemap', { scope: scope.key }, async () => {
      const rows = await this.base(scope.ids)
        .select(['l.address', 'l.updatedAt'])
        .orderBy('l.address', 'ASC')
        .limit(50_000)
        .getMany();
      return rows.map((l) => ({ address: l.address, updatedAt: l.updatedAt }));
    });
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
    const dLat = km / KM_PER_DEG;
    const dLng =
      km / (KM_PER_DEG * Math.max(0.01, Math.cos((lat * Math.PI) / 180)));
    qb.andWhere('l.latitude BETWEEN :minLat AND :maxLat', {
      minLat: lat - dLat,
      maxLat: lat + dLat,
    }).andWhere('l.longitude BETWEEN :minLng AND :maxLng', {
      minLng: lng - dLng,
      maxLng: lng + dLng,
    });
  }

  // Equirectangular distance in km: accurate enough within the 100 km search circle.
  private distanceSql(): string {
    return `${KM_PER_DEG} * sqrt(power(l.latitude - :lat, 2) + power((l.longitude - :lng) * :cos, 2))`;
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
