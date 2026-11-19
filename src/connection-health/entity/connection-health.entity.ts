import { Column, Entity, PrimaryGeneratedColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import {
  ConnectionKind,
  ConnectionStatus,
} from '../connection-health.constants';

// Control-plane table in `public`, so the console can list problems across churches in one query.
@Entity({ name: 'connection_health' })
export class ConnectionHealth extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ type: 'varchar' })
  kind: ConnectionKind;

  // Social account id; empty for one-per-church connections.
  @Column({ type: 'varchar', default: '' })
  ref: string;

  @Column({ type: 'varchar', nullable: true })
  provider: string | null;

  @Column({ type: 'varchar', nullable: true })
  label: string | null;

  @Column({ type: 'varchar', default: ConnectionStatus.WORKING })
  status: ConnectionStatus;

  @Column({ name: 'problem', type: 'varchar', nullable: true })
  problem: string | null;

  @Column({ name: 'last_success_at', type: 'timestamptz', nullable: true })
  lastSuccessAt: Date | null;

  @Column({ name: 'last_failure_at', type: 'timestamptz', nullable: true })
  lastFailureAt: Date | null;

  @Column({ name: 'failing_since', type: 'timestamptz', nullable: true })
  failingSince: Date | null;

  // A login that can't renew itself (e.g. Instagram) expires at this time.
  @Column({ name: 'expires_at', type: 'timestamptz', nullable: true })
  expiresAt: Date | null;

  @Column({ name: 'provider_down', default: false })
  providerDown: boolean;

  @Column({ name: 'reminders_sent', type: 'int', default: 0 })
  remindersSent: number;
}
