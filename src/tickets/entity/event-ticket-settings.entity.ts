import { Column, Entity, JoinColumn, OneToOne, PrimaryColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import { Event } from '../../event/entity/event.entity';
import { SelfCheckin } from '../tickets.constants';

@Entity('event_ticket_settings')
export class EventTicketSettings extends BaseEntity {
  @PrimaryColumn({ type: 'uuid', name: 'event_id' })
  eventId: string;

  @OneToOne(() => Event, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'event_id' })
  event?: Event;

  @Column({ default: false })
  selling: boolean;

  // Places across every ticket type, e.g. the hall's size.
  @Column({ name: 'event_limit', type: 'int', nullable: true })
  eventLimit: number | null;

  @Column({
    name: 'refund_policy',
    type: 'varchar',
    length: 1000,
    nullable: true,
  })
  refundPolicy: string | null;

  @Column({ name: 'self_checkin', type: 'varchar', default: SelfCheckin.OFF })
  selfCheckin: SelfCheckin;

  @Column({ name: 'fund_id', type: 'uuid', nullable: true })
  fundId: string | null;

  @Column({ name: 'venue_code', type: 'varchar', length: 6, nullable: true })
  venueCode: string | null;

  // The start time buyers were last told about; a different one sends a change notice.
  @Column({ name: 'notified_start_time', type: 'timestamptz', nullable: true })
  notifiedStartTime: Date | null;
}
