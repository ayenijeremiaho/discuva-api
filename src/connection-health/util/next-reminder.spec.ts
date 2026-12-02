import { nextReminderDelay } from './next-reminder';

describe('nextReminderDelay', () => {
  const HOUR = 3_600_000;

  it('waits for 8:00 the same morning in the church timezone', () => {
    // 05:00 in Lagos (UTC+1)
    const now = new Date('2026-11-19T04:00:00Z');
    expect(nextReminderDelay(now, 'Africa/Lagos')).toBe(3 * HOUR);
  });

  it('moves to tomorrow once 8:00 has passed', () => {
    // 19:00 in Lagos
    const now = new Date('2026-11-19T18:00:00Z');
    expect(nextReminderDelay(now, 'Africa/Lagos')).toBe(13 * HOUR);
  });
});
