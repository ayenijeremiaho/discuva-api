import { Column, Entity, PrimaryColumn, UpdateDateColumn } from 'typeorm';

export interface MeetingSlot {
  name: string | null;
  time: string;
  venue: string | null;
}

// A regular service as Discover shows it. Dates are church-local; "next" is picked at read time so it never goes stale.
export interface MeetingTime {
  seriesId: string;
  name: string;
  pattern: string;
  interval: number;
  note: string | null;
  slots: MeetingSlot[];
  dates: string[];
  skipped: string[];
}

// One row per listed church or group, rebuilt from its own data after changes; Discover never reads a church's schema per request.
@Entity({ name: 'discover_listings' })
export class DiscoverListing {
  @PrimaryColumn({ type: 'uuid', name: 'tenant_id' })
  tenantId: string;

  @Column({ type: 'varchar' })
  address: string;

  @Column({ type: 'varchar' })
  name: string;

  @Column({ type: 'varchar', name: 'org_type' })
  orgType: string;

  @Column({ type: 'varchar', name: 'logo_url', nullable: true })
  logoUrl: string | null;

  @Column({ type: 'varchar', nullable: true })
  tagline: string | null;

  @Column({ type: 'varchar', name: 'street_address', nullable: true })
  streetAddress: string | null;

  @Column({ type: 'varchar', nullable: true })
  town: string | null;

  @Column({ type: 'varchar', nullable: true })
  region: string | null;

  @Column({ type: 'varchar', length: 2, name: 'country_code', nullable: true })
  countryCode: string | null;

  @Column({ type: 'float', nullable: true })
  latitude: number | null;

  @Column({ type: 'float', nullable: true })
  longitude: number | null;

  // Groups show an area, never an exact pin.
  @Column({ default: false })
  approximate: boolean;

  @Column({ type: 'varchar', length: 200, name: 'venue_name', nullable: true })
  venueName: string | null;

  @Column({ type: 'jsonb', name: 'meeting_times', default: () => "'[]'" })
  meetingTimes: MeetingTime[];

  @Column({ type: 'varchar', name: 'support_email', nullable: true })
  supportEmail: string | null;

  @Column({ type: 'varchar', name: 'page_slug', nullable: true })
  pageSlug: string | null;

  @Column({ type: 'timestamptz', name: 'hidden_at', nullable: true })
  hiddenAt: Date | null;

  @Column({
    type: 'varchar',
    length: 300,
    name: 'hidden_reason',
    nullable: true,
  })
  hiddenReason: string | null;

  @UpdateDateColumn({ type: 'timestamptz', name: 'updated_at' })
  updatedAt: Date;
}
