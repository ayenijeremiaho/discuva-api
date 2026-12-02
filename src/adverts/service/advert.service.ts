import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { DataSource, EntityManager, In, Repository } from 'typeorm';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import { randomInt } from 'crypto';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { DiscoverEvent } from '../../discover/entity/discover-event.entity';
import { PlatformSettingsService } from '../../platform-admin/service/platform-settings.service';
import { PlatformSettingKey } from '../../platform-admin/enum/platform-setting-key.enum';
import { CreditService } from '../../credits/service/credit.service';
import { CreditReason, CreditSource } from '../../credits/credits.constants';
import { Admin } from '../../admin/entity/admin.entity';
import { AdPlace } from '../entity/ad-place.entity';
import { AdPackage } from '../entity/ad-package.entity';
import { DiscoverTerms } from '../entity/discover-terms.entity';
import {
  adminName,
  DiscoverTermsService,
  TERMS_REQUIRED,
} from '../../discover-terms/service/discover-terms.service';
import { Advert } from '../entity/advert.entity';
import { AdvertDay } from '../entity/advert-day.entity';
import {
  AdvertQuoteDto,
  ResubmitAdvertDto,
  SubmitAdvertDto,
} from '../dto/advert.dto';
import { AdvertStatus, FEATURED_LIVE_KEY, HOLDING } from '../adverts.constants';
import { CacheService } from '../../utility/service/cache.service';
import {
  addDays,
  dayPrice,
  layoutPackage,
  riskyPhrases,
} from '../util/advert-days';

export interface QuoteLine {
  place: string;
  name: string;
  day: string;
  credits: number;
  soldOut: boolean;
}

export interface Quote {
  lines: QuoteLine[];
  subtotal: number;
  discount: number;
  total: number;
  radiusKm: number;
  area: string;
  firstDay: string | null;
  lastDay: string | null;
  flags: string[];
  problems: string[];
}

type EventRow = Pick<
  DiscoverEvent,
  | 'tenantId'
  | 'eventId'
  | 'title'
  | 'startsAt'
  | 'town'
  | 'latitude'
  | 'longitude'
  | 'posterUrl'
  | 'hiddenAt'
  | 'cancelledAt'
>;

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
const reference = () =>
  `ADV-${Array.from({ length: 6 }, () => ALPHABET[randomInt(ALPHABET.length)]).join('')}`;

// A church promoting its own Discover event: quote, submit (credits spent at once), cancel, fix and resubmit.
// A first-advert discount means fewer credits were spent than the day prices add up to: give back in proportion.
export function creditsOwed(
  advert: Pick<Advert, 'credits' | 'days'>,
  freed: Pick<AdvertDay, 'credits'>[],
): number {
  if (freed.length === advert.days.length) return advert.credits;
  const listed = advert.days.reduce((n, d) => n + d.credits, 0);
  const days = freed.reduce((n, d) => n + d.credits, 0);
  return listed > 0 ? Math.floor((days * advert.credits) / listed) : 0;
}

@Injectable()
export class AdvertService {
  constructor(
    @InjectRepository(Advert)
    private readonly advertRepo: Repository<Advert>,
    @InjectRepository(AdPlace)
    private readonly placeRepo: Repository<AdPlace>,
    @InjectRepository(AdPackage)
    private readonly packageRepo: Repository<AdPackage>,
    @InjectRepository(DiscoverTerms)
    private readonly termsRepo: Repository<DiscoverTerms>,
    @InjectRepository(DiscoverEvent)
    private readonly eventRepo: Repository<DiscoverEvent>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly credits: CreditService,
    private readonly settings: PlatformSettingsService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly cache: CacheService,
    private readonly discoverTerms: DiscoverTermsService,
  ) {}

