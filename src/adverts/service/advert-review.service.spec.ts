import { BadRequestException } from '@nestjs/common';
import { AdvertReviewService } from './advert-review.service';
import { AdvertStatus } from '../adverts.constants';
import { CreditReason } from '../../credits/credits.constants';
import * as tenantContext from '../../tenant/utility/run-in-tenant-context';
import { mockDiscoverTerms } from '../../discover-terms/testing/discover-terms.mock';

let terms: ReturnType<typeof mockDiscoverTerms>;

describe('AdvertReviewService', () => {
  let svc: AdvertReviewService;
  let repos: Record<string, any>;
  let queue: any;
  let adverts: any;
  let utility: any;
  let manager: any;
  let cache: any;
  const advert = (over: Record<string, unknown> = {}) => ({
    id: 'ad1',
    reference: 'ADV-ABC123',
    tenantId: 't1',
    headline: 'Night of Worship',
    status: AdvertStatus.SUBMITTED,
    credits: 90,
    firstDay: '2026-12-04',
    lastDay: '2026-12-06',
    submittedBy: 'a1',
    fixBy: null,
    days: [],
    ...over,
  });

  beforeEach(() => {
    repos = {
      advert: {
        findOne: jest.fn().mockResolvedValue(advert()),
        update: jest.fn(),
        count: jest.fn(),
      },
      tenant: {
        findOne: jest.fn().mockResolvedValue({
          id: 't1',
          schemaName: 'grace',
          timezone: 'Africa/Lagos',
        }),
      },
      admin: {
        findOne: jest.fn().mockResolvedValue({
          member: { email: 'grace@x.test', firstname: 'Grace' },
        }),
      },
      security: { insert: jest.fn() },
      terms: { insert: jest.fn(), find: jest.fn() },
    };
    // Decisions read and write through the transaction; this routes them to the same repo mocks.
    manager = {
      findOne: jest.fn((entity: { name: string }, opts: unknown) =>
        entity.name === 'Tenant'
          ? repos.tenant.findOne(opts)
          : repos.advert.findOne(opts),
      ),
      update: jest.fn((_entity: unknown, ...rest: unknown[]) =>
        repos.advert.update(...rest),
      ),
    };
    queue = { add: jest.fn() };
    adverts = {
      rules: jest.fn().mockResolvedValue({
        reviewHours: 12,
        fixHours: 24,
        cancelHours: 48,
        leadHours: 12,
        firstDiscountPct: 0,
      }),
      release: jest.fn().mockResolvedValue(90),
      currentTerms: jest.fn().mockResolvedValue({ version: 1 }),
      view: jest.fn((a) => a),
    };
    utility = { sendSystemEmailWithTemplate: jest.fn() };
    cache = {
      hashGetAllGlobal: jest.fn().mockResolvedValue({ views: '40', taps: '6' }),
      delGlobal: jest.fn().mockResolvedValue(1),
    };
    terms = mockDiscoverTerms();
    svc = new AdvertReviewService(
      repos.advert,
      {} as any,
      {} as any,
      repos.terms,
      repos.tenant,
      repos.admin,
      repos.security,
      queue,
      { transaction: jest.fn((fn) => fn(manager)), query: jest.fn() } as any,
      adverts,
      utility,
      {} as any,
      {} as any,
      cache,
      terms as any,
    );
    jest
      .spyOn(tenantContext, 'runInTenantContext')
      .mockImplementation((...args: any[]) => args[3]());
  });

  afterEach(() => jest.restoreAllMocks());

  it('lists live adverts (approved, not ended) soonest first, without a review deadline', async () => {
    const qb: any = {
      innerJoin: jest.fn(() => qb),
      addSelect: jest.fn(() => qb),
      take: jest.fn(() => qb),
      where: jest.fn(() => qb),
      andWhere: jest.fn(() => qb),
      orderBy: jest.fn(() => qb),
      getRawAndEntities: jest.fn().mockResolvedValue({
        entities: [advert({ status: AdvertStatus.APPROVED })],
        raw: [{ church: 'Grace Chapel' }],
      }),
    };
    repos.advert.createQueryBuilder = jest.fn(() => qb);
    const [row] = await svc.reviewQueue('live');
    expect(qb.where).toHaveBeenCalledWith('a.status = :s', {
      s: AdvertStatus.APPROVED,
    });
    expect(qb.andWhere).toHaveBeenCalledWith('a.lastDay >= CURRENT_DATE');
    expect(qb.orderBy).toHaveBeenCalledWith('a.firstDay', 'ASC');
    expect(row).toEqual(
      expect.objectContaining({ church: 'Grace Chapel', dueAt: null }),
    );
  });

  it('approves, logs the reviewer and emails the church', async () => {
    await svc.approve('ad1', 'staff1');
    expect(repos.advert.update).toHaveBeenCalledWith(
      'ad1',
      expect.objectContaining({
        status: AdvertStatus.APPROVED,
        reviewedBy: 'staff1',
      }),
    );
    expect(repos.security.insert).toHaveBeenCalledWith(
      expect.objectContaining({ action: 'advert ADV-ABC123 approved' }),
    );
    expect(utility.sendSystemEmailWithTemplate).toHaveBeenCalledWith(
      'grace@x.test',
      'Your advert is approved',
      'admin-security-notice',
      expect.anything(),
    );
    expect(queue.add).toHaveBeenCalledWith(
      { kind: 'flush-counts', advertId: 'ad1' },
      expect.objectContaining({ jobId: 'advert-flush:ad1' }),
    );
  });

  it('keeps the days on "Needs changes" and books the fix deadline', async () => {
    const res = await svc.needsChanges(
      'ad1',
      'staff1',
      'Please remove the promise words.',
    );
    expect(res.status).toBe(AdvertStatus.NEEDS_CHANGES);
    expect(adverts.release).not.toHaveBeenCalled();
    expect(queue.add).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'fix-expired', advertId: 'ad1' }),
      expect.objectContaining({ delay: 24 * 3_600_000 }),
    );
  });

  it('returns every credit when rejected', async () => {
    expect(
      await svc.reject('ad1', 'staff1', 'Promises wealth for seed.'),
    ).toEqual({ status: AdvertStatus.REJECTED, returned: 90 });
    expect(adverts.release).toHaveBeenCalledWith(
      manager,
      expect.objectContaining({ id: 'ad1' }),
      AdvertStatus.REJECTED,
      CreditReason.ADVERT_REJECTED,
      null,
    );
  });

  it('stops an approved advert and returns the days from today on', async () => {
    repos.advert.findOne.mockResolvedValue(
      advert({ status: AdvertStatus.APPROVED }),
    );
    await svc.stop('ad1', 'staff1', 'The event was cancelled.');
    const fromDay = adverts.release.mock.calls[0][4];
    expect(fromDay).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(adverts.release.mock.calls[0][3]).toBe(CreditReason.ADVERT_STOPPED);
  });

  it('only stops approved adverts', async () => {
    await expect(
      svc.stop('ad1', 'staff1', 'Breaks the rules now.'),
    ).rejects.toThrow(BadRequestException);
  });

  it('declines an unfixed advert at the deadline with credits back, but not one already fixed', async () => {
    const fixBy = new Date();
    repos.advert.findOne.mockResolvedValue(
      advert({ status: AdvertStatus.NEEDS_CHANGES, fixBy }),
    );
    await svc.fixExpired({
      kind: 'fix-expired',
      advertId: 'ad1',
      fixBy: fixBy.toISOString(),
    });
    expect(adverts.release).toHaveBeenCalledWith(
      manager,
      expect.anything(),
      AdvertStatus.REJECTED,
      CreditReason.ADVERT_REJECTED,
      null,
    );
    adverts.release.mockClear();
    repos.advert.findOne.mockResolvedValue(
      advert({ status: AdvertStatus.SUBMITTED }),
    );
    await svc.fixExpired({
      kind: 'fix-expired',
      advertId: 'ad1',
      fixBy: fixBy.toISOString(),
    });
    expect(adverts.release).not.toHaveBeenCalled();
  });

  it('publishes the next terms version', async () => {
    expect(
      await svc.publishTerms('https://discuva.org/discover/terms-v2', 'staff1'),
    ).toEqual({ version: 2, url: 'https://discuva.org/discover/terms-v2' });
  });

  it("moves an ended advert's Redis counts onto its row once", async () => {
    const ds = (svc as any).dataSource;
    await svc.flushCounts('ad1');
    expect(ds.query).toHaveBeenCalledWith(
      'UPDATE adverts SET views = views + $2, taps = taps + $3 WHERE id = $1',
      ['ad1', 40, 6],
    );
    expect(cache.delGlobal).toHaveBeenCalledWith('adverts:counts:ad1');
  });

  describe('two decisions at once', () => {
    it('reads the advert under a row lock inside the transaction', async () => {
      await svc.approve('ad1', 'staff1');
      expect(manager.findOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({
          lock: { mode: 'pessimistic_write', tables: ['adverts'] },
        }),
      );
    });

    it('a second approval sees the first and is refused, with no second email', async () => {
      repos.advert.findOne
        .mockResolvedValueOnce(advert())
        .mockResolvedValueOnce(advert({ status: AdvertStatus.APPROVED }));
      await svc.approve('ad1', 'staff1');
      await expect(svc.approve('ad1', 'staff2')).rejects.toThrow(
        'This advert is approved.',
      );
      expect(utility.sendSystemEmailWithTemplate).toHaveBeenCalledTimes(1);
      expect(queue.add).toHaveBeenCalledTimes(1);
    });

    it('cannot approve an advert the church cancelled meanwhile', async () => {
      repos.advert.findOne.mockResolvedValue(
        advert({ status: AdvertStatus.CANCELLED }),
      );
      await expect(svc.approve('ad1', 'staff1')).rejects.toThrow(
        BadRequestException,
      );
      expect(repos.advert.update).not.toHaveBeenCalled();
    });

    it('cannot approve an advert another staff member rejected meanwhile', async () => {
      repos.advert.findOne.mockResolvedValue(
        advert({ status: AdvertStatus.REJECTED }),
      );
      await expect(svc.approve('ad1', 'staff1')).rejects.toThrow(
        'This advert is rejected.',
      );
    });

    it('cannot reject twice, so credits come back once', async () => {
      repos.advert.findOne
        .mockResolvedValueOnce(advert())
        .mockResolvedValueOnce(advert({ status: AdvertStatus.REJECTED }));
      await svc.reject('ad1', 'staff1', 'Not suitable for Discover.');
      await expect(
        svc.reject('ad1', 'staff2', 'Not suitable for Discover.'),
      ).rejects.toThrow(BadRequestException);
      expect(adverts.release).toHaveBeenCalledTimes(1);
    });

    it('cannot stop twice', async () => {
      repos.advert.findOne
        .mockResolvedValueOnce(advert({ status: AdvertStatus.APPROVED }))
        .mockResolvedValueOnce(advert({ status: AdvertStatus.STOPPED }));
      await svc.stop('ad1', 'staff1', 'Broke the rules.');
      await expect(
        svc.stop('ad1', 'staff2', 'Broke the rules.'),
      ).rejects.toThrow(BadRequestException);
      expect(adverts.release).toHaveBeenCalledTimes(1);
    });

    it('the fix deadline leaves alone an advert resubmitted meanwhile', async () => {
      repos.advert.findOne.mockResolvedValue(
        advert({ status: AdvertStatus.SUBMITTED }),
      );
      await svc.fixExpired({
        kind: 'fix-expired',
        advertId: 'ad1',
        fixBy: new Date().toISOString(),
      });
      expect(adverts.release).not.toHaveBeenCalled();
      expect(utility.sendSystemEmailWithTemplate).not.toHaveBeenCalled();
    });
  });

  it('clears the featured cache when an advert is approved or stopped, so Discover updates at once', async () => {
    await svc.approve('ad1', 'staff1');
    expect(cache.delGlobal).toHaveBeenCalledWith('discover:featured:live');
    cache.delGlobal.mockClear();
    repos.advert.findOne.mockResolvedValue(
      advert({ status: AdvertStatus.APPROVED }),
    );
    await svc.stop('ad1', 'staff1', 'Broke the rules.');
    expect(cache.delGlobal).toHaveBeenCalledWith('discover:featured:live');
  });
});
