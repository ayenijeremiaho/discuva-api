import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

@Entity({ name: 'public_giving_settings' })
export class PublicGivingSettings {
  @PrimaryColumn({ type: 'smallint', default: 1 })
  id: number;

  @Column({ name: 'is_on', default: false })
  isOn: boolean;

  @Column({ name: 'min_minor', type: 'bigint', default: 50000 })
  minMinor: string;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date;
}
