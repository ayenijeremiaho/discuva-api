import { Column, Entity, OneToMany, PrimaryGeneratedColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import { AdvertStatus } from '../adverts.constants';
import { AdvertDay } from './advert-day.entity';

@Entity('adverts')
export class Advert extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', length: 12, unique: true })
  reference: string;

  @Column({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @Column({ name: 'event_id', type: 'uuid' })
  eventId: string;

  @Column({ name: 'package_key', type: 'varchar', length: 20, nullable: true })
  packageKey: string | null;

  @Column({ type: 'varchar', length: 60 })
  headline: string;

  @Column({ name: 'image_url', type: 'varchar', length: 500, nullable: true })
  imageUrl: string | null;

  // The named area capacity is counted in (the event's town).
  @Column({ type: 'varchar', length: 120 })
  area: string;

  @Column({ type: 'double precision', nullable: true })
  latitude: number | null;

  @Column({ type: 'double precision', nullable: true })
  longitude: number | null;

  @Column({ name: 'radius_km', type: 'int' })
  radiusKm: number;

  @Column({ type: 'varchar', length: 20 })
  status: AdvertStatus;

  @Column({ type: 'int' })
  credits: number;

  @Column({ name: 'first_day', type: 'date' })
  firstDay: string;

  @Column({ name: 'last_day', type: 'date' })
  lastDay: string;

  @Column({ name: 'terms_version', type: 'int' })
  termsVersion: number;

  @Column({ name: 'terms_accepted_at', type: 'timestamptz' })
  termsAcceptedAt: Date;

  @Column({ name: 'submitted_by', type: 'uuid' })
  submittedBy: string;

  @Column({
    name: 'submitted_by_name',
    type: 'varchar',
    length: 120,
    nullable: true,
  })
  submittedByName: string | null;

  // Risky phrases the automatic check found, for the reviewer.
  @Column({ type: 'text', array: true, default: '{}' })
  flags: string[];

  @Column({ name: 'review_note', type: 'varchar', length: 500, nullable: true })
  reviewNote: string | null;

  // Written once from Redis after the advert ends; live counts are still in Redis.
  @Column({ type: 'int', default: 0 })
  views: number;

  @Column({ type: 'int', default: 0 })
  taps: number;

  @Column({ name: 'fix_by', type: 'timestamptz', nullable: true })
  fixBy: Date | null;

  @Column({ name: 'reviewed_by', type: 'uuid', nullable: true })
  reviewedBy: string | null;

  @Column({ name: 'reviewed_at', type: 'timestamptz', nullable: true })
  reviewedAt: Date | null;

  @Column({ name: 'stopped_at', type: 'timestamptz', nullable: true })
  stoppedAt: Date | null;

  @OneToMany(() => AdvertDay, (d) => d.advert, { cascade: true })
  days: AdvertDay[];
}
