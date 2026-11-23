import { Column, Entity, PrimaryColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';

export interface PackageItem {
  place: string;
  days: number;
  // event_weekend: Friday to Sunday before the event; otherwise the days ending on the event day.
  from?: 'event_weekend';
}

@Entity('ad_packages')
export class AdPackage extends BaseEntity {
  @PrimaryColumn({ type: 'varchar', length: 20 })
  key: string;

  @Column({ type: 'varchar', length: 40 })
  name: string;

  @Column({ type: 'varchar', length: 160 })
  line: string;

  @Column({ type: 'jsonb' })
  items: PackageItem[];

  @Column({ name: 'radius_km', type: 'int', default: 10 })
  radiusKm: number;

  @Column({ type: 'varchar', length: 30, nullable: true })
  badge: string | null;

  @Column({ type: 'int', default: 0 })
  position: number;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;
}
