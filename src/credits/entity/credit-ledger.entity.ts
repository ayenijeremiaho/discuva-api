import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { CreditKind, CreditReason, CreditSource } from '../credits.constants';

// Append-only: a database trigger refuses updates and deletes. The balance is the sum of amounts.
@Entity('credit_ledger')
export class CreditLedger {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'varchar', length: 10 })
  kind: CreditKind;

  @Column({ type: 'int' })
  amount: number;

  @Column({ type: 'varchar', length: 30 })
  reason: CreditReason;

  @Column({ name: 'source_type', type: 'varchar', length: 20 })
  sourceType: CreditSource;

  @Column({ name: 'source_id', type: 'varchar', length: 100 })
  sourceId: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  note: string | null;

  @Column({ name: 'platform_admin_id', type: 'uuid', nullable: true })
  platformAdminId: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;
}