  // Everything the Promote screen needs: the event, packages priced for it, places, balance, terms and rules.
  async catalogue(eventId: string) {
    const tenantId = this.tenantId();
    const event = await this.event(tenantId, eventId);
    const [packages, places, terms, balance, rules, termsStatus] =
      await Promise.all([
        this.packageRepo.find({
          where: { isActive: true },
          order: { position: 'ASC' },
        }),
        this.placeRepo.find({
          where: { isActive: true },
          order: { position: 'ASC' },
        }),
        this.currentTerms(),
        this.credits.balance(tenantId),
        this.rules(),
        this.discoverTerms.status(tenantId),
      ]);
    const quotes = await Promise.all(
      packages.map((p) => this.quote({ eventId, packageKey: p.key })),
    );
    return {
      event: {
        eventId: event.eventId,
        title: event.title,
        startsAt: event.startsAt,
        area: event.town,
        posterUrl: event.posterUrl,
      },
      packages: packages.map((p, i) => ({
        key: p.key,
        name: p.name,
        line: p.line,
        badge: p.badge,
        radiusKm: p.radiusKm,
        items: p.items.map((it) => ({
          ...it,
          name: places.find((pl) => pl.code === it.place)?.name ?? it.place,
        })),
        quote: quotes[i],
      })),
      places: places.map((p) => ({
        code: p.code,
        name: p.name,
        page: p.page,
        creditsPerDay: p.creditsPerDay,
        weekendPremiumPct: p.weekendPremiumPct,
      })),
      balance,
      terms: {
        version: terms.version,
        url: terms.url,
        accepted: !termsStatus.needed,
      },
      rules,
    };
  }

  // Prices a package or chosen days on the server; the same function guards submit, so the browser never sets a price.
  async quote(dto: AdvertQuoteDto, manager?: EntityManager): Promise<Quote> {
    const tenantId = this.tenantId();
    const event = await this.event(tenantId, dto.eventId);
    const tz = await this.timezone(tenantId);
    const rules = await this.rules();
    const eventDay = formatInTimeZone(event.startsAt, tz, 'yyyy-MM-dd');
    // A day can be booked only if it starts after the lead time, so review always finishes first.
    const earliestDay = addDays(
      formatInTimeZone(
        new Date(Date.now() + rules.leadHours * 3_600_000),
        tz,
        'yyyy-MM-dd',
      ),
      1,
    );
    const problems: string[] = [];
    let radiusKm = 10;
    let wanted: { place: string; day: string }[];
    if (dto.packageKey) {
      const pkg = await this.packageRepo.findOneBy({
        key: dto.packageKey,
        isActive: true,
      });
      if (!pkg) throw new NotFoundException('That package is not available.');
      radiusKm = pkg.radiusKm;
      wanted = layoutPackage(pkg.items, eventDay, earliestDay);
    } else if (dto.items?.length) {
      wanted = dto.items.flatMap((i) =>
        [...new Set(i.days)].map((day) => ({ place: i.place, day })),
      );
      if (wanted.some((w) => w.day < earliestDay))
        problems.push(
          `Days must start at least ${rules.leadHours} hours ahead, so review is done before it goes live.`,
        );
      if (wanted.some((w) => w.day > eventDay))
        problems.push('Days must be on or before the event.');
      wanted = wanted.filter((w) => w.day >= earliestDay && w.day <= eventDay);
    } else {
      throw new BadRequestException('Choose a package or some days.');
    }
    const places = await this.placeRepo.findBy({
      code: In([...new Set(wanted.map((w) => w.place))]),
      isActive: true,
    });
    const byCode = new Map(places.map((p) => [p.code, p]));
    if (wanted.some((w) => !byCode.has(w.place)))
      problems.push('One of those places is not on sale.');
    wanted = wanted.filter((w) => byCode.has(w.place));
    if (!wanted.length && !problems.length)
      problems.push('There are no days left before the event to advertise on.');

    const area = event.town ?? 'Unknown area';
    const taken = await this.taken(area, wanted, manager);
    const lines: QuoteLine[] = wanted
      .map((w) => {
        const place = byCode.get(w.place)!;
        const soldOut =
          (taken.get(`${w.place}|${w.day}`) ?? 0) >= place.slotsPerAreaDay;
        return {
          place: w.place,
          name: place.name,
          day: w.day,
          credits: dayPrice(place, w.day),
          soldOut,
        };
      })
      .sort(
        (a, b) => a.day.localeCompare(b.day) || a.place.localeCompare(b.place),
      );
    // Sold-out days are left out and not charged.
    const charged = lines.filter((l) => !l.soldOut);
    const subtotal = charged.reduce((n, l) => n + l.credits, 0);
    const first =
      rules.firstDiscountPct > 0 && !(await this.hasAdvertised(tenantId));
    const discount = first
      ? Math.floor((subtotal * rules.firstDiscountPct) / 100)
      : 0;
    return {
      lines,
      subtotal,
      discount,
      total: subtotal - discount,
      radiusKm,
      area,
      firstDay: charged[0]?.day ?? null,
      lastDay: charged.at(-1)?.day ?? null,
      flags: riskyPhrases(dto.headline ?? ''),
      problems,
    };
  }

