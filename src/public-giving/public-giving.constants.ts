export enum PublicGiftStatus {
  PENDING = 'pending',
  PAID = 'paid',
  FAILED = 'failed',
  NEEDS_REVIEW = 'needs_review',
}

export const GIFT_PREFIX = 'GIV-';
// The smallest gift a church may set; tiny payments are how stolen cards get tested.
export const MIN_GIFT_FLOOR_MINOR = 10_000;
export const MAX_GIFT_MINOR = 1_000_000_000;
// Receipts wait this long for the church's email to work again.
export const RECEIPT_WAIT_HOURS = 72;
export const settingsCacheKey = 'public-giving:settings';
