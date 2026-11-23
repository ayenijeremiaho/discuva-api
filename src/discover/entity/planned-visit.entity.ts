import {
  Column,
  Entity,
  JoinColumn,
  ManyToOne,
  PrimaryGeneratedColumn,
} from 'typeorm';
import { BaseEntity } from '../../utility/entity/base.entity';
import { EventSeries } from '../../event/entity/event-series.entity';
import { Event } from '../../event/entity/event.entity';
import { FirstTimer } from '../../follow-up/entity/first-timer.entity';
import {
  PlannedVisitKind,
  PlannedVisitSource,
  PlannedVisitStatus,
} from '../enum/planned-visit.enum';

// Someone who planned a visit (or asked to join a group) from Discover. They become a first-timer only when they come.
@Entity({ name: 'planned_visits' })
export class PlannedVisit extends BaseEntity {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'varchar', default: PlannedVisitKind.VISIT })
  kind: PlannedVisitKind;

  @Column({ type: 'varchar', length: 120 })
  name: string;

  @Column({ type: 'varchar', length: 160 })
  email: string;

  @Column({ type: 'varchar', length: 32, nullable: true })
  phone: string | null;

  @Column({ type: 'date', name: 'visit_date' })
  visitDate: string;

  @ManyToOne(() => EventSeries, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'series_id' })
  series: EventSeries | null;

  // "Sunday service · 8:00 am", kept as text so it still reads right if the service changes later.
  @Column({
    type: 'varchar',
    length: 160,
    name: 'service_label',
    nullable: true,
  })
  serviceLabel: string | null;

  @ManyToOne(() => Event, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'event_id' })
  event: Event | null;

  @Column({ type: 'varchar', length: 500, nullable: true })
  note: string | null;

  @Column({ type: 'varchar', default: PlannedVisitStatus.EXPECTED })
  status: PlannedVisitStatus;

  @Column({ type: 'varchar', default: PlannedVisitSource.DISCUVA_LISTING })
  source: PlannedVisitSource;

  // The advert tapped last before planning, when attribution is on (public.adverts; no FK across schemas).
  @Column({ name: 'advert_id', type: 'uuid', nullable: true })
  advertId: string | null;

  @ManyToOne(() => FirstTimer, { nullable: true, onDelete: 'SET NULL' })
  @JoinColumn({ name: 'first_timer_id' })
  firstTimer: FirstTimer | null;

  @Column({ type: 'varchar', length: 64, name: 'cancel_token_hash' })
  cancelTokenHash: string;

  @Column({ type: 'timestamptz', name: 'reminded_at', nullable: true })
  remindedAt: Date | null;

  @Column({ type: 'timestamptz', name: 'missed_email_sent_at', nullable: true })
  missedEmailSentAt: Date | null;

  @Column({ type: 'timestamptz', name: 'decided_at', nullable: true })
  decidedAt: Date | null;
}
