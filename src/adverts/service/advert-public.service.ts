import { Injectable } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { CacheService } from '../../utility/service/cache.service';
import {
  ADVERT_COUNT_TTL_SECONDS,
  FEATURED_LIVE_KEY,
  AdvertStatus,
  advertCountKey,
} from '../adverts.constants';
import { PlatformSettingsService } from '../../platform-admin/service/platform-settings.service';
import { PlatformSettingKey } from '../../platform-admin/enum/platform-setting-key.enum';

const CACHE_SECONDS = 300;
const KM_PER_DEG = 111.32;
const DAY_MS = 86_400_000;
const MAX_SHOWN = 12;

interface LiveRow {
  advertId: string;
  tenantId: string;
  place: string;
  slots: number;
  headline: string;
  imageUrl: string | null;
  latitude: number;
  longitude: number;
  radiusKm: number;
  eventId: string;
  title: string;
  startsAt: string;
  timezone: string;
  town: string | null;
  venueName: string | null;
  churchAddress: string;
  churchName: string;
}

export interface FeaturedCard {
  advertId: string;
  eventId: string;
  headline: string;
  imageUrl: string | null;
  title: string;
  startsAt: string;
  timezone: string;
  town: string | null;
  venueName: string | null;
  church: { address: string; name: string };
  latitude: number;
  longitude: number;
  distanceKm: number;
}

