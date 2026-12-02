import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { PlannedVisit } from '../../discover/entity/planned-visit.entity';
import { PlannedVisitStatus } from '../../discover/enum/planned-visit.enum';
import { DiscoverVisitService } from '../../discover/service/discover-visit.service';
import { ChurchTimezoneService } from '../../utility/service/church-timezone.service';
import { UtilityService } from '../../utility/service/utility.service';
import { addDays, localDate } from '../../event/types/slot-blueprint';
import { FirstTimerSourceEnum } from '../enums/follow-up.enum';
import {
  ExpectedView,
  ExpectedVisitorsQueryDto,
  TheyCameDto,
} from '../dto/expected-visitors.dto';
import { FollowUpService } from './follow-up.service';

const OPEN = [PlannedVisitStatus.EXPECTED, PlannedVisitStatus.REQUESTED];

// Follow-up → Expected visitors: people who planned a visit or asked to join from Discover.
@Injectable()
export class ExpectedVisitorsService {
  constructor(
    @InjectRepository(PlannedVisit)
    private readonly visitRepo: Repository<PlannedVisit>,
    private readonly visits: DiscoverVisitService,
    private readonly followUp: FollowUpService,
    private readonly tz: ChurchTimezoneService,
  ) {}

  async list(q: ExpectedVisitorsQueryDto) {
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const [today, expiry] = await Promise.all([
      this.today(),
      this.visits.expiryDays(),
    ]);
    const cutoff = addDays(today, -expiry);
    const qb = this.visitRepo
      .createQueryBuilder('v')
      .leftJoin('v.firstTimer', 'ft')
      .leftJoin('v.event', 'e')
      .select([
        'v.id',
        'v.kind',
        'v.name',
        'v.email',
        'v.phone',
        'v.visitDate',
        'v.serviceLabel',
        'v.note',
        'v.status',
        'v.source',
        'v.createdAt',
        'v.decidedAt',
        'ft.id',
        'e.id',
        'e.name',
      ]);
    this.applyView(qb, q.view ?? 'open', today, cutoff);
    if (q.eventId) qb.andWhere('v.event_id = :eventId', { eventId: q.eventId });
    if (q.days && (!q.view || q.view === 'open' || q.view === 'requests')) {
      qb.andWhere('v.visit_date <= :until', { until: addDays(today, q.days) });
    }
    qb.orderBy(
      'v.visitDate',
      q.view === 'came' || q.view === 'expired' || q.view === 'cancelled'
        ? 'DESC'
        : 'ASC',
    )
      .addOrderBy('v.createdAt', 'ASC')
      .skip((page - 1) * limit)
      .take(limit);
    const [rows, total] = await qb.getManyAndCount();
    return UtilityService.createPaginationResponse(rows, page, limit, total);
  }

  // Events people have planned to attend, for the list's Event filter.
  async events() {
    const today = await this.today();
    return this.visitRepo
      .createQueryBuilder('v')
      .innerJoin('v.event', 'e')
      .select('e.id', 'id')
      .addSelect('e.name', 'name')
      .addSelect('MIN(v.visit_date)', 'date')
      .addSelect('COUNT(*)::int', 'visits')
      .where('v.event_id IS NOT NULL')
      .andWhere('v.visit_date >= :from', { from: addDays(today, -30) })
      .groupBy('e.id')
      .addGroupBy('e.name')
      .orderBy('MIN(v.visit_date)', 'ASC')
      .limit(50)
      .getRawMany<{ id: string; name: string; date: string; visits: number }>();
  }

