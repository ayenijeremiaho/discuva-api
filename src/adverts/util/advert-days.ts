import { PackageItem } from '../entity/ad-package.entity';
import { RISKY_PHRASES } from '../adverts.constants';

// Calendar dates as YYYY-MM-DD strings, so the church's own days never shift with time zones.
const toDate = (d: string) => new Date(`${d}T00:00:00Z`);
const fmt = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (d: string, n: number) => {
  const x = toDate(d);
  x.setUTCDate(x.getUTCDate() + n);
  return fmt(x);
};
export const weekday = (d: string) => toDate(d).getUTCDay();
export const isWeekend = (d: string) => [5, 6, 0].includes(weekday(d));

// Lays a package's days before the event: the weekend items take Friday to Sunday of the event's week,
// everything else the days ending on the event day. Days before the earliest allowed one are dropped.
export function layoutPackage(
  items: PackageItem[],
  eventDay: string,
  earliestDay: string,
): { place: string; day: string }[] {
  const out: { place: string; day: string }[] = [];
  for (const item of items) {
    let days: string[];
    const dow = weekday(eventDay);
    if (item.from === 'event_weekend' && [5, 6, 0].includes(dow)) {
      const back = dow === 0 ? 2 : dow - 5;
      const friday = addDays(eventDay, -back);
      days = [0, 1, 2]
        .map((i) => addDays(friday, i))
        .filter((d) => d <= eventDay);
    } else {
      days = Array.from({ length: item.days }, (_, i) =>
        addDays(eventDay, i - item.days + 1),
      );
    }
    for (const day of days.slice(0, item.days))
      if (day >= earliestDay) out.push({ place: item.place, day });
  }
  return out;
}

export function dayPrice(
  place: { creditsPerDay: number; weekendPremiumPct: number },
  day: string,
): number {
  const base = place.creditsPerDay;
  return isWeekend(day)
    ? Math.round(base * (1 + place.weekendPremiumPct / 100))
    : base;
}

export function riskyPhrases(text: string): string[] {
  const t = text.toLowerCase();
  return RISKY_PHRASES.filter((p) => t.includes(p));
}
