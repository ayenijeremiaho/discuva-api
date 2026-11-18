import type { MeetingTime } from './entity/discover-listing.entity';

const weekday = (ymd: string) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
  });

export const longDate = (ymd: string) =>
  new Date(`${ymd}T12:00:00Z`).toLocaleDateString('en-GB', {
    timeZone: 'UTC',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
  });

export function clock(hhmm: string): string {
  const [h, m] = hhmm.split(':').map(Number);
  return `${h % 12 || 12}:${String(m).padStart(2, '0')} ${h < 12 ? 'am' : 'pm'}`;
}

// "Sundays · 8:00 am and 10:30 am", as the website shows it.
export function describeMeeting(m: MeetingTime): string {
  const times = [...new Set(m.slots.map((s) => clock(s.time)))];
  const joined =
    times.length <= 1
      ? times.join('')
      : `${times.slice(0, -1).join(', ')} and ${times[times.length - 1]}`;
  let day: string;
  if (m.pattern === 'daily')
    day = m.interval > 1 ? `Every ${m.interval} days` : 'Every day';
  else if (m.pattern === 'monthly')
    day = m.interval > 1 ? `Every ${m.interval} months` : 'Monthly';
  else {
    const first = m.dates[0] ? weekday(m.dates[0]) : '';
    day = m.interval > 1 ? `Every ${m.interval} weeks · ${first}` : `${first}s`;
  }
  return joined ? `${day} · ${joined}` : day;
}
