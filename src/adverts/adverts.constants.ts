export const ADVERTS_QUEUE = 'adverts';

export enum AdvertStatus {
  SUBMITTED = 'submitted',
  NEEDS_CHANGES = 'needs_changes',
  APPROVED = 'approved',
  REJECTED = 'rejected',
  STOPPED = 'stopped',
  CANCELLED = 'cancelled',
}

// Days still held: these count against capacity and show when approved.
export const HOLDING = [
  AdvertStatus.SUBMITTED,
  AdvertStatus.NEEDS_CHANGES,
  AdvertStatus.APPROVED,
];

export const HEADLINE_MAX = 60;

// Words that usually break the ad rules: warned before submitting, flagged for the reviewer.
export const RISKY_PHRASES = [
  'miracle money',
  'seed of',
  'sow a seed',
  'guaranteed',
  'breakthrough',
  'healing',
  'prosperity',
  'win money',
  'invest',
  'crypto',
  'vote',
];

export type AdvertJob = {
  kind: 'fix-expired';
  advertId: string;
  fixBy: string;
};
