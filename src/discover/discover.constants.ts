export const DISCOVER_QUEUE = 'discover';

export interface DiscoverJob {
  kind: 'listing' | 'visit-remind' | 'visit-after' | 'insights-close';
  tenantId: string;
  schemaName?: string;
  visitId?: string;
  // The visitor's own link, so every email carries the same one; only its hash is stored.
  token?: string | null;
  // insights-close: the month (yyyy-MM) to write out.
  month?: string;
}

// A burst of edits becomes one rebuild a minute later.
export const DISCOVER_REBUILD_DELAY_MS = 60_000;
export const DISCOVER_MAX_MEETING_TIMES = 6;
export const DISCOVER_DATES_PER_SERVICE = 8;

// Colours for events on Discover without a poster; null on the church's settings means Mixed (one per event).
export const POSTER_STYLES = [
  'forest',
  'plum',
  'ocean',
  'clay',
  'gold',
  'rose',
  'slate',
  'midnight',
] as const;
export type PosterStyle = (typeof POSTER_STYLES)[number];
