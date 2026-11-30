import { BadRequestException } from '@nestjs/common';
import * as tenantContext from '../../tenant/utility/run-in-tenant-context';
import { mockConnectionHealth } from '../../connection-health/connection-health.testing';
import { PublicGivingService, giftReference } from './public-giving.service';
import { PublicGiftStatus } from '../public-giving.constants';

describe('PublicGivingService', () => {
  const church = {
    id: 't1',
    schemaName: 'church_grace',
    subdomain: 'grace',
    name: 'Grace Chapel',
    logoUrl: null,
    timezone: 'Africa/Lagos',
    supportEmail: 'giving@example.org',
    verifiedAt: new Date(),
  };
  const offering = {
    id: '11111111-1111-4111-8111-111111111111',
    name: 'Offering',
    description: null,
  };
  let svc: PublicGivingService;
  let repos: Record<string, any>;
  let giving: any;
  let gateway: any;
  let email: any;
  let health: ReturnType<typeof mockConnectionHealth>;
  let cache: any;

  const dto = (o: object = {}) => ({
    givingOptionId: offering.id,
    amountMinor: 500000,
    name: 'Tolu Adebayo',
    email: 'Tolu@Example.com',
    ...o,
  });

  beforeEach(() => {
    repos = {
      tenant: { findOne: jest.fn().mockResolvedValue(church) },
      gift: {
        create: jest.fn((v) => v),
        save: jest.fn(async (v) => ({ id: 'g1', ...v })),
        exists: jest.fn().mockResolvedValue(false),
        findOneBy: jest.fn(),
        findOne: jest.fn(),
        update: jest.fn().mockResolvedValue({ affected: 1 }),
      },
      settings: {
        findOneBy: jest
          .fn()
          .mockResolvedValue({ isOn: true, minMinor: '50000' }),
      },
      option: { find: jest.fn().mockResolvedValue([offering]) },
      account: {
        find: jest.fn().mockResolvedValue([
          {
            bankName: 'GTBank',
            accountNumber: '0123456789',
            accountName: 'Grace Chapel',
          },
        ]),
      },
    };
    gateway = {
      createCheckoutSession: jest
        .fn()
        .mockResolvedValue({ checkoutUrl: 'https://pay.example/c/1' }),
      verifyAndParseWebhook: jest.fn(),
    };
    giving = {
      onReference: jest.fn(),
      givingConfig: jest.fn().mockResolvedValue({
        providerId: 'paystack',
        credentials: { secretKey: 'sk' },
      }),
    };
    email = {
      queueEmailWithTemplate: jest.fn().mockResolvedValue('1'),
      logFailure: jest.fn(),
    };
    health = mockConnectionHealth();
    cache = {
      getGlobal: jest.fn().mockResolvedValue(undefined),
      setGlobal: jest.fn().mockResolvedValue(undefined),
    };
    svc = new PublicGivingService(
      repos.tenant,
      repos.gift,
      repos.settings,
      repos.option,
      repos.account,
      giving,
      { get: () => gateway } as any,
      health as any,
      {
        resolveConfig: jest.fn().mockResolvedValue({ providerId: 'gmail' }),
      } as any,
      email,
      cache,
      {
        get: (k: string, d?: string) =>
          k === 'WEB_APP_URL' ? 'https://discuva.org' : d,
      } as any,
      { isActive: () => false, get: () => undefined } as any,
      {} as any,
    );
    jest
      .spyOn(tenantContext, 'runInTenantContext')
      .mockImplementation((...args: any[]) => args[3]());
  });

  afterEach(() => jest.restoreAllMocks());

  it('registers for GIV- payments on the giving webhook', () => {
    svc.onModuleInit();
    expect(giving.onReference).toHaveBeenCalledWith(
      'GIV-',
      expect.any(Function),
    );
  });

  it('makes GIV- references from the church initials', () => {
    expect(giftReference('Grace Chapel')).toMatch(/^GIV-GC-[A-Z2-9]{4}$/);
    expect(giftReference('The Church of the Redeemed')).toMatch(/^GIV-CR-/);
  });

  it('shows only public options, and bank details instead while giving is paused', async () => {
    expect(await svc.view('grace')).toEqual(
      expect.objectContaining({
        on: true,
        paused: false,
        minMinor: 50000,
        options: [offering],
        bankAccounts: [],
      }),
    );
    expect(repos.option.find).toHaveBeenCalledWith(
      expect.objectContaining({ where: { isActive: true, showPublic: true } }),
    );
    health.isUsable.mockResolvedValue(false);
    const paused = await svc.view('grace');
    expect(paused).toEqual(expect.objectContaining({ paused: true }));
    expect((paused as { bankAccounts: unknown[] }).bankAccounts).toHaveLength(
      1,
    );
  });

  it('is off when switched off, unverified or with no public options', async () => {
    repos.settings.findOneBy.mockResolvedValueOnce({
      isOn: false,
      minMinor: '50000',
    });
    expect(await svc.view('grace')).toEqual(
      expect.objectContaining({ on: false }),
    );
    repos.tenant.findOne.mockResolvedValueOnce({ ...church, verifiedAt: null });
    expect(await svc.view('grace')).toEqual(
      expect.objectContaining({ on: false }),
    );
  });

  it("starts a gift on the church's own gateway, returning to our own thank-you page", async () => {
    const res = await svc.give('grace', dto());
    expect(res.checkoutUrl).toBe('https://pay.example/c/1');
    expect(res.reference).toMatch(/^GIV-GC-/);
    expect(repos.gift.save).toHaveBeenCalledWith(
      expect.objectContaining({
        giverEmail: 'tolu@example.com',
        amount: '5000.00',
        amountMinor: '500000',
        status: PublicGiftStatus.PENDING,
        provider: 'paystack',
      }),
    );
    const params = gateway.createCheckoutSession.mock.calls[0][0];
    expect(params.successUrl).toMatch(
      /^https:\/\/discuva\.org\/give\/grace\/thanks\/grace\./,
    );
    expect(params.label).toBe('Gift · Offering');
  });

  it('refuses gifts below the minimum, for hidden options, or while paused; ignores bots', async () => {
    await expect(
      svc.give('grace', dto({ amountMinor: 10000 })),
    ).rejects.toThrow('The smallest gift is');
    await expect(
      svc.give(
        'grace',
        dto({ givingOptionId: '22222222-2222-4222-8222-222222222222' }),
      ),
    ).rejects.toThrow(BadRequestException);
    health.isUsable.mockResolvedValueOnce(false);
    await expect(svc.give('grace', dto())).rejects.toThrow('paused');
    expect(await svc.give('grace', dto({ website: 'x' }))).toEqual({
      checkoutUrl: null,
      reference: null,
      token: null,
    });
    expect(gateway.createCheckoutSession).not.toHaveBeenCalled();
  });

  describe('webhook', () => {
    const pending = {
      id: 'g1',
      reference: 'GIV-GC-AAAA',
      status: PublicGiftStatus.PENDING,
      amountMinor: '500000',
      currency: 'NGN',
    };
    const paidEvent = (amountCents = 500000) => ({
      type: 'charge.succeeded',
      providerReference: 'GIV-GC-AAAA',
      payment: {
        transactionId: 'tx1',
        channel: 'card',
        paidAt: new Date(),
        amountCents,
        currency: 'NGN',
        feesCents: 7500,
        details: {},
      },
    });

    beforeEach(() => {
      repos.gift.findOneBy.mockResolvedValue(pending);
      repos.gift.findOne.mockResolvedValue({
        ...pending,
        giverName: 'Tolu Adebayo',
        giverEmail: 'tolu@example.com',
        paidAt: new Date(),
        givingOption: { name: 'Offering' },
      });
    });

    it("marks a matching payment paid and sends the receipt from the church's email, once", async () => {
      gateway.verifyAndParseWebhook.mockReturnValue(paidEvent());
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(repos.gift.update).toHaveBeenCalledWith(
        { id: 'g1', status: PublicGiftStatus.PENDING },
        expect.objectContaining({
          status: PublicGiftStatus.PAID,
          feeMinor: '7500',
        }),
      );
      const [to, subject, template, data, , , route] =
        email.queueEmailWithTemplate.mock.calls[0];
      expect([to, subject, template, route]).toEqual([
        'tolu@example.com',
        'Thank you for your gift to Grace Chapel',
        'public-gift-receipt',
        'tenant',
      ]);
      expect(data).toEqual(
        expect.objectContaining({
          purpose: 'Offering',
          reference: 'GIV-GC-AAAA',
        }),
      );

      repos.gift.update.mockResolvedValue({ affected: 0 });
      email.queueEmailWithTemplate.mockClear();
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
    });

    it("holds a charge that doesn't match the gift for review, with no receipt", async () => {
      gateway.verifyAndParseWebhook.mockReturnValue(paidEvent(100));
      jest
        .spyOn((svc as any).logger, 'error')
        .mockImplementation(() => undefined);
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(repos.gift.update).toHaveBeenCalledWith(
        { id: 'g1', status: PublicGiftStatus.PENDING },
        expect.objectContaining({ status: PublicGiftStatus.NEEDS_REVIEW }),
      );
      expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
    });

    it('waits to send the receipt while the church email is down', async () => {
      gateway.verifyAndParseWebhook.mockReturnValue(paidEvent());
      health.isUsable.mockImplementation(
        async (kind: string) => kind !== 'email',
      );
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(email.queueEmailWithTemplate).not.toHaveBeenCalled();
      expect(repos.gift.update).not.toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ receiptSentAt: expect.anything() }),
      );
    });

    it('marks a failed charge failed', async () => {
      gateway.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.failed',
        providerReference: 'GIV-GC-AAAA',
      });
      await svc.handleWebhook('t1', 'paystack', Buffer.from('{}'), 'sig');
      expect(repos.gift.update).toHaveBeenCalledWith(
        { id: 'g1', status: PublicGiftStatus.PENDING },
        { status: PublicGiftStatus.FAILED },
      );
    });
  });
});
