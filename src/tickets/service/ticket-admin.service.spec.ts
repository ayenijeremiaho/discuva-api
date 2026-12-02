import { ConflictException } from '@nestjs/common';
import { BadRequestException } from '@nestjs/common';
import { TicketAdminService } from './ticket-admin.service';
import { TicketOrderStatus, SelfCheckin } from '../tickets.constants';
import { ConnectionKind } from '../../connection-health/connection-health.constants';
import { mockConnectionHealth } from '../../connection-health/connection-health.testing';
import { mockDiscoverTerms } from '../../discover-terms/testing/discover-terms.mock';

let terms: ReturnType<typeof mockDiscoverTerms>;

let notices: { refundSent: jest.Mock };

describe('TicketAdminService', () => {
  let svc: TicketAdminService;
  let repos: Record<string, any>;
  let health: ReturnType<typeof mockConnectionHealth>;
  let giving: any;
  const type = {
    id: 'ty1',
    eventId: 'e1',
    name: 'Regular',
    priceMinor: '500000',
    quantity: 200,
    sold: 96,
    lowAt: 20,
    lowNotifiedAt: new Date(),
  };

  beforeEach(() => {
    repos = {
      event: {
        findOne: jest.fn().mockResolvedValue({
          id: 'e1',
          name: 'Night of Worship',
          startTime: new Date(),
          showOnDiscover: true,
        }),
      },
      settings: {
        findOneBy: jest.fn().mockResolvedValue(null),
        create: jest.fn((v) => v),
        save: jest.fn(async (v) => v),
      },
      type: {
        find: jest.fn().mockResolvedValue([type]),
        findOneBy: jest.fn().mockResolvedValue({ ...type }),
        count: jest.fn().mockResolvedValue(1),
        create: jest.fn((v) => v),
        save: jest.fn(async (v) => v),
        update: jest.fn(),
        delete: jest.fn(),
        query: jest.fn(),
        findOneByOrFail: jest.fn(),
        createQueryBuilder: jest.fn(() => {
          const qb: any = {
            update: () => qb,
            set: jest.fn((v) => ((qb.patch = v), qb)),
            where: () => qb,
            andWhere: () => qb,
            execute: jest.fn(async () => ({ affected: 1 })),
          };
          repos.type.lastQb = qb;
          return qb;
        }),
      },
      order: {
        query: jest
          .fn()
          .mockResolvedValueOnce([
            { status: 'paid', orders: 90, amount: '93500000', fees: '1402500' },
            { status: 'free', orders: 9, amount: '0', fees: '0' },
          ])
          .mockResolvedValueOnce([
            { status: 'paid', typeId: 'ty1', qty: 127, checkedIn: 40 },
            { status: 'free', typeId: 'ty1', qty: 12, checkedIn: 3 },
            { status: 'refunded', typeId: 'ty1', qty: 2, checkedIn: 0 },
          ]),
        find: jest.fn().mockResolvedValue([]),
        findOne: jest.fn(),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      },
    };
    health = mockConnectionHealth();
    giving = {
      resolveTicketsAccount: jest.fn().mockResolvedValue({
        providerId: 'paystack',
        purpose: 'tickets',
        healthKind: ConnectionKind.PAYMENT_TICKETS,
      }),
    };
    notices = { refundSent: jest.fn().mockResolvedValue(undefined) };
    terms = mockDiscoverTerms();
    svc = new TicketAdminService(
      repos.event,
      repos.settings,
      repos.type,
      repos.order,
      giving,
      notices as any,
      health as any,
      {
        resolveConfig: jest.fn().mockResolvedValue({ providerId: 'gmail' }),
      } as any,
      { resolveConfig: jest.fn().mockResolvedValue(null) } as any,
      { gateReason: jest.fn().mockResolvedValue(null) } as any,
      { get: () => 't1' } as any,
      { resolveCurrencyCode: jest.fn().mockResolvedValue('NGN') } as any,
      terms as any,
    );
  });

  it('sums sales, fees and net, and says what selling needs', async () => {
    const view = await svc.view('e1');
    expect(view.summary).toEqual(
      expect.objectContaining({
        ticketsSold: 127,
        freeRegistrations: 12,
        paidMinor: 93500000,
        feesMinor: 1402500,
        netMinor: 92097500,
        refunded: [{ name: 'Regular', quantity: 2 }],
      }),
    );
    expect(view.checkedIn).toBe(43);
    expect(view.ready).toEqual(
      expect.objectContaining({
        payment: 'working',
        paymentAccount: 'tickets',
        email: 'working',
        sms: false,
      }),
    );
    expect(view.settings.selling).toBe(false);
  });

  it('asks for the Discover terms before tickets go on sale', async () => {
    terms.require.mockRejectedValue(new ConflictException('Accept'));
    await expect(svc.updateSettings('e1', { selling: true })).rejects.toThrow(
      ConflictException,
    );
    await svc.updateSettings('e1', { selling: false });
  });

  it('gives a venue code when self check-in is turned on', async () => {
    const saved = await svc.updateSettings('e1', {
      selfCheckin: SelfCheckin.FREE,
    });
    expect(saved.venueCode).toMatch(/^\d{4}$/);
  });

  it("won't change a price once tickets are sold", async () => {
    await expect(
      svc.updateType('e1', 'ty1', { priceMinor: 600000 }),
    ).rejects.toThrow(BadRequestException);
  });

  it("won't set fewer places than already sold", async () => {
    await expect(svc.updateType('e1', 'ty1', { quantity: 50 })).rejects.toThrow(
      '96 are already sold',
    );
  });

  it('lets the running-low alert go out again after more places are added', async () => {
    await svc.updateType('e1', 'ty1', { quantity: 300 });
    expect(repos.type.lastQb.patch.lowNotifiedAt).toBeNull();
    expect(repos.type.lastQb.patch).not.toHaveProperty('sold');
  });

  it('refuses an edit when tickets sold past the new number meanwhile', async () => {
    repos.type.createQueryBuilder.mockImplementationOnce(() => {
      const qb: any = {
        update: () => qb,
        set: () => qb,
        where: () => qb,
        andWhere: () => qb,
        execute: async () => ({ affected: 0 }),
      };
      return qb;
    });
    await expect(
      svc.updateType('e1', 'ty1', { quantity: 120 }),
    ).rejects.toThrow('Tickets sold while you were editing');
  });

  it('only takes sold ticket types off sale', async () => {
    expect(await svc.removeType('e1', 'ty1')).toEqual({
      removed: false,
      offSale: true,
    });
    expect(repos.type.update).toHaveBeenCalledWith('ty1', { isActive: false });
  });

  it('marks a paid order refunded and puts its places back on sale', async () => {
    repos.order.findOne.mockResolvedValue({
      id: 'o1',
      status: TicketOrderStatus.PAID,
      items: [{ ticketTypeId: 'ty1', quantity: 2 }],
    });
    await svc.markRefunded('e1', 'o1');
    expect(repos.order.update).toHaveBeenCalledWith(
      { id: 'o1', status: TicketOrderStatus.PAID },
      { status: TicketOrderStatus.REFUNDED, refundedAt: expect.any(Date) },
    );
    expect(repos.type.query).toHaveBeenCalledWith(
      expect.stringContaining('GREATEST(sold - $2, 0)'),
      ['ty1', 2],
    );
  });

  it('a second refund click hands the places back only once', async () => {
    repos.order.findOne.mockResolvedValue({
      id: 'o1',
      status: TicketOrderStatus.PAID,
      items: [{ ticketTypeId: 'ty1', quantity: 2 }],
    });
    repos.order.update.mockResolvedValueOnce({ affected: 0 });
    await svc.markRefunded('e1', 'o1');
    expect(repos.type.query).not.toHaveBeenCalled();
  });

  it('tells the buyer their refund was sent only when the event was cancelled', async () => {
    const paidOrder = {
      id: 'o1',
      eventId: 'e1',
      status: TicketOrderStatus.PAID,
      items: [{ ticketTypeId: 'ty1', quantity: 1 }],
    };
    repos.order.findOne.mockResolvedValue(paidOrder);
    await svc.markRefunded('e1', 'o1');
    expect(notices.refundSent).not.toHaveBeenCalled();

    repos.event.findOne.mockResolvedValue({
      id: 'e1',
      name: 'Night of Worship',
      startTime: new Date(),
      showOnDiscover: true,
      cancelledAt: new Date(),
    });
    await svc.markRefunded('e1', 'o1');
    expect(notices.refundSent).toHaveBeenCalledWith('o1');
  });

  it('keeps buyer text that looks like a formula as text in the CSV', async () => {
    repos.order.find.mockResolvedValue([
      {
        id: 'o1',
        reference: 'TKT-NW-AAAA',
        createdAt: new Date('2026-11-19T10:00:00Z'),
        buyerName: '=HYPERLINK("x")',
        email: 'a@b.c',
        phone: null,
        items: [{ quantity: 2, checkedIn: 0, ticketType: { name: 'Regular' } }],
        amountMinor: '1000000',
        feeMinor: '25000',
        currency: 'NGN',
        provider: 'paystack',
        paymentChannel: 'card',
        status: 'paid',
        keepInTouch: true,
        promoOptOutAt: null,
      },
    ]);
    const csv = await svc.csv('e1');
    const [, row] = csv.split('\r\n');
    expect(row).toContain(`"'=HYPERLINK(""x"")"`);
    expect(row).toContain('10000.00,250.00,paystack · card,paid');
  });
});
