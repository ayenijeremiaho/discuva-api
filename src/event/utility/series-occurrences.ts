import { EventRecurrencePatternEnum } from '../enums/event-recurrence-patterns.enums';
import { addDays, addMonths } from '../types/slot-blueprint';

const MAX_OCCURRENCES = 1000;

export type SeriesPattern = {
  recurrencePattern: EventRecurrencePatternEnum;
  recurrenceInterval: number;
  startDate: string;
  endDate: string | null;
};

// Every date a series falls on, from its start up to `until` (inclusive).
export function seriesOccurrenceDates(
  series: SeriesPattern,
  until: string,
): string[] {
  const dates: string[] = [];
  const step = series.recurrenceInterval;
  for (let k = 0; k < MAX_OCCURRENCES; k++) {
    let date: string;
    if (series.recurrencePattern === EventRecurrencePatternEnum.MONTHLY) {
      date = addMonths(series.startDate, k * step);
    } else if (series.recurrencePattern === EventRecurrencePatternEnum.WEEKLY) {
      date = addDays(series.startDate, k * step * 7);
    } else {
      date = addDays(series.startDate, k * step);
    }
    if (date > until || (series.endDate && date > series.endDate)) break;
    dates.push(date);
  }
  return dates;
}
