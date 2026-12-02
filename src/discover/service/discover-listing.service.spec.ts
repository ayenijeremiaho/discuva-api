import * as tenantContext from '../../tenant/utility/run-in-tenant-context';
import { DiscoverListingService } from './discover-listing.service';
import { OrganisationTypeEnum } from '../../tenant/enum/organisation-type.enum';
import { EventAudienceEnum } from '../../event/enums/event-audience.enum';
import { EventRecurrencePatternEnum } from '../../event/enums/event-recurrence-patterns.enums';

const NOW = new Date('2026-11-18T10:00:00Z');

const church = (over: Record<string, unknown> = {}) => ({
  id: 't1',
  subdomain: 'grace',
  schemaName: 'tenant_grace',
  name: 'Grace Chapel',
  logoUrl: 'https://img/logo.png',
  tagline: 'Come as you are',
  address: '1 Church Road',
  supportEmail: 'hello@grace.test',
  timezone: 'Africa/Lagos',
  isActive: true,
  archivedAt: null,
  closedAt: null,
  verifiedAt: new Date('2026-10-01'),
  orgType: OrganisationTypeEnum.CHURCH,
  requestDetails: { city: 'Ikeja', state: 'Lagos', countryCode: 'ng' },
  networkRootId: null,
  networkLabel: null,
  ...over,
});

const venue = {
  id: 'v1',
  name: 'Main auditorium',
  address: '12 Allen Avenue',
  latitude: 6.601234,
  longitude: 3.351234,
};

const sundays = {
  id: 's-sun',
  name: 'Sunday service',
  recurrencePattern: EventRecurrencePatternEnum.WEEKLY,
  recurrenceInterval: 1,
  startDate: '2026-11-01',
  endDate: null,
};

// Sunday 8:00 Lagos = 07:00 UTC; 29 Nov is skipped.
const occurrence = (date: string, slots = [{ audience: null }]) => ({
  id: `e-${date}`,
  recurringEventId: 's-sun',
  seriesOccurrenceDate: date,
  startTime: new Date(`${date}T07:00:00Z`),
  serviceSlots: slots.map((s, i) => ({
    id: `sl-${date}-${i}`,
    name: i === 0 ? 'First service' : 'Workers meeting',
    startTime: new Date(`${date}T0${7 + i}:00:00Z`),
    audience: s.audience,
    venueOverride: null,
    config: { id: 'c1', defaultVenue: venue },
  })),
});

