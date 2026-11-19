export const CONNECTION_HEALTH_QUEUE = 'connection-health';

export enum ConnectionKind {
  PAYMENT_GIVING = 'payment_giving',
  PAYMENT_TICKETS = 'payment_tickets',
  EMAIL = 'email',
  SMS = 'sms',
  SOCIAL = 'social',
  YOUTUBE = 'youtube',
}

export enum ConnectionStatus {
  WORKING = 'working',
  WARNING = 'warning',
  FAILING = 'failing',
}

// What each connection is for, and what stops while it's broken.
export const CONNECTION_EFFECT: Record<ConnectionKind, string> = {
  [ConnectionKind.PAYMENT_GIVING]:
    'Online giving is paused; members see your bank details instead.',
  [ConnectionKind.PAYMENT_TICKETS]: 'Ticket sales are paused.',
  [ConnectionKind.EMAIL]:
    'Ticket sales and messages to buyers are paused; emails waiting to go out are kept for 72 hours.',
  [ConnectionKind.SMS]: 'Text messages are paused; email still goes.',
  [ConnectionKind.SOCIAL]: 'Posts to this account are paused.',
  [ConnectionKind.YOUTUBE]: 'Live service announcements are paused.',
};

export const CONNECTION_KIND_LABEL: Record<ConnectionKind, string> = {
  [ConnectionKind.PAYMENT_GIVING]: 'Giving payments',
  [ConnectionKind.PAYMENT_TICKETS]: 'Ticket payments',
  [ConnectionKind.EMAIL]: 'Email',
  [ConnectionKind.SMS]: 'SMS',
  [ConnectionKind.SOCIAL]: 'Social account',
  [ConnectionKind.YOUTUBE]: 'YouTube',
};

// Successes are written at most this often per connection; status changes are always written.
export const SUCCESS_WRITE_SECONDS = 600;
// This many churches failing on one provider inside the window means the provider is down, not their keys.
export const OUTAGE_CHURCHES = 5;
export const OUTAGE_WINDOW_SECONDS = 1800;
export const REMINDER_HOUR = 8;

export const EXPIRY_WARNING_DAYS = 7;

export interface ConnectionReminderJob {
  tenantId: string;
  kind: ConnectionKind;
  ref: string;
  // expiry: warn that a login runs out soon; absent: the morning reminder.
  type?: 'expiry';
  expiresAt?: string;
}
