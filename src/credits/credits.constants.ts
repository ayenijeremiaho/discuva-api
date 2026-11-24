export enum CreditKind {
  PAID = 'paid',
  PROMO = 'promo',
}

export enum CreditReason {
  PACK_PURCHASE = 'pack_purchase',
  WELCOME = 'welcome',
  ADVERT_SPEND = 'advert_spend',
  ADVERT_REJECTED = 'advert_rejected',
  ADVERT_STOPPED = 'advert_stopped',
  ADVERT_CANCELLED = 'advert_cancelled',
  ADJUSTMENT = 'adjustment',
  PACK_REFUNDED = 'pack_refunded',
}

export enum CreditSource {
  BILLING_SESSION = 'billing_session',
  WELCOME = 'welcome',
  ADVERT = 'advert',
  ADJUSTMENT = 'adjustment',
}

export const REASON_LABEL: Record<CreditReason, string> = {
  [CreditReason.PACK_PURCHASE]: 'Bought credits',
  [CreditReason.WELCOME]: 'Welcome credits',
  [CreditReason.ADVERT_SPEND]: 'Advert submitted',
  [CreditReason.ADVERT_REJECTED]: 'Advert not approved · credits returned',
  [CreditReason.ADVERT_STOPPED]: 'Advert stopped · unused days returned',
  [CreditReason.ADVERT_CANCELLED]: 'Advert cancelled · credits returned',
  [CreditReason.ADJUSTMENT]: 'Adjusted by Discuva',
  [CreditReason.PACK_REFUNDED]: 'Payment refunded · credits taken back',
};
