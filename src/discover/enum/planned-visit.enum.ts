export enum PlannedVisitKind {
  VISIT = 'VISIT',
  // A group's "Ask to join": the leaders decide before the person gets the address.
  JOIN_REQUEST = 'JOIN_REQUEST',
}

export enum PlannedVisitStatus {
  REQUESTED = 'REQUESTED',
  EXPECTED = 'EXPECTED',
  CAME = 'CAME',
  CANCELLED = 'CANCELLED',
  DECLINED = 'DECLINED',
}

export enum PlannedVisitSource {
  DISCUVA_LISTING = 'DISCUVA_LISTING',
  SHARED_LINK = 'SHARED_LINK',
  ADVERT = 'ADVERT',
}
