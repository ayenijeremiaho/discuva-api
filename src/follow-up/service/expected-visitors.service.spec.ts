import { BadRequestException, NotFoundException } from '@nestjs/common';
import { ExpectedVisitorsService } from './expected-visitors.service';
import { PlannedVisitStatus } from '../../discover/enum/planned-visit.enum';
import { FirstTimerSourceEnum } from '../enums/follow-up.enum';

describe('ExpectedVisitorsService', () => {
  const qb: any = {};
  for (const m of [
    'leftJoin',
    'select',
    'where',
    'andWhere',
    'orderBy',
    'addOrderBy',
    'skip',
    'take',
  ])
    qb[m] = jest.fn(() => qb);
  qb.getManyAndCount = jest.fn().mockResolvedValue([[], 0]);
  const visitRepo = {
    createQueryBuilder: jest.fn(() => qb),
    findOne: jest.fn(),
    update: jest.fn(),
    delete: jest.fn(),
    query: jest.fn(),
  };
  const visits = {
    expiryDays: jest.fn().mockResolvedValue(7),
    decide: jest.fn(),
    unschedule: jest.fn(),
  };
  const followUp = {
    createFirstTimerByAdmin: jest.fn().mockResolvedValue({ id: 'ft-1' }),
  };
  const tz = { get: jest.fn().mockResolvedValue('Africa/Lagos') };
  let service: ExpectedVisitorsService;
  const visit = {
    id: 'v1',
    name: 'Tolu Ade Bayo',
    email: 'tolu@example.com',
    phone: null,
    visitDate: '2026-11-15',
    status: PlannedVisitStatus.EXPECTED,
  };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(new Date('2026-11-18T10:00:00Z'));
    jest.clearAllMocks();
    service = new ExpectedVisitorsService(
      visitRepo as any,
      visits as any,
      followUp as any,
      tz as any,
    );
  });
  afterEach(() => jest.useRealTimers());

  it('lists open visits from the expiry cutoff, soonest first', async () => {
    await service.list({});
    expect(qb.where).toHaveBeenCalledWith('v.status IN (:...s)', {
      s: [PlannedVisitStatus.EXPECTED, PlannedVisitStatus.REQUESTED],
    });
    expect(qb.andWhere).toHaveBeenCalledWith('v.visit_date >= :cutoff', {
      cutoff: '2026-11-11',
    });
    expect(qb.orderBy).toHaveBeenCalledWith('v.visitDate', 'ASC');
  });

  it('narrows open visits to the next few days and to one event', async () => {
    await service.list({
      days: 14,
      eventId: '5f0c2c4e-1111-4b8a-9c3d-000000000001',
    });
    expect(qb.andWhere).toHaveBeenCalledWith('v.visit_date <= :until', {
      until: '2026-12-02',
    });
    expect(qb.andWhere).toHaveBeenCalledWith('v.event_id = :eventId', {
      eventId: '5f0c2c4e-1111-4b8a-9c3d-000000000001',
    });
  });

  it('lists expired visits as open ones past the cutoff', async () => {
    await service.list({ view: 'expired' });
    expect(qb.andWhere).toHaveBeenCalledWith('v.visit_date < :cutoff', {
      cutoff: '2026-11-11',
    });
  });

  it('needs a phone number before someone without one becomes a first-timer', async () => {
    visitRepo.findOne.mockResolvedValue(visit);
    await expect(service.came('v1', {}, 'admin-1')).rejects.toThrow(
      /phone number/,
    );
    expect(followUp.createFirstTimerByAdmin).not.toHaveBeenCalled();
  });

  it('records them as a first-timer from the Discuva listing on the day they planned', async () => {
    visitRepo.findOne.mockResolvedValue(visit);
    expect(
      await service.came('v1', { phone: '+2348030000000' }, 'admin-1'),
    ).toEqual({
      id: 'v1',
      status: PlannedVisitStatus.CAME,
      firstTimerId: 'ft-1',
    });
    expect(followUp.createFirstTimerByAdmin).toHaveBeenCalledWith(
      {
        firstname: 'Tolu',
        lastname: 'Ade Bayo',
        phone: '+2348030000000',
        email: 'tolu@example.com',
        source: FirstTimerSourceEnum.DISCOVER,
        visitedOn: '2026-11-15',
      },
      'admin-1',
    );
    expect(visitRepo.update).toHaveBeenCalledWith(
      { id: 'v1', status: PlannedVisitStatus.EXPECTED },
      { status: PlannedVisitStatus.CAME, firstTimer: { id: 'ft-1' } },
    );
  });

  it('marks someone as came only once', async () => {
    visitRepo.findOne.mockResolvedValue({
      ...visit,
      status: PlannedVisitStatus.CAME,
    });
    await expect(
      service.came('v1', { phone: '+2348030000000' }, 'admin-1'),
    ).rejects.toThrow(BadRequestException);
  });

  it('deletes a fake visit and its booked emails', async () => {
    visitRepo.findOne.mockResolvedValue({ id: 'v1' });
    expect(await service.remove('v1')).toEqual({ deleted: true });
    expect(visits.unschedule).toHaveBeenCalledWith('v1');
    visitRepo.findOne.mockResolvedValue(null);
    await expect(service.remove('nope')).rejects.toThrow(NotFoundException);
  });

  it("counts this month's planned visits and how many came", async () => {
    visitRepo.query.mockResolvedValue([
      { planned: 14, came: 6, expected: 5, requests: 1 },
    ]);
    expect(await service.summary()).toEqual({
      month: '2026-11',
      planned: 14,
      came: 6,
      expected: 5,
      requests: 1,
    });
    expect(visitRepo.query.mock.calls[0][1]).toEqual([
      '2026-11-01',
      '2026-11-11',
      '2026-11-18',
    ]);
  });
});
