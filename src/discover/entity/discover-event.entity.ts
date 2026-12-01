import { Column, Entity, PrimaryColumn } from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';

export interface DiscoverMinister {
  name: string;
  role: string;
  photoUrl: string | null;
  link: string | null;
}

// A public, upcoming event shown on Discover; a church's rows are replaced whenever its listing is rebuilt.
@Entity({ name: 'discover_events' })
export class DiscoverEvent extends BaseEntity {
  @PrimaryColumn({ type: 'uuid', name: 'tenant_id' })
  tenantId: string;

  @PrimaryColumn({ type: 'uuid', name: 'event_id' })
  eventId: string;

  @Column({ type: 'varchar' })
  title: string;

  @Column({ type: 'varchar', length: 2000, nullable: true })
  description: string | null;

  @Column({ type: 'timestamptz', name: 'starts_at' })
  startsAt: Date;

  @Column({ type: 'timestamptz', name: 'ends_at' })
  endsAt: Date;

  @Column({ type: 'float', nullable: true })
  latitude: number | null;

  @Column({ type: 'float', nullable: true })
  longitude: number | null;

  @Column({ default: false })
  approximate: boolean;

  @Column({ type: 'varchar', length: 200, name: 'venue_name', nullable: true })
  venueName: string | null;

  @Column({ type: 'varchar', name: 'street_address', nullable: true })
  streetAddress: string | null;

  @Column({ type: 'varchar', nullable: true })
  town: string | null;

  @Column({ type: 'varchar', name: 'poster_url', nullable: true })
  posterUrl: string | null;

  @Column({ type: 'varchar', length: 12, name: 'poster_style', nullable: true })
  posterStyle: string | null;

  @Column({ type: 'jsonb', default: () => "'[]'" })
  ministers: DiscoverMinister[];

  @Column({ type: 'varchar', name: 'search_text' })
  searchText: string;

  @Column({ type: 'timestamptz', name: 'hidden_at', nullable: true })
  hiddenAt: Date | null;

  @Column({
    type: 'varchar',
    length: 300,
    name: 'hidden_reason',
    nullable: true,
  })
  hiddenReason: string | null;

  @Column({ type: 'timestamptz', name: 'cancelled_at', nullable: true })
  cancelledAt: Date | null;

  @Column({
    type: 'varchar',
    length: 500,
    name: 'cancel_reason',
    nullable: true,
  })
  cancelReason: string | null;
}
