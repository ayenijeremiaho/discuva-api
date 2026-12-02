import { BadRequestException, ConflictException } from '@nestjs/common';
import { TicketSaleService } from './ticket-sale.service';
import { TicketLinkService } from './ticket-link.service';
import { TicketOrderStatus } from '../tickets.constants';
import { ConnectionKind } from '../../connection-health/connection-health.constants';
import { mockConnectionHealth } from '../../connection-health/connection-health.testing';
import { hashToken, ticketLinkToken } from '../util/ticket-code';

const church = {
  id: 't1',
  schemaName: 'grace',
  subdomain: 'grace',
  name: 'Grace Chapel',
  timezone: 'Africa/Lagos',
};
const future = new Date(Date.now() + 5 * 86_400_000);
const event = {
  eventId: 'e1',
  title: 'Night of Worship',
  startsAt: future,
  endsAt: new Date(future.getTime() + 3 * 3_600_000),
  venueName: 'Grace Chapel Hall',
  streetAddress: '12 Allen Avenue',
  timezone: 'Africa/Lagos',
  church: { address: 'grace', name: 'Grace Chapel' },
};
const regular = {
  id: 'ty1',
  eventId: 'e1',
  name: 'Regular',
  note: null,
  priceMinor: '500000',
  quantity: 200,
  sold: 96,
  maxPerOrder: 10,
  salesCloseAt: null,
  lowAt: 20,
  lowNotify: true,
  lowShowBuyers: true,
  lowNotifiedAt: null,
  isActive: true,
};
const free = {
  ...regular,
  id: 'ty2',
  name: 'Free registration',
  priceMinor: '0',
  sold: 0,
  lowAt: null,
};
const settings = {
  eventId: 'e1',
  selling: true,
  eventLimit: null,
  refundPolicy: 'Refunds up to 48 hours before.',
};
const buyer = {
  name: 'Ada Okafor',
  email: 'Ada@Example.com',
  phone: '08030000001',
};

