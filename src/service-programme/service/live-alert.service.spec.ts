import { LiveAlertService } from './live-alert.service';
import { ServiceSessionStatusEnum } from '../enum/service-session-status.enum';
import { PushNotificationKey } from '../../notification-catalogue/push-catalogue';

const NOW = Date.UTC(2026, 11, 2, 21, 0, 0);

function stateOf(opts: {
  position?: number;
  elapsedSeconds?: number;
  paused?: boolean;
  pausedMinutesAgo?: number;
  status?: ServiceSessionStatusEnum;
}) {
  const startedAt = NOW - (opts.elapsedSeconds ?? 0) * 1000;
  return {
    anchor: {
      currentSlotPosition: opts.position ?? 0,
      slotStartedAt: startedAt,
      slotBaseSeconds: 0,
      status: ServiceSessionStatusEnum.LIVE,
      isPaused: !!opts.paused,
      pausedAt: opts.paused
        ? NOW - (opts.pausedMinutesAgo ?? 0) * 60_000
        : null,
    },
    session: {
      id: 'sess-1',
      sessionCode: 'SVC-1',
      status: opts.status ?? ServiceSessionStatusEnum.LIVE,
      programme: { serviceSlot: { name: 'Night Service' } },
      sessionSlots: [
        {
          id: 's0',
          position: 0,
          adjustedAllocatedMinutes: null,
          overriddenTopic: null,
          programmeSlot: {
            topic: 'Prayer',
            allocatedMinutes: 10,
            member: { id: 'm-prayer' },
          },
        },
        {
          id: 's1',
          position: 1,
          adjustedAllocatedMinutes: null,
          overriddenTopic: null,
          programmeSlot: {
            topic: 'Worship',
            allocatedMinutes: 15,
            member: null,
            department: { id: 'choir' },
          },
        },
      ],
    },
    effectiveSlots: [],
    cautionThresholdRatio: 0.25,
  } as never;
}

describe('LiveAlertService', () => {
  const job = { remove: jest.fn().mockResolvedValue(undefined) };
  const queue = {
    getJob: jest.fn().mockResolvedValue(job),
    add: jest.fn().mockResolvedValue(undefined),
  };
  const dispatch = { notifyMember: jest.fn().mockResolvedValue(undefined) };
  const departments = {
    findMemberIdsInDepartment: jest.fn().mockResolvedValue(['c1', 'c2']),
  };
  const sent = new Set<string>();
  const cache = {
    setGlobalIfAbsent: jest.fn(async (key: string) => {
      if (sent.has(key)) return false;
      sent.add(key);
      return true;
    }),
  };
  const cls = {
    get: jest.fn((k: string) => (k === 'tenantId' ? 't1' : 'church_t1')),
    isActive: () => true,
    getId: () => 'req-1',
  };
  const qb = {
    select: jest.fn().mockReturnThis(),
    leftJoin: jest.fn().mockReturnThis(),
    where: jest.fn().mockReturnThis(),
    andWhere: jest.fn().mockReturnThis(),
    getRawMany: jest.fn().mockResolvedValue([{ memberId: 'fd-1' }]),
  };
  const workers = { createQueryBuilder: jest.fn().mockReturnValue(qb) };
  const alerts = new LiveAlertService(
    queue as never,
    dispatch as never,
    departments as never,
    cache as never,
    cls as never,
    workers as never,
  );
  const sentKeys = () =>
    dispatch.notifyMember.mock.calls.map((c) => c[0].push.key);

  beforeEach(() => {
    jest.clearAllMocks();
    sent.clear();
    jest.useFakeTimers({ now: NOW });
  });
  afterEach(() => jest.useRealTimers());

  it("tells who's on and who's next when an item starts, linking to their countdown", async () => {
    await alerts.afterChange(stateOf({}), 'SESSION_STARTED');
    expect(dispatch.notifyMember).toHaveBeenCalledWith(
      expect.objectContaining({
        push: expect.objectContaining({
          memberIds: ['m-prayer'],
          key: PushNotificationKey.LIVE_YOU_ARE_ON,
          url: '/my-assignment/SVC-1',
          vars: expect.objectContaining({ item: 'Prayer', minutes: 10 }),
        }),
      }),
    );
    expect(dispatch.notifyMember).toHaveBeenCalledWith(
      expect.objectContaining({
        push: expect.objectContaining({
          memberIds: ['c1', 'c2'],
          key: PushNotificationKey.LIVE_YOU_ARE_NEXT,
        }),
      }),
    );
  });

  it('sets one timer for 2 minutes before time is up', async () => {
    await alerts.afterChange(stateOf({ elapsedSeconds: 60 }), 'TIME_ADJUSTED');
    expect(job.remove).toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith(
      'due',
      expect.objectContaining({ sessionCode: 'SVC-1' }),
      expect.objectContaining({ jobId: 'live-alert:t1:SVC-1', delay: 420_000 }),
    );
    expect(dispatch.notifyMember).not.toHaveBeenCalled();
  });

  it('sends 2 minutes left, then time up, then tells the front desk it is over, each once', async () => {
    await alerts.sendDue(stateOf({ elapsedSeconds: 8 * 60 + 5 }), NOW);
    await alerts.sendDue(stateOf({ elapsedSeconds: 8 * 60 + 30 }), NOW);
    expect(sentKeys()).toEqual([PushNotificationKey.LIVE_TIME_ALMOST_UP]);
    await alerts.sendDue(stateOf({ elapsedSeconds: 10 * 60 }), NOW);
    await alerts.sendDue(stateOf({ elapsedSeconds: 13 * 60 }), NOW);
    expect(sentKeys()).toEqual([
      PushNotificationKey.LIVE_TIME_ALMOST_UP,
      PushNotificationKey.LIVE_TIME_UP,
      PushNotificationKey.LIVE_ITEM_OVER,
    ]);
    expect(dispatch.notifyMember.mock.calls[2][0].push).toEqual(
      expect.objectContaining({
        memberIds: ['fd-1'],
        url: '/front-desk-session',
      }),
    );
  });

  it('waits 10 minutes on a pause, then tells the front desk', async () => {
    await alerts.sendDue(stateOf({ paused: true, pausedMinutesAgo: 4 }), NOW);
    expect(queue.add).toHaveBeenCalledWith(
      'due',
      expect.anything(),
      expect.objectContaining({ delay: 6 * 60_000 }),
    );
    await alerts.sendDue(stateOf({ paused: true, pausedMinutesAgo: 10 }), NOW);
    expect(sentKeys()).toEqual([PushNotificationKey.LIVE_PAUSE_LEFT_ON]);
  });

  it('stops everything once the service ends', async () => {
    await alerts.afterChange(
      stateOf({ status: ServiceSessionStatusEnum.COMPLETED }),
      'SESSION_ENDED',
    );
    expect(job.remove).toHaveBeenCalled();
    expect(queue.add).not.toHaveBeenCalled();
    expect(dispatch.notifyMember).not.toHaveBeenCalled();
  });
});
