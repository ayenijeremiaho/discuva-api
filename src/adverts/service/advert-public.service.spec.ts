import { AdvertPublicService } from './advert-public.service';

const row = (over: Record<string, unknown>) => ({
  advertId: 'ad1',
  place: 'V1',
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
    };
    svc = new AdvertPublicService(ds, cache);
  });

  it('returns only adverts whose reach covers the point, by place', async () => {
    const out = await svc.featured(6.62, 3.36);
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
    const out = await svc.featured(6.6, 3.35, 'e1');
    expect(out.V1).toBeUndefined();
    expect(ds.query).toHaveBeenCalledTimes(1);
    expect(ds.query.mock.calls[0][0]).toContain(
      'd.day BETWEEN current_date - 1',
    );
  });

  it('shows nothing without a point', async () => {
    expect(await svc.featured()).toEqual({});
    expect(ds.query).not.toHaveBeenCalled();
  });
});