describe('DiscoverListingService', () => {
  const cache = { delGlobal: jest.fn() };
  let service: DiscoverListingService;
  const tenantRepo = { findOne: jest.fn() };
  const listingRepo = {
    delete: jest.fn(),
    createQueryBuilder: jest.fn(),
    metadata: {
      findColumnWithPropertyName: (p: string) => ({
        databaseName: p.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`),
      }),
    },
  };
  const settingsRepo = { findOne: jest.fn() };
  const seriesRepo = { find: jest.fn() };
  const eventRepo = { find: jest.fn() };
  const venueRepo = { findOne: jest.fn() };
  const pageRepo = { findOne: jest.fn() };
  const ministerRepo = { find: jest.fn() };
  const eventCopyRepo = {
    find: jest.fn(),
    delete: jest.fn(),
    insert: jest.fn(),
  };
  const queue = { isOnFor: jest.fn(), off: jest.fn() };
  const cls = { get: jest.fn().mockReturnValue('t1') };

  beforeEach(() => {
    jest.useFakeTimers().setSystemTime(NOW);
    jest.clearAllMocks();
    queue.isOnFor.mockResolvedValue(true);
    queue.off.mockResolvedValue(false);
    settingsRepo.findOne.mockResolvedValue(null);
    seriesRepo.find.mockResolvedValue([sundays]);
    eventRepo.find.mockResolvedValue([
      occurrence('2026-11-22', [
        { audience: null },
        { audience: EventAudienceEnum.WORKERS },
      ]),
      occurrence('2026-12-06'),
      occurrence('2026-12-13'),
    ]);
    venueRepo.findOne.mockResolvedValue(null);
    pageRepo.findOne.mockResolvedValue(null);
    ministerRepo.find.mockResolvedValue([]);
    eventCopyRepo.find.mockResolvedValue([]);
    service = new DiscoverListingService(
      tenantRepo as any,
      listingRepo as any,
      settingsRepo as any,
      seriesRepo as any,
      eventRepo as any,
      venueRepo as any,
      pageRepo as any,
      ministerRepo as any,
      eventCopyRepo as any,
      queue as any,
      cache as any,
      cls as any,
      {} as any,
    );
  });

  afterEach(() => jest.useRealTimers());

  describe('who is listed', () => {
    it.each([
      ['Discover is off for the church', {}, 'DISCOVER_OFF', false],
      [
        'the church is not verified',
        { verifiedAt: null },
        'NOT_VERIFIED',
        true,
      ],
      [
        'the church is archived',
        { archivedAt: new Date() },
        'NOT_ACTIVE',
        true,
      ],
      ['the church is closed', { closedAt: new Date() }, 'NOT_ACTIVE', true],
      [
        'its address is a word Discover uses for its own pages',
        { subdomain: 'events' },
        'ADDRESS_RESERVED',
        true,
      ],
      ['the church is inactive', { isActive: false }, 'NOT_ACTIVE', true],
      [
        'it is a ministry or NGO',
        { orgType: OrganisationTypeEnum.MINISTRY },
        'TYPE_NOT_LISTED',
        true,
      ],
    ])('leaves it out when %s', async (_label, over, reason, on) => {
      queue.isOnFor.mockResolvedValue(on);
      const built = await service.build(church(over) as any);
      expect(built).toEqual({ row: null, reason });
    });

    it('lists a verified church by default', async () => {
      const { row } = await service.build(church() as any);
      expect(row).toMatchObject({
        tenantId: 't1',
        address: 'grace',
        name: 'Grace Chapel',
      });
    });

    it('leaves a church out when an owner hid the listing', async () => {
      settingsRepo.findOne.mockResolvedValue({ listed: false });
      expect((await service.build(church() as any)).reason).toBe(
        'SWITCHED_OFF',
      );
    });

    it('lists a group only once an owner switches it on', async () => {
      const group = church({ orgType: OrganisationTypeEnum.GROUP });
      expect((await service.build(group as any)).reason).toBe('SWITCHED_OFF');
      settingsRepo.findOne.mockResolvedValue({
        listed: true,
        hiddenSeries: [],
      });
      expect((await service.build(group as any)).row).not.toBeNull();
    });
  });

  describe('what a listing shows', () => {
    it('shows the church, its town and its main venue pin', async () => {
      const { row } = await service.build(church() as any);
      expect(row).toMatchObject({
        logoUrl: 'https://img/logo.png',
        tagline: 'Come as you are',
        streetAddress: '12 Allen Avenue',
        town: 'Ikeja',
        region: 'Lagos',
        countryCode: 'NG',
        latitude: 6.601234,
        longitude: 3.351234,
        approximate: false,
        venueName: 'Main auditorium',
        supportEmail: 'hello@grace.test',
      });
    });

    it('shows regular open services with their times, upcoming dates and skipped weeks', async () => {
      const { row } = await service.build(church() as any);
      expect(row!.meetingTimes).toEqual([
        {
          seriesId: 's-sun',
          name: 'Sunday service',
          pattern: 'weekly',
          interval: 1,
          note: null,
          slots: [
            { name: 'First service', time: '08:00', venue: 'Main auditorium' },
          ],
          dates: ['2026-11-22', '2026-12-06', '2026-12-13'],
          skipped: ['2026-11-29'],
        },
      ]);
    });

    it('leaves out services the church unticked and adds its notes', async () => {
      settingsRepo.findOne.mockResolvedValue({
        listed: null,
        hiddenSeries: ['s-mid'],
        seriesNotes: { 's-sun': '  Interpreted in Yoruba ' },
      });
      seriesRepo.find.mockResolvedValue([
        sundays,
        { ...sundays, id: 's-mid', name: 'Midweek' },
      ]);
      const { row } = await service.build(church() as any);
      expect(row!.meetingTimes.map((m) => m.name)).toEqual(['Sunday service']);
      expect(row!.meetingTimes[0].note).toBe('Interpreted in Yoruba');
    });

    it('skips a service whose every slot is only for workers or a group', async () => {
      eventRepo.find.mockResolvedValue([
        occurrence('2026-11-22', [{ audience: EventAudienceEnum.WORKERS }]),
      ]);
      const { row } = await service.build(church() as any);
      expect(row!.meetingTimes).toEqual([]);
    });

    it('has no meeting times and falls back to any venue when there are no regular services', async () => {
      seriesRepo.find.mockResolvedValue([]);
      venueRepo.findOne.mockResolvedValue({
        ...venue,
        name: 'Hall',
        address: null,
      });
      const { row } = await service.build(church() as any);
      expect(row).toMatchObject({
        meetingTimes: [],
        venueName: 'Hall',
        streetAddress: '1 Church Road',
      });
      expect(eventRepo.find).not.toHaveBeenCalled();
    });

    it('shows a group by area only, never a street or exact pin', async () => {
      settingsRepo.findOne.mockResolvedValue({
        listed: true,
        hiddenSeries: [],
      });
      const { row } = await service.build(
        church({ orgType: OrganisationTypeEnum.GROUP }) as any,
      );
      expect(row).toMatchObject({
        streetAddress: null,
        venueName: null,
        latitude: 6.6,
        longitude: 3.35,
        approximate: true,
      });
    });

    it('uses the town and region the church typed over its sign-up details', async () => {
      settingsRepo.findOne.mockResolvedValue({
        listed: null,
        hiddenSeries: [],
        town: 'Opebi',
        region: 'Lagos State',
      });
      const { row } = await service.build(church() as any);
      expect(row).toMatchObject({ town: 'Opebi', region: 'Lagos State' });
    });

    it('links the chosen page only while it is published', async () => {
      settingsRepo.findOne.mockResolvedValue({
        listed: null,
        hiddenSeries: [],
        pageId: 'p1',
      });
      pageRepo.findOne.mockResolvedValue({ id: 'p1', slug: 'welcome' });
      expect((await service.build(church() as any)).row!.pageSlug).toBe(
        'welcome',
      );
      expect(pageRepo.findOne).toHaveBeenCalledWith(
        expect.objectContaining({ where: { id: 'p1', isPublished: true } }),
      );
    });

    it('names a branch by its path', async () => {
      tenantRepo.findOne.mockResolvedValue({ id: 'root', name: 'ABC Church' });
      const { row } = await service.build(
        church({
          networkRootId: 'root',
          networkLabel: 'Ikeja',
          name: 'ABC Ikeja',
        }) as any,
      );
      expect(row!.name).toBe('ABC Church · Ikeja');
    });
  });

  describe('rebuild', () => {
    it('leaves rows alone while Discover is off', async () => {
      queue.off.mockResolvedValue(true);
      expect(await service.rebuild('t1')).toBe(false);
      expect(tenantRepo.findOne).not.toHaveBeenCalled();
      expect(listingRepo.delete).not.toHaveBeenCalled();
    });

    it('removes the row when the church is gone', async () => {
      tenantRepo.findOne.mockResolvedValue(null);
      expect(await service.rebuild('t1')).toBe(false);
      expect(listingRepo.delete).toHaveBeenCalledWith({ tenantId: 't1' });
    });

    it("replaces the church's public events, keeping what staff hid, with ministers and searchable text", async () => {
      const qb: any = {
        insert: () => qb,
        into: () => qb,
        values: () => qb,
        orUpdate: () => qb,
        execute: jest.fn(),
      };
      listingRepo.createQueryBuilder.mockReturnValue(qb);
      tenantRepo.findOne.mockResolvedValue(church());
      jest
        .spyOn(tenantContext, 'runInTenantContext')
        .mockImplementation((_c: any, _t: any, _e: any, fn: any) => fn());
      eventRepo.find
        .mockResolvedValueOnce([occurrence('2026-11-22')])
        .mockResolvedValueOnce([
          {
            id: 'e1',
            name: 'Night of Worship',
            description: 'All welcome',
            startTime: new Date('2026-11-20T18:00:00Z'),
            endTime: new Date('2026-11-20T21:00:00Z'),
            posterUrl: 'https://res.cloudinary.com/p.jpg',
            serviceSlots: [],
          },
        ]);
      ministerRepo.find.mockResolvedValue([
        {
          name: 'Minister Ada Eze',
          role: 'MUSIC_MINISTER',
          photoUrl: null,
          link: null,
          event: { id: 'e1' },
        },
      ]);
      eventCopyRepo.find.mockResolvedValue([
        {
          eventId: 'e1',
          hiddenAt: new Date('2026-11-18'),
          hiddenReason: 'Spam',
        },
      ]);
      settingsRepo.findOne.mockResolvedValue({ posterStyle: 'ocean' });
      await service.rebuild('t1');
      expect(eventCopyRepo.delete).toHaveBeenCalledWith({ tenantId: 't1' });
      const [rows] = eventCopyRepo.insert.mock.calls[0];
      expect(rows[0]).toMatchObject({
        tenantId: 't1',
        eventId: 'e1',
        title: 'Night of Worship',
        posterStyle: 'ocean',
        venueName: 'Main auditorium',
        latitude: 6.601234,
        ministers: [
          {
            name: 'Minister Ada Eze',
            role: 'MUSIC_MINISTER',
            photoUrl: null,
            link: null,
          },
        ],
        hiddenReason: 'Spam',
      });
      expect(rows[0].searchText).toBe(
        'night of worship grace chapel ikeja minister ada eze',
      );
      expect(cache.delGlobal).toHaveBeenCalledWith('discover:event-page:e1');
    });

    it('removes all events when the church is no longer listed', async () => {
      tenantRepo.findOne.mockResolvedValue(church({ verifiedAt: null }));
      jest
        .spyOn(tenantContext, 'runInTenantContext')
        .mockImplementation((_c: any, _t: any, _e: any, fn: any) => fn());
      await service.rebuild('t1');
      expect(eventCopyRepo.delete).toHaveBeenCalledWith({ tenantId: 't1' });
      expect(eventCopyRepo.insert).not.toHaveBeenCalled();
    });

    it('never overwrites what staff hid', async () => {
      const qb: any = {
        insert: () => qb,
        into: () => qb,
        values: jest.fn(() => qb),
        orUpdate: jest.fn(() => qb),
        execute: jest.fn(),
      };
      listingRepo.createQueryBuilder.mockReturnValue(qb);
      tenantRepo.findOne.mockResolvedValue(church());
      jest.spyOn(service, 'build').mockResolvedValue({
        row: { tenantId: 't1', name: 'Grace' } as any,
        reason: null,
      });
      const run = jest
        .spyOn(tenantContext, 'runInTenantContext')
        .mockImplementation((_c: any, _t: any, _e: any, fn: any) => fn());
      expect(await service.rebuild('t1')).toBe(true);
      const [columns, conflict] = qb.orUpdate.mock.calls[0];
      expect(conflict).toEqual(['tenant_id']);
      expect(columns).toEqual(['name', 'updated_at']);
      expect(columns).not.toContain('hidden_at');
      run.mockRestore();
    });
  });
});
