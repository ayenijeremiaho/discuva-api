import { takeBackCredits } from './take-back';
import { CreditKind, CreditReason, CreditSource } from '../credits.constants';

describe('takeBackCredits', () => {
  const source = { type: CreditSource.ADJUSTMENT, id: 'adj1' };
  const manager = (left: number, inserted = true) => ({
    query: jest.fn(async (sql: string, _params?: unknown[]) => {
      if (sql.includes('AS left')) return [{ left: String(left) }];
      if (sql.includes('INSERT')) return inserted ? [{ id: 'l1' }] : [];
      return [];
    }),
  });
  const run = (m: any, credits: number) =>
    takeBackCredits(
      m,
      't1',
      CreditKind.PAID,
      credits,
      source,
      CreditReason.ADJUSTMENT,
      'why',
      'staff1',
    );

  it('locks the church, then takes the full amount when it is there', async () => {
    const m = manager(100);
    await expect(run(m, 40)).resolves.toBe(40);
    expect(m.query.mock.calls[0][0]).toContain('pg_advisory_xact_lock');
    expect(m.query.mock.calls[1]).toEqual([
      expect.stringContaining('kind = $2'),
      ['t1', CreditKind.PAID],
    ]);
    expect(m.query.mock.calls[2][1]).toEqual([
      't1',
      'paid',
      -40,
      'adjustment',
      'adjustment',
      'adj1',
      'why',
      'staff1',
    ]);
  });

  it('takes only what is left', async () => {
    await expect(run(manager(15), 40)).resolves.toBe(15);
  });

  it('takes nothing and writes nothing when none is left or the balance is negative', async () => {
    for (const left of [0, -5]) {
      const m = manager(left);
      await expect(run(m, 40)).resolves.toBe(0);
      expect(m.query).toHaveBeenCalledTimes(2);
    }
  });

  it('takes nothing a second time for the same source', async () => {
    await expect(run(manager(100, false), 40)).resolves.toBe(0);
  });

  it('does nothing for zero or less', async () => {
    const m = manager(100);
    await expect(run(m, 0)).resolves.toBe(0);
    expect(m.query).not.toHaveBeenCalled();
  });
});
