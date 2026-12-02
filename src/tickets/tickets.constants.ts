export const TICKETS_QUEUE = 'tickets';
// Places are held this long while someone pays; then the order fails and the places return.
export const HOLD_MINUTES = 30;
// Ticket emails wait this long for the church's email to work again.
export const HELD_EMAIL_HOURS = 72;
export const MAX_TYPES_PER_EVENT = 20;
// The reminder goes this long before the start; a change notice waits this long so several edits send one email.
export const REMINDER_BEFORE_MS = 24 * 3_600_000;
export const CHANGE_NOTICE_DELAY_MS = 5 * 60_000;

export enum TicketOrderStatus {
  PENDING = 'pending',
  PAID = 'paid',
  FREE = 'free',
  FAILED = 'failed',
  REFUNDED = 'refunded',
}

export enum SelfCheckin {
  OFF = 'off',
  FREE = 'free',
  ALL = 'all',
}

export type TicketJob =
  | {
      kind: 'expire-hold';
      tenantId: string;
      schemaName: string;
      orderId: string;
    }
  | {
      kind: 'reminder';
      tenantId: string;
      schemaName: string;
      eventId: string;
      startMs: number;
    }
  | {
      kind: 'event-changed';
      tenantId: string;
      schemaName: string;
      eventId: string;
    }
  | {
      kind: 'event-cancelled';
      tenantId: string;
      schemaName: string;
      eventId: string;
    }
  | {
      kind: 'refund-sent';
      tenantId: string;
      schemaName: string;
      orderId: string;
    }
  | {
      kind: 'message';
      tenantId: string;
      schemaName: string;
      messageId: string;
    };