  async submit(dto: SubmitAdvertDto, admin: Admin) {
    const tenantId = this.tenantId();
    const terms = await this.currentTerms();
    const { needed } = await this.discoverTerms.status(tenantId);
    if (needed && (dto.termsVersion !== terms.version || !dto.acceptTerms))
      throw new ConflictException({
        message:
          'The Discover terms have changed. Please read and accept the new version.',
        code: TERMS_REQUIRED,
        terms: { version: terms.version, url: terms.url },
      });
    const event = await this.event(tenantId, dto.eventId);
    const area = event.town ?? 'Unknown area';
    const view = await this.dataSource.transaction(async (manager) => {
      // One area at a time, so two churches can't both take the last slot.
      await manager.query(
        `SELECT pg_advisory_xact_lock(hashtext('ads:' || $1))`,
        [area],
      );
      const quote = await this.quote(dto, manager);
      const charged = quote.lines.filter((l) => !l.soldOut);
      if (quote.problems.length)
        throw new BadRequestException(quote.problems[0]);
      if (!charged.length || quote.total <= 0)
        throw new ConflictException(
          'Those days are sold out. Choose other days.',
        );
      const advert = manager.create(Advert, {
        reference: reference(),
        tenantId,
        eventId: event.eventId,
        packageKey: dto.packageKey ?? null,
        headline: dto.headline.trim(),
        imageUrl: dto.imageUrl ?? event.posterUrl ?? null,
        area,
        latitude: event.latitude,
        longitude: event.longitude,
        radiusKm: quote.radiusKm,
        status: AdvertStatus.SUBMITTED,
        credits: quote.total,
        firstDay: quote.firstDay!,
        lastDay: quote.lastDay!,
        termsVersion: terms.version,
        termsAcceptedAt: new Date(),
        submittedBy: admin.id,
        submittedByName: adminName(admin).name,
        flags: quote.flags,
        days: charged.map((l) =>
          manager.create(AdvertDay, {
            placeCode: l.place,
            area,
            day: l.day,
            credits: l.credits,
          }),
        ),
      });
      const saved = await manager.save(advert);
      await this.credits.spend(manager, tenantId, quote.total, {
        type: CreditSource.ADVERT,
        id: saved.id,
      });
      return this.view(saved);
    });
    if (needed)
      await this.discoverTerms.accept(
        terms.version,
        adminName(admin),
        'advert',
        tenantId,
      );
    return view;
  }

  async mine() {
    const tenantId = this.tenantId();
    const adverts = await this.advertRepo.find({
      where: { tenantId },
      relations: ['days'],
      order: { createdAt: 'DESC' },
      take: 50,
    });
    return adverts.map((a) => this.view(a));
  }

  // All credits back when cancelled early enough; after that the days stay booked.
  async cancel(id: string) {
    const tenantId = this.tenantId();
    const rules = await this.rules();
    return this.dataSource.transaction(async (manager) => {
      const advert = await manager.findOne(Advert, {
        where: { id, tenantId },
        relations: ['days'],
        lock: { mode: 'pessimistic_write', tables: ['adverts'] },
      });
      if (!advert) throw new NotFoundException('Advert not found.');
      if (!HOLDING.includes(advert.status))
        throw new BadRequestException(
          'This advert can no longer be cancelled.',
        );
      const tz = await this.timezone(tenantId);
      const startsAt = fromZonedTime(`${advert.firstDay}T00:00:00`, tz);
      if (startsAt.getTime() - Date.now() < rules.cancelHours * 3_600_000)
        throw new BadRequestException(
          `Adverts can be cancelled up to ${rules.cancelHours} hours before the first day.`,
        );
      await this.release(
        manager,
        advert,
        AdvertStatus.CANCELLED,
        CreditReason.ADVERT_CANCELLED,
        null,
      );
      return { status: AdvertStatus.CANCELLED, returned: advert.credits };
    });
  }

