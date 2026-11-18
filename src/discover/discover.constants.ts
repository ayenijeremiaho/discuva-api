export const DISCOVER_QUEUE = 'discover';

export interface DiscoverJob {
  kind: 'listing' | 'visit-remind' | 'visit-after';
  tenantId: string;
  schemaName?: string;
  visitId?: string;
  // The visitor's own link, so every email carries the same one; only its hash is stored.
  token?: string | null;
}

// A burst of edits becomes one rebuild a minute later.
export const DISCOVER_REBUILD_DELAY_MS = 60_000;
export const DISCOVER_MAX_MEETING_TIMES = 6;
export const DISCOVER_DATES_PER_SERVICE = 8;
