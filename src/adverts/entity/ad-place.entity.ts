import { Column, Entity, PrimaryColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';

@Entity('ad_places')
export class AdPlace extends BaseEntity {
  @PrimaryColumn({ type: 'varchar', length: 4 })
  code: string;

  @Column({ type: 'varchar', length: 80 })
  name: string;

  @Column({ type: 'varchar', length: 80 })
  page: string;

  @Column({ name: 'slots_per_area_day', type: 'int' })
  slotsPerAreaDay: number;

  @Column({ name: 'credits_per_day', type: 'int' })
  creditsPerDay: number;

  // Added on Friday, Saturday and Sunday.
  @Column({ name: 'weekend_premium_pct', type: 'int', default: 0 })
  weekendPremiumPct: number;

  @Column({ type: 'int', default: 0 })
  position: number;

  @Column({ name: 'is_active', default: true })
  isActive: boolean;
}
