import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
} from '@nestjs/common';
import { AdvertService, creditsOwed } from './advert.service';
import { AdvertStatus } from '../adverts.constants';
import { CreditReason } from '../../credits/credits.constants';
import { mockDiscoverTerms } from '../../discover-terms/testing/discover-terms.mock';

let terms: ReturnType<typeof mockDiscoverTerms>;

const places = [
  {
    code: 'V1',
    name: 'Featured at the top of search',
    slotsPerAreaDay: 2,
    creditsPerDay: 20,
    weekendPremiumPct: 25,
    isActive: true,
  },
  {
    code: 'S3',
    name: 'Highlighted map pin',
    slotsPerAreaDay: 6,
    creditsPerDay: 5,
    weekendPremiumPct: 0,
    isActive: true,
  },
];
const standard = {
  key: 'standard',
  name: 'Standard',
  radiusKm: 10,
  isActive: true,
  items: [
    { place: 'V1', days: 3, from: 'event_weekend' },
    { place: 'S3', days: 3, from: 'event_weekend' },
  ],
};

describe('AdvertService', () => {
  let svc: AdvertService;
  let repos: Record<string, any>;
  let ds: any;
  let manager: any;
  let credits: any;
  let settings: any;
  // A Sunday a fortnight away, so the whole weekend is outside the lead time.
  const sunday = (() => {
    const d = new Date();
    d.setUTCDate(d.getUTCDate() + ((7 - d.getUTCDay()) % 7) + 14);
    d.setUTCHours(17, 0, 0, 0);
    return d;
  })();

  beforeEach(() => {
    manager = {
      query: jest.fn().mockResolvedValue([]),
      create: jest.fn((_e, v) => v),
      save: jest.fn(async (v) => ({ id: 'ad1', createdAt: new Date(), ...v })),
      findOne: jest.fn(),
      update: jest.fn(),
    };
    ds = {
      query: jest.fn().mockResolvedValue([]),
      transaction: jest.fn((fn) => fn(manager)),
    };
    repos = {
      advert: {
        find: jest.fn(),
        findOneBy: jest.fn(),
        update: jest.fn(),
        exists: jest.fn().mockResolvedValue(true),
      },
      place: {
        find: jest.fn().mockResolvedValue(places),
        findBy: jest.fn().mockResolvedValue(places),
      },
      package: {
        find: jest.fn().mockResolvedValue([standard]),
        findOneBy: jest.fn().mockResolvedValue(standard),
      },
      terms: {
        find: jest
          .fn()
          .mockResolvedValue([
            { version: 2, url: 'https://discuva.org/discover/terms' },
          ]),
      },
      event: {
        findOneBy: jest.fn().mockResolvedValue({
          tenantId: 't1',
          eventId: 'e1',
          title: 'Night of Worship',
          startsAt: sunday,
          town: 'Ikeja',
          latitude: 6.6,
          longitude: 3.35,
          posterUrl: 'https://img/poster.jpg',
          hiddenAt: null,
        }),
      },
      tenant: {
        findOne: jest.fn().mockResolvedValue({
          id: 't1',
          verifiedAt: new Date(),
          timezone: 'Africa/Lagos',
        }),
      },
    };
    credits = {
      spend: jest.fn().mockResolvedValue({ paid: 90, promo: 0 }),
      giveBack: jest.fn().mockResolvedValue(90),
      balance: jest.fn().mockResolvedValue({ total: 100, paid: 100, promo: 0 }),
    };
    settings = {
      getNumber: jest.fn(
        async (k: string) =>
          ({
            ad_review_hours: 12,
            ad_fix_hours: 24,
            ad_cancel_hours: 48,
            ad_lead_hours: 12,
            ad_first_discount_pct: 0,
          })[k] ?? 0,
      ),
    };
    terms = mockDiscoverTerms();
    svc = new AdvertService(
      repos.advert,
      repos.place,
      repos.package,
      repos.terms,
      repos.event,
      repos.tenant,
      ds,
      credits,
      settings,
      { get: () => 't1' } as any,
      { delGlobal: jest.fn().mockResolvedValue(1) } as any,
      terms as any,
    );
  });

  it('prices a package on the server: Friday to Sunday, with the weekend premium', async () => {
    const q = await svc.quote({
      eventId: 'e1',
      packageKey: 'standard',
      headline: 'Guaranteed breakthrough',
    });
    expect(
      q.lines.filter((l) => l.place === 'V1').map((l) => l.credits),
    ).toEqual([25, 25, 25]);
    expect(q.total).toBe(90);
    expect(q.flags).toEqual(['guaranteed', 'breakthrough']);
    expect(q.problems).toEqual([]);
  });

  it('leaves sold-out days out and does not charge them', async () => {
    const q0 = await svc.quote({ eventId: 'e1', packageKey: 'standard' });
    ds.query.mockResolvedValueOnce([
      { place: 'V1', day: q0.lines[0].day, n: 2 },
    ]);
    const q = await svc.quote({ eventId: 'e1', packageKey: 'standard' });
    expect(
      q.lines.find((l) => l.place === 'V1' && l.day === q0.lines[0].day)
        ?.soldOut,
    ).toBe(true);
    expect(q.total).toBe(65);
  });

  it('submits, holding the days and spending the credits in one transaction', async () => {
    const res = await svc.submit(
      {
        eventId: 'e1',
        packageKey: 'standard',
        headline: 'An evening of praise',
        termsVersion: 2,
        acceptTerms: true,
      },
      { id: 'a1', member: { firstname: 'Grace', lastname: 'Ade' } } as any,
    );
    expect(manager.query.mock.calls[0][0]).toContain(
      "pg_advisory_xact_lock(hashtext('ads:' || $1))",
    );
    expect(credits.spend).toHaveBeenCalledWith(manager, 't1', 90, {
      type: 'advert',
      id: 'ad1',
    });
    const saved = manager.save.mock.calls[0][0];
    expect(saved).toEqual(
      expect.objectContaining({
        status: AdvertStatus.SUBMITTED,
        credits: 90,
        termsVersion: 2,
        area: 'Ikeja',
        imageUrl: 'https://img/poster.jpg',
      }),
    );
    expect(saved.days).toHaveLength(6);
    expect(res.reference).toMatch(/^ADV-[A-Z2-9]{6}$/);
  });

  it('records the church accepting the terms with its first advert', async () => {
    terms.status.mockResolvedValue({ version: 2, needed: true } as any);
    await svc.submit(
      {
        eventId: 'e1',
        packageKey: 'standard',
        headline: 'An evening of praise',
        termsVersion: 2,
        acceptTerms: true,
      },
      { id: 'a1', member: { firstname: 'Grace', lastname: 'Ade' } } as any,
    );
    expect(terms.accept).toHaveBeenCalledWith(
      2,
      { id: 'a1', name: 'Grace Ade' },
      'advert',
      't1',
    );
  });

  it('skips the tick once the church has accepted this version', async () => {
    const res = await svc.submit(
      {
        eventId: 'e1',
        packageKey: 'standard',
        headline: 'An evening of praise',
      },
      { id: 'a1' } as any,
    );
    expect(res.reference).toMatch(/^ADV-/);
    expect(terms.accept).not.toHaveBeenCalled();
  });

  it('asks again when the terms changed since the page was opened', async () => {
    terms.status.mockResolvedValue({ version: 2, needed: true } as any);
    await expect(
      svc.submit(
        {
          eventId: 'e1',
          packageKey: 'standard',
          headline: 'Praise',
          termsVersion: 1,
          acceptTerms: true,
        },
        { id: 'a1' } as any,
      ),
    ).rejects.toThrow(ConflictException);
  });

  it('refuses chosen days inside the lead time or after the event', async () => {
    const today = new Date().toISOString().slice(0, 10);
    const q = await svc.quote({
      eventId: 'e1',
      items: [{ place: 'V1', days: [today, '2099-01-01'] }],
    });
    expect(q.problems).toHaveLength(2);
    expect(q.lines).toHaveLength(0);
  });

  it('only lets verified churches advertise', async () => {
    repos.tenant.findOne.mockResolvedValue({ id: 't1', verifiedAt: null });
    await expect(
      svc.quote({ eventId: 'e1', packageKey: 'standard' }),
    ).rejects.toThrow(ForbiddenException);
  });

  it('gives every credit back when cancelled early enough, and refuses late cancels', async () => {
    const far = new Date(Date.now() + 10 * 86_400_000)
      .toISOString()
      .slice(0, 10);
    manager.findOne.mockResolvedValue({
      id: 'ad1',
      tenantId: 't1',
      status: AdvertStatus.APPROVED,
      firstDay: far,
      credits: 90,
      days: [{ id: 'd1', day: far, credits: 90, active: true }],
    });
    expect(await svc.cancel('ad1')).toEqual({
      status: AdvertStatus.CANCELLED,
      returned: 90,
    });
    expect(credits.giveBack).toHaveBeenCalledWith(
      manager,
      't1',
      90,
      { type: 'advert', id: 'ad1' },
      CreditReason.ADVERT_CANCELLED,
    );

    const soon = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
    manager.findOne.mockResolvedValue({
      id: 'ad1',
      tenantId: 't1',
      status: AdvertStatus.APPROVED,
      firstDay: soon,
      credits: 90,
      days: [],
    });
    await expect(svc.cancel('ad1')).rejects.toThrow(BadRequestException);
  });

  it('gives back a discounted advert in proportion to the days not shown', () => {
    const days = [10, 10, 10, 10].map((credits, i) => ({
      id: `d${i}`,
      credits,
    }));
    const advert = { credits: 20, days } as never;
    expect(creditsOwed(advert, days.slice(2))).toBe(10);
    expect(creditsOwed(advert, days)).toBe(20);
    expect(creditsOwed(advert, [])).toBe(0);
  });

  it('ends every advert for a cancelled event: all credits back before it runs, unused days once live', async () => {
    const day = (offset: number) =>
      new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const waiting = {
      id: 'ad1',
      tenantId: 't1',
      status: AdvertStatus.SUBMITTED,
      credits: 60,
      days: [
        { id: 'd1', day: day(3), credits: 30, active: true },
        { id: 'd2', day: day(4), credits: 30, active: true },
      ],
    };
    const live = {
      id: 'ad2',
      tenantId: 't1',
      status: AdvertStatus.APPROVED,
      credits: 90,
      days: [
        { id: 'd3', day: day(-1), credits: 30, active: true },
        { id: 'd4', day: day(2), credits: 30, active: true },
        { id: 'd5', day: day(3), credits: 30, active: true },
      ],
    };
    repos.advert.find
      .mockResolvedValueOnce([waiting, live])
      .mockResolvedValueOnce([{ id: 'ad1' }, { id: 'ad2' }]);
    expect(await svc.returnableForEvent('e1')).toEqual({
      adverts: 2,
      credits: 120,
    });

    manager.findOne.mockResolvedValueOnce(waiting).mockResolvedValueOnce(live);
    credits.giveBack.mockImplementation(
      async (_m: unknown, _t: string, n: number) => n,
    );
    expect(await svc.endForEvent('e1')).toEqual({ adverts: 2, returned: 120 });
    expect(credits.giveBack).toHaveBeenCalledWith(
      manager,
      't1',
      60,
      { type: 'advert', id: 'ad1' },
      CreditReason.ADVERT_CANCELLED,
    );
    expect(credits.giveBack).toHaveBeenCalledWith(
      manager,
      't1',
      60,
      { type: 'advert', id: 'ad2' },
      CreditReason.ADVERT_STOPPED,
    );
  });

  it('resubmits only from "needs changes", even if the deadline declined it after it was read', async () => {
    repos.advert.findOneBy.mockResolvedValue({
      id: 'ad1',
      tenantId: 't1',
      status: AdvertStatus.NEEDS_CHANGES,
      imageUrl: null,
    });
    repos.advert.update.mockResolvedValueOnce({ affected: 1 });
    await expect(
      svc.resubmit('ad1', { headline: 'Night of Worship · fixed' }),
    ).resolves.toEqual({ status: AdvertStatus.SUBMITTED });
    expect(repos.advert.update).toHaveBeenCalledWith(
      { id: 'ad1', status: AdvertStatus.NEEDS_CHANGES },
      expect.objectContaining({ status: AdvertStatus.SUBMITTED }),
    );

    repos.advert.update.mockResolvedValueOnce({ affected: 0 });
    await expect(
      svc.resubmit('ad1', { headline: 'Night of Worship · fixed' }),
    ).rejects.toThrow('Only adverts that need changes can be resubmitted.');
  });
});
