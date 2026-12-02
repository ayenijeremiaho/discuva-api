import { Column, Entity, PrimaryColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';

export const DISCOVER_SETTINGS_ID = 1;

// The church's own Discover listing choices: one row per church.
@Entity({ name: 'discover_settings' })
export class DiscoverSettings extends BaseEntity {
  @PrimaryColumn({ type: 'smallint', default: DISCOVER_SETTINGS_ID })
  id: number;

  // Null follows the default: churches listed once verified, groups only when switched on.
  @Column({ type: 'boolean', nullable: true })
  listed: boolean | null;

  @Column({
    type: 'uuid',
    array: true,
    name: 'hidden_series',
    default: () => "'{}'",
  })
  hiddenSeries: string[];

  @Column({ type: 'jsonb', name: 'series_notes', default: () => "'{}'" })
  seriesNotes: Record<string, string>;

  @Column({ type: 'uuid', name: 'page_id', nullable: true })
  pageId: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  town: string | null;

  @Column({ type: 'varchar', length: 80, nullable: true })
  region: string | null;

  @Column({ type: 'int', name: 'visit_expiry_days', default: 7 })
  visitExpiryDays: number;

  @Column({ type: 'varchar', length: 12, name: 'poster_style', nullable: true })
  posterStyle: string | null;
}
