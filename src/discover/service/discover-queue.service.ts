import { Injectable } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { ClsService } from 'nestjs-cls';
import { In, IsNull, Not, Repository } from 'typeorm';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { OrganisationTypeEnum } from '../../tenant/enum/organisation-type.enum';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { afterCommit } from '../../tenant/utility/after-commit';
import { CacheService } from '../../utility/service/cache.service';
import { PlatformSettingsService } from '../../platform-admin/service/platform-settings.service';
import { PlatformSettingKey } from '../../platform-admin/enum/platform-setting-key.enum';
import {
  AccountMode,
  DiscuvaAccountService,
} from '../../discuva-account/service/discuva-account.service';
import {
  DISCOVER_QUEUE,
  DISCOVER_REBUILD_DELAY_MS,
  DiscoverJob,
} from '../discover.constants';

export const LISTABLE_TYPES = [
  OrganisationTypeEnum.CHURCH,
  OrganisationTypeEnum.GROUP,
];

// When Discover listings are rebuilt: after a church's edits settle, or straight away on verification and switch-on.
@Injectable()
export class DiscoverQueueService {
  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectQueue(DISCOVER_QUEUE)
    private readonly queue: Queue<DiscoverJob>,
    private readonly cache: CacheService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly settings: PlatformSettingsService,
    private readonly accounts: DiscuvaAccountService,
  ) {}

  async off(): Promise<boolean> {
    return (
      (await this.settings.getNumber(PlatformSettingKey.DISCOVER_MODE)) ===
      AccountMode.OFF
    );
  }

  async isOnFor(tenantId?: string): Promise<boolean> {
    return this.accounts.readModeOn(PlatformSettingKey.DISCOVER_MODE, tenantId);
  }

  // Any save that changes what a listing shows; at Off this is one cached read, and later saves inside the wait cost one Redis check.
  changed(): Promise<void> {
    return this.changedFor(this.cls.get('tenantId'));
  }

  async changedFor(tenantId: string | undefined): Promise<void> {
    if (!tenantId || (await this.off()) || !(await this.isOnFor(tenantId)))
      return;
    if (
      !(await this.cache.acquireLock(
        `discover-mark:${tenantId}`,
        DISCOVER_REBUILD_DELAY_MS / 1000,
      ))
    )
      return;
    await this.add(tenantId, DISCOVER_REBUILD_DELAY_MS);
  }

  // Waits for the current request's commit, so the rebuild reads what was just saved.
  async rebuildNow(tenantId: string): Promise<void> {
    if (await this.off()) return;
    afterCommit(this.cls, () => this.add(tenantId, 0));
  }

  // Switching Discover on (or widening it) builds every church that could be listed, once.
  async switchChanged(previous: number, next: number): Promise<number> {
    if (next <= previous || next === AccountMode.OFF) return 0;
    const tenants = await this.tenantRepo.find({
      where: {
        isActive: true,
        archivedAt: IsNull(),
        closedAt: IsNull(),
        verifiedAt: Not(IsNull()),
        orgType: In(LISTABLE_TYPES),
      },
      select: { id: true },
    });
    let queued = 0;
    for (const t of tenants) {
      if (!(await this.isOnFor(t.id))) continue;
      await this.add(t.id, 0);
      queued++;
    }
    return queued;
  }

  private async add(tenantId: string, delay: number): Promise<void> {
    const jobId = `listing:${tenantId}`;
    // The same id is already booked for later (a burst of edits): an immediate rebuild moves it up instead.
    if (delay === 0) {
      const booked = await this.queue.getJob(jobId);
      if (booked && (await booked.isDelayed())) {
        await booked.promote();
        return;
      }
    }
    await this.queue.add(
      { kind: 'listing', tenantId },
      {
        jobId,
        delay,
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }
}
