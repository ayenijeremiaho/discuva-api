import { BadRequestException, NotFoundException } from '@nestjs/common';
import { createHash } from 'crypto';
import { DiscoverVisitService } from './discover-visit.service';
import {
  PlannedVisitKind,
  PlannedVisitSource,
  PlannedVisitStatus,
} from '../enum/planned-visit.enum';
import * as tenantContext from '../../tenant/utility/run-in-tenant-context';

const NOW = new Date('2026-11-18T10:00:00Z'); // 11:00 in Lagos

const church = {
  id: 't1',
  schemaName: 'tenant_grace',
  subdomain: 'grace',
  name: 'Grace Chapel',
  timezone: 'Africa/Lagos',
  address: '1 Church Road',
  orgType: 'CHURCH',
};

const listing = {
  address: 'grace',
  name: 'Grace Chapel',
  streetAddress: '12 Allen Avenue',
  latitude: 6.6,
  longitude: 3.35,
  approximate: false,
  meetingTimes: [],
};

const dto = (over: object = {}) => ({
  name: 'Tolu Adebayo',
  email: 'Tolu@Example.com',
  date: '2026-11-22',
  ...over,
});

describe('DiscoverVisitService', () => {
  let adverts: { creditFor: jest.Mock };
  let service: DiscoverVisitService;
  const tenantRepo = { findOne: jest.fn() };
  const listingRepo = { findOne: jest.fn() };
  const count = { getCount: jest.fn() };
  const visitRepo = {
    createQueryBuilder: jest.fn(() => ({
      where: () => ({ andWhere: () => ({ andWhere: () => count }) }),
    })),
    create: jest.fn((v) => v),
    save: jest.fn(async (v) => ({ id: 'v1', ...v })),
    findOne: jest.fn(),
    update: jest.fn(),
  };
  const seriesRepo = { findOne: jest.fn() };
  const eventRepo = { findOne: jest.fn() };
  const settingsRepo = { findOne: jest.fn() };
  const adminRepo = {};
  const jobs = new Map<string, { data: any; opts: any; remove: jest.Mock }>();
  const queue = {
    add: jest.fn(async (data, opts) => {
      jobs.set(opts.jobId, { data, opts, remove: jest.fn() });
    }),
    getJob: jest.fn(async (id: string) => jobs.get(id) ?? null),
  };
  const listings = { listing: jest.fn(), event: jest.fn() };
  const adminAccess = { isOn: jest.fn().mockResolvedValue(false) };
  const email = {
    queueEmailWithTemplate: jest.fn().mockResolvedValue('id'),
    logFailure: jest.fn(),
  };
  const cache = { incrGlobal: jest.fn().mockResolvedValue(1) };
  const config = { get: () => 'https://discuva.org' };
  const cls = { get: jest.fn().mockReturnValue(undefined) };
  const staff = jest.fn();

  beforeEach(() => {
    jest
      .useFakeTimers({ doNotFake: ['nextTick', 'setImmediate'] })
      .setSystemTime(NOW);
    jest.clearAllMocks();
    jobs.clear();
    jest
      .spyOn(tenantContext, 'runInTenantContext')
      .mockImplementation((_c, _t, _e, fn) => fn());
    tenantRepo.findOne.mockResolvedValue(church);
    adverts = { creditFor: jest.fn().mockResolvedValue(null) };
    listings.listing.mockResolvedValue(listing);
    listingRepo.findOne.mockResolvedValue(listing);
    count.getCount.mockResolvedValue(0);
    cache.incrGlobal.mockResolvedValue(1);
    cls.get.mockReturnValue(undefined);
    seriesRepo.findOne.mockResolvedValue({ id: 's1', name: 'Sunday service' });
    service = new DiscoverVisitService(
      tenantRepo as any,
      listingRepo as any,
      visitRepo as any,
      seriesRepo as any,
      eventRepo as any,
      settingsRepo as any,
      adminRepo as any,
      queue as any,
      listings as any,
      adminAccess as any,
      email as any,
      cache as any,
      config as any,
      cls as any,
      {} as any,
      adverts as any,
    );
    jest.spyOn(service as any, 'notifyStaff').mockImplementation(staff);
  });

  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  describe('planning a visit', () => {
    it("reads a local number by the church's country", async () => {
      listings.listing.mockResolvedValue({ ...listing, countryCode: 'GH' });
      await service.plan('grace', dto({ phone: '024 123 4567' }));
      expect(visitRepo.save.mock.calls[0][0].phone).toBe('+233241234567');
    });

    it('saves the visit, emails the visitor, tells the follow-up team and books the reminder and the day-after email', async () => {
      const res = await service.plan(
        'grace',
        dto({
          seriesId: '5f0c2c4e-1111-4b8a-9c3d-000000000001',
          time: '08:00',
          phone: '+2348030000000',
        }),
      );
      expect(res.token).toMatch(/^grace\./);
      const saved = visitRepo.save.mock.calls[0][0];
      expect(saved).toMatchObject({
        kind: PlannedVisitKind.VISIT,
        status: PlannedVisitStatus.EXPECTED,
        email: 'tolu@example.com',
        visitDate: '2026-11-22',
        serviceLabel: 'Sunday service · 8:00 am',
      });
      expect(saved.cancelTokenHash).toBe(
        createHash('sha256').update(res.token!).digest('hex'),
      );
      expect(email.queueEmailWithTemplate).toHaveBeenCalledWith(
        'tolu@example.com',
        "You're expected at Grace Chapel",
        'discover-visit-confirmed',
        expect.objectContaining({
          firstName: 'Tolu',
          visitDate: 'Sunday 22 November',
          address: '12 Allen Avenue',
          cancelUrl: `https://discuva.org/discover/visits/${res.token}`,
        }),
      );
      expect(staff).toHaveBeenCalled();
      // 6 pm Lagos on Sat 21 Nov is 17:00 UTC; the day-after email is 10 am Lagos on Mon 23 Nov.
      expect(jobs.get('visit-remind:v1')!.opts.delay).toBe(
        Date.parse('2026-11-21T17:00:00Z') - NOW.getTime(),
      );
      expect(jobs.get('visit-after:v1')!.opts.delay).toBe(
        Date.parse('2026-11-23T09:00:00Z') - NOW.getTime(),
      );
      expect(jobs.get('visit-remind:v1')!.data).toMatchObject({
        tenantId: 't1',
        schemaName: 'tenant_grace',
        token: res.token,
      });
    });

    it('marks a visit that came from an advert the server accepts', async () => {
      adverts.creditFor.mockResolvedValue('ad-1');
      await service.plan(
        'grace',
        dto({
          seriesId: '5f0c2c4e-1111-4b8a-9c3d-000000000001',
          time: '08:00',
          advertId: 'ad-1',
        }),
      );
      expect(adverts.creditFor).toHaveBeenCalledWith(
        expect.any(String),
        'ad-1',
      );
      expect(visitRepo.save.mock.calls[0][0]).toMatchObject({
        source: PlannedVisitSource.ADVERT,
        advertId: 'ad-1',
      });
    });

    it('marks a visit from a tapped advert with that advert, checked on the server', async () => {
      adverts.creditFor.mockResolvedValue('ad1');
      await service.plan(
        'grace',
        dto({
          seriesId: '5f0c2c4e-1111-4b8a-9c3d-000000000001',
          time: '08:00',
          advertId: '9d1c2c4e-1111-4b8a-9c3d-000000000009',
        }),
      );
      expect(adverts.creditFor).toHaveBeenCalledWith(
        expect.any(String),
        '9d1c2c4e-1111-4b8a-9c3d-000000000009',
      );
      expect(visitRepo.save.mock.calls[0][0]).toMatchObject({
        source: 'ADVERT',
        advertId: 'ad1',
      });
    });

    it('plans to attend an event on its own date, labelled with the event', async () => {
      listings.event.mockResolvedValue({
        eventId: 'e1',
        title: 'Night of Worship',
        startsAt: '2026-11-20T18:00:00Z',
        church: { address: 'grace' },
      });
      await service.plan('grace', dto({ eventId: 'e1', date: undefined }));
      expect(visitRepo.save.mock.calls[0][0]).toMatchObject({
        visitDate: '2026-11-20',
        serviceLabel: 'Night of Worship · 7:00 pm',
        event: { id: 'e1' },
        series: null,
      });
    });

    it("refuses another church's event", async () => {
      listings.event.mockResolvedValue({
        eventId: 'e1',
        title: 'X',
        startsAt: '2026-11-20T18:00:00Z',
        church: { address: 'other' },
      });
      await expect(
        service.plan('grace', dto({ eventId: 'e1' })),
      ).rejects.toThrow(/another church/);
    });

    it('skips the reminder when the visit is less than a day away', async () => {
      await service.plan('grace', dto({ date: '2026-11-18' }));
      expect(jobs.has('visit-remind:v1')).toBe(false);
      expect(jobs.has('visit-after:v1')).toBe(true);
    });

    it('quietly drops what the bot trap catches', async () => {
      expect(
        await service.plan('grace', dto({ website: 'spam.example' })),
      ).toEqual({ token: null, ok: true });
      expect(visitRepo.save).not.toHaveBeenCalled();
    });

    it.each([['2026-11-17'], ['2027-01-30']])(
      'refuses %s, outside the next two months',
      async (date) => {
        await expect(service.plan('grace', dto({ date }))).rejects.toThrow(
          BadRequestException,
        );
      },
    );

    it('limits how many open visits one email can have', async () => {
      count.getCount.mockResolvedValue(3);
      await expect(service.plan('grace', dto())).rejects.toThrow(
        /already planned/,
      );
    });

    it('limits how many visits a church takes in a day', async () => {
      cache.incrGlobal.mockResolvedValue(101);
      await expect(service.plan('grace', dto())).rejects.toThrow(
        /a lot of visit plans/,
      );
    });

    it('is not found when the listing is not on Discover', async () => {
      listings.listing.mockRejectedValue(new NotFoundException());
      await expect(service.plan('grace', dto())).rejects.toThrow(
        NotFoundException,
      );
    });

    it("sends a group's request to its leaders without emailing the person yet", async () => {
      tenantRepo.findOne.mockResolvedValue({ ...church, orgType: 'GROUP' });
      await service.plan('grace', dto({ note: 'New in Opebi' }));
      expect(visitRepo.save.mock.calls[0][0]).toMatchObject({
        kind: PlannedVisitKind.JOIN_REQUEST,
        status: PlannedVisitStatus.REQUESTED,
        note: 'New in Opebi',
      });
      expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
      expect(staff).toHaveBeenCalled();
      expect(jobs.has('visit-remind:v1')).toBe(false);
    });
  });

  describe('the visitor link', () => {
    const visit = {
      id: 'v1',
      kind: PlannedVisitKind.VISIT,
      status: PlannedVisitStatus.EXPECTED,
      name: 'Tolu Adebayo',
      email: 'tolu@example.com',
      visitDate: '2026-11-22',
      serviceLabel: null,
    };

    it('cancels once and removes both booked emails', async () => {
      visitRepo.findOne.mockResolvedValue(visit);
      jobs.set('visit-remind:v1', { data: {}, opts: {}, remove: jest.fn() });
      const after = { data: {}, opts: {}, remove: jest.fn() };
      jobs.set('visit-after:v1', after);
      expect(await service.cancel('grace.secret')).toEqual({
        status: PlannedVisitStatus.CANCELLED,
      });
      expect(visitRepo.update).toHaveBeenCalledWith('v1', {
        status: PlannedVisitStatus.CANCELLED,
      });
      expect(after.remove).toHaveBeenCalled();
      visitRepo.findOne.mockResolvedValue({
        ...visit,
        status: PlannedVisitStatus.CANCELLED,
      });
      visitRepo.update.mockClear();
      expect(await service.cancel('grace.secret')).toEqual({
        status: PlannedVisitStatus.CANCELLED,
      });
      expect(visitRepo.update).not.toHaveBeenCalled();
    });

    it('is not valid without a matching visit', async () => {
      visitRepo.findOne.mockResolvedValue(null);
      await expect(service.view('grace.nope')).rejects.toThrow(
        NotFoundException,
      );
      await expect(service.view('garbage')).rejects.toThrow(NotFoundException);
    });

    it("never shows a group's address before the leaders say yes", async () => {
      listingRepo.findOne.mockResolvedValue({
        ...listing,
        approximate: true,
        streetAddress: null,
      });
      visitRepo.findOne.mockResolvedValue({
        ...visit,
        kind: PlannedVisitKind.JOIN_REQUEST,
        status: PlannedVisitStatus.REQUESTED,
      });
      const view = await service.view('grace.secret');
      expect(view.church).toMatchObject({
        streetAddress: null,
        latitude: null,
        longitude: null,
      });
    });
  });

  describe('timed emails', () => {
    const visit = {
      id: 'v1',
      kind: PlannedVisitKind.VISIT,
      status: PlannedVisitStatus.EXPECTED,
      name: 'Tolu Adebayo',
      email: 'tolu@example.com',
      visitDate: '2026-11-22',
      serviceLabel: null,
      remindedAt: null,
      missedEmailSentAt: null,
    };

    it('reminds an expected visitor once, with the same link as before', async () => {
      visitRepo.findOne.mockResolvedValue(visit);
      await service.remind('t1', 'v1', 'grace.secret');
      expect(email.queueEmailWithTemplate).toHaveBeenCalledWith(
        'tolu@example.com',
        expect.any(String),
        'discover-visit-reminder',
        expect.objectContaining({
          cancelUrl: 'https://discuva.org/discover/visits/grace.secret',
        }),
      );
      visitRepo.findOne.mockResolvedValue({ ...visit, remindedAt: new Date() });
      email.queueEmailWithTemplate.mockClear();
      await service.remind('t1', 'v1', 'grace.secret');
      expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
    });

    it.each([PlannedVisitStatus.CAME, PlannedVisitStatus.CANCELLED])(
      'sends nothing once the visit is %s',
      async (status) => {
        visitRepo.findOne.mockResolvedValue({ ...visit, status });
        await service.remind('t1', 'v1', null);
        await service.afterVisit('t1', 'v1');
        expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
      },
    );

    it("sends one kind email the day after when they weren't recorded as coming", async () => {
      visitRepo.findOne.mockResolvedValue(visit);
      listingRepo.findOne.mockResolvedValue({
        ...listing,
        meetingTimes: [
          {
            seriesId: 's1',
            name: 'Sunday service',
            pattern: 'weekly',
            interval: 1,
            note: null,
            slots: [{ name: null, time: '08:00', venue: null }],
            dates: ['2026-11-29'],
            skipped: [],
          },
        ],
      });
      await service.afterVisit('t1', 'v1');
      expect(visitRepo.update).toHaveBeenCalledWith('v1', {
        missedEmailSentAt: expect.any(Date),
      });
      expect(email.queueEmailWithTemplate).toHaveBeenCalledWith(
        'tolu@example.com',
        'Sorry we missed you',
        'discover-visit-missed',
        expect.objectContaining({
          nextMeetings: ['Sundays · 8:00 am'],
          listingUrl: 'https://discuva.org/discover/grace',
        }),
      );
    });
  });

  describe("a group's leaders decide", () => {
    const request = {
      id: 'v1',
      kind: PlannedVisitKind.JOIN_REQUEST,
      status: PlannedVisitStatus.REQUESTED,
      name: 'Kemi Adeyemi',
      email: 'kemi@example.com',
      visitDate: '2026-11-19',
      serviceLabel: 'Prayer meeting · 6:30 pm',
      series: null,
    };

    beforeEach(() => {
      cls.get.mockReturnValue('t1');
      tenantRepo.findOne.mockResolvedValue({
        ...church,
        orgType: 'GROUP',
        address: '4 Bode Close, Opebi',
      });
      listingRepo.findOne.mockResolvedValue({
        ...listing,
        approximate: true,
        streetAddress: null,
      });
      jobs.set('visit-after:v1', {
        data: { token: 'grace.original' },
        opts: {},
        remove: jest.fn(),
      });
    });

    it('says yes: sends the address with their original link and books the reminder', async () => {
      visitRepo.findOne.mockResolvedValue(request);
      expect(await service.decide('v1', true)).toEqual({
        id: 'v1',
        status: PlannedVisitStatus.EXPECTED,
      });
      expect(email.queueEmailWithTemplate).toHaveBeenCalledWith(
        'kemi@example.com',
        expect.any(String),
        'discover-join-approved',
        expect.objectContaining({
          address: '4 Bode Close, Opebi',
          cancelUrl: 'https://discuva.org/discover/visits/grace.original',
        }),
      );
      expect(jobs.has('visit-remind:v1')).toBe(true);
    });

    it('not this time: a kind note with no address, and nothing else booked', async () => {
      visitRepo.findOne.mockResolvedValue(request);
      expect(await service.decide('v1', false)).toEqual({
        id: 'v1',
        status: PlannedVisitStatus.DECLINED,
      });
      const [, , template, data] = email.queueEmailWithTemplate.mock.calls[0];
      expect(template).toBe('discover-join-declined');
      expect(data).toEqual({ firstName: 'Kemi' });
    });

    it('refuses to answer twice, or after the date', async () => {
      visitRepo.findOne.mockResolvedValue({
        ...request,
        status: PlannedVisitStatus.EXPECTED,
      });
      await expect(service.decide('v1', true)).rejects.toThrow(
        /already been answered/,
      );
      visitRepo.findOne.mockResolvedValue({
        ...request,
        visitDate: '2026-11-17',
      });
      await expect(service.decide('v1', true)).rejects.toThrow(
        /date has passed/,
      );
    });
  });
});
