import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { formatInTimeZone } from 'date-fns-tz';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { Admin } from '../../admin/entity/admin.entity';
import { UtilityService } from '../../utility/service/utility.service';
import { CreditReason } from '../../credits/credits.constants';
import { PlatformAdminSecurityEvent } from '../../platform-admin/entity/platform-admin-security-event.entity';
import { Advert } from '../entity/advert.entity';
import { AdPlace } from '../entity/ad-place.entity';
import { AdPackage, PackageItem } from '../entity/ad-package.entity';
import { DiscoverTerms } from '../entity/discover-terms.entity';
import {
  ADVERTS_QUEUE,
  AdvertJob,
  AdvertStatus,
  FEATURED_LIVE_KEY,
  advertCountKey,
} from '../adverts.constants';
import { CacheService } from '../../utility/service/cache.service';
import { AdvertService } from './advert.service';
import { DiscoverTermsService } from '../../discover-terms/service/discover-terms.service';

// Discuva staff review every advert before it runs; every decision is logged and the church is emailed.
@Injectable()
export class AdvertReviewService {
  private readonly logger = new Logger(AdvertReviewService.name);

  constructor(
    @InjectRepository(Advert)
    private readonly advertRepo: Repository<Advert>,
    @InjectRepository(AdPlace)
    private readonly placeRepo: Repository<AdPlace>,
    @InjectRepository(AdPackage)
    private readonly packageRepo: Repository<AdPackage>,
    @InjectRepository(DiscoverTerms)
    private readonly termsRepo: Repository<DiscoverTerms>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(Admin)
    private readonly adminRepo: Repository<Admin>,
    @InjectRepository(PlatformAdminSecurityEvent)
    private readonly securityRepo: Repository<PlatformAdminSecurityEvent>,
    @InjectQueue(ADVERTS_QUEUE)
    private readonly queue: Queue<AdvertJob>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly adverts: AdvertService,
    private readonly utility: UtilityService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
    private readonly cache: CacheService,
    private readonly discoverTerms: DiscoverTermsService,
  ) {}

  // Waiting for review (oldest first), or live: approved and not yet ended, so staff can stop one.
  async reviewQueue(view: 'waiting' | 'live' = 'waiting') {
    const { reviewHours } = await this.adverts.rules();
    const qb = this.advertRepo
      .createQueryBuilder('a')
      .innerJoin(Tenant, 't', 't.id = a.tenant_id')
      .addSelect('t.name', 'church')
      .take(100);
    if (view === 'live')
      qb.where('a.status = :s', { s: AdvertStatus.APPROVED })
        .andWhere('a.lastDay >= CURRENT_DATE')
        .orderBy('a.firstDay', 'ASC');
    else
      qb.where('a.status = :s', { s: AdvertStatus.SUBMITTED }).orderBy(
        'a.createdAt',
        'ASC',
      );
    const rows = await qb.getRawAndEntities();
    return rows.entities.map((a, i) => ({
      ...this.adverts.view(a),
      church: rows.raw[i]?.church as string,
      flags: a.flags,
      dueAt:
        view === 'live'
          ? null
          : new Date(a.updatedAt.getTime() + reviewHours * 3_600_000),
    }));
  }

  async detail(id: string) {
    const a = await this.advertRepo.findOne({
      where: { id },
      relations: ['days'],
    });
    if (!a) throw new NotFoundException('Advert not found.');
    const [tenant, event, previous] = await Promise.all([
      this.tenantRepo.findOne({
        where: { id: a.tenantId },
        select: { id: true, name: true, verifiedAt: true },
      }),
      this.dataSource.query(
        `SELECT title, starts_at AS "startsAt", town, venue_name AS "venueName", street_address AS "streetAddress", ministers
         FROM discover_events WHERE tenant_id = $1 AND event_id = $2`,
        [a.tenantId, a.eventId],
      ) as Promise<Record<string, unknown>[]>,
      this.advertRepo.count({ where: { tenantId: a.tenantId } }),
    ]);
    return {
      ...this.adverts.view(a),
      flags: a.flags,
      church: tenant?.name,
      verified: !!tenant?.verifiedAt,
      firstAdvert: previous <= 1,
      event: event[0] ?? null,
      days: a.days.map((d) => ({
        place: d.placeCode,
        day: d.day,
        credits: d.credits,
        active: d.active,
      })),
      termsAcceptedAt: a.termsAcceptedAt,
      submittedByName: a.submittedByName,
    };
  }

