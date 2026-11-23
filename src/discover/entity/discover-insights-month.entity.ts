import { Column, CreateDateColumn, Entity, PrimaryColumn } from 'typeorm';

// A church's Discover views for one closed month; the open month lives in Redis.
@Entity('discover_insights_monthly')
export class DiscoverInsightsMonth {
  @PrimaryColumn({ name: 'tenant_id', type: 'uuid' })
  tenantId: string;

  @PrimaryColumn({ type: 'date' })
  month: string;

  @Column({ name: 'listing_views', type: 'int', default: 0 })
  listingViews: number;

  @Column({ name: 'event_views', type: 'int', default: 0 })
  eventViews: number;

  @Column({ type: 'int', array: true, default: '{0,0,0,0,0}' })
  weeks: number[];

  @CreateDateColumn({ name: 'created_at', type: 'timestamptz' })
  createdAt: Date;
}
