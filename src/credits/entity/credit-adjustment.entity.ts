import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import { CreditKind } from '../credits.constants';

export enum AdjustmentStatus {
  PENDING = 'pending',
  APPLIED = 'applied',
  DECLINED = 'declined',
}

// A staff change to a church's credits; above a set size it waits for a second staff member.
@Entity('credit_adjustments')
export class CreditAdjustment extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'int' })
  amount: number;

  @Column({ type: 'varchar', length: 10, default: CreditKind.PAID })
  kind: CreditKind;

  // What was really added or removed; a take-back can be smaller than asked when credits were already spent.
  @Column({ name: 'applied_amount', type: 'int', nullable: true })
  appliedAmount: number | null;

  @Column({ type: 'varchar', length: 300 })
  reason: string;

  @Column({ type: 'varchar', length: 10, default: AdjustmentStatus.PENDING })
  status: AdjustmentStatus;

  @Column({ name: 'requested_by', type: 'uuid' })
  requestedBy: string;

  @Column({ name: 'decided_by', type: 'uuid', nullable: true })
  decidedBy: string | null;

  @Column({ name: 'decided_at', type: 'timestamptz', nullable: true })
  decidedAt: Date | null;
}
