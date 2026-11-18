import {
  Column,
  Entity,
  Index,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import { Event } from './event.entity';

export enum EventMinisterRole {
  SPEAKER = 'SPEAKER',
  MUSIC_MINISTER = 'MUSIC_MINISTER',
  HOST = 'HOST',
  OTHER = 'OTHER',
}

// A guest minister typed in by the church for an event shown on Discover.
@Entity({ name: 'event_ministers' })
@Index('idx_event_ministers_event', ['event', 'sortOrder'])
export class EventMinister extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @ManyToOne(() => Event, { nullable: false, onDelete: 'CASCADE' })
  @JoinColumn({ name: 'event_id' })
  event: Event;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 40, default: EventMinisterRole.SPEAKER })
  role: EventMinisterRole;

  @Column({ type: 'varchar', name: 'photo_url', nullable: true })
  photoUrl: string | null;

  @Column({ type: 'varchar', name: 'photo_public_id', nullable: true })
  photoPublicId: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  link: string | null;

  @Column({ type: 'int', name: 'sort_order', default: 0 })
  sortOrder: number;
}