  // "Planned visits: N, came: M" for this month, plus what's waiting.
  async summary() {
    const [today, expiry] = await Promise.all([
      this.today(),
      this.visits.expiryDays(),
    ]);
    const monthStart = `${today.slice(0, 7)}-01`;
    const [row] = await this.visitRepo.query(
      `SELECT
         count(*) FILTER (WHERE visit_date >= $1 AND status <> 'DECLINED')::int AS planned,
         count(*) FILTER (WHERE visit_date >= $1 AND status = 'CAME')::int AS came,
         count(*) FILTER (WHERE status = 'EXPECTED' AND visit_date >= $2)::int AS expected,
         count(*) FILTER (WHERE status = 'REQUESTED' AND visit_date >= $3)::int AS requests
       FROM planned_visits
       WHERE status IN ('EXPECTED', 'REQUESTED', 'CAME', 'CANCELLED', 'DECLINED')
         AND visit_date >= LEAST($1::date, $2::date)`,
      [monthStart, addDays(today, -expiry), today],
    );
    return {
      month: today.slice(0, 7),
      planned: row?.planned ?? 0,
      came: row?.came ?? 0,
      expected: row?.expected ?? 0,
      requests: row?.requests ?? 0,
    };
  }

  // They came: becomes a first-timer from the Discuva listing (matching the visit by its email or phone), once.
  async came(id: string, dto: TheyCameDto, adminId: string) {
    const visit = await this.visitRepo.findOne({ where: { id } });
    if (!visit) throw new NotFoundException('Visit not found');
    if (visit.status !== PlannedVisitStatus.EXPECTED) {
      throw new BadRequestException(
        visit.status === PlannedVisitStatus.CAME
          ? 'They are already marked as came.'
          : 'Only an expected visit can be marked as came.',
      );
    }
    const phone = visit.phone ?? dto.phone;
    if (!phone)
      throw new BadRequestException(
        'Add their phone number to record them as a first-timer.',
      );
    const [firstname, ...rest] = visit.name.trim().split(/\s+/);
    const today = await this.today();
    const ft = await this.followUp.createFirstTimerByAdmin(
      {
        firstname,
        lastname: rest.join(' ') || '-',
        phone,
        email: visit.email,
        source: FirstTimerSourceEnum.DISCOVER,
        visitedOn: visit.visitDate <= today ? visit.visitDate : today,
      },
      adminId,
    );
    // Creating the first-timer normally matches this visit; this covers a visit whose details differ from the card.
    await this.visitRepo.update(
      { id: visit.id, status: PlannedVisitStatus.EXPECTED },
      { status: PlannedVisitStatus.CAME, firstTimer: { id: ft.id } },
    );
    return {
      id: visit.id,
      status: PlannedVisitStatus.CAME,
      firstTimerId: ft.id,
    };
  }

  decide(id: string, accept: boolean) {
    return this.visits.decide(id, accept);
  }

  // For fake or mistaken visits. Nobody is emailed.
  async remove(id: string) {
    const visit = await this.visitRepo.findOne({
      where: { id },
      select: { id: true },
    });
    if (!visit) throw new NotFoundException('Visit not found');
    await this.visitRepo.delete(id);
    await this.visits.unschedule(id);
    return { deleted: true };
  }

  private applyView(
    qb: ReturnType<Repository<PlannedVisit>['createQueryBuilder']>,
    view: ExpectedView,
    today: string,
    cutoff: string,
  ) {
    switch (view) {
      case 'requests':
        qb.where('v.status = :s', { s: PlannedVisitStatus.REQUESTED }).andWhere(
          'v.visit_date >= :today',
          { today },
        );
        return;
      case 'came':
        qb.where('v.status = :s', { s: PlannedVisitStatus.CAME });
        return;
      case 'cancelled':
        qb.where('v.status IN (:...s)', {
          s: [PlannedVisitStatus.CANCELLED, PlannedVisitStatus.DECLINED],
        });
        return;
      case 'expired':
        qb.where('v.status IN (:...s)', { s: OPEN }).andWhere(
          'v.visit_date < :cutoff',
          { cutoff },
        );
        return;
      default:
        qb.where('v.status IN (:...s)', { s: OPEN }).andWhere(
          'v.visit_date >= :cutoff',
          { cutoff },
        );
    }
  }

  private async today(): Promise<string> {
    return localDate(new Date(), await this.tz.get());
  }
}
