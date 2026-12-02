import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';

export enum TicketMessageKind {
  UPDATE = 'update',
  REMINDER = 'reminder',
  CHANGE = 'change',
  CANCELLED = 'cancelled',
  PROMOTION = 'promotion',
}

export enum TicketChannel {
  EMAIL = 'email',
  SMS = 'sms',
  PUSH = 'push',
}

export interface TicketAudience {
  // all: everyone with a ticket; types: chosen ticket types; in / not_in: checked in or not yet.
  who: 'all' | 'types' | 'in' | 'not_in';
  typeIds?: string[];
}

@Entity('ticket_messages')
export class TicketMessage extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId: string;

  @Column({ type: 'varchar', length: 20 })
  kind: TicketMessageKind;

  @Column({ type: 'varchar', length: 120 })
  subject: string;

  @Column({ type: 'varchar', length: 2000 })
  body: string;

  @Column({ type: 'jsonb' })
  audience: TicketAudience;

  @Column({ type: 'text', array: true })
  channels: TicketChannel[];

  @Column({ type: 'int', default: 0 })
  recipients: number;

  @Column({ name: 'email_sent', type: 'int', default: 0 })
  emailSent: number;

  @Column({ name: 'sms_sent', type: 'int', default: 0 })
  smsSent: number;

  @Column({ name: 'push_sent', type: 'int', default: 0 })
  pushSent: number;

  @Column({ name: 'sent_by', type: 'varchar', length: 120, nullable: true })
  sentBy: string | null;

  @Column({ name: 'sent_at', type: 'timestamptz', nullable: true })
  sentAt: Date | null;
}
