import { BadRequestException } from '@nestjs/common';
import { TicketIncomeService } from './ticket-income.service';

describe('TicketIncomeService', () => {
  let query: jest.Mock;
  let svc: TicketIncomeService;

  beforeEach(() => {
    query = jest.fn().mockResolvedValue([
      {
        eventId: 'e1',
        event: 'Night of Worship',
        fund: 'Event tickets',
        orders: 90,
        paid: '93500000',
        fees: '1402500',
        refunded: '1000000',
      },
      {
        eventId: 'e2',
        event: 'Youth Praise Jam',
        fund: 'Event tickets',
        orders: 10,
        paid: '2000000',
        fees: '50000',
        refunded: '0',
      },
      {
        eventId: 'e3',
        event: 'Family Conference',
        fund: null,
        orders: 4,
        paid: '400000',
        fees: '10000',
        refunded: '0',
      },
    ]);
    svc = new TicketIncomeService(
      { query } as any,
      {
        findOne: jest.fn().mockResolvedValue({ timezone: 'Africa/Lagos' }),
      } as any,
      { get: () => 't1' } as any,
    );
  });

  it('totals paid, fees, refunds and net by event and by fund, in major units', async () => {
    const r = await svc.report('2026-11-01', '2026-11-30');
    expect(r).toEqual(
      expect.objectContaining({
        from: '2026-11-01',
        to: '2026-11-30',
        paid: 959000,
        fees: 14625,
        refunded: 10000,
        net: 934375,
      }),
    );
    expect(r.byEvent[0]).toEqual(
      expect.objectContaining({
        event: 'Night of Worship',
        reportedUnder: 'Event tickets',
        orders: '90',
        paid: 935000,
        net: 910975,
      }),
    );
    expect(r.byFund).toEqual([
      expect.objectContaining({
        fund: 'Event tickets',
        paid: 955000,
        fees: 14525,
        refunded: 10000,
        net: 930475,
      }),
      expect.objectContaining({ fund: 'No fund chosen', net: 3900 }),
    ]);
  });

  it("uses the church's own days", async () => {
    await svc.report('2026-11-01', '2026-11-30');
    const [, [from, to]] = query.mock.calls[0];
    expect(from.toISOString()).toBe('2026-10-31T23:00:00.000Z');
    expect(to.toISOString()).toBe('2026-11-30T23:00:00.000Z');
  });

  it('refuses an end before the start', async () => {
    await expect(svc.report('2026-11-30', '2026-11-01')).rejects.toThrow(
      BadRequestException,
    );
  });
});
