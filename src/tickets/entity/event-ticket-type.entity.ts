import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';

@Entity('event_ticket_types')
export class EventTicketType extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId: string;

  @Column({ type: 'varchar', length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 120, nullable: true })
  note: string | null;

  // Minor units (kobo); 0 is a free registration.
  @Column({ name: 'price_minor', type: 'bigint', default: 0 })
  priceMinor: string;

  @Column({ type: 'int' })
  quantity: number;

  // Paid, free and places held while someone pays.
  @Column({ type: 'int', default: 0 })
  sold: number;

  @Column({ name: 'max_per_order', type: 'int', default: 10 })
  maxPerOrder: number;

  @Column({ name: 'sales_close_at', type: 'timestamptz', nullable: true })
  salesCloseAt: Date | null;

  @Column({ name: 'low_at', type: 'int', nullable: true })
  lowAt: number | null;

  @Column({ name: 'low_notify', default: true })
  lowNotify: boolean;

  @Column({ name: 'low_show_buyers', default: false })
  lowShowBuyers: boolean;

  @Column({ name: 'low_notified_at', type: 'timestamptz', nullable: true })
  lowNotifiedAt: Date | null;

  @Column({ type: 'int', default: 0 })
  position: number;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;
}
