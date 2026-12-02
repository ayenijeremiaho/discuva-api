import { formatInTimeZone } from 'date-fns-tz';

// "Saturday 6 December · 6:00 pm" in the church's time zone, for ticket emails.
export const eventWhen = (startsAt: Date, timezone: string) =>
  formatInTimeZone(
    new Date(startsAt),
    timezone || 'UTC',
    "EEEE d MMMM · h:mm aaaaa'm'",
  );