describe('TicketSaleService', () => {
  let adverts: any;
  let svc: TicketSaleService;
  let repos: Record<string, any>;
  const admin = {
    markRefunded: jest.fn().mockResolvedValue({ status: 'refunded' }),
  };
  let queue: any;
  let giving: any;
  let gateway: any;
  let health: ReturnType<typeof mockConnectionHealth>;
  let email: any;
  let emailConfig: any;
  let plans: any;
  let utility: any;

  beforeEach(() => {
    repos = {
      tenant: { findOne: jest.fn().mockResolvedValue(church) },
      settings: {
        findOneBy: jest.fn().mockResolvedValue(settings),
        query: jest.fn().mockResolvedValue([]),
      },
      type: {
        find: jest.fn().mockResolvedValue([regular, free]),
        findBy: jest.fn().mockResolvedValue([]),
        update: jest.fn(),
        query: jest.fn().mockResolvedValue([[{ id: 'ty1' }], 1]),
      },
      order: {
        create: jest.fn((v) => v),
        save: jest.fn(async (v) => v),
        update: jest.fn(),
        findOne: jest.fn(),
        findOneBy: jest.fn(),
        createQueryBuilder: jest.fn(),
        exists: jest.fn().mockResolvedValue(false),
        query: jest.fn().mockResolvedValue([{ cancelled_at: null }]),
      },
      item: { create: jest.fn((v) => v) },
      admin: {},
    };
    queue = { add: jest.fn() };
    gateway = {
      createCheckoutSession: jest
        .fn()
        .mockResolvedValue({ checkoutUrl: 'https://checkout.paystack.com/x' }),
      verifyAndParseWebhook: jest.fn(),
    };
    giving = {
      resolveTicketsAccount: jest.fn().mockResolvedValue({
        providerId: 'paystack',
        credentials: { secretKey: 'sk' },
        purpose: 'tickets',
        healthKind: ConnectionKind.PAYMENT_TICKETS,
      }),
      ticketWebhookCredentials: jest
        .fn()
        .mockResolvedValue([
          { purpose: 'tickets', credentials: { secretKey: 'sk' } },
        ]),
    };
    health = mockConnectionHealth();
    email = {
      queueEmailWithTemplate: jest.fn().mockResolvedValue('1'),
      logFailure: jest.fn(),
    };
    emailConfig = {
      resolveConfig: jest.fn().mockResolvedValue({ providerId: 'gmail' }),
    };
    plans = { gateReason: jest.fn().mockResolvedValue(null) };
    adverts = { creditFor: jest.fn().mockResolvedValue(null) };
    utility = { sendSystemEmailWithTemplate: jest.fn() };
    svc = new TicketSaleService(
      repos.tenant,
      repos.settings,
      repos.type,
      repos.order,
      repos.item,
      repos.admin,
      queue,
      { event: jest.fn().mockResolvedValue(event) } as any,
      giving,
      { get: () => gateway } as any,
      plans,
      health as any,
      emailConfig,
      email,
      utility,
      { isOn: jest.fn().mockResolvedValue(false) } as any,
      {} as any,
      new TicketLinkService({
        get: (k: string, d?: string) =>
          ({ WEB_APP_URL: 'https://discuva.org' })[k] ?? d,
        getOrThrow: () => 'secret-for-tests-secret-for-tests',
      } as any),
      { ensureReminder: jest.fn().mockResolvedValue(undefined) } as any,
      {
        get: (k: string, d?: string) =>
          ({ WEB_APP_URL: 'https://discuva.org' })[k] ?? d,
        getOrThrow: () => 'secret-for-tests-secret-for-tests',
      } as any,
      { isActive: () => true, get: () => 't1' } as any,
      {} as any,
      adverts,
      admin as any,
    );
  });

  describe('publicView', () => {
    it('shows places left and the running-low label to buyers', async () => {
      const view = await svc.publicView('e1');
      expect(view).toEqual(
        expect.objectContaining({ selling: true, open: true, block: null }),
      );
      const reg = (view as any).types[0];
      expect(reg).toEqual(
        expect.objectContaining({ left: 104, soldOut: false, lowLabel: null }),
      );
    });

    it("prices tickets in the church's own currency", async () => {
      repos.tenant.findOne.mockResolvedValueOnce({
        ...church,
        currency: 'GHS',
      });
      expect(((await svc.publicView('e1')) as any).currency).toBe('GHS');
    });

    it('pauses sales while the church email is broken', async () => {
      health.isUsable.mockImplementation(
        async (kind) => kind !== ConnectionKind.EMAIL,
      );
      const view: any = await svc.publicView('e1');
      expect(view.open).toBe(false);
      expect(view.block).toBe('EMAIL_NOT_READY');
    });

    it('pauses paid sales when the payment account is broken', async () => {
      health.isUsable.mockImplementation(
        async (kind) => kind !== ConnectionKind.PAYMENT_TICKETS,
      );
      expect(((await svc.publicView('e1')) as any).block).toBe(
        'PAYMENTS_NOT_READY',
      );
    });

    it('needs a plan with paid tickets for paid types', async () => {
      plans.gateReason.mockResolvedValue('NOT_ON_PLAN');
      expect(((await svc.publicView('e1')) as any).block).toBe('NOT_ON_PLAN');
    });

    it('counts the whole-event limit', async () => {
      repos.settings.findOneBy.mockResolvedValue({
        ...settings,
        eventLimit: 100,
      });
      const view: any = await svc.publicView('e1');
      expect(view.types[0].left).toBe(4);
      expect(view.types[1].left).toBe(4);
    });
  });

  describe('buy', () => {
    it('opens the church checkout with a labelled TKT- reference and holds the places', async () => {
      const res = await svc.buy('e1', {
        ...buyer,
        items: [{ ticketTypeId: 'ty1', quantity: 2 }],
      });
      expect(res.checkoutUrl).toBe('https://checkout.paystack.com/x');
      expect(res.reference).toMatch(/^TKT-NW-[A-Z2-9]{4}$/);
      const params = gateway.createCheckoutSession.mock.calls[0][0];
      expect(params).toEqual(
        expect.objectContaining({
          amountCents: 1000000,
          reference: res.reference,
          label: 'Event ticket · Night of Worship · 2 × Regular',
        }),
      );
      expect(repos.type.query).toHaveBeenCalledWith(
        expect.stringContaining('sold + $2 <= quantity'),
        ['ty1', 2],
      );
      const saved = repos.order.save.mock.calls[0][0];
      expect(saved.email).toBe('ada@example.com');
      expect(saved.status).toBe(TicketOrderStatus.PENDING);
      expect(saved.paymentPurpose).toBe('tickets');
      expect(queue.add).toHaveBeenCalledWith(
        expect.objectContaining({ kind: 'expire-hold' }),
        expect.objectContaining({ delay: 30 * 60_000 }),
      );
      expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
    });

    it('issues free registrations at once, by the church email only', async () => {
      repos.order.findOne.mockResolvedValue({
        id: 'o1',
        eventId: 'e1',
        reference: 'TKT-NW-AAAA',
        buyerName: 'Ada Okafor',
        email: 'ada@example.com',
        amountMinor: '0',
        currency: 'NGN',
        items: [{ ticketTypeId: 'ty2', quantity: 1, ticketType: free }],
      });
      const res = await svc.buy('e1', {
        ...buyer,
        items: [{ ticketTypeId: 'ty2', quantity: 1 }],
      });
      expect(res.checkoutUrl).toBeNull();
      expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
      const call = email.queueEmailWithTemplate.mock.calls[0];
      expect(call[2]).toBe('ticket-confirmed');
      expect(call[6]).toBe('tenant');
      expect(call[3].ticketUrl).toBe(
        `https://discuva.org/tickets/${res.token}`,
      );
    });

    it('refuses more than the per-order limit', async () => {
      await expect(
        svc.buy('e1', {
          ...buyer,
          items: [{ ticketTypeId: 'ty1', quantity: 11 }],
        }),
      ).rejects.toThrow(BadRequestException);
    });

    it("refuses a sale the moment the church cancels, before Discover's copy catches up", async () => {
      repos.order.query.mockResolvedValueOnce([{ cancelled_at: new Date() }]);
      await expect(
        svc.buy('e1', {
          ...buyer,
          items: [{ ticketTypeId: 'ty1', quantity: 1 }],
        }),
      ).rejects.toThrow('This event was cancelled.');
      expect(repos.order.save).not.toHaveBeenCalled();
    });

    it('picks a fresh reference when one is already taken', async () => {
      repos.order.exists.mockResolvedValueOnce(true);
      await svc.buy('e1', {
        ...buyer,
        items: [{ ticketTypeId: 'ty1', quantity: 1 }],
      });
      expect(repos.order.exists).toHaveBeenCalledTimes(2);
      expect(repos.order.save).toHaveBeenCalledTimes(1);
    });

    it('says sold out when the last places are gone', async () => {
      repos.type.query.mockResolvedValue([[], 0]);
      await expect(
        svc.buy('e1', {
          ...buyer,
          items: [{ ticketTypeId: 'ty1', quantity: 2 }],
        }),
      ).rejects.toThrow(ConflictException);
    });

    it('releases the places when the checkout cannot open', async () => {
      gateway.createCheckoutSession.mockRejectedValue(new Error('Invalid key'));
      repos.order.findOne.mockResolvedValue({
        id: 'o1',
        status: TicketOrderStatus.PENDING,
        items: [{ ticketTypeId: 'ty1', quantity: 2 }],
      });
      await expect(
        svc.buy('e1', {
          ...buyer,
          items: [{ ticketTypeId: 'ty1', quantity: 2 }],
        }),
      ).rejects.toThrow(BadRequestException);
      expect(health.failed).toHaveBeenCalledWith(
        ConnectionKind.PAYMENT_TICKETS,
        expect.any(Error),
        expect.objectContaining({ tenantId: 't1' }),
      );
      expect(repos.order.update).toHaveBeenCalledWith(expect.any(String), {
        status: TicketOrderStatus.FAILED,
        holdExpiresAt: null,
      });
      expect(repos.type.query).toHaveBeenLastCalledWith(
        expect.stringContaining('GREATEST(sold - $2, 0)'),
        ['ty1', 2],
      );
    });

    it('ignores the honeypot', async () => {
      expect(
        await svc.buy('e1', { ...buyer, website: 'spam', items: [] }),
      ).toEqual({ reference: null, token: null, checkoutUrl: null });
    });
  });

  describe('handleWebhook', () => {
    const pending = {
      id: 'o1',
      eventId: 'e1',
      reference: 'TKT-NW-AAAA',
      status: TicketOrderStatus.PENDING,
      amountMinor: '1000000',
      currency: 'NGN',
      buyerName: 'Ada Okafor',
      email: 'ada@example.com',
      items: [{ ticketTypeId: 'ty1', quantity: 2, ticketType: regular }],
    };

    it('marks a matching payment paid, records the fee and sends the ticket', async () => {
      gateway.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'TKT-NW-AAAA',
        payment: {
          transactionId: 'tx1',
          channel: 'card',
          paidAt: new Date(),
          amountCents: 1000000,
          currency: 'NGN',
          feesCents: 25000,
          details: {},
        },
      });
      repos.order.findOne.mockResolvedValue(pending);
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(repos.order.update).toHaveBeenCalledWith(
        'o1',
        expect.objectContaining({
          status: TicketOrderStatus.PAID,
          feeMinor: '25000',
          paymentChannel: 'card',
        }),
      );
      expect(email.queueEmailWithTemplate).toHaveBeenCalled();
      expect(health.succeeded).toHaveBeenCalledWith(
        ConnectionKind.PAYMENT_TICKETS,
        { tenantId: 't1', provider: 'paystack' },
      );
    });

    it('does not confirm a charge for the wrong amount', async () => {
      gateway.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'TKT-NW-AAAA',
        payment: { amountCents: 100, currency: 'NGN', details: {} },
      });
      repos.order.findOne.mockResolvedValue(pending);
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(repos.order.update).not.toHaveBeenCalled();
    });

    it('records a full refund made in the gateway, as Mark refunded does', async () => {
      gateway.verifyAndParseWebhook.mockReturnValue({
        type: 'refund.processed',
        providerReference: 'TKT-NW-AAAA',
        refundedMinor: 1000000,
      });
      repos.order.findOneBy.mockResolvedValue({
        ...pending,
        status: TicketOrderStatus.PAID,
      });
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(admin.markRefunded).toHaveBeenCalledWith('e1', 'o1');
    });

    it('leaves a part refund, or an order that is not paid, for staff', async () => {
      admin.markRefunded.mockClear();
      gateway.verifyAndParseWebhook.mockReturnValue({
        type: 'refund.processed',
        providerReference: 'TKT-NW-AAAA',
        refundedMinor: 500000,
      });
      repos.order.findOneBy.mockResolvedValue({
        ...pending,
        status: TicketOrderStatus.PAID,
      });
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      repos.order.findOneBy.mockResolvedValue(pending);
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(admin.markRefunded).not.toHaveBeenCalled();
    });

    it('notes a refund the provider says is on its way, and clears it if it fails', async () => {
      admin.markRefunded.mockClear();
      repos.order.findOneBy.mockResolvedValue({
        ...pending,
        status: TicketOrderStatus.PAID,
        refundStartedAt: null,
      });
      gateway.verifyAndParseWebhook.mockReturnValue({
        type: 'refund.started',
        providerReference: 'TKT-NW-AAAA',
        refundedMinor: 1000000,
      });
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(repos.order.update).toHaveBeenCalledWith(
        { id: 'o1', status: TicketOrderStatus.PAID },
        expect.objectContaining({
          refundStartedAt: expect.any(Date),
          refundFailedAt: null,
        }),
      );
      gateway.verifyAndParseWebhook.mockReturnValue({
        type: 'refund.failed',
        providerReference: 'TKT-NW-AAAA',
      });
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(repos.order.update).toHaveBeenLastCalledWith(
        { id: 'o1', status: TicketOrderStatus.PAID },
        { refundStartedAt: null, refundFailedAt: expect.any(Date) },
      );
      expect(admin.markRefunded).not.toHaveBeenCalled();
    });

    it('finds the order by the provider payment id when the refund carries no reference of ours', async () => {
      admin.markRefunded.mockClear();
      repos.order.findOneBy.mockResolvedValue({
        ...pending,
        status: TicketOrderStatus.PAID,
      });
      gateway.verifyAndParseWebhook.mockReturnValue({
        type: 'refund.processed',
        providerTransactionId: 'MNFY|123',
        refundedMinor: 1000000,
      });
      await svc.handleWebhook('t1', 'monnify', Buffer.from('{}'), 'sig');
      expect(repos.order.findOneBy).toHaveBeenLastCalledWith({
        providerTransactionId: 'MNFY|123',
      });
      expect(admin.markRefunded).toHaveBeenCalledWith('e1', 'o1');
    });

    it('leaves giving payments alone', async () => {
      gateway.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'giving_123',
      });
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(repos.order.findOne).not.toHaveBeenCalled();
    });
  });

  it('builds the same ticket link every time, so resent emails never break the first', () => {
    const a = ticketLinkToken(
      'grace',
      'o1',
      'secret-for-tests-secret-for-tests',
    );
    expect(
      ticketLinkToken('grace', 'o1', 'secret-for-tests-secret-for-tests'),
    ).toBe(a);
    expect(a.startsWith('grace.')).toBe(true);
    expect(hashToken(a)).toHaveLength(64);
  });

  it('tells admins once when a ticket type runs low', async () => {
    repos.type.findBy.mockResolvedValue([{ ...regular, sold: 185 }]);
    repos.admin.createQueryBuilder = jest.fn().mockReturnValue({
      innerJoinAndSelect: jest.fn().mockReturnThis(),
      where: jest.fn().mockReturnThis(),
      andWhere: jest.fn().mockReturnThis(),
      getMany: jest
        .fn()
        .mockResolvedValue([
          { member: { email: 'a@grace.test', firstname: 'Bola' } },
        ]),
    });
    repos.order.findOne.mockResolvedValue({
      id: 'o1',
      eventId: 'e1',
      reference: 'TKT-NW-AAAA',
      buyerName: 'Ada',
      email: 'ada@example.com',
      amountMinor: '0',
      currency: 'NGN',
      items: [{ ticketTypeId: 'ty1', quantity: 1, ticketType: regular }],
    });
    await (svc as any).afterIssued(church, 'o1', 'grace.x');
    expect(repos.type.update).toHaveBeenCalledWith('ty1', {
      lowNotifiedAt: expect.any(Date),
    });
    expect(utility.sendSystemEmailWithTemplate).toHaveBeenCalledWith(
      'a@grace.test',
      'Regular tickets are running low',
      'admin-security-notice',
      expect.objectContaining({
        message: expect.stringContaining('Only 15 of 200'),
      }),
    );
  });
});
