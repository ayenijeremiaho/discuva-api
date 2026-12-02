import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { ClsService } from 'nestjs-cls';
import { Repository } from 'typeorm';
import { CacheService } from '../../utility/service/cache.service';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { ConnectionHealth } from '../entity/connection-health.entity';
import {
  CONNECTION_HEALTH_QUEUE,
  ConnectionKind,
  ConnectionReminderJob,
  ConnectionStatus,
  OUTAGE_CHURCHES,
  OUTAGE_WINDOW_SECONDS,
  SUCCESS_WRITE_SECONDS,
  EXPIRY_WARNING_DAYS,
} from '../connection-health.constants';
import {
  classifyConnectionError,
  plainReason,
} from '../util/classify-connection-error';
import { ConnectionAlertService } from './connection-alert.service';
import { nextReminderDelay } from '../util/next-reminder';

export interface ConnectionTarget {
  tenantId?: string;
  ref?: string;
  provider?: string | null;
  label?: string | null;
  // Only key/login problems count (e.g. a social post rejected for its content says nothing about the account).
  configOnly?: boolean;
}

// since: when it broke, so held work from then on can be redone.
type Recovered = (
  tenantId: string,
  ref: string,
  since: Date | null,
) => Promise<void> | void;

const STATUS_TTL = 7 * 24 * 3600;
// Cached only: failing because the provider is down, so features stay on and recover on their own.
const PROVIDER_DOWN = 'provider_down';
type CachedStatus = ConnectionStatus | typeof PROVIDER_DOWN;

@Injectable()
export class ConnectionHealthService {
  private readonly logger = new Logger(ConnectionHealthService.name);
  private readonly recoveredHooks = new Map<ConnectionKind, Recovered[]>();

  constructor(
    @InjectRepository(ConnectionHealth)
    private readonly repo: Repository<ConnectionHealth>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectQueue(CONNECTION_HEALTH_QUEUE)
    private readonly queue: Queue<ConnectionReminderJob>,
    private readonly cache: CacheService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly alerts: ConnectionAlertService,
  ) {}

  // Features that paused (held emails, ticket sales) restart from here.
  onRecovered(kind: ConnectionKind, hook: Recovered): void {
    this.recoveredHooks.set(kind, [
      ...(this.recoveredHooks.get(kind) ?? []),
      hook,
    ]);
  }

  // Never throws: health tracking must not break the send it watches.
  succeeded(kind: ConnectionKind, target: ConnectionTarget = {}): void {
    this.run(() => this.recordSuccess(kind, target));
  }

  failed(
    kind: ConnectionKind,
    err: unknown,
    target: ConnectionTarget = {},
  ): void {
    this.run(() => this.recordFailure(kind, err, target));
  }

  warn(
    kind: ConnectionKind,
    problem: string,
    target: ConnectionTarget = {},
  ): void {
    this.run(() => this.recordWarning(kind, problem, target));
  }

  // New keys saved and checked by the church: treat as fixed.
  fixed(kind: ConnectionKind, target: ConnectionTarget = {}): void {
    this.run(async () => {
      const t = this.target(target);
      if (t) await this.recover(kind, t.tenantId, t.ref, target);
    });
  }

  // A login that can't renew itself: warn a week before it runs out.
  expiresAt(
    kind: ConnectionKind,
    expiresAt: Date | null,
    target: ConnectionTarget = {},
  ): void {
    this.run(async () => {
      const t = this.target(target);
      if (!t) return;
      await this.repo.query(
        `INSERT INTO connection_health (tenant_id, kind, ref, provider, label, expires_at)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT (tenant_id, kind, ref) DO UPDATE SET expires_at = EXCLUDED.expires_at,
           provider = COALESCE(EXCLUDED.provider, connection_health.provider),
           label = COALESCE(EXCLUDED.label, connection_health.label),
           status = CASE WHEN connection_health.status = 'warning' THEN 'working' ELSE connection_health.status END,
           problem = CASE WHEN connection_health.status = 'warning' THEN NULL ELSE connection_health.problem END,
           updated_at = now()`,
        [
          t.tenantId,
          kind,
          t.ref,
          target.provider ?? null,
          target.label ?? null,
          expiresAt,
        ],
      );
      this.cache.delGlobal(this.statusKey(t.tenantId, kind, t.ref));
      if (!expiresAt) return;
      const delay =
        expiresAt.getTime() - EXPIRY_WARNING_DAYS * 86_400_000 - Date.now();
      await this.queue.add(
        {
          tenantId: t.tenantId,
          kind,
          ref: t.ref,
          type: 'expiry',
          expiresAt: expiresAt.toISOString(),
        },
        {
          delay: Math.max(delay, 0),
          jobId: `expiry:${t.tenantId}:${kind}:${t.ref}:${expiresAt.getTime()}`,
          removeOnComplete: true,
          removeOnFail: true,
        },
      );
    });
  }

