export const DISCOVER_QUEUE = 'discover';

export interface DiscoverJob {
  kind: 'listing';
  tenantId: string;
}

// A burst of edits becomes one rebuild a minute later.
export const DISCOVER_REBUILD_DELAY_MS = 60_000;
export const DISCOVER_MAX_MEETING_TIMES = 6;
export const DISCOVER_DATES_PER_SERVICE = 8;