  // The event was cancelled: adverts not yet shown give every credit back; a live one stops and its days
  // from today on come back, the same as a staff stop.
  async endForEvent(
    eventId: string,
  ): Promise<{ adverts: number; returned: number }> {
    const tenantId = this.tenantId();
    const ids = await this.advertRepo.find({
      where: { tenantId, eventId, status: In(HOLDING) },
      select: { id: true },
    });
    if (!ids.length) return { adverts: 0, returned: 0 };
    const today = formatInTimeZone(
      new Date(),
      await this.timezone(tenantId),
      'yyyy-MM-dd',
    );
    let returned = 0;
    for (const { id } of ids)
      returned += await this.dataSource.transaction(async (manager) => {
        const advert = await manager.findOne(Advert, {
          where: { id, tenantId },
          relations: ['days'],
          lock: { mode: 'pessimistic_write', tables: ['adverts'] },
        });
        if (!advert || !HOLDING.includes(advert.status)) return 0;
        const live = advert.status === AdvertStatus.APPROVED;
        return this.release(
          manager,
          advert,
          live ? AdvertStatus.STOPPED : AdvertStatus.CANCELLED,
          live ? CreditReason.ADVERT_STOPPED : CreditReason.ADVERT_CANCELLED,
          live ? today : null,
        );
      });
    this.cache.delGlobal(FEATURED_LIVE_KEY).catch(() => undefined);
    return { adverts: ids.length, returned };
  }

  // What endForEvent would give back, for the cancel dialog.
  async returnableForEvent(
    eventId: string,
  ): Promise<{ adverts: number; credits: number }> {
    const tenantId = this.tenantId();
    const adverts = await this.advertRepo.find({
      where: { tenantId, eventId, status: In(HOLDING) },
      relations: ['days'],
    });
    if (!adverts.length) return { adverts: 0, credits: 0 };
    const today = formatInTimeZone(
      new Date(),
      await this.timezone(tenantId),
      'yyyy-MM-dd',
    );
    const credits = adverts.reduce((n, a) => {
      const live = a.status === AdvertStatus.APPROVED;
      const days = a.days.filter((d) => d.active && (!live || d.day >= today));
      return n + creditsOwed(a, days);
    }, 0);
    return { adverts: adverts.length, credits };
  }

  // After "Needs changes": the fix goes back to review with the same days.
  async resubmit(id: string, dto: ResubmitAdvertDto) {
    const tenantId = this.tenantId();
    const advert = await this.advertRepo.findOneBy({ id, tenantId });
    if (!advert) throw new NotFoundException('Advert not found.');
    if (advert.status !== AdvertStatus.NEEDS_CHANGES)
      throw new BadRequestException(
        'Only adverts that need changes can be resubmitted.',
      );
    // Only from "needs changes": the fix deadline may have declined it since it was read.
    const res = await this.advertRepo.update(
      { id: advert.id, status: AdvertStatus.NEEDS_CHANGES },
      {
        headline: dto.headline.trim(),
        imageUrl: dto.imageUrl ?? advert.imageUrl,
        flags: riskyPhrases(dto.headline),
        status: AdvertStatus.SUBMITTED,
        fixBy: null,
      },
    );
    if (!res.affected)
      throw new BadRequestException(
        'Only adverts that need changes can be resubmitted.',
      );
    return { status: AdvertStatus.SUBMITTED };
  }