  async approve(id: string, staffId: string) {
    const a = await this.dataSource.transaction(async (manager) => {
      const advert = await this.open(manager, id, [AdvertStatus.SUBMITTED]);
      await manager.update(Advert, advert.id, {
        status: AdvertStatus.APPROVED,
        reviewedBy: staffId,
        reviewedAt: new Date(),
        reviewNote: null,
      });
      return advert;
    });
    this.cache.delGlobal(FEATURED_LIVE_KEY);
    await this.queue.add(
      { kind: 'flush-counts', advertId: a.id },
      {
        delay: Math.max(
          0,
          new Date(`${a.lastDay}T00:00:00Z`).getTime() +
            2 * 86_400_000 -
            Date.now(),
        ),
        jobId: `advert-flush:${a.id}`,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
    await this.decided(
      a,
      staffId,
      'approved',
      'Your advert is approved',
      `"${a.headline}" (${a.reference}) is approved and goes live on ${a.firstDay}. It stops by itself after ${a.lastDay}.`,
    );
    return { status: AdvertStatus.APPROVED };
  }

  // The church keeps its days and has a set time to fix it; unfixed, it's declined with every credit back.
  async needsChanges(id: string, staffId: string, note: string) {
    const { fixHours } = await this.adverts.rules();
    const fixBy = new Date(Date.now() + fixHours * 3_600_000);
    const a = await this.dataSource.transaction(async (manager) => {
      const advert = await this.open(manager, id, [AdvertStatus.SUBMITTED]);
      await manager.update(Advert, advert.id, {
        status: AdvertStatus.NEEDS_CHANGES,
        reviewNote: note,
        fixBy,
        reviewedBy: staffId,
        reviewedAt: new Date(),
      });
      return advert;
    });
    await this.queue.add(
      { kind: 'fix-expired', advertId: a.id, fixBy: fixBy.toISOString() },
      {
        delay: fixHours * 3_600_000,
        jobId: `advert-fix:${a.id}:${fixBy.getTime()}`,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
    await this.decided(
      a,
      staffId,
      'needs changes',
      'Your advert needs a small change',
      `${note} Your days stay booked. Please fix it in the admin portal within ${fixHours} hours.`,
    );
    return { status: AdvertStatus.NEEDS_CHANGES, fixBy };
  }

  async reject(id: string, staffId: string, reason: string) {
    const { a, returned } = await this.dataSource.transaction(
      async (manager) => {
        const a = await this.open(manager, id, [
          AdvertStatus.SUBMITTED,
          AdvertStatus.NEEDS_CHANGES,
        ]);
        await manager.update(Advert, a.id, {
          reviewNote: reason,
          reviewedBy: staffId,
          reviewedAt: new Date(),
        });
        const returned = await this.adverts.release(
          manager,
          a,
          AdvertStatus.REJECTED,
          CreditReason.ADVERT_REJECTED,
          null,
        );
        return { a, returned };
      },
    );
    await this.decided(
      a,
      staffId,
      'rejected',
      'Your advert was not approved',
      `${reason} All ${returned} credits are back in your balance.`,
    );
    return { status: AdvertStatus.REJECTED, returned };
  }

  // An approved advert that breaks the rules later: stopped now, days from today on come back as credits.
  async stop(id: string, staffId: string, reason: string) {
    const { a, returned } = await this.dataSource.transaction(
      async (manager) => {
        const a = await this.open(manager, id, [AdvertStatus.APPROVED]);
        const tenant = await manager.findOne(Tenant, {
          where: { id: a.tenantId },
          select: { id: true, timezone: true },
        });
        const today = formatInTimeZone(
          new Date(),
          tenant?.timezone || 'UTC',
          'yyyy-MM-dd',
        );
        await manager.update(Advert, a.id, {
          reviewNote: reason,
          reviewedBy: staffId,
          reviewedAt: new Date(),
        });
        const returned = await this.adverts.release(
          manager,
          a,
          AdvertStatus.STOPPED,
          CreditReason.ADVERT_STOPPED,
          today,
        );
        return { a, returned };
      },
    );
    this.cache.delGlobal(FEATURED_LIVE_KEY);
    await this.decided(
      a,
      staffId,
      'stopped',
      'Your advert was stopped',
      `${reason} ${returned} credits for the unused days are back in your balance.`,
    );
    return { status: AdvertStatus.STOPPED, returned };
  }

  // Bull job at the fix deadline: still not fixed means declined, credits back.
  async fixExpired(job: Extract<AdvertJob, { kind: 'fix-expired' }>) {
    const done = await this.dataSource.transaction(async (manager) => {
      const a = await manager.findOne(Advert, {
        where: { id: job.advertId },
        relations: ['days'],
        lock: { mode: 'pessimistic_write', tables: ['adverts'] },
      });
      if (
        a?.status !== AdvertStatus.NEEDS_CHANGES ||
        a.fixBy?.toISOString() !== job.fixBy
      )
        return null;
      const returned = await this.adverts.release(
        manager,
        a,
        AdvertStatus.REJECTED,
        CreditReason.ADVERT_REJECTED,
        null,
      );
      return { a, returned };
    });
    if (!done) return;
    const { a, returned } = done;
    await this.email(
      a,
      'Your advert was not fixed in time',
      `"${a.headline}" (${a.reference}) wasn't changed in time, so it won't run. All ${returned} credits are back in your balance.`,
    );
  }

  // Two days after the last day, the advert's Redis counts move onto its row once.
  async flushCounts(advertId: string): Promise<void> {
    const key = advertCountKey(advertId);
    const counts = await this.cache.hashGetAllGlobal(key);
    const views = Number(counts.views ?? 0);
    const taps = Number(counts.taps ?? 0);
    if (views || taps)
      await this.dataSource.query(
        `UPDATE adverts SET views = views + $2, taps = taps + $3 WHERE id = $1`,
        [advertId, views, taps],
      );
    await this.cache.delGlobal(key);
  }

  places() {
    return this.placeRepo.find({ order: { position: 'ASC' } });
  }

  async updatePlace(
    code: string,
    patch: Partial<
      Pick<
        AdPlace,
        | 'name'
        | 'slotsPerAreaDay'
        | 'creditsPerDay'
        | 'weekendPremiumPct'
        | 'isActive'
      >
    >,
    staffId: string,
  ) {
    const place = await this.placeRepo.findOneBy({ code });
    if (!place) throw new NotFoundException('Ad place not found.');
    Object.assign(place, patch);
    await this.log(
      staffId,
      `changed ad place ${code}: ${JSON.stringify(patch)}`,
    );
    return this.placeRepo.save(place);
  }

  packages() {
    return this.packageRepo.find({ order: { position: 'ASC' } });
  }

  async updatePackage(
    key: string,
    patch: {
      name?: string;
      line?: string;
      items?: PackageItem[];
      radiusKm?: number;
      badge?: string | null;
      isActive?: boolean;
    },
    staffId: string,
  ) {
    const pkg = await this.packageRepo.findOneBy({ key });
    if (!pkg) throw new NotFoundException('Package not found.');
    if (patch.items) {
      const codes = (await this.placeRepo.find()).map((p) => p.code);
      if (patch.items.some((i) => !codes.includes(i.place) || i.days < 1))
        throw new BadRequestException(
          'Each item needs a known place and at least one day.',
        );
    }
    Object.assign(pkg, patch);
    await this.log(staffId, `changed ad package ${key}`);
    return this.packageRepo.save(pkg);
  }

  async terms() {
    const versions = await this.termsRepo.find({
      order: { version: 'DESC' },
      take: 10,
    });
    const accepted = await this.discoverTerms.acceptedCounts();
    return versions.map((v) => ({
      ...v,
      acceptedOn: accepted.get(v.version) ?? 0,
    }));
  }

  // A new version: every advertiser accepts it again before their next advert.
  async publishTerms(url: string, staffId: string) {
    const current = await this.adverts.currentTerms().catch(() => null);
    const version = (current?.version ?? 0) + 1;
    await this.termsRepo.insert({
      version,
      url,
      publishedAt: new Date(),
      publishedBy: staffId,
    });
    this.discoverTerms.clearCurrent();
    await this.log(staffId, `published Discover terms v${version}`);
    return { version, url };
  }

  // Locks the row for the caller's transaction, so two decisions on one advert (or a decision and the church's cancel) can't interleave.
  private async open(
    manager: EntityManager,
    id: string,
    allowed: AdvertStatus[],
  ) {
    const a = await manager.findOne(Advert, {
      where: { id },
      relations: ['days'],
      lock: { mode: 'pessimistic_write', tables: ['adverts'] },
    });
    if (!a) throw new NotFoundException('Advert not found.');
    if (!allowed.includes(a.status))
      throw new BadRequestException(
        `This advert is ${a.status.replace('_', ' ')}.`,
      );
    return a;
  }

  private async decided(
    a: Advert,
    staffId: string,
    what: string,
    heading: string,
    message: string,
  ) {
    await this.log(staffId, `advert ${a.reference} ${what}`);
    await this.email(a, heading, message);
  }

  private log(staffId: string, action: string) {
    return this.securityRepo.insert({
      platformAdminId: staffId,
      actorId: staffId,
      action: action.slice(0, 250),
    });
  }

  // To the admin who submitted it, from Discuva's own mail.
  private async email(a: Advert, heading: string, message: string) {
    const tenant = await this.tenantRepo.findOne({
      where: { id: a.tenantId },
      select: { id: true, schemaName: true },
    });
    if (!tenant) return;
    await runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId: tenant.id, schemaName: tenant.schemaName },
      async () => {
        const admin = await this.adminRepo.findOne({
          where: { id: a.submittedBy },
          relations: ['member'],
        });
        if (!admin?.member?.email) return;
        this.utility.sendSystemEmailWithTemplate(
          admin.member.email,
          heading,
          'admin-security-notice',
          {
            name: admin.member.firstname ?? 'Admin',
            heading,
            message,
          },
        );
      },
    ).catch((err: Error) =>
      this.logger.warn(`Advert email not sent: ${err.message}`),
    );
  }
}
