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
  let service: DiscoverPublicService;

  beforeEach(() => {
    jest.clearAllMocks();
    store.clear();
    settings.getNumber.mockResolvedValue(2);
    accounts.testTenantIds.mockResolvedValue(new Set(['t1']));
    qb = queryBuilder([listing], [{ distance: '10.94' }]);
    service = new DiscoverPublicService(
      { createQueryBuilder: () => qb } as any,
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
});
