import { Injectable } from '@nestjs/common';
import { DISCOVER_ROUTE_SUBDOMAINS } from '../../tenant/constants/discover-route-subdomains.constant';
import { InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { In, LessThanOrEqual, MoreThanOrEqual, Repository } from 'typeorm';
import { formatInTimeZone } from 'date-fns-tz';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { OrganisationTypeEnum } from '../../tenant/enum/organisation-type.enum';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { EventSeries } from '../../event/entity/event-series.entity';
import { Event } from '../../event/entity/event.entity';
import { EventAudienceEnum } from '../../event/enums/event-audience.enum';
import { localDate } from '../../event/types/slot-blueprint';
import { seriesOccurrenceDates } from '../../event/utility/series-occurrences';
import { Venue } from '../../venue/entity/venue.entity';
import { Page } from '../../pages/entity/page.entity';
import { EventMinister } from '../../event/entity/event-minister.entity';
import { DiscoverEvent } from '../entity/discover-event.entity';
import {
  DiscoverListing,
  MeetingTime,
} from '../entity/discover-listing.entity';
import {
  DISCOVER_SETTINGS_ID,
  DiscoverSettings,
} from '../entity/discover-settings.entity';
import {
  DISCOVER_DATES_PER_SERVICE,
  DISCOVER_MAX_MEETING_TIMES,
} from '../discover.constants';
import { DiscoverQueueService, LISTABLE_TYPES } from './discover-queue.service';
import { CacheService } from '../../utility/service/cache.service';
import { eventPageCacheKey, listingCacheKey } from './discover-public.service';

type EventRow = Omit<
  DiscoverEvent,
  'hiddenAt' | 'hiddenReason' | 'createdAt' | 'updatedAt'
>;

type ListingRow = Omit<
  DiscoverListing,
  'hiddenAt' | 'hiddenReason' | 'createdAt' | 'updatedAt'
>;

export type NotListedReason =
  | 'DISCOVER_OFF'
  | 'NOT_VERIFIED'
  | 'NOT_ACTIVE'
  | 'TYPE_NOT_LISTED'
  | 'SWITCHED_OFF'
  | 'ADDRESS_RESERVED';

export interface ListingBuild {
  row: ListingRow | null;
  reason: NotListedReason | null;
}

type ChurchRow = Pick<
  Tenant,
  | 'id'
  | 'subdomain'
  | 'schemaName'
  | 'name'
  | 'logoUrl'
  | 'tagline'
  | 'address'
  | 'supportEmail'
  | 'timezone'
  | 'isActive'
  | 'archivedAt'
  | 'closedAt'
  | 'verifiedAt'
  | 'orgType'
  | 'requestDetails'
  | 'networkRootId'
  | 'networkLabel'
>;

// Rough area for groups: two decimal places is about a kilometre, so a home is never pinpointed.
const roughly = (n: number) => Math.round(n * 100) / 100;
const EVENTS_AHEAD_DAYS = 120;
const EVENTS_PER_CHURCH = 50;

// Builds a church's Discover row from its own data; the rest of Discover reads only that row.
@Injectable()
export class DiscoverListingService {
  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(DiscoverListing)
    private readonly listingRepo: Repository<DiscoverListing>,
    @InjectRepository(DiscoverSettings)
    private readonly settingsRepo: Repository<DiscoverSettings>,
    @InjectRepository(EventSeries)
    private readonly seriesRepo: Repository<EventSeries>,
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(Venue)
    private readonly venueRepo: Repository<Venue>,
    @InjectRepository(Page)
    private readonly pageRepo: Repository<Page>,
    @InjectRepository(EventMinister)
    private readonly ministerRepo: Repository<EventMinister>,
    @InjectRepository(DiscoverEvent)
    private readonly eventCopyRepo: Repository<DiscoverEvent>,
    private readonly queue: DiscoverQueueService,
    private readonly cache: CacheService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
  ) {}

  // Queued job: writes the row, or removes it when the church shouldn't be listed.
  async rebuild(tenantId: string): Promise<boolean> {
    // At Off, rows stay as they are for when Discover comes back on.
    if (await this.queue.off()) return false;
    const church = await this.church(tenantId);
    if (!church) {
      await this.listingRepo.delete({ tenantId });
      await this.eventCopyRepo.delete({ tenantId });
      return false;
    }
    const { row, events } = await runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId: church.id, schemaName: church.schemaName },
      async () => {
        const built = await this.build(church);
        return {
          ...built,
          events: built.row ? await this.buildEvents(church, built.row) : [],
        };
      },
    );
    await this.replaceEvents(tenantId, events);
    if (!row) {
      await this.listingRepo.delete({ tenantId });
      this.cache.delGlobal(listingCacheKey(church.subdomain));
      return false;
    }
    // Staff moderation (hidden_at, hidden_reason) is never overwritten by a rebuild.
    await this.listingRepo
      .createQueryBuilder()
      .insert()
      .into(DiscoverListing)
      .values(row)
      .orUpdate(
        Object.keys(row)
          .filter((k) => k !== 'tenantId')
          .map((k) => this.column(k))
          .concat('updated_at'),
        ['tenant_id'],
      )
      .execute();
    this.cache.delGlobal(listingCacheKey(church.subdomain));
    return true;
  }

  // The church's public, upcoming events (switched on, open to everyone), with their ministers.
  private async buildEvents(
    church: ChurchRow,
    row: ListingRow,
  ): Promise<EventRow[]> {
    const now = new Date();
    const posterStyle =
      (
        await this.settingsRepo.findOne({
          where: { id: DISCOVER_SETTINGS_ID },
          select: { id: true, posterStyle: true },
        })
      )?.posterStyle ?? null;
    const events = await this.eventRepo.find({
      where: {
        showOnDiscover: true,
        audience: EventAudienceEnum.EVERYONE,
        endTime: MoreThanOrEqual(now),
        startTime: LessThanOrEqual(
          new Date(now.getTime() + EVENTS_AHEAD_DAYS * 86_400_000),
        ),
      },
      relations: {
        serviceSlots: { venueOverride: true, config: { defaultVenue: true } },
      },
      select: {
        id: true,
        name: true,
        description: true,
        startTime: true,
        endTime: true,
        posterUrl: true,
        cancelledAt: true,
        cancelReason: true,
        serviceSlots: {
          id: true,
          startTime: true,
          venueOverride: {
            id: true,
            name: true,
            address: true,
            latitude: true,
            longitude: true,
          },
          config: {
            id: true,
            defaultVenue: {
              id: true,
              name: true,
              address: true,
              latitude: true,
              longitude: true,
            },
          },
        },
      },
      order: { startTime: 'ASC' },
      take: EVENTS_PER_CHURCH,
    });
    if (!events.length) return [];
    const ministers = await this.ministerRepo.find({
      where: { event: { id: In(events.map((e) => e.id)) } },
      relations: { event: true },
      select: {
        id: true,
        name: true,
        role: true,
        photoUrl: true,
        link: true,
        sortOrder: true,
        event: { id: true },
      },
      order: { sortOrder: 'ASC' },
    });
    const isGroup = row.approximate;
    return events.map((e) => {
      const venue =
        (e.serviceSlots ?? [])
          .sort((a, b) => +new Date(a.startTime) - +new Date(b.startTime))
          .map((sl) => sl.venueOverride ?? sl.config?.defaultVenue ?? null)
          .find(Boolean) ?? null;
      const mine = ministers
        .filter((m) => m.event.id === e.id)
        .map((m) => ({
          name: m.name,
          role: m.role,
          photoUrl: m.photoUrl,
          link: m.link,
        }));
      const lat = venue ? venue.latitude : row.latitude;
      const lng = venue ? venue.longitude : row.longitude;
      return {
        tenantId: church.id,
        eventId: e.id,
        title: e.name,
        description: e.description?.slice(0, 2000) || null,
        startsAt: e.startTime,
        endsAt: e.endTime,
        cancelledAt: e.cancelledAt ?? null,
        cancelReason: e.cancelledAt ? e.cancelReason : null,
        posterStyle,
        latitude:
          lat === null || lat === undefined
            ? null
            : isGroup
              ? roughly(lat)
              : lat,
        longitude:
          lng === null || lng === undefined
            ? null
            : isGroup
              ? roughly(lng)
              : lng,
        approximate: isGroup,
        venueName: isGroup ? null : (venue?.name ?? row.venueName),
        streetAddress: isGroup ? null : (venue?.address ?? row.streetAddress),
        town: row.town,
        posterUrl: e.posterUrl,
        ministers: mine,
        searchText: [e.name, row.name, row.town, ...mine.map((m) => m.name)]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
          .slice(0, 1000),
      };
    });
  }

  // A church's rows are replaced as a set; a staff hide on an event survives.
  private async replaceEvents(
    tenantId: string,
    events: EventRow[],
  ): Promise<void> {
    const before = await this.eventCopyRepo.find({
      where: { tenantId },
      select: { eventId: true, hiddenAt: true, hiddenReason: true },
    });
    const hide = new Map(
      before.filter((h) => h.hiddenAt).map((h) => [h.eventId, h]),
    );
    await this.eventCopyRepo.delete({ tenantId });
    if (events.length)
      await this.eventCopyRepo.insert(
        events.map((e) => ({
          ...e,
          hiddenAt: hide.get(e.eventId)?.hiddenAt ?? null,
          hiddenReason: hide.get(e.eventId)?.hiddenReason ?? null,
        })),
      );
    for (const id of new Set([
      ...before.map((b) => b.eventId),
      ...events.map((e) => e.eventId),
    ]))
      this.cache.delGlobal(eventPageCacheKey(id));
  }

  // The admin's preview, in the church's own context: the same row a rebuild would write.
  async previewHere(): Promise<ListingBuild> {
    const church = await this.church(this.cls.get('tenantId'));
    if (!church) return { row: null, reason: 'NOT_ACTIVE' };
    return this.build(church);
  }

  async build(church: ChurchRow): Promise<ListingBuild> {
    const notListed = (reason: NotListedReason) => ({ row: null, reason });
    if (!(await this.queue.isOnFor(church.id)))
      return notListed('DISCOVER_OFF');
    if (!church.isActive || church.archivedAt || church.closedAt)
      return notListed('NOT_ACTIVE');
    if (!LISTABLE_TYPES.includes(church.orgType))
      return notListed('TYPE_NOT_LISTED');
    if (!church.verifiedAt) return notListed('NOT_VERIFIED');
    // A church created before these words were blocked would clash with Discover's own pages.
    if (DISCOVER_ROUTE_SUBDOMAINS.has(church.subdomain))
      return notListed('ADDRESS_RESERVED');

    const settings = await this.settingsRepo.findOne({
      where: { id: DISCOVER_SETTINGS_ID },
    });
    const isGroup = church.orgType === OrganisationTypeEnum.GROUP;
    if (!(settings?.listed ?? !isGroup)) return notListed('SWITCHED_OFF');

    const tz = church.timezone || 'UTC';
    const [meeting, fallbackVenue, page, name] = await Promise.all([
      this.meetingTimes(tz, settings),
      this.venueRepo.findOne({
        where: {},
        select: {
          id: true,
          name: true,
          address: true,
          latitude: true,
          longitude: true,
        },
        order: { name: 'ASC' },
      }),
      settings?.pageId
        ? this.pageRepo.findOne({
            where: { id: settings.pageId, isPublished: true },
            select: { id: true, slug: true },
          })
        : null,
      this.displayName(church),
    ]);
    const venue = meeting.venue ?? fallbackVenue;
    const details = (church.requestDetails ?? {}) as Record<string, unknown>;
    const text = (v: unknown) =>
      typeof v === 'string' && v.trim() ? v.trim() : null;

    return {
      reason: null,
      row: {
        tenantId: church.id,
        address: church.subdomain,
        name,
        orgType: church.orgType,
        logoUrl: church.logoUrl,
        tagline: church.tagline,
        streetAddress: isGroup
          ? null
          : (venue?.address ?? church.address ?? null),
        town: settings?.town ?? text(details.city),
        region: settings?.region ?? text(details.state),
        countryCode: text(details.countryCode)?.toUpperCase() ?? null,
        latitude: venue
          ? isGroup
            ? roughly(venue.latitude)
            : venue.latitude
          : null,
        longitude: venue
          ? isGroup
            ? roughly(venue.longitude)
            : venue.longitude
          : null,
        approximate: isGroup,
        venueName: isGroup ? null : (venue?.name ?? null),
        meetingTimes: meeting.times,
        supportEmail: church.supportEmail,
        pageSlug: page?.slug ?? null,
      },
    };
  }

  // Open-to-everyone repeating services, with their upcoming dates and any skipped ones.
  private async meetingTimes(
    tz: string,
    settings: DiscoverSettings | null,
  ): Promise<{ times: MeetingTime[]; venue: Venue | null }> {
    const hidden = new Set(settings?.hiddenSeries ?? []);
    const series = (
      await this.seriesRepo.find({
        where: { isActive: true, audience: EventAudienceEnum.EVERYONE },
        select: {
          id: true,
          name: true,
          recurrencePattern: true,
          recurrenceInterval: true,
          startDate: true,
          endDate: true,
        },
        order: { name: 'ASC' },
      })
    ).filter((s) => !hidden.has(s.id));
    if (!series.length) return { times: [], venue: null };

    const today = localDate(new Date(), tz);
    const events = await this.eventRepo.find({
      where: {
        recurringEventId: In(series.map((s) => s.id)),
        endTime: MoreThanOrEqual(new Date()),
      },
      relations: {
        serviceSlots: { venueOverride: true, config: { defaultVenue: true } },
      },
      select: {
        id: true,
        recurringEventId: true,
        seriesOccurrenceDate: true,
        startTime: true,
        serviceSlots: {
          id: true,
          name: true,
          startTime: true,
          audience: true,
          venueOverride: {
            id: true,
            name: true,
            address: true,
            latitude: true,
            longitude: true,
          },
          config: {
            id: true,
            defaultVenue: {
              id: true,
              name: true,
              address: true,
              latitude: true,
              longitude: true,
            },
          },
        },
      },
      order: { startTime: 'ASC' },
      take: series.length * DISCOVER_DATES_PER_SERVICE * 2,
    });

    const times: MeetingTime[] = [];
    let venue: Venue | null = null;
    for (const s of series) {
      const mine = events.filter((e) => e.recurringEventId === s.id);
      const first = mine[0];
      if (!first) continue;
      const slots = (first.serviceSlots ?? [])
        .filter(
          (sl) => !sl.audience || sl.audience === EventAudienceEnum.EVERYONE,
        )
        .sort((a, b) => +new Date(a.startTime) - +new Date(b.startTime));
      if (!slots.length) continue;
      const dates = [
        ...new Set(mine.map((e) => localDate(e.startTime, tz))),
      ].slice(0, DISCOVER_DATES_PER_SERVICE);
      const held = new Set(
        mine.map((e) => e.seriesOccurrenceDate).filter(Boolean),
      );
      const skipped = seriesOccurrenceDates(s, dates[dates.length - 1]).filter(
        (d) => d >= today && !held.has(d) && !dates.includes(d),
      );
      venue ??=
        slots
          .map((sl) => sl.venueOverride ?? sl.config?.defaultVenue ?? null)
          .find(Boolean) ?? null;
      times.push({
        seriesId: s.id,
        name: s.name,
        pattern: s.recurrencePattern,
        interval: s.recurrenceInterval,
        note: settings?.seriesNotes?.[s.id]?.trim() || null,
        slots: slots.map((sl) => ({
          name: sl.name ?? null,
          time: formatInTimeZone(new Date(sl.startTime), tz, 'HH:mm'),
          venue: (sl.venueOverride ?? sl.config?.defaultVenue)?.name ?? null,
        })),
        dates,
        skipped,
      });
      if (times.length === DISCOVER_MAX_MEETING_TIMES) break;
    }
    return { times, venue };
  }

  // Branches are listed under their path name ("ABC · Ikeja").
  private async displayName(church: ChurchRow): Promise<string> {
    if (!church.networkRootId || church.networkRootId === church.id)
      return church.name;
    const root = await this.tenantRepo.findOne({
      where: { id: church.networkRootId },
      select: { id: true, name: true },
    });
    return root
      ? `${root.name} · ${church.networkLabel ?? church.name}`
      : church.name;
  }

  private church(tenantId: string | undefined): Promise<ChurchRow | null> {
    if (!tenantId) return Promise.resolve(null);
    return this.tenantRepo.findOne({
      where: { id: tenantId },
      select: {
        id: true,
        subdomain: true,
        schemaName: true,
        name: true,
        logoUrl: true,
        tagline: true,
        address: true,
        supportEmail: true,
        timezone: true,
        isActive: true,
        archivedAt: true,
        closedAt: true,
        verifiedAt: true,
        orgType: true,
        requestDetails: true,
        networkRootId: true,
        networkLabel: true,
      },
    });
  }

  private column(property: string): string {
    return this.listingRepo.metadata.findColumnWithPropertyName(property)!
      .databaseName;
  }
}
