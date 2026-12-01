import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import { Advert } from './advert.entity';

// One place on one day in one area; inactive once released (rejected, cancelled, stopped).
@Entity('advert_days')
export class AdvertDay extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Advert, (a) => a.days, {
    nullable: false,
    onDelete: 'CASCADE',
  })
  @JoinColumn({ name: 'advert_id' })
  advert: Advert;

  @Column({ name: 'place_code', type: 'varchar', length: 4 })
  placeCode: string;

  @Column({ type: 'varchar', length: 120 })
  area: string;

  @Column({ type: 'date' })
  day: string;

  @Column({ type: 'int' })
  credits: number;

  @Column({ default: true })
  active: boolean;
}