// Approved adverts showing today, by place, for the visitor's point. One cached read serves every visitor.
@Injectable()
export class AdvertPublicService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly cache: CacheService,
    private readonly settings: PlatformSettingsService,
  ) {}

  // The places with their cards, and how long the web may remember a tap for credit.
  // `shown`: the churches Discover shows right now (null = all), so Off and Test modes apply to adverts too.
  async featured(
    lat?: number,
    lng?: number,
    excludeEventId?: string,
    shown: Set<string> | null = null,
  ) {
    const [places, credit] = await Promise.all([
      this.cards(lat, lng, excludeEventId, shown),
      this.creditRules(),
    ]);
    return { places, credit };
  }

  async creditRules(): Promise<{ on: boolean; days: number }> {
    const [on, days] = await Promise.all([
      this.settings.getNumber(PlatformSettingKey.AD_ATTRIBUTION_ON),
      this.settings.getNumber(PlatformSettingKey.AD_ATTRIBUTION_DAYS),
    ]);
    return { on: on === 1, days };
  }

  // Views and taps go to Redis only; ids not live right now are ignored.
  async count(shown: string[], tapped?: string): Promise<void> {
    if (!shown.length && !tapped) return;
    const live = new Set((await this.live()).map((r) => r.advertId));
    const views = [...new Set(shown)]
      .slice(0, MAX_SHOWN)
      .filter((id) => live.has(id));
    await Promise.all([
      ...views.map((id) =>
        this.cache.countGlobal(
          advertCountKey(id),
          { views: 1 },
          ADVERT_COUNT_TTL_SECONDS,
        ),
      ),
      tapped && live.has(tapped)
        ? this.cache.countGlobal(
            advertCountKey(tapped),
            { taps: 1 },
            ADVERT_COUNT_TTL_SECONDS,
          )
        : undefined,
    ]);
  }

  // The advert that gets the credit for a visit or ticket: this church's, approved or stopped, tapped inside the window.
  async creditFor(
    tenantId: string,
    advertId?: string | null,
  ): Promise<string | null> {
    if (!advertId) return null;
    const { on, days } = await this.creditRules();
    if (!on) return null;
    const [row]: { lastDay: string }[] = await this.dataSource.query(
      `SELECT last_day::text AS "lastDay" FROM adverts
        WHERE id = $1 AND tenant_id = $2 AND status IN ($3, $4)`,
      [advertId, tenantId, AdvertStatus.APPROVED, AdvertStatus.STOPPED],
    );
    if (!row) return null;
    const until =
      new Date(`${row.lastDay}T23:59:59Z`).getTime() +
      Math.max(days, 1) * DAY_MS;
    return Date.now() <= until ? advertId : null;
  }

  private async cards(
    lat?: number,
    lng?: number,
    excludeEventId?: string,
    shown: Set<string> | null = null,
  ): Promise<Record<string, FeaturedCard[]>> {
    if (lat === undefined || lng === undefined || shown?.size === 0) return {};
    const live = await this.live();
    const cos = Math.cos((lat * Math.PI) / 180);
    const candidates: Record<string, { r: LiveRow; km: number }[]> = {};
    for (const r of live) {
      if (r.eventId === excludeEventId) continue;
      if (shown && !shown.has(r.tenantId)) continue;
      const km =
        KM_PER_DEG *
        Math.sqrt((r.latitude - lat) ** 2 + ((r.longitude - lng) * cos) ** 2);
      if (km > r.radiusKm) continue;
      (candidates[r.place] ??= []).push({ r, km });
    }
    const out: Record<string, FeaturedCard[]> = {};
    for (const [place, list] of Object.entries(candidates)) {
      // Every advert sold for a place fits its slots; overlapping areas can bring more, so they take turns per view.
      const cards: FeaturedCard[] = [];
      for (const { r, km } of shuffle(list)) {
        if (cards.length >= r.slots) break;
        if (cards.some((c) => c.eventId === r.eventId)) continue;
        cards.push({
          advertId: r.advertId,
          eventId: r.eventId,
          headline: r.headline,
          imageUrl: r.imageUrl,
          title: r.title,
          startsAt: r.startsAt,
          timezone: r.timezone,
          town: r.town,
          venueName: r.venueName,
          church: { address: r.churchAddress, name: r.churchName },
          latitude: r.latitude,
          longitude: r.longitude,
          distanceKm: Math.round(km * 10) / 10,
        });
      }
      out[place] = cards.sort((x, y) => x.distanceKm - y.distanceKm);
    }
    return out;
  }

  // "Today" is the church's own day; the ±1 day range keeps the (day, place_code) index in use.
  private async live(): Promise<LiveRow[]> {
    const hit = await this.cache.getGlobal<LiveRow[]>(FEATURED_LIVE_KEY);
    if (hit !== undefined) return hit;
    const rows: LiveRow[] = await this.dataSource.query(
      `SELECT a.id AS "advertId", a.tenant_id AS "tenantId", d.place_code AS place, COALESCE(p.slots_per_area_day, 1) AS slots, a.headline, COALESCE(a.image_url, e.poster_url) AS "imageUrl",
              a.latitude, a.longitude, a.radius_km AS "radiusKm", e.event_id AS "eventId", e.title,
              e.starts_at AS "startsAt", COALESCE(t.timezone, 'UTC') AS timezone, e.town, e.venue_name AS "venueName",
              l.address AS "churchAddress", l.name AS "churchName"
         FROM advert_days d
         JOIN adverts a ON a.id = d.advert_id AND a.status = $1 AND a.latitude IS NOT NULL
         JOIN tenants t ON t.id = a.tenant_id AND t.is_active = true AND t.archived_at IS NULL AND t.closed_at IS NULL
         JOIN discover_events e ON e.tenant_id = a.tenant_id AND e.event_id = a.event_id AND e.hidden_at IS NULL AND e.cancelled_at IS NULL AND e.ends_at > now()
         JOIN discover_listings l ON l.tenant_id = a.tenant_id AND l.hidden_at IS NULL
         LEFT JOIN ad_places p ON p.code = d.place_code
        WHERE d.active
          AND d.day BETWEEN current_date - 1 AND current_date + 1
          AND d.day = (now() AT TIME ZONE COALESCE(t.timezone, 'UTC'))::date`,
      [AdvertStatus.APPROVED],
    );
    const value = rows.map((r) => ({
      ...r,
      slots: Number(r.slots),
      latitude: Number(r.latitude),
      longitude: Number(r.longitude),
    }));
    this.cache.setGlobal(FEATURED_LIVE_KEY, value, CACHE_SECONDS);
    return value;
  }
}

function shuffle<T>(list: T[]): T[] {
  const out = [...list];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}
