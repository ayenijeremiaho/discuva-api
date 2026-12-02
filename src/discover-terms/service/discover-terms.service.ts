import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { ClsService } from 'nestjs-cls';
import { DiscoverTerms } from '../../adverts/entity/discover-terms.entity';
import { DiscoverTermsAcceptance } from '../entity/discover-terms-acceptance.entity';
import { CacheService } from '../../utility/service/cache.service';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';

export const TERMS_REQUIRED = 'DISCOVER_TERMS_REQUIRED';
export type TermsVia = 'listing' | 'tickets' | 'giving' | 'advert' | 'banner';

const CURRENT_KEY = 'discover-terms:current';
const acceptedKey = (tenantId: string) => `discover-terms:accepted:${tenantId}`;

export interface Accepted {
  version: number;
  acceptedAt: string;
  acceptedByName: string | null;
}

// Discover terms are accepted once per church per version, at the first switch-on or advert.
@Injectable()
export class DiscoverTermsService {
  constructor(
    @InjectRepository(DiscoverTerms)
    private readonly termsRepo: Repository<DiscoverTerms>,
    @InjectRepository(DiscoverTermsAcceptance)
    private readonly acceptRepo: Repository<DiscoverTermsAcceptance>,
    private readonly cache: CacheService,
    private readonly cls: ClsService<AppClsStore>,
  ) {}

  async current(): Promise<{ version: number; url: string } | null> {
    const hit = await this.cache.getGlobal<
      { version: number; url: string } | 0
    >(CURRENT_KEY);
    if (hit !== undefined) return hit || null;
    const [row] = await this.termsRepo.find({
      select: { version: true, url: true },
      order: { version: 'DESC' },
      take: 1,
    });
    const value = row ? { version: row.version, url: row.url } : null;
    this.cache.setGlobal(CURRENT_KEY, value ?? 0, 3600);
    return value;
  }

  clearCurrent() {
    this.cache.delGlobal(CURRENT_KEY);
  }

  private async latestAccepted(tenantId: string): Promise<Accepted | null> {
    const hit = await this.cache.getGlobal<Accepted | 0>(acceptedKey(tenantId));
    if (hit !== undefined) return hit || null;
    const row = await this.acceptRepo.findOne({
      where: { tenantId },
      select: { version: true, acceptedAt: true, acceptedByName: true },
      order: { version: 'DESC' },
    });
    const value = row
      ? {
          version: row.version,
          acceptedAt: row.acceptedAt.toISOString(),
          acceptedByName: row.acceptedByName,
        }
      : null;
    this.cache.setGlobal(acceptedKey(tenantId), value ?? 0, 3600);
    return value;
  }

  async status(tenantId = this.cls.get('tenantId')) {
    const [terms, accepted] = await Promise.all([
      this.current(),
      this.latestAccepted(tenantId),
    ]);
    return {
      version: terms?.version ?? null,
      url: terms?.url ?? null,
      accepted,
      needed: !!terms && accepted?.version !== terms.version,
    };
  }

  async accept(
    version: number,
    admin: { id: string; name: string | null },
    via: TermsVia,
    tenantId = this.cls.get('tenantId'),
  ) {
    const terms = await this.current();
    if (!terms || version !== terms.version)
      throw new ConflictException({
        message:
          'The Discover terms have changed. Please read and accept the new version.',
        code: TERMS_REQUIRED,
        terms,
      });
    await this.acceptRepo
      .createQueryBuilder()
      .insert()
      .values({
        tenantId,
        version,
        acceptedBy: admin.id,
        acceptedByName: admin.name?.slice(0, 160) ?? null,
        acceptedAt: new Date(),
        via,
      })
      .orIgnore()
      .execute();
    this.cache.delGlobal(acceptedKey(tenantId));
    return this.status(tenantId);
  }

  // Called before something goes public; nothing to accept until the console publishes terms.
  async require(tenantId = this.cls.get('tenantId')) {
    const s = await this.status(tenantId);
    if (s.needed)
      throw new ConflictException({
        message: 'Accept the Discover terms first.',
        code: TERMS_REQUIRED,
        terms: { version: s.version, url: s.url },
      });
  }

  async acceptedCounts(): Promise<Map<number, number>> {
    const rows: { version: number; n: number }[] = await this.acceptRepo.query(
      `SELECT version, count(*)::int AS n FROM discover_terms_acceptances GROUP BY version`,
    );
    return new Map(rows.map((r) => [r.version, r.n]));
  }
}

export const adminName = (admin: {
  id: string;
  member?: { firstname?: string | null; lastname?: string | null } | null;
}) => ({
  id: admin.id,
  name:
    [admin.member?.firstname, admin.member?.lastname]
      .filter(Boolean)
      .join(' ') || null,
});
