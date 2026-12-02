import { Column, Entity, PrimaryColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';

@Entity({ name: 'public_giving_settings' })
export class PublicGivingSettings extends BaseEntity {
  @PrimaryColumn({ type: 'smallint', default: 1 })
  id: number;

  @Column({ name: 'is_on', default: false })
  isOn: boolean;

  @Column({ name: 'min_minor', type: 'bigint', default: 50000 })
  minMinor: string;
}
