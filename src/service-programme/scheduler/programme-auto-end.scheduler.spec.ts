import { ProgrammeAutoEndScheduler } from './programme-auto-end.scheduler';

const NOW = new Date('2026-11-01T12:00:00Z');
const hoursAgo = (h: number) => new Date(NOW.getTime() - h * 3_600_000);
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000);
const row = (code: string, activeUntil: Date) => ({
  session_code: code,
  planned_end: activeUntil,
  active_until: activeUntil,
});

describe('ProgrammeAutoEndScheduler', () => {
  const repo = { query: jest.fn() };
  const sessions = {
    end: jest.fn().mockResolvedValue({}),
    getState: jest.fn().mockResolvedValue({}),
    askStillRunning: jest.fn().mockResolvedValue(true),
    autoPause: jest.fn().mockResolvedValue(true),
  };
  const gateway = {
    hasOpenScreens: jest.fn().mockResolvedValue(false),
    broadcastState: jest.fn(),
  };
  const settings = { getConfig: jest.fn() };
  const scheduler = new ProgrammeAutoEndScheduler(
    repo as never,
    sessions as never,
    gateway as never,
    settings as never,
    {} as never,
    {} as never,
    {} as never,
  );

  beforeEach(() => {
    jest.clearAllMocks();
    settings.getConfig.mockResolvedValue({ enabled: true, thresholds: [60] });
    gateway.hasOpenScreens.mockResolvedValue(false);
  });

  it('leaves a service alone until a third of the grace has passed, and wakes then', async () => {
    repo.query.mockResolvedValue([row('NOW', minutesAgo(10))]);
    const next = await scheduler.runAutoEnd(NOW);
    expect(sessions.askStillRunning).not.toHaveBeenCalled();
    expect(next).toEqual(new Date(minutesAgo(10).getTime() + 20 * 60_000));
  });

  it('asks whether it is still running, then wakes to pause it', async () => {
    repo.query.mockResolvedValue([row('ASK', minutesAgo(25))]);
    const next = await scheduler.runAutoEnd(NOW);
    expect(sessions.askStillRunning).toHaveBeenCalledWith(
      'ASK',
      expect.objectContaining({
        pauseAt: new Date(minutesAgo(25).getTime() + 40 * 60_000).toISOString(),
        endAt: new Date(minutesAgo(25).getTime() + 60 * 60_000).toISOString(),
      }),
    );
    expect(gateway.broadcastState).toHaveBeenCalled();
    expect(next).toEqual(new Date(minutesAgo(25).getTime() + 40 * 60_000));
  });

  it('pauses it when nobody answered, then wakes to end it', async () => {
    repo.query.mockResolvedValue([row('PAUSE', minutesAgo(45))]);
    const next = await scheduler.runAutoEnd(NOW);
    expect(sessions.autoPause).toHaveBeenCalledWith(
      'PAUSE',
      expect.any(Object),
    );
    expect(sessions.end).not.toHaveBeenCalled();
    expect(next).toEqual(new Date(minutesAgo(45).getTime() + 60 * 60_000));
  });

  it("doesn't broadcast when the ask was already sent", async () => {
    sessions.askStillRunning.mockResolvedValueOnce(false);
    repo.query.mockResolvedValue([row('ASKED', minutesAgo(25))]);
    await scheduler.runAutoEnd(NOW);
    expect(gateway.broadcastState).not.toHaveBeenCalled();
  });

  it("doesn't cut off a late service while its screen is open, and checks again soon", async () => {
    repo.query.mockResolvedValue([row('LATE', hoursAgo(3))]);
    gateway.hasOpenScreens.mockResolvedValue(true);
    const next = await scheduler.runAutoEnd(NOW);
    expect(sessions.end).not.toHaveBeenCalled();
    expect(next).toEqual(new Date(NOW.getTime() + 15 * 60_000));
  });

  it('ends a session whose screen was simply left open for too long', async () => {
    repo.query.mockResolvedValue([row('TV', hoursAgo(13))]);
    gateway.hasOpenScreens.mockResolvedValue(true);
    await scheduler.runAutoEnd(NOW);
    expect(sessions.end).toHaveBeenCalledTimes(1);
    expect(gateway.broadcastState).toHaveBeenCalled();
  });

  it('ends a forgotten session, dated when it should have ended', async () => {
    repo.query.mockResolvedValue([row('OLD', hoursAgo(72))]);
    await expect(scheduler.runAutoEnd(NOW)).resolves.toBeNull();
    expect(sessions.end).toHaveBeenCalledWith(
      'OLD',
      null,
      'Ended automatically',
      hoursAgo(71),
    );
  });

  it('does nothing and sleeps when nothing is live', async () => {
    repo.query.mockResolvedValue([]);
    await expect(scheduler.runAutoEnd(NOW)).resolves.toBeNull();
  });

  it('switched off, it never asks or pauses but still ends after 12 hours', async () => {
    settings.getConfig.mockResolvedValue({ enabled: false, thresholds: [60] });
    repo.query.mockResolvedValue([
      row('RECENT', hoursAgo(2)),
      row('DAYS', hoursAgo(30)),
    ]);
    gateway.hasOpenScreens.mockResolvedValue(true);
    const next = await scheduler.runAutoEnd(NOW);
    expect(sessions.askStillRunning).not.toHaveBeenCalled();
    expect(sessions.autoPause).not.toHaveBeenCalled();
    expect(sessions.end).toHaveBeenCalledTimes(1);
    expect(sessions.end).toHaveBeenCalledWith(
      'DAYS',
      null,
      'Ended automatically',
      hoursAgo(18),
    );
    expect(next).toEqual(new Date(hoursAgo(2).getTime() + 12 * 3_600_000));
  });

  it("doesn't count the automatic pause as someone touching it", async () => {
    repo.query.mockResolvedValue([]);
    await scheduler.runAutoEnd(NOW);
    expect(repo.query).toHaveBeenCalledWith(
      expect.stringContaining('a.actor_label IS DISTINCT FROM $1'),
      ['Paused automatically'],
    );
  });

  it('carries on after one session fails', async () => {
    repo.query.mockResolvedValue([
      row('BAD', hoursAgo(5)),
      row('GOOD', hoursAgo(5)),
    ]);
    sessions.end.mockRejectedValueOnce(new Error('boom'));
    await scheduler.runAutoEnd(NOW);
    expect(sessions.end).toHaveBeenCalledTimes(2);
  });
});
