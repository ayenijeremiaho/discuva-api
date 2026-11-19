import { fromZonedTime, toZonedTime } from 'date-fns-tz';
import { CHURCH_TIMEZONE } from '../../utility/constants/app.constants';
import { REMINDER_HOUR } from '../connection-health.constants';

// Milliseconds until the next 8:00 am in the church's timezone (tomorrow if it's already past).
export function nextReminderDelay(now: Date, timezone?: string | null): number {
  const zone = timezone || CHURCH_TIMEZONE;
  const local = toZonedTime(now, zone);
  const target = new Date(local);
  target.setHours(REMINDER_HOUR, 0, 0, 0);
  if (target <= local) target.setDate(target.getDate() + 1);
  return Math.max(
    fromZonedTime(target, zone).getTime() - now.getTime(),
    60_000,
  );
}