  // Frees the days and returns the credits for them; shared by cancel, reject, stop and an expired fix.
  async release(
    manager: EntityManager,
    advert: Advert,
    status: AdvertStatus,
    reason: CreditReason,
    fromDay: string | null,
  ): Promise<number> {
    const freed = advert.days.filter(
      (d) => d.active && (!fromDay || d.day >= fromDay),
    );
    if (freed.length)
      await manager.update(
        AdvertDay,
        { id: In(freed.map((d) => d.id)) },
        { active: false },
      );
    await manager.update(Advert, advert.id, {
      status,
      ...(status === AdvertStatus.STOPPED && { stoppedAt: new Date() }),
    });
    return this.credits.giveBack(
      manager,
      advert.tenantId,
      creditsOwed(advert, freed),
      { type: CreditSource.ADVERT, id: advert.id },
      reason,
    );
  }

  view(a: Advert) {
    return {
      id: a.id,
      reference: a.reference,
      eventId: a.eventId,
      headline: a.headline,
      imageUrl: a.imageUrl,
      area: a.area,
      radiusKm: a.radiusKm,
      status: a.status,
      credits: a.credits,
      firstDay: a.firstDay,
      lastDay: a.lastDay,
      reviewNote: a.reviewNote,
      fixBy: a.fixBy,
      termsVersion: a.termsVersion,
      createdAt: a.createdAt,
      places: [...new Set((a.days ?? []).map((d) => d.placeCode))],
    };
  }

  async rules() {
    const n = (k: PlatformSettingKey) => this.settings.getNumber(k);
    const [reviewHours, fixHours, cancelHours, leadHours, firstDiscountPct] =
      await Promise.all([
        n(PlatformSettingKey.AD_REVIEW_HOURS),
        n(PlatformSettingKey.AD_FIX_HOURS),
        n(PlatformSettingKey.AD_CANCEL_HOURS),
        n(PlatformSettingKey.AD_LEAD_HOURS),
        n(PlatformSettingKey.AD_FIRST_DISCOUNT_PCT),
      ]);
    return { reviewHours, fixHours, cancelHours, leadHours, firstDiscountPct };
  }

  async currentTerms(): Promise<DiscoverTerms> {
    const [terms] = await this.termsRepo.find({
      order: { version: 'DESC' },
      take: 1,
    });
    if (!terms)
      throw new NotFoundException('The Discover terms are not published yet.');
    return terms;
  }

  private async taken(
    area: string,
    wanted: { place: string; day: string }[],
    manager?: EntityManager,
  ): Promise<Map<string, number>> {
    if (!wanted.length) return new Map();
    const rows: { place: string; day: string; n: number }[] = await (
      manager ?? this.dataSource
    ).query(
      `SELECT place_code AS place, to_char(day, 'YYYY-MM-DD') AS day, count(*)::int AS n
       FROM advert_days
       WHERE active AND area = $1 AND place_code = ANY($2) AND day = ANY($3::date[])
       GROUP BY place_code, day`,
      [
        area,
        [...new Set(wanted.map((w) => w.place))],
        [...new Set(wanted.map((w) => w.day))],
      ],
    );
    return new Map(rows.map((r) => [`${r.place}|${r.day}`, r.n]));
  }

  private async hasAdvertised(tenantId: string): Promise<boolean> {
    return this.advertRepo.exists({
      where: { tenantId, status: In([...HOLDING, AdvertStatus.STOPPED]) },
    });
  }

  private async event(tenantId: string, eventId: string): Promise<EventRow> {
    const event = await this.eventRepo.findOneBy({ tenantId, eventId });
    if (!event || event.hiddenAt)
      throw new NotFoundException(
        'Show this event on Discover before promoting it.',
      );
    if (event.cancelledAt)
      throw new BadRequestException('This event was cancelled.');
    if (new Date(event.startsAt) <= new Date())
      throw new BadRequestException('This event has already started.');
    const tenant = await this.tenantRepo.findOne({
      where: { id: tenantId },
      select: { id: true, verifiedAt: true },
    });
    if (!tenant?.verifiedAt)
      throw new ForbiddenException(
        'Only verified churches and groups can advertise.',
      );
    return event;
  }

  private async timezone(tenantId: string): Promise<string> {
    const t = await this.tenantRepo.findOne({
      where: { id: tenantId },
      select: { id: true, timezone: true },
    });
    return t?.timezone || 'UTC';
  }

  private tenantId(): string {
    const id = this.cls.get('tenantId');
    if (!id) throw new ForbiddenException('No church for this request.');
    return id;
  }
}
