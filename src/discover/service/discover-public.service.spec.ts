import { NotFoundException } from '@nestjs/common';
import { DiscoverPublicService } from './discover-public.service';

const listing = {
  tenantId: 't1',
  address: 'grace',
  name: 'Grace Chapel',
  orgType: 'CHURCH',
  logoUrl: null,
  tagline: null,
  streetAddress: '12 Allen Avenue',
  town: 'Ikeja',
  region: 'Lagos',
  countryCode: 'NG',
  latitude: 6.6,
  longitude: 3.35,
  approximate: false,
  venueName: 'Main auditorium',
  meetingTimes: [{ seriesId: 'a' }, { seriesId: 'b' }, { seriesId: 'c' }],
  supportEmail: null,
  pageSlug: null,
  updatedAt: new Date('2026-11-18'),
};

const nightOfWorship = {
  tenantId: 't1',
  eventId: 'e1',
  title: 'Night of Worship',
  description: 'All welcome',
  startsAt: new Date('2026-11-20T18:00:00Z'),
  endsAt: new Date('2026-11-20T21:00:00Z'),
  posterUrl: null,
  ministers: [
    {
      name: 'Minister Ada Eze',
      role: 'MUSIC_MINISTER',
      photoUrl: null,
      link: null,
    },
    {
      name: 'The Psalmists',
      role: 'MUSIC_MINISTER',
      photoUrl: null,
      link: null,
    },
    { name: 'Pastor Kunle', role: 'SPEAKER', photoUrl: null, link: null },
    { name: 'Bimpe Ade', role: 'HOST', photoUrl: null, link: null },
  ],
  latitude: 6.6,
  longitude: 3.35,
  approximate: false,
  venueName: 'Main auditorium',
  streetAddress: '12 Allen Avenue',
  town: 'Ikeja',
  updatedAt: new Date('2026-11-18'),
};

function queryBuilder(rows: object[], raw: object[] = []) {
  const qb: any = {};
  for (const m of [
    'innerJoin',
    'where',
    'andWhere',
    'select',
    'addSelect',
    'setParameters',
    'orderBy',
    'addOrderBy',
    'offset',
    'limit',
  ])
    qb[m] = jest.fn(() => qb);
  qb.clone = () => qb;
  qb.getCount = jest.fn().mockResolvedValue(rows.length);
  qb.getRawOne = jest.fn().mockResolvedValue({ n: String(rows.length) });
  qb.getRawAndEntities = jest.fn().mockResolvedValue({ entities: rows, raw });
  qb.getMany = jest.fn().mockResolvedValue(rows);
  qb.getOne = jest.fn().mockResolvedValue(rows[0] ?? null);
  return qb;
}

