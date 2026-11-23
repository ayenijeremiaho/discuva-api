import { Column, Entity, PrimaryColumn } from 'typeorm';

@Entity('discover_terms')
export class DiscoverTerms {
  @PrimaryColumn({ type: 'int' })
  version: number;

  @Column({ type: 'varchar', length: 300 })
  url: string;

  @Column({ name: 'published_at', type: 'timestamptz' })
  publishedAt: Date;

  @Column({ name: 'published_by', type: 'uuid', nullable: true })
  publishedBy: string | null;
}
