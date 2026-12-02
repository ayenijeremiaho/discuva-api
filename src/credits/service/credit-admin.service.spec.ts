import { ForbiddenException } from '@nestjs/common';
import { CreditAdminService } from './credit-admin.service';
import { AdjustmentStatus } from '../entity/credit-adjustment.entity';
import { CreditKind, CreditReason, CreditSource } from '../credits.constants';

describe('CreditAdminService', () => {
  let svc: CreditAdminService;
  let adjustments: any;
  let security: any;
  let manager: any;
  let credits: any;
  let tenants: any;
  let doneToday: number;

  beforeEach(() => {
    adjustments = {
      save: jest.fn(async (v) => ({
        id: 'adj1',
        status: AdjustmentStatus.PENDING,
        ...v,
      })),
      create: jest.fn((v) => v),
      findOneBy: jest.fn(),
      update: jest.fn(),
      count: jest.fn().mockResolvedValue(0),
    };
    security = { insert: jest.fn() };
    doneToday = 0;
    manager = {
      query: jest.fn(async (sql: string) =>
        sql.includes('sum(abs(amount))') ? [{ done: doneToday }] : [],
      ),
      update: jest.fn(),
      create: jest.fn((_e, v) => v),
      save: jest.fn(async (v) => ({
        id: 'adj1',
        status: AdjustmentStatus.PENDING,
        ...v,
      })),
    };
    tenants = {
      findOne: jest.fn().mockResolvedValue({
        id: 't1',
        isActive: true,
        onboardingStatus: 'ACTIVE',
      }),
    };
    credits = {
      balance: jest.fn().mockResolvedValue({ total: 50, paid: 50, promo: 0 }),
      takeBack: jest.fn(async (_m, _t, _k, n: number) => Math.min(n, 50)),
    };
    svc = new CreditAdminService(
      {} as any,
      {} as any,
      adjustments,
      tenants,
      security,
      { transaction: jest.fn((fn) => fn(manager)), query: jest.fn() } as any,
      credits,
      { getNumber: jest.fn().mockResolvedValue(100) } as any,
    );
  });

  it('applies small adjustments at once and logs them', async () => {
    const res = await svc.requestAdjustment(
      'staff1',
      't1',
      20,
      'Goodwill after an outage',
    );
    expect(res.status).toBe(AdjustmentStatus.APPLIED);
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining("'adjustment', 'adjustment'"),
      ['t1', 'paid', 20, 'adj1', 'Goodwill after an outage', 'staff1'],
    );
    expect(security.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        platformAdminId: 'staff1',
        action: expect.stringContaining('applied'),
      }),
    );
  });

  it('holds large adjustments for a second staff member', async () => {
    const res = await svc.requestAdjustment(
      'staff1',
      't1',
      500,
      'Correcting a duplicate pack',
    );
    expect(res.status).toBe(AdjustmentStatus.PENDING);
    expect(manager.query).not.toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO credit_ledger'),
      expect.anything(),
    );
  });

  it("holds a small adjustment once one person's unapproved changes today pass the limit", async () => {
    doneToday = 90;
    const res = await svc.requestAdjustment(
      'staff1',
      't1',
      20,
      'Another small goodwill top-up',
    );
    expect(res.status).toBe(AdjustmentStatus.PENDING);
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining(
        "pg_advisory_xact_lock(hashtext('credit-adjust:' || $1))",
      ),
      ['staff1'],
    );
  });

  it('never lets someone approve their own adjustment', async () => {
    adjustments.findOneBy.mockResolvedValue({
      id: 'adj1',
      tenantId: 't1',
      amount: 500,
      status: AdjustmentStatus.PENDING,
      requestedBy: 'staff1',
    });
    await expect(svc.decide('staff1', 'adj1', true)).rejects.toThrow(
      ForbiddenException,
    );
    await expect(svc.decide('staff2', 'adj1', true)).resolves.toEqual(
      expect.objectContaining({ status: AdjustmentStatus.APPLIED }),
    );
  });

  it('adds welcome credits when staff choose that kind', async () => {
    await svc.requestAdjustment(
      'staff1',
      't1',
      20,
      'Goodwill after an outage',
      CreditKind.PROMO,
    );
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining('INSERT INTO credit_ledger'),
      ['t1', 'promo', 20, 'adj1', 'Goodwill after an outage', 'staff1'],
    );
    expect(manager.save).toHaveBeenCalledWith(
      expect.objectContaining({ kind: CreditKind.PROMO }),
    );
  });

  it('takes back from the chosen kind only, as one entry per adjustment', async () => {
    await svc.requestAdjustment(
      'staff1',
      't1',
      -30,
      'Welcome credits given twice',
      CreditKind.PROMO,
    );
    expect(credits.takeBack).toHaveBeenCalledWith(
      manager,
      't1',
      CreditKind.PROMO,
      30,
      { type: CreditSource.ADJUSTMENT, id: 'adj1' },
      CreditReason.ADJUSTMENT,
      'Welcome credits given twice',
      'staff1',
    );
  });

  it('takes what is left when some were already spent, and records it', async () => {
    const res = await svc.requestAdjustment(
      'staff1',
      't1',
      -80,
      'Removing credits bought in error',
    );
    expect(res).toEqual(
      expect.objectContaining({
        status: AdjustmentStatus.APPLIED,
        appliedAmount: -50,
        short: 30,
      }),
    );
    expect(manager.update).toHaveBeenCalledWith(
      expect.anything(),
      'adj1',
      expect.objectContaining({ appliedAmount: -50 }),
    );
  });

  it('refuses a take-back when nothing of that kind is left', async () => {
    credits.takeBack.mockResolvedValue(0);
    await expect(
      svc.requestAdjustment(
        'staff1',
        't1',
        -10,
        'Removing credits bought in error',
        CreditKind.PROMO,
      ),
    ).rejects.toThrow('There are no welcome credits left to take back.');
    expect(manager.update).not.toHaveBeenCalled();
  });

  it('records what an approved take-back really removed', async () => {
    adjustments.findOneBy.mockResolvedValue({
      id: 'adj1',
      tenantId: 't1',
      amount: -500,
      kind: CreditKind.PAID,
      status: AdjustmentStatus.PENDING,
      requestedBy: 'staff1',
    });
    const res = await svc.decide('staff2', 'adj1', true);
    expect(res).toEqual(
      expect.objectContaining({ appliedAmount: -50, short: 450 }),
    );
  });

  it('counts a take-back by its size toward the daily approval limit', async () => {
    doneToday = 90;
    const res = await svc.requestAdjustment(
      'staff1',
      't1',
      -20,
      'Removing credits bought in error',
    );
    expect(res.status).toBe(AdjustmentStatus.PENDING);
    expect(credits.takeBack).not.toHaveBeenCalled();
  });

  it('money check counts refunded packs as paid for and shows refunds apart, so a refund never looks like a mismatch', async () => {
    const query = jest.fn(async (sql: string) =>
      sql.includes('billing_checkout_sessions')
        ? [{ minor: '425000', refunded: '75000', credits: '1000' }]
        : [
            { reason: 'pack_purchase', kind: 'paid', total: '1000' },
            { reason: 'pack_refunded', kind: 'paid', total: '-150' },
            { reason: 'advert_spend', kind: 'paid', total: '-350' },
          ],
    );
    const s = new CreditAdminService(
      {} as any,
      {} as any,
      adjustments,
      {} as any,
      security,
      { query } as any,
      credits,
      {} as any,
    );
    const res = await s.summary();
    expect(query.mock.calls[0][0]).toContain(
      "status IN ('completed', 'refunded')",
    );
    expect(res).toMatchObject({
      moneyReceivedMinor: 425000,
      moneyRefundedMinor: 75000,
      creditsPaidFor: 1000,
      creditsBought: 1000,
      refundTakenBack: 150,
      spent: 350,
      outstanding: 500,
      mismatch: false,
    });
  });

  it('refuses credits for a suspended church', async () => {
    tenants.findOne.mockResolvedValueOnce({
      id: 't1',
      isActive: false,
      onboardingStatus: 'ACTIVE',
    });
    await expect(
      svc.requestAdjustment('staff1', 't1', 20, 'Goodwill after an outage'),
    ).rejects.toThrow('Credits can be adjusted while the church is active.');
    expect(adjustments.findOneBy).not.toHaveBeenCalled();
  });

  it('refuses credits for a sign-up that is not set up', async () => {
    tenants.findOne.mockResolvedValueOnce({
      id: 't1',
      isActive: false,
      onboardingStatus: 'AWAITING_APPROVAL',
    });
    await expect(
      svc.requestAdjustment('staff1', 't1', 20, 'Goodwill after an outage'),
    ).rejects.toThrow('Credits can be adjusted once this church is set up.');
  });

  it('refuses to approve a pending change once the church is suspended', async () => {
    adjustments.findOneBy.mockResolvedValue({
      id: 'adj9',
      tenantId: 't1',
      amount: 500,
      status: AdjustmentStatus.PENDING,
      requestedBy: 'staff1',
    });
    tenants.findOne.mockResolvedValueOnce({
      id: 't1',
      isActive: false,
      onboardingStatus: 'ACTIVE',
    });
    await expect(svc.decide('staff2', 'adj9', true)).rejects.toThrow(
      'Credits can be adjusted while the church is active.',
    );
  });
});