describe('DiscoverPublicService', () => {
  const store = new Map<string, unknown>();
  const cache = {
    getGlobal: jest.fn(async (k: string) => store.get(k)),
    setGlobal: jest.fn((k: string, v: unknown) => store.set(k, v)),
  };
  const settings = { getNumber: jest.fn() };
  const accounts = { testTenantIds: jest.fn() };
  let qb: any;
  let eqb: any;
  const eventQuery = jest.fn().mockResolvedValue([]);
  let service: DiscoverPublicService;

  beforeEach(() => {
    jest.clearAllMocks();
    store.clear();
    settings.getNumber.mockResolvedValue(2);
    accounts.testTenantIds.mockResolvedValue(new Set(['t1']));
    qb = queryBuilder([listing], [{ distance: '10.94' }]);
    eqb = queryBuilder(
      [nightOfWorship],
      [
        {
          e_event_id: 'e1',
          churchAddress: 'grace',
          churchName: 'Grace Chapel',
          timezone: 'Africa/Lagos',
          distance: '1.24',
        },
      ],
    );
    service = new DiscoverPublicService(
      { createQueryBuilder: () => qb } as any,
      { createQueryBuilder: () => eqb, query: eventQuery } as any,
      cache as any,
      settings as any,
      accounts as any,
    );
  });

  it('is not found at Off', async () => {
    settings.getNumber.mockResolvedValue(0);
    await expect(service.search({})).rejects.toThrow(NotFoundException);
    await expect(service.listing('grace')).rejects.toThrow(NotFoundException);
  });

  it('names the churches the public sees: all at On, the test list at Test, none at Off', async () => {
    settings.getNumber.mockResolvedValue(2);
    expect(await service.shownTenants()).toBeNull();
    settings.getNumber.mockResolvedValue(1);
    expect(await service.shownTenants()).toEqual(new Set(['t1']));
    settings.getNumber.mockResolvedValue(0);
    expect(await service.shownTenants()).toEqual(new Set());
  });

  it('says Discover is available only when it is on for everyone', async () => {
    expect(await service.available()).toEqual({ on: true });
    settings.getNumber.mockResolvedValue(1);
    expect(await service.available()).toEqual({ on: false });
  });

  it('gives the church time zone with a listing', async () => {
    qb.getRawAndEntities.mockResolvedValue({
      entities: [listing],
      raw: [{ timezone: 'Africa/Lagos' }],
    });
    expect((await service.listing('grace')).timezone).toBe('Africa/Lagos');
  });

  it("gives the church's events that haven't ended, with which are selling tickets", async () => {
    const soon = Date.now() + 86_400_000;
    const ahead = {
      ...nightOfWorship,
      startsAt: new Date(soon),
      endsAt: new Date(soon + 3 * 3_600_000),
    };
    const ended = {
      ...nightOfWorship,
      eventId: 'e0',
      startsAt: new Date(Date.now() - 7_200_000),
      endsAt: new Date(Date.now() - 60_000),
    };
    qb.getRawAndEntities.mockResolvedValue({
      entities: [listing],
      raw: [{ schemaName: 'church_grace' }],
    });
    eqb.getMany.mockResolvedValue([ended, ahead]);
    eqb.getCount.mockResolvedValue(2);
    eventQuery.mockResolvedValueOnce([{ event_id: 'e1' }]);
    const one = await service.listing('grace');
    expect(one.events).toEqual([
      expect.objectContaining({ eventId: 'e1', tickets: true }),
    ]);
    expect(one.eventCount).toBe(1);
    expect(eventQuery.mock.calls[0][0]).toContain(
      '"church_grace".event_ticket_settings',
    );
  });

  it("filters event search to one church's address", async () => {
    await service.events({ church: 'grace' });
    expect(eqb.andWhere).toHaveBeenCalledWith('l.address = :church', {
      church: 'grace',
    });
  });

  it('shows only test churches in Test', async () => {
    settings.getNumber.mockResolvedValue(1);
    await service.search({});
    expect(qb.andWhere).toHaveBeenCalledWith('l.tenant_id IN (:...ids)', {
      ids: ['t1'],
    });
  });

  it('never shows hidden or no-longer-eligible churches', async () => {
    await service.search({});
    expect(qb.where).toHaveBeenCalledWith('l.hidden_at IS NULL');
    expect(qb.innerJoin.mock.calls[0][2]).toMatch(/t.verified_at IS NOT NULL/);
  });

  it('searches name and town with the wildcards in the text escaped', async () => {
    await service.search({ q: ' 50%_off ' });
    expect(qb.andWhere).toHaveBeenCalledWith(
      '(l.name ILIKE :p OR l.town ILIKE :p)',
      { p: '%50\\%\\_off%' },
    );
  });

  it('sorts near me by distance inside a box, with the distance on each card', async () => {
    const res = await service.search({ lat: 6.6, lng: 3.35 });
    expect(qb.andWhere).toHaveBeenCalledWith(
      'l.latitude BETWEEN :minLat AND :maxLat',
      expect.any(Object),
    );
    expect(qb.orderBy).toHaveBeenCalledWith('distance', 'ASC');
    expect(res.data[0].distanceKm).toBe(10.9);
    expect(res.data[0].meetingTimes).toHaveLength(2);
    expect(res.data[0]).not.toHaveProperty('tenantId');
  });

  it('keeps near me inside the chosen circle, 100 km unless told', async () => {
    await service.search({ lat: 6.6, lng: 3.35 });
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('<= :nearKm'),
      expect.objectContaining({ nearKm: 100, lat: 6.6, lng: 3.35 }),
    );
    qb.andWhere.mockClear();
    await service.search({ lat: 6.6, lng: 3.35, km: 25 });
    expect(qb.andWhere).toHaveBeenCalledWith(
      expect.stringContaining('<= :nearKm'),
      expect.objectContaining({ nearKm: 25 }),
    );
  });

  it('caches a search for five minutes', async () => {
    await service.search({ q: 'grace' });
    await service.search({ q: 'grace' });
    expect(qb.getRawAndEntities).toHaveBeenCalledTimes(1);
    expect(cache.setGlobal).toHaveBeenCalledWith(
      expect.stringMatching(/^discover:search:/),
      expect.any(Object),
      300,
    );
  });

  it('gives one listing without its internal id, and not found for unknown addresses', async () => {
    const one = await service.listing('Grace');
    expect(one).toMatchObject({
      address: 'grace',
      streetAddress: '12 Allen Avenue',
    });
    expect(one).not.toHaveProperty('tenantId');
    qb.getRawAndEntities.mockResolvedValue({ entities: [], raw: [] });
    await expect(service.listing('nobody')).rejects.toThrow(NotFoundException);
  });

  it('lists the other listed churches in its network, without their ids', async () => {
    qb.getRawAndEntities.mockResolvedValue({
      entities: [listing],
      raw: [{ networkRootId: 'root' }],
    });
    qb.getMany.mockResolvedValue([
      {
        tenantId: 't2',
        address: 'grace-lekki',
        name: 'Grace Chapel · Lekki',
        town: 'Lekki',
      },
      {
        tenantId: 't3',
        address: 'grace-yaba',
        name: 'Grace Chapel · Yaba',
        town: 'Yaba',
      },
    ]);
    const one = await service.listing('grace');
    expect(qb.andWhere).toHaveBeenCalledWith('t.network_root_id = :rootId', {
      rootId: 'root',
    });
    expect(one.network).toEqual([
      { address: 'grace-lekki', name: 'Grace Chapel · Lekki', town: 'Lekki' },
      { address: 'grace-yaba', name: 'Grace Chapel · Yaba', town: 'Yaba' },
    ]);
    settings.getNumber.mockResolvedValue(1);
    accounts.testTenantIds.mockResolvedValue(new Set(['t1', 't3']));
    expect(
      (await service.listing('grace')).network.map((n) => n.address),
    ).toEqual(['grace-yaba']);
  });

  it('hides a cached listing from Test mode when the church is not on the test list', async () => {
    await service.listing('grace');
    settings.getNumber.mockResolvedValue(1);
    accounts.testTenantIds.mockResolvedValue(new Set(['other']));
    await expect(service.listing('grace')).rejects.toThrow(NotFoundException);
  });

  describe('events near me', () => {
    beforeEach(() =>
      jest.useFakeTimers().setSystemTime(new Date('2026-11-18T10:00:00Z')),
    );
    afterEach(() => jest.useRealTimers());

    it('lists upcoming public events in the window, with up to three ministers and the church', async () => {
      const res = await service.events({ q: 'Ada', lat: 6.6, lng: 3.35 });
      expect(eqb.andWhere).toHaveBeenCalledWith(
        'e.starts_at < :to AND e.ends_at >= :from',
        {
          from: new Date('2026-11-18T10:00:00Z'),
          to: new Date('2026-12-18T10:00:00Z'),
        },
      );
      expect(eqb.andWhere).toHaveBeenCalledWith('e.search_text ILIKE :p', {
        p: '%ada%',
      });
      expect(eqb.orderBy).toHaveBeenCalledWith('e.startsAt', 'ASC');
      expect(res.data[0]).toMatchObject({
        eventId: 'e1',
        church: { address: 'grace', name: 'Grace Chapel' },
        timezone: 'Africa/Lagos',
        distanceKm: 1.2,
      });
      expect(res.data[0].ministers).toHaveLength(3);
      expect(res.services).toEqual([]);
    });

    it('never searches more than about two months at once', async () => {
      await service.events({
        from: new Date('2026-11-20T00:00:00Z'),
        to: new Date('2027-06-01T00:00:00Z'),
      });
      expect(eqb.andWhere).toHaveBeenCalledWith(
        'e.starts_at < :to AND e.ends_at >= :from',
        {
          from: new Date('2026-11-20T00:00:00Z'),
          to: new Date('2027-01-21T00:00:00Z'),
        },
      );
    });

    it('searches events within the chosen distance', async () => {
      await service.events({ lat: 6.6, lng: 3.35, km: 10 });
      expect(eqb.andWhere).toHaveBeenCalledWith(
        expect.stringContaining('e.latitude'),
        expect.objectContaining({ nearKm: 10 }),
      );
    });

    it("adds each church's next regular service in the window on the first page", async () => {
      qb.getRawAndEntities.mockResolvedValue({
        entities: [
          {
            ...listing,
            meetingTimes: [
              {
                seriesId: 's',
                name: 'Sunday service',
                pattern: 'weekly',
                interval: 1,
                note: null,
                slots: [{ name: null, time: '08:00', venue: null }],
                dates: ['2026-11-15', '2026-11-22'],
                skipped: [],
              },
            ],
          },
        ],
        raw: [{}],
      });
      const res = await service.events({ includeServices: true });
      expect(res.services).toEqual([
        {
          address: 'grace',
          name: 'Grace Chapel',
          town: 'Ikeja',
          date: '2026-11-22',
          when: 'Sundays · 8:00 am',
          distanceKm: null,
          latitude: 6.6,
          longitude: 3.35,
          approximate: false,
        },
      ]);
    });

    it('gives one event with all its ministers, or not found', async () => {
      jest.useFakeTimers({ now: new Date('2026-11-19T12:00:00Z') });
      const one = await service.event('e1');
      expect(one).toMatchObject({
        title: 'Night of Worship',
        streetAddress: '12 Allen Avenue',
        church: { address: 'grace' },
      });
      expect(one.ministers).toHaveLength(4);
      expect(one).not.toHaveProperty('tenantId');
      eqb.getRawAndEntities.mockResolvedValue({ entities: [], raw: [] });
      await expect(service.event('e2')).rejects.toThrow(NotFoundException);
      jest.useRealTimers();
    });

    it('answers repeat views of an event page from the cache for an hour, and drops it once it has ended', async () => {
      jest.useFakeTimers({ now: new Date('2026-11-19T12:00:00Z') });
      await service.event('e1');
      await service.event('e1');
      expect(eqb.getRawAndEntities).toHaveBeenCalledTimes(1);
      expect(cache.setGlobal).toHaveBeenCalledWith(
        'discover:event-page:e1',
        expect.objectContaining({ missing: false, tenantId: 't1' }),
        3600,
      );
      jest.setSystemTime(new Date('2026-11-21T12:00:00Z'));
      await expect(service.event('e1')).rejects.toThrow(NotFoundException);
      jest.useRealTimers();
    });

    it('remembers a missing event for five minutes only', async () => {
      eqb.getRawAndEntities.mockResolvedValue({ entities: [], raw: [] });
      await expect(service.event('gone')).rejects.toThrow(NotFoundException);
      expect(cache.setGlobal).toHaveBeenCalledWith(
        'discover:event-page:gone',
        { missing: true },
        300,
      );
    });
  });
});
