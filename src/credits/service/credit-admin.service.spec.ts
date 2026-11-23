import { ConflictException, ForbiddenException } from '@nestjs/common';
import { CreditAdminService } from './credit-admin.service';
import { AdjustmentStatus } from '../entity/credit-adjustment.entity';

describe('CreditAdminService', () => {
  let svc: CreditAdminService;
  let adjustments: any;
  let security: any;
  let manager: any;
  let credits: any;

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
    manager = { query: jest.fn(), update: jest.fn() };
    credits = {
      balance: jest.fn().mockResolvedValue({ total: 50, paid: 50, promo: 0 }),
    };
    svc = new CreditAdminService(
      {} as any,
      {} as any,
      adjustments,
      { findOne: jest.fn().mockResolvedValue({ id: 't1' }) } as any,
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
      ['t1', 20, 'adj1', 'Goodwill after an outage', 'staff1'],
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
    expect(manager.query).not.toHaveBeenCalled();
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

  it('refuses to take a balance below zero', async () => {
    await expect(
      svc.requestAdjustment(
        'staff1',
        't1',
        -80,
        'Removing credits bought in error',
      ),
    ).rejects.toThrow(ConflictException);
  });
});