  // Connection removed by the church: nothing left to watch.
  removed(kind: ConnectionKind, target: ConnectionTarget = {}): void {
    this.run(async () => {
      const t = this.target(target);
      if (!t) return;
      await this.repo.delete({ tenantId: t.tenantId, kind, ref: t.ref });
      this.cache.delGlobal(this.statusKey(t.tenantId, kind, t.ref));
    });
  }

  // Gate for features that depend on a connection; one Redis read when warm.
  async isUsable(
    kind: ConnectionKind,
    target: ConnectionTarget = {},
  ): Promise<boolean> {
    const t = this.target(target);
    if (!t) return true;
    return (
      (await this.status(t.tenantId, kind, t.ref)) !== ConnectionStatus.FAILING
    );
  }

  // Staff nudge from the console: tell the church again now, without waiting for the morning.
  async remindNow(id: string): Promise<{ sent: boolean }> {
    const row = await this.repo.findOneBy({ id });
    if (!row || row.status === ConnectionStatus.WORKING) return { sent: false };
    if (row.status === ConnectionStatus.WARNING) await this.alerts.warning(row);
    else await this.alerts.reminder(row);
    return { sent: true };
  }

  async forTenant(tenantId: string): Promise<ConnectionHealth[]> {
    return this.repo.find({ where: { tenantId } });
  }

  async status(
    tenantId: string,
    kind: ConnectionKind,
    ref = '',
  ): Promise<CachedStatus> {
    const key = this.statusKey(tenantId, kind, ref);
    const cached = await this.cache.getGlobal<CachedStatus>(key);
    if (cached) return cached;
    const row = await this.repo.findOne({
      where: { tenantId, kind, ref },
      select: { id: true, status: true, providerDown: true },
    });
    const status: CachedStatus =
      row?.providerDown && row.status === ConnectionStatus.FAILING
        ? PROVIDER_DOWN
        : (row?.status ?? ConnectionStatus.WORKING);
    this.cache.setGlobal(key, status, STATUS_TTL);
    return status;
  }

  private async recordSuccess(
    kind: ConnectionKind,
    target: ConnectionTarget,
  ): Promise<void> {
    const t = this.target(target);
    if (!t) return;
    const current = await this.status(t.tenantId, kind, t.ref);
    if (current === ConnectionStatus.FAILING || current === PROVIDER_DOWN) {
      await this.recover(kind, t.tenantId, t.ref, target);
      return;
    }
    const due = await this.cache.setGlobalIfAbsent(
      `conn-ok:${t.tenantId}:${kind}:${t.ref}`,
      SUCCESS_WRITE_SECONDS,
    );
    if (!due) return;
    await this.repo.query(
      `INSERT INTO connection_health (tenant_id, kind, ref, provider, label, last_success_at)
       VALUES ($1, $2, $3, $4, $5, now())
       ON CONFLICT (tenant_id, kind, ref) DO UPDATE SET
         last_success_at = now(),
         provider = COALESCE(EXCLUDED.provider, connection_health.provider),
         label = COALESCE(EXCLUDED.label, connection_health.label),
         updated_at = now()`,
      [t.tenantId, kind, t.ref, target.provider ?? null, target.label ?? null],
    );
  }

  private async recordFailure(
    kind: ConnectionKind,
    err: unknown,
    target: ConnectionTarget,
  ): Promise<void> {
    const t = this.target(target);
    if (!t) return;
    const errorClass = classifyConnectionError(err);
    if (errorClass === 'ignore') return;
    if (target.configOnly && errorClass !== 'config') return;
    const providerDown =
      errorClass === 'provider' &&
      !!target.provider &&
      (await this.outage(target.provider, t.tenantId));
    const rows: { previous: string | null }[] = await this.repo.query(
      `WITH prev AS (
         SELECT status FROM connection_health WHERE tenant_id = $1 AND kind = $2 AND ref = $3
       )
       INSERT INTO connection_health
         (tenant_id, kind, ref, provider, label, status, problem, last_failure_at, failing_since, provider_down)
       VALUES ($1, $2, $3, $4, $5, 'failing', $6, now(), now(), $7)
       ON CONFLICT (tenant_id, kind, ref) DO UPDATE SET
         status = 'failing',
         problem = EXCLUDED.problem,
         last_failure_at = now(),
         failing_since = COALESCE(connection_health.failing_since, now()),
         provider_down = EXCLUDED.provider_down,
         provider = COALESCE(EXCLUDED.provider, connection_health.provider),
         label = COALESCE(EXCLUDED.label, connection_health.label),
         updated_at = now()
       RETURNING (SELECT status FROM prev) AS previous`,
      [
        t.tenantId,
        kind,
        t.ref,
        target.provider ?? null,
        target.label ?? null,
        plainReason(err),
        providerDown,
      ],
    );
    this.cache.setGlobal(
      this.statusKey(t.tenantId, kind, t.ref),
      providerDown ? PROVIDER_DOWN : ConnectionStatus.FAILING,
      STATUS_TTL,
    );
    if (rows[0]?.previous === ConnectionStatus.FAILING) return;
    const row = await this.repo.findOneBy({
      tenantId: t.tenantId,
      kind,
      ref: t.ref,
    });
    if (!row) return;
    await this.alerts.problem(row);
    await this.scheduleReminder(t.tenantId, kind, t.ref);
  }

