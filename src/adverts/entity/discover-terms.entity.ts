import { Column, Entity, PrimaryColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';

@Entity('discover_terms')
export class DiscoverTerms extends BaseEntity {
  @PrimaryColumn({ type: 'int' })
  version: number;

  @Column({ type: 'varchar', length: 300 })
  url: string;

  @Column({ name: 'published_at', type: 'timestamptz' })
  publishedAt: Date;

  @Column({ name: 'published_by', type: 'uuid', nullable: true })
  publishedBy: string | null;
}
