import {
  Column,
  CreateDateColumn,
  Entity,
  PrimaryGeneratedColumn,
} from 'typeorm';

export enum DiscoverModerationAction {
  HIDE_LISTING = 'HIDE_LISTING',
  RESTORE_LISTING = 'RESTORE_LISTING',
  HIDE_EVENT = 'HIDE_EVENT',
  RESTORE_EVENT = 'RESTORE_EVENT',
}

@Entity({ name: 'discover_moderation_log' })
export class DiscoverModerationLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', name: 'tenant_id' })
  tenantId: string;

  @Column({ type: 'uuid', name: 'event_id', nullable: true })
  eventId: string | null;

  @Column({ type: 'varchar', length: 20 })
  action: DiscoverModerationAction;

  @Column({ type: 'varchar', length: 300, nullable: true })
  reason: string | null;

  @Column({ type: 'uuid', name: 'platform_admin_id', nullable: true })
  platformAdminId: string | null;

  @CreateDateColumn({ type: 'timestamptz', name: 'created_at' })
  createdAt: Date;
}