  private async recordWarning(
    kind: ConnectionKind,
    problem: string,
    target: ConnectionTarget,
  ): Promise<void> {
    const t = this.target(target);
    if (!t) return;
    const current = await this.status(t.tenantId, kind, t.ref);
    if (current !== ConnectionStatus.WORKING) {
      // Already warned (or broken): keep the newest wording without telling anyone again.
      if (current === ConnectionStatus.WARNING)
        await this.repo.update(
          { tenantId: t.tenantId, kind, ref: t.ref },
          { problem },
        );
      return;
    }
    await this.repo.query(
      `INSERT INTO connection_health (tenant_id, kind, ref, provider, label, status, problem)
       VALUES ($1, $2, $3, $4, $5, 'warning', $6)
       ON CONFLICT (tenant_id, kind, ref) DO UPDATE SET
         status = 'warning', problem = EXCLUDED.problem, updated_at = now()`,
      [
        t.tenantId,
        kind,
        t.ref,
        target.provider ?? null,
        target.label ?? null,
        problem,
      ],
    );
    this.cache.setGlobal(
      this.statusKey(t.tenantId, kind, t.ref),
      ConnectionStatus.WARNING,
      STATUS_TTL,
    );
    const row = await this.repo.findOneBy({
      tenantId: t.tenantId,
      kind,
      ref: t.ref,
    });
    if (row) await this.alerts.warning(row);
  }

  private async recover(
    kind: ConnectionKind,
    tenantId: string,
    ref: string,
    target: ConnectionTarget,
  ): Promise<void> {
    const result = await this.repo.query(
      `WITH prev AS (
         SELECT failing_since FROM connection_health WHERE tenant_id = $1 AND kind = $2 AND ref = $3
       )
       UPDATE connection_health SET status = 'working', problem = NULL, failing_since = NULL,
         provider_down = false, reminders_sent = 0, last_success_at = now(),
         provider = COALESCE($4, provider), label = COALESCE($5, label), updated_at = now()
       WHERE tenant_id = $1 AND kind = $2 AND ref = $3 AND status <> 'working'
       RETURNING (SELECT failing_since FROM prev) AS since`,
      [tenantId, kind, ref, target.provider ?? null, target.label ?? null],
    );
    this.cache.setGlobal(
      this.statusKey(tenantId, kind, ref),
      ConnectionStatus.WORKING,
      STATUS_TTL,
    );
    const rows: { since: Date | null }[] = Array.isArray(result?.[0])
      ? result[0]
      : (result ?? []);
    if (!rows.length) return;
    const since = rows[0].since ? new Date(rows[0].since) : null;
    for (const hook of this.recoveredHooks.get(kind) ?? []) {
      await Promise.resolve(hook(tenantId, ref, since)).catch((err: Error) =>
        this.logger.warn(`Recovery step for ${kind} failed: ${err.message}`),
      );
    }
  }

  // Counts each church once per provider inside the window.
  private async outage(provider: string, tenantId: string): Promise<boolean> {
    const first = await this.cache.setGlobalIfAbsent(
      `conn-outage-seen:${provider}:${tenantId}`,
      OUTAGE_WINDOW_SECONDS,
    );
    const key = `conn-outage:${provider}`;
    const count = first
      ? await this.cache.incrGlobal(key, OUTAGE_WINDOW_SECONDS)
      : ((await this.cache.getGlobal<number>(key)) ?? 0);
    return count >= OUTAGE_CHURCHES;
  }

  async scheduleReminder(
    tenantId: string,
    kind: ConnectionKind,
    ref: string,
  ): Promise<void> {
    const tenant = await this.tenantRepo.findOne({
      where: { id: tenantId },
      select: { id: true, timezone: true },
    });
    const delay = nextReminderDelay(new Date(), tenant?.timezone);
    await this.queue.add(
      { tenantId, kind, ref },
      {
        delay,
        jobId: `remind:${tenantId}:${kind}:${ref}:${Date.now() + delay}`,
        removeOnComplete: true,
        removeOnFail: true,
      },
    );
  }

  private target(
    target: ConnectionTarget,
  ): { tenantId: string; ref: string } | null {
    const tenantId =
      target.tenantId ??
      (this.cls.isActive() ? this.cls.get('tenantId') : undefined);
    if (!tenantId) return null;
    return { tenantId, ref: target.ref ?? '' };
  }

  private statusKey(
    tenantId: string,
    kind: ConnectionKind,
    ref: string,
  ): string {
    return `conn-status:${tenantId}:${kind}:${ref}`;
  }

  private run(fn: () => Promise<void>): void {
    fn().catch((err: Error) =>
      this.logger.warn(`Connection health not recorded: ${err.message}`),
    );
  }
}
