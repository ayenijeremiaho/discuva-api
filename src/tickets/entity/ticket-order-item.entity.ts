import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import { TicketOrder } from './ticket-order.entity';
import { EventTicketType } from './event-ticket-type.entity';

@Entity('ticket_order_items')
export class TicketOrderItem extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => TicketOrder, (order) => order.items, {
    nullable: false,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'order_id' })
  order: TicketOrder;

  @Column({ name: 'ticket_type_id', type: 'uuid' })
  ticketTypeId: string;

  @ManyToOne(() => EventTicketType, { nullable: false, onDelete: 'RESTRICT' })
  @JoinColumn({ name: 'ticket_type_id' })
  ticketType?: EventTicketType;

  @Column({ type: 'int' })
  quantity: number;

  @Column({ name: 'unit_price_minor', type: 'bigint' })
  unitPriceMinor: string;

  @Column({ name: 'checked_in', type: 'int', default: 0 })
  checkedIn: number;
}
