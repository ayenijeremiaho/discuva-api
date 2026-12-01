import { Column, Entity, OneToMany, PrimaryGeneratedColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import { TicketOrderStatus } from '../tickets.constants';
import { TicketOrderItem } from './ticket-order-item.entity';

@Entity('ticket_orders')
export class TicketOrder extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId: string;

  // TKT-XX-XXXX: the ticket code, the gateway reference and the QR.
  @Column({ type: 'varchar', length: 20, unique: true })
  reference: string;

  // sha256 of the ticket link's secret; the link is the buyer's only way back in.
  @Column({
    name: 'access_hash',
    type: 'varchar',
    length: 64,
    unique: true,
    select: false,
  })
  accessHash: string;

  @Column({ name: 'buyer_name', type: 'varchar', length: 120 })
  buyerName: string;

  @Column({ type: 'varchar', length: 200 })
  email: string;

  @Column({ type: 'varchar', length: 30, nullable: true })
  phone: string | null;

  @Column({ name: 'member_id', type: 'uuid', nullable: true })
  memberId: string | null;

  // Agreed at checkout to hear about the church's other events; promotions go only to these.
  @Column({ name: 'keep_in_touch', default: false })
  keepInTouch: boolean;

  // The advert tapped last before buying, when attribution is on (public.adverts).
  @Column({ name: 'advert_id', type: 'uuid', nullable: true })
  advertId: string | null;

  @Column({ name: 'promo_opt_out_at', type: 'timestamptz', nullable: true })
  promoOptOutAt: Date | null;

  @Column({ type: 'varchar', length: 20 })
  status: TicketOrderStatus;

  @Column({ name: 'amount_minor', type: 'bigint', default: 0 })
  amountMinor: string;

  @Column({ name: 'fee_minor', type: 'bigint', nullable: true })
  feeMinor: string | null;

  @Column({ type: 'varchar', length: 3 })
  currency: string;

  @Column({ type: 'varchar', length: 20, nullable: true })
  provider: string | null;

  // Which account took the money (giving or tickets), so refunds go back through it.
  @Column({
    name: 'payment_purpose',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  paymentPurpose: string | null;

  @Column({
    name: 'payment_channel',
    type: 'varchar',
    length: 30,
    nullable: true,
  })
  paymentChannel: string | null;

  @Column({
    name: 'provider_transaction_id',
    type: 'varchar',
    length: 100,
    nullable: true,
  })
  providerTransactionId: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt: Date | null;

  @Column({ name: 'refunded_at', type: 'timestamptz', nullable: true })
  refundedAt: Date | null;

  // Reported by the payment provider: a refund on its way, one that failed, and how much has gone back.
  @Column({ name: 'refund_started_at', type: 'timestamptz', nullable: true })
  refundStartedAt: Date | null;

  @Column({ name: 'refund_failed_at', type: 'timestamptz', nullable: true })
  refundFailedAt: Date | null;

  @Column({ name: 'refunded_minor', type: 'bigint', nullable: true })
  refundedMinor: string | null;

  @Column({ name: 'hold_expires_at', type: 'timestamptz', nullable: true })
  holdExpiresAt: Date | null;

  @Column({ name: 'checked_in_at', type: 'timestamptz', nullable: true })
  checkedInAt: Date | null;

  @Column({
    name: 'checked_in_by',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  checkedInBy: string | null;

  @Column({
    name: 'checkin_method',
    type: 'varchar',
    length: 10,
    nullable: true,
  })
  checkinMethod: string | null;

  @Column({
    name: 'cancel_notice_sent_at',
    type: 'timestamptz',
    nullable: true,
  })
  cancelNoticeSentAt: Date | null;

  @Column({
    name: 'refund_notice_sent_at',
    type: 'timestamptz',
    nullable: true,
  })
  refundNoticeSentAt: Date | null;

  @Column({ name: 'confirmation_sent_at', type: 'timestamptz', nullable: true })
  confirmationSentAt: Date | null;

  @OneToMany(() => TicketOrderItem, (item) => item.order, { cascade: true })
  items: TicketOrderItem[];
}
