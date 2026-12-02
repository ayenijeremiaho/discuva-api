import { Column, Entity, PrimaryColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';

@Entity('discover_terms_acceptances')
export class DiscoverTermsAcceptance extends BaseEntity {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @PrimaryColumn({ type: 'int' })
  version: number;

  @Column({ name: 'accepted_by', type: 'uuid', nullable: true })
  acceptedBy: string | null;

  @Column({
    name: 'accepted_by_name',
    type: 'varchar',
    length: 160,
    nullable: true,
  })
  acceptedByName: string | null;

  @Column({ name: 'accepted_at', type: 'timestamptz' })
  acceptedAt: Date;

  @Column({ type: 'varchar', length: 20 })
  via: string;
}
