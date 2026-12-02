import { Injectable, Logger } from '@nestjs/common';
import { Cron } from '@nestjs/schedule';
import { InjectRepository } from '@nestjs/typeorm';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { Repository } from 'typeorm';
import { ServiceSession } from '../entity/service-session.entity';
import {
  AUTO_PAUSE_LABEL,
  ServiceSessionService,
} from '../service/service-session.service';
import { ServiceSessionGateway } from '../gateway/service-session.gateway';
import { CacheService } from '../../utility/service/cache.service';
import { SchedulerGateService } from '../../tenant/scheduler-gate/scheduler-gate.service';
import { ReminderSettingsService } from '../../reminder-settings/service/reminder-settings.service';
import { ReminderSettingKey } from '../../reminder-settings/enum/reminder-setting-key.enum';

const AUTO_END_LOCK = 'lock:programme-auto-end';
const MINUTE_MS = 60_000;
const DEFAULT_MINUTES = 60;
const HOUR_MS = 3_600_000;
const RECHECK_OPEN_SCREEN_MS = 15 * MINUTE_MS;
// A screen left open on a TV mustn't keep a session alive for days.
const OPEN_SCREEN_LIMIT_MS = 12 * HOUR_MS;
// Even with auto-end switched off, nothing stays live past this.
const HARD_STOP_MS = 12 * HOUR_MS;

// Ends sessions nobody finished. A service running late isn't cut off: the clock counts from the later of its
// planned end and the last action, and waits while a live screen is open. Sleeps until the next one is due.
@Injectable()
export class ProgrammeAutoEndScheduler {
  private readonly logger = new Logger(ProgrammeAutoEndScheduler.name);

  constructor(
    @InjectRepository(ServiceSession)
    private readonly sessionRepo: Repository<ServiceSession>,
    private readonly sessions: ServiceSessionService,
    private readonly gateway: ServiceSessionGateway,
    private readonly settings: ReminderSettingsService,
    private readonly cacheService: CacheService,
    private readonly gate: SchedulerGateService,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
  ) {}

  // Every 5 minutes, but the gate only does database work for a church when something is due.
  @Cron('*/5 * * * *')
  async endForgottenSessions(): Promise<void> {
    if (!(await this.cacheService.acquireLock(AUTO_END_LOCK, 270))) return;
    try {
      await this.gate.forEachDueTenant(
        'programme-auto-end',
        this.txHost,
        this.logger,
        () => this.runAutoEnd(),
      );
    } finally {
      this.cacheService.releaseLock(AUTO_END_LOCK);
    }
  }

  // Counted from the later of the planned end and the last change: ask at a third of the church's
  // setting, pause at two thirds, end at the setting. Switched off, it still ends after 12 hours.
  async runAutoEnd(now = new Date()): Promise<Date | null> {
    const { enabled, thresholds } = await this.settings.getConfig(
      ReminderSettingKey.PROGRAMME_AUTO_END,
    );
    const graceMs = enabled
      ? (thresholds[0] ?? DEFAULT_MINUTES) * MINUTE_MS
      : HARD_STOP_MS;
    const rows = (await this.sessionRepo.query(
      `SELECT s.session_code, ss.end_time AS planned_end, GREATEST(ss.end_time,
         (SELECT max(a.created_at) FROM service_action_entries a
           WHERE a.session_id = s.id AND a.actor_label IS DISTINCT FROM $1)) AS active_until
       FROM service_sessions s
       JOIN service_programmes p ON p.id = s.programme_id
       JOIN service_slots ss ON ss.id = p.service_slot_id
       WHERE s.status = 'LIVE'`,
      [AUTO_PAUSE_LABEL],
    )) as { session_code: string; planned_end: Date; active_until: Date }[];
    let next: number | null = null;
    const wake = (at: number) => {
      next = next === null ? at : Math.min(next, at);
    };
    for (const row of rows) {
      const lastActive = new Date(row.active_until).getTime();
      const endAt = lastActive + graceMs;
      const times = {
        plannedEndAt: new Date(row.planned_end).toISOString(),
        pauseAt: new Date(lastActive + (graceMs * 2) / 3).toISOString(),
        endAt: new Date(endAt).toISOString(),
      };
      try {
        if (enabled && now.getTime() < endAt) {
          const askAt = lastActive + graceMs / 3;
          const pauseAt = lastActive + (graceMs * 2) / 3;
          if (now.getTime() < askAt) {
            wake(askAt);
            continue;
          }
          const changed =
            now.getTime() < pauseAt
              ? await this.sessions.askStillRunning(row.session_code, times)
              : await this.sessions.autoPause(row.session_code, times);
          if (changed)
            this.gateway.broadcastState(
              row.session_code,
              await this.sessions.getState(row.session_code),
            );
          wake(now.getTime() < pauseAt ? pauseAt : endAt);
          continue;
        }
        if (now.getTime() < endAt) {
          wake(endAt);
          continue;
        }
        if (
          enabled &&
          now.getTime() - lastActive < OPEN_SCREEN_LIMIT_MS &&
          (await this.gateway.hasOpenScreens(row.session_code))
        ) {
          wake(now.getTime() + RECHECK_OPEN_SCREEN_MS);
          continue;
        }
        // Dated when it should have ended, so a report doesn't show a service lasting days.
        await this.sessions.end(
          row.session_code,
          null,
          'Ended automatically',
          new Date(endAt),
        );
        this.gateway.broadcastState(
          row.session_code,
          await this.sessions.getState(row.session_code),
        );
        this.logger.log(`Auto-ended forgotten session ${row.session_code}`);
      } catch (err) {
        this.logger.error(
          `Failed to auto-end session ${row.session_code}: ${(err as Error).message}`,
        );
      }
    }
    return next === null ? null : new Date(next);
  }
}
