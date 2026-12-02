import { ConflictException, ForbiddenException } from '@nestjs/common';
import { CreditService } from './credit.service';
import { CreditReason, CreditSource } from '../credits.constants';

const advert = { type: CreditSource.ADVERT, id: 'ad1' };

describe('CreditService', () => {
  let svc: CreditService;
  let ds: any;
  let tenantRepo: any;
  let settings: any;
  let manager: any;

  const balanceRows = (paid: number, promo: number) => [
    { kind: 'paid', total: String(paid) },
    { kind: 'promo', total: String(promo) },
  ];

  beforeEach(() => {
    ds = { query: jest.fn().mockResolvedValue([]) };
    tenantRepo = {
      findOne: jest
        .fn()
        .mockResolvedValue({ id: 't1', name: 'Grace', verifiedAt: new Date() }),
    };
    settings = { getNumber: jest.fn().mockResolvedValue(10) };
    manager = { query: jest.fn() };
    svc = new CreditService(
      {
        find: jest.fn().mockResolvedValue([]),
        count: jest.fn().mockResolvedValue(0),
      } as any,
      { find: jest.fn().mockResolvedValue([]), findOneBy: jest.fn() } as any,
      tenantRepo,
      { save: jest.fn(), create: jest.fn((v) => v) } as any,
      ds,
      { assertActive: jest.fn() } as any,
      settings,
      { get: () => 't1' } as any,
    );
  });

  it('sums the ledger by kind; the balance is never stored', async () => {
    ds.query.mockResolvedValueOnce(balanceRows(150, 10));
    expect(await svc.balance('t1')).toEqual({
      total: 160,
      paid: 150,
      promo: 10,
    });
  });

  it('gives welcome credits once, only to verified churches', async () => {
    await svc.ensureWelcome('t1');
    expect(ds.query).toHaveBeenCalledWith(
      expect.stringContaining(
        "VALUES ($1, 'promo', $2, 'welcome', 'welcome', $3)",
      ),
      ['t1', 10, 't1'],
    );
    expect(ds.query.mock.calls[0][0]).toContain('DO NOTHING');
    ds.query.mockClear();
    tenantRepo.findOne.mockResolvedValue({ id: 't1', verifiedAt: null });
    await svc.ensureWelcome('t1');
    expect(ds.query).not.toHaveBeenCalled();
  });

  it('spends welcome credits first, under the church lock', async () => {
    manager.query
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(balanceRows(150, 10))
      .mockResolvedValue(undefined);
    expect(await svc.spend(manager, 't1', 120, advert)).toEqual({
      promo: 10,
      paid: 110,
    });
    expect(manager.query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining("'advert_spend'"),
      ['t1', 'promo', -10, 'advert', 'ad1'],
    );
    expect(manager.query).toHaveBeenCalledWith(
      expect.stringContaining("'advert_spend'"),
      ['t1', 'paid', -110, 'advert', 'ad1'],
    );
  });

  it('never lets the balance go below zero', async () => {
    manager.query
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(balanceRows(80, 5));
    await expect(svc.spend(manager, 't1', 120, advert)).rejects.toThrow(
      ConflictException,
    );
    expect(manager.query).toHaveBeenCalledTimes(2);
  });

  it('returns no more than the advert spent, paid credits first', async () => {
    manager.query
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([
        { kind: 'paid', spent: '110' },
        { kind: 'promo', spent: '10' },
      ])
      .mockResolvedValue([{ id: 'x' }]);
    const back = await svc.giveBack(
      manager,
      't1',
      500,
      advert,
      CreditReason.ADVERT_REJECTED,
    );
    expect(back).toBe(120);
    expect(manager.query).toHaveBeenCalledWith(expect.any(String), [
      't1',
      'paid',
      110,
      'advert_rejected',
      'advert',
      'ad1',
    ]);
    expect(manager.query).toHaveBeenCalledWith(expect.any(String), [
      't1',
      'promo',
      10,
      'advert_rejected',
      'advert',
      'ad1',
    ]);
  });

  it('gives nothing back twice for the same advert and reason', async () => {
    manager.query
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce([{ kind: 'paid', spent: '110' }])
      .mockResolvedValueOnce([]);
    expect(
      await svc.giveBack(
        manager,
        't1',
        110,
        advert,
        CreditReason.ADVERT_REJECTED,
      ),
    ).toBe(0);
  });

  it('only sells credits to verified churches', async () => {
    (svc as any).packRepo.findOneBy.mockResolvedValue({
      id: 'p1',
      credits: 150,
      priceMinor: '1500000',
      currency: 'NGN',
    });
    tenantRepo.findOne.mockResolvedValue({
      id: 't1',
      name: 'Grace',
      verifiedAt: null,
    });
    await expect(
      svc.startPackCheckout('p1', 'a@b.c', undefined, 'https://x', 'https://y'),
    ).rejects.toThrow(ForbiddenException);
  });
});
