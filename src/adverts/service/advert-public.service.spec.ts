import { AdvertPublicService } from './advert-public.service';

const row = (over: Record<string, unknown>) => ({
  advertId: 'ad1',
  tenantId: 't1',
  place: 'V1',
  slots: 2,
  headline: 'Night of Worship',
  imageUrl: null,
  latitude: 6.6,
  longitude: 3.35,
  radiusKm: 10,
  eventId: 'e1',
  title: 'Night of Worship',
  startsAt: '2026-12-06T17:00:00Z',
  timezone: 'Africa/Lagos',
  town: 'Ikeja',
  venueName: null,
  churchAddress: 'grace',
  churchName: 'Grace Chapel',
  ...over,
});

describe('AdvertPublicService', () => {
  let ds: any;
  let cache: any;
  let settings: any;
  let on: number;
  let svc: AdvertPublicService;

  beforeEach(() => {
    ds = {
      query: jest
        .fn()
        .mockResolvedValue([
          row({}),
          row({ advertId: 'ad2', place: 'S3', eventId: 'e2' }),
          row({ advertId: 'ad3', eventId: 'e3', latitude: 7.5, radiusKm: 20 }),
        ]),
    };
    cache = {
      getGlobal: jest.fn().mockResolvedValue(undefined),
      setGlobal: jest.fn(),
      countGlobal: jest.fn(),
    };
    settings = {
      getNumber: jest.fn(async (k: string) =>
        k === 'ad_attribution_on' ? on : 7,
      ),
    };
    on = 1;
    svc = new AdvertPublicService(ds, cache, settings);
  });

  it('returns only adverts whose reach covers the point, by place', async () => {
    const { places: out, credit } = await svc.featured(6.62, 3.36);
    expect(credit).toEqual({ on: true, days: 7 });
    expect(out.V1.map((c) => c.advertId)).toEqual(['ad1']);
    expect(out.S3.map((c) => c.advertId)).toEqual(['ad2']);
    expect(out.V1[0].church).toEqual({
      address: 'grace',
      name: 'Grace Chapel',
    });
    expect(out.V1[0].distanceKm).toBeLessThan(10);
  });

  it('leaves out the event being viewed and reads the database once for every visitor', async () => {
    await svc.featured(6.6, 3.35, 'e1');
    cache.getGlobal.mockResolvedValue(cache.setGlobal.mock.calls[0][1]);
    const { places: out } = await svc.featured(6.6, 3.35, 'e1');
    expect(out.V1).toBeUndefined();
    expect(ds.query).toHaveBeenCalledTimes(1);
    expect(ds.query.mock.calls[0][0]).toContain(
      'd.day BETWEEN current_date - 1',
    );
  });

  describe('several adverts for one place', () => {
    // Six map pins sold in one town, all reaching the visitor.
    const pins = (n: number, slots: number) =>
      Array.from({ length: n }, (_, i) =>
        row({
          advertId: `pin${i}`,
          eventId: `ev${i}`,
          place: 'S3',
          slots,
          latitude: 6.6 + i * 0.001,
        }),
      );

    it('shows every advert sold for a place, up to its slots, nearest first', async () => {
      ds.query.mockResolvedValue(pins(6, 6));
      const { places } = await svc.featured(6.6, 3.35);
      expect(places.S3).toHaveLength(6);
      const km = places.S3.map((c) => c.distanceKm);
      expect(km).toEqual([...km].sort((a, b) => a - b));
    });

    it('never shows more than the place sells, even when neighbouring areas overlap', async () => {
      ds.query.mockResolvedValue(pins(5, 2));
      const { places } = await svc.featured(6.6, 3.35);
      expect(places.S3).toHaveLength(2);
    });

    it('lets overlapping adverts take turns, so each one is seen', async () => {
      ds.query.mockResolvedValue(pins(5, 2));
      cache.getGlobal.mockImplementation(async () =>
        cache.setGlobal.mock.calls.length
          ? cache.setGlobal.mock.calls[0][1]
          : undefined,
      );
      const seen = new Set<string>();
      for (let i = 0; i < 200; i++) {
        const { places } = await svc.featured(6.6, 3.35);
        places.S3.forEach((c) => seen.add(c.advertId));
      }
      expect(seen.size).toBe(5);
    });

    it('never shows one event twice in a place', async () => {
      ds.query.mockResolvedValue([
        row({ advertId: 'a', eventId: 'same', slots: 3 }),
        row({ advertId: 'b', eventId: 'same', slots: 3 }),
        row({ advertId: 'c', eventId: 'other', slots: 3 }),
      ]);
      const { places } = await svc.featured(6.6, 3.35);
      expect(places.V1.map((c) => c.eventId).sort()).toEqual(['other', 'same']);
    });

    it('reads each place slot count from the places table', async () => {
      await svc.featured(6.6, 3.35);
      expect(ds.query.mock.calls[0][0]).toContain(
        'LEFT JOIN ad_places p ON p.code = d.place_code',
      );
    });
  });

  it('follows the Discover switch: no adverts at Off, only test churches at Test', async () => {
    ds.query.mockResolvedValue([
      row({ advertId: 'mine', tenantId: 't1' }),
      row({ advertId: 'theirs', tenantId: 't2', eventId: 'e2' }),
    ]);
    expect(
      (await svc.featured(6.6, 3.35, undefined, new Set())).places,
    ).toEqual({});
    const test = await svc.featured(6.6, 3.35, undefined, new Set(['t1']));
    expect(test.places.V1.map((c) => c.advertId)).toEqual(['mine']);
    const all = await svc.featured(6.6, 3.35, undefined, null);
    expect(all.places.V1.map((c) => c.advertId).sort()).toEqual([
      'mine',
      'theirs',
    ]);
  });

  it('shows nothing without a point', async () => {
    expect((await svc.featured()).places).toEqual({});
    expect(ds.query).not.toHaveBeenCalled();
  });

  it('counts views and taps for live adverts only, in Redis', async () => {
    await svc.count(['ad1', 'ad1', 'nope'], 'ad2');
    expect(cache.countGlobal).toHaveBeenCalledTimes(2);
    expect(cache.countGlobal).toHaveBeenCalledWith(
      'adverts:counts:ad1',
      { views: 1 },
      expect.any(Number),
    );
    expect(cache.countGlobal).toHaveBeenCalledWith(
      'adverts:counts:ad2',
      { taps: 1 },
      expect.any(Number),
    );
  });

  it("credits the church's own advert inside the window, and nothing when tracking is off", async () => {
    const today = new Date().toISOString().slice(0, 10);
    ds.query.mockResolvedValueOnce([{ lastDay: today }]);
    expect(await svc.creditFor('t1', 'ad1')).toBe('ad1');
    expect(ds.query.mock.calls.at(-1)[1]).toEqual([
      'ad1',
      't1',
      'approved',
      'stopped',
    ]);

    ds.query.mockResolvedValueOnce([{ lastDay: '2020-01-01' }]);
    expect(await svc.creditFor('t1', 'ad1')).toBeNull();

    on = 0;
    expect(await svc.creditFor('t1', 'ad1')).toBeNull();
    expect(await svc.creditFor('t1', undefined)).toBeNull();
  });
});
