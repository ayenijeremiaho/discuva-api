import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import { GivingOption } from '../../finance/entity/giving-option.entity';
import { Member } from '../../member/entity/member.entity';
import { PublicGiftStatus } from '../public-giving.constants';

// A gift from the public giving page, from someone without an account; staff may link it to a member by hand.
@Entity({ name: 'public_gifts' })
export class PublicGift extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 20, unique: true })
  reference: string;

  @Column({ name: 'access_hash', type: 'varchar', length: 64, unique: true })
  accessHash: string;

  @Column({ name: 'giver_name', type: 'varchar', length: 120 })
  giverName: string;

  @Column({ name: 'giver_email', type: 'varchar', length: 200 })
  giverEmail: string;

  @Column({ name: 'keep_in_touch', default: false })
  keepInTouch: boolean;

  @Column({ name: 'giving_option_id', type: 'uuid', nullable: true })
  givingOptionId: string | null;

  @ManyToOne(() => GivingOption, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'giving_option_id' })
  givingOption?: GivingOption | null;

  @Column({ type: 'numeric', precision: 12, scale: 2 })
  amount: string;

  @Column({ name: 'amount_minor', type: 'bigint' })
  amountMinor: string;

  @Column({ type: 'varchar', length: 3 })
  currency: string;

  @Column({ type: 'varchar', length: 20, default: PublicGiftStatus.PENDING })
  status: PublicGiftStatus;

  @Column({ type: 'varchar', length: 30 })
  provider: string;

  @Column({
    name: 'payment_channel',
    type: 'varchar',
    length: 40,
    nullable: true,
  })
  paymentChannel: string | null;

  @Column({
    name: 'provider_transaction_id',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  providerTransactionId: string | null;

  @Column({ name: 'fee_minor', type: 'bigint', nullable: true })
  feeMinor: string | null;

  @Column({ name: 'paid_at', type: 'timestamptz', nullable: true })
  paidAt: Date | null;

  @Column({ name: 'receipt_sent_at', type: 'timestamptz', nullable: true })
  receiptSentAt: Date | null;

  @Column({ name: 'linked_member_id', type: 'uuid', nullable: true })
  linkedMemberId: string | null;

  @ManyToOne(() => Member, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'linked_member_id' })
  linkedMember?: Member | null;

  @Column({ name: 'linked_record_id', type: 'uuid', nullable: true })
  linkedRecordId: string | null;

  @Column({ name: 'linked_by', type: 'uuid', nullable: true })
  linkedBy: string | null;

  @Column({ name: 'linked_at', type: 'timestamptz', nullable: true })
  linkedAt: Date | null;
}
