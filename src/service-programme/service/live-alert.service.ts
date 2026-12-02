import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { ClsService } from 'nestjs-cls';
import { Repository } from 'typeorm';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { buildJobEnvelope } from '../../tenant/utility/job-envelope';
import { CacheService } from '../../utility/service/cache.service';
import { NotificationDispatchService } from '../../utility/service/notification-dispatch.service';
import { EmailCategory } from '../../utility/email-provider/email-category.enum';
import { PushNotificationKey } from '../../notification-catalogue/push-catalogue';
import { DepartmentAccessService } from '../../department/service/department-access.service';
import { DepartmentCapability } from '../../department/enums/department-capability.enum';
import { WorkerProfile } from '../../member/entity/worker-profile.entity';
import { WorkerStatusEnum } from '../../member/enums/worker-status.enum';
import { ServiceSessionSlot } from '../entity/service-session-slot.entity';
import { ServiceSessionStatusEnum } from '../enum/service-session-status.enum';
import { ServiceSlotTypeLabels } from '../enum/service-slot-type.enum';
import type {
  SessionAnchor,
  SessionStatePayload,
} from './service-session.service';

export const LIVE_ALERTS_QUEUE = 'live-service-alerts';
const SENT_TTL_SECONDS = 2 * 86400;
const ALMOST_UP_SECONDS = 120;
const OVER_SECONDS = 180;
const PAUSE_LEFT_ON_MS = 10 * 60_000;
// The item changed: whoever is on now, and whoever is next, hear about it.
const ITEM_CHANGES = new Set([
  'SESSION_STARTED',
  'ADVANCE_SLOT',
  'REWIND_SLOT',
  'SLOTS_REORDERED',
  'SLOT_ADDED',
  'SLOT_OVERRIDE',
  'SESSION_REOPENED',
]);

type Kind = 'on' | 'next' | 'almost' | 'up' | 'over' | 'paused';

export interface LiveAlertJobData {
  sessionCode: string;
  tenantId?: string;
  schemaName?: string;
}

// Push during a live service. Item changes are sent as they happen; the timed ones
// (2 minutes left, time's up, over, pause left on) come from one delayed job per service,
// moved whenever the clock changes, so nothing polls.
@Injectable()
export class LiveAlertService {
  private readonly logger = new Logger(LiveAlertService.name);

  constructor(
    @InjectQueue(LIVE_ALERTS_QUEUE) private readonly queue: Queue,
    private readonly dispatch: NotificationDispatchService,
    private readonly departments: DepartmentAccessService,
    private readonly cache: CacheService,
    private readonly cls: ClsService<AppClsStore>,
    @InjectRepository(WorkerProfile)
    private readonly workerProfiles: Repository<WorkerProfile>,
  ) {}

  async afterChange(state: SessionStatePayload, action: string): Promise<void> {
    const code = state.session.sessionCode;
    if (
      state.session.status !== ServiceSessionStatusEnum.LIVE ||
      action === 'SESSION_ENDED'
    )
      return this.cancel(code);
    if (ITEM_CHANGES.has(action)) await this.announceItems(state);
    await this.sendDue(state);
  }

  async cancel(sessionCode: string): Promise<void> {
    const job = await this.queue.getJob(this.jobId(sessionCode));
    await job?.remove().catch(() => undefined);
  }

  // The delayed job: whatever is due now goes out, then the next one is set.
  async sendDue(state: SessionStatePayload, now = Date.now()): Promise<void> {
    const { session, anchor } = state;
    const current = this.slotAt(state, anchor.currentSlotPosition);
    if (!current) return this.cancel(session.sessionCode);
    const allocated = this.allocatedSeconds(current);
    const elapsed = elapsedSeconds(anchor, now);
    const service = this.serviceName(state);
    const item = itemName(current);

    if (anchor.isPaused && anchor.pausedAt) {
      if (now - anchor.pausedAt >= PAUSE_LEFT_ON_MS)
        await this.once(state, current, 'paused', await this.frontDesk(), {
          key: PushNotificationKey.LIVE_PAUSE_LEFT_ON,
          vars: { service_name: service },
        });
      else
        return this.setTimer(
          session.sessionCode,
          anchor.pausedAt + PAUSE_LEFT_ON_MS - now,
        );
      return this.cancel(session.sessionCode);
    }

    if (allocated <= 0) return this.cancel(session.sessionCode);
    const people = () => this.peopleOn(current);
    if (
      allocated >= 2 * ALMOST_UP_SECONDS &&
      elapsed >= allocated - ALMOST_UP_SECONDS &&
      elapsed < allocated
    )
      await this.once(state, current, 'almost', await people(), {
        key: PushNotificationKey.LIVE_TIME_ALMOST_UP,
        vars: { item },
      });
    if (elapsed >= allocated)
      await this.once(state, current, 'up', await people(), {
        key: PushNotificationKey.LIVE_TIME_UP,
        vars: {
          item,
          minutes: Math.round(allocated / 60),
          service_name: service,
        },
      });
    if (elapsed >= allocated + OVER_SECONDS)
      await this.once(state, current, 'over', await this.frontDesk(), {
        key: PushNotificationKey.LIVE_ITEM_OVER,
        vars: {
          item,
          over: Math.floor((elapsed - allocated) / 60),
          service_name: service,
        },
      });

    const next = [
      allocated >= 2 * ALMOST_UP_SECONDS ? allocated - ALMOST_UP_SECONDS : null,
      allocated,
      allocated + OVER_SECONDS,
    ].find((at) => at !== null && at > elapsed);
    if (next === undefined || next === null)
      return this.cancel(session.sessionCode);
    await this.setTimer(session.sessionCode, (next - elapsed) * 1000);
  }

  private async announceItems(state: SessionStatePayload): Promise<void> {
    const position = state.anchor.currentSlotPosition;
    const current = this.slotAt(state, position);
    if (!current) return;
    const service = this.serviceName(state);
    await this.once(state, current, 'on', await this.peopleOn(current), {
      key: PushNotificationKey.LIVE_YOU_ARE_ON,
      vars: {
        item: itemName(current),
        minutes: Math.round(this.allocatedSeconds(current) / 60),
        service_name: service,
      },
    });
    const next = this.slotAt(state, position + 1);
    if (next)
      await this.once(state, next, 'next', await this.peopleOn(next), {
        key: PushNotificationKey.LIVE_YOU_ARE_NEXT,
        vars: {
          item: itemName(next),
          current_item: itemName(current),
          service_name: service,
        },
      });
  }

  // Each alert goes once per item and kind, however often the clock moves.
  private async once(
    state: SessionStatePayload,
    slot: ServiceSessionSlot,
    kind: Kind,
    memberIds: string[],
    push: { key: PushNotificationKey; vars: Record<string, string | number> },
  ): Promise<void> {
    if (!memberIds.length) return;
    const tenantId = this.cls.get('tenantId');
    const first = await this.cache.setGlobalIfAbsent(
      `live-alert:${tenantId}:${state.session.id}:${slot.id}:${kind}`,
      SENT_TTL_SECONDS,
    );
    if (!first) return;
    const code = state.session.sessionCode;
    const toFrontDesk = kind === 'over' || kind === 'paused';
    await this.dispatch.notifyMember({
      category: EmailCategory.LIVE_SERVICE_ALERTS,
      push: {
        memberIds,
        key: push.key,
        vars: push.vars,
        url: toFrontDesk ? '/front-desk-session' : `/my-assignment/${code}`,
        idempotencyKey: `live:${state.session.id}:${slot.id}:${kind}`,
      },
    });
  }

  // Whoever is putting on the item now; a department's members when the whole team has it.
  private async peopleOn(slot: ServiceSessionSlot): Promise<string[]> {
    const person = slot.overriddenMember?.id ?? slot.programmeSlot?.member?.id;
    if (person) return [person];
    if (slot.overriddenSpeakerName) return [];
    const team = slot.programmeSlot?.department;
    return team ? this.departments.findMemberIdsInDepartment(team.id) : [];
  }

  async frontDesk(): Promise<string[]> {
    const rows = await this.workerProfiles
      .createQueryBuilder('wp')
      .select('wp.member_id', 'memberId')
      .leftJoin('wp.department', 'dept')
      .leftJoin('wp.secondaryDepartment', 'secDept')
      .where('wp.status = :status', { status: WorkerStatusEnum.ACTIVE })
      .andWhere(
        '(:capability = ANY(dept.capabilities) OR :capability = ANY(secDept.capabilities))',
        { capability: DepartmentCapability.FRONT_DESK_OPERATIONS },
      )
      .getRawMany<{ memberId: string }>();
    return [...new Set(rows.map((r) => r.memberId).filter(Boolean))];
  }

  private async setTimer(sessionCode: string, delayMs: number): Promise<void> {
    await this.cancel(sessionCode);
    await this.queue
      .add(
        'due',
        { sessionCode, ...buildJobEnvelope(this.cls) },
        {
          jobId: this.jobId(sessionCode),
          delay: Math.max(1000, Math.ceil(delayMs)),
          attempts: 2,
          removeOnComplete: true,
          removeOnFail: true,
        },
      )
      .catch((err: Error) =>
        this.logger.warn(
          `Live alert timer not set for ${sessionCode}: ${err.message}`,
        ),
      );
  }

  private jobId(sessionCode: string): string {
    return `live-alert:${this.cls.get('tenantId')}:${sessionCode}`;
  }

  private slotAt(state: SessionStatePayload, position: number) {
    return (state.session.sessionSlots ?? []).find(
      (s) => s.position === position,
    );
  }

  private allocatedSeconds(slot: ServiceSessionSlot): number {
    return (
      (slot.adjustedAllocatedMinutes ??
        slot.programmeSlot?.allocatedMinutes ??
        0) * 60
    );
  }

  private serviceName(state: SessionStatePayload): string {
    return state.session.programme?.serviceSlot?.name ?? 'the service';
  }
}

export function itemName(slot: ServiceSessionSlot): string {
  return (
    slot.overriddenTopic ??
    slot.programmeSlot?.topic ??
    ServiceSlotTypeLabels[slot.programmeSlot?.type] ??
    'Your part'
  );
}

export function elapsedSeconds(anchor: SessionAnchor, nowMs: number): number {
  const base =
    anchor.isPaused && anchor.pausedAt
      ? anchor.slotBaseSeconds + (anchor.pausedAt - anchor.slotStartedAt) / 1000
      : anchor.slotBaseSeconds + (nowMs - anchor.slotStartedAt) / 1000;
  return Math.max(0, base);
}
