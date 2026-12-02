import { Test, TestingModule } from '@nestjs/testing';
import { getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { createHmac } from 'node:crypto';
import { PaystackPaymentProvider } from './paystack-payment.provider';
import { Plan } from '../entity/plan.entity';

const SECRET = 'sk_test_secret';

const mockPlanRepo = {
  findOneBy: jest.fn(),
  save: jest.fn(),
};

function mockFetchOnce(status: number, body: any) {
  (global.fetch as jest.Mock).mockResolvedValueOnce({
    ok: status >= 200 && status < 300,
    json: async () => body,
  });
}

describe('PaystackPaymentProvider', () => {
  let provider: PaystackPaymentProvider;

  beforeEach(async () => {
    jest.clearAllMocks();
    global.fetch = jest.fn();

    const module: TestingModule = await Test.createTestingModule({
      providers: [
        PaystackPaymentProvider,
        {
          provide: ConfigService,
          useValue: {
            get: jest.fn((key: string) =>
              key === 'PAYSTACK_SECRET_KEY' ? SECRET : undefined,
            ),
          },
        },
        { provide: getRepositoryToken(Plan), useValue: mockPlanRepo },
      ],
    }).compile();
    provider = module.get(PaystackPaymentProvider);
  });

  it('createCustomer posts to /customer and returns the customer code', async () => {
    mockFetchOnce(200, { status: true, data: { customer_code: 'CUS_123' } });

    const result = await provider.createCustomer({
      id: 'tenant-1',
      name: 'Test Church',
      email: 'admin@example.com',
    });

    expect(result).toEqual({ providerCustomerId: 'CUS_123' });
    expect(global.fetch).toHaveBeenCalledWith(
      'https://api.paystack.co/customer',
      expect.objectContaining({ method: 'POST' }),
    );
  });

  describe('createSubscriptionCheckout', () => {
    it('lazily creates a Paystack plan when the local plan has no billingProviderPriceId yet', async () => {
      mockPlanRepo.findOneBy.mockResolvedValue({
        id: 'pro',
        name: 'Pro',
        priceCents: 500000,
        currency: 'NGN',
        billingInterval: 'monthly',
        billingProviderPriceId: null,
      });
      mockPlanRepo.save.mockResolvedValue({});
      mockFetchOnce(200, { status: true, data: { plan_code: 'PLN_new' } }); // create plan
      mockFetchOnce(200, {
        status: true,
        data: {
          authorization_url: 'https://paystack.com/pay/abc',
          reference: 'ref',
        },
      }); // initialize transaction

      const result = await provider.createSubscriptionCheckout({
        tenantId: 'tenant-1',
        planId: 'pro',
        providerCustomerId: 'CUS_123',
        email: 'admin@example.com',
        successUrl: 'https://app.example.com/success',
        cancelUrl: 'https://app.example.com/cancel',
      });

      expect(mockPlanRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ billingProviderPriceId: 'PLN_new' }),
      );
      const createPlanCall = (global.fetch as jest.Mock).mock.calls[0];
      expect(JSON.parse(createPlanCall[1].body)).toEqual(
        expect.objectContaining({ interval: 'monthly' }),
      );
      expect(result.checkoutUrl).toBe('https://paystack.com/pay/abc');
      expect(result.providerSessionId).toMatch(/^sub_/);
    });

    it('creates a Paystack plan with interval "annually" for an annual local plan', async () => {
      mockPlanRepo.findOneBy.mockResolvedValue({
        id: 'pro-annual',
        name: 'Pro',
        priceCents: 50000000,
        currency: 'NGN',
        billingInterval: 'annual',
        billingProviderPriceId: null,
      });
      mockPlanRepo.save.mockResolvedValue({});
      mockFetchOnce(200, {
        status: true,
        data: { plan_code: 'PLN_annual' },
      });
      mockFetchOnce(200, {
        status: true,
        data: {
          authorization_url: 'https://paystack.com/pay/annual',
          reference: 'ref-annual',
        },
      });

      await provider.createSubscriptionCheckout({
        tenantId: 'tenant-1',
        planId: 'pro-annual',
        providerCustomerId: 'CUS_123',
        email: 'admin@example.com',
        successUrl: 'https://app.example.com/success',
        cancelUrl: 'https://app.example.com/cancel',
      });

      const createPlanCall = (global.fetch as jest.Mock).mock.calls[0];
      expect(JSON.parse(createPlanCall[1].body)).toEqual(
        expect.objectContaining({ interval: 'annually' }),
      );
    });

    it('reuses an existing billingProviderPriceId without creating a new plan', async () => {
      mockPlanRepo.findOneBy.mockResolvedValue({
        id: 'pro',
        name: 'Pro',
        priceCents: 500000,
        currency: 'NGN',
        billingProviderPriceId: 'PLN_existing',
      });
      mockFetchOnce(200, {
        status: true,
        data: {
          authorization_url: 'https://paystack.com/pay/xyz',
          reference: 'ref2',
        },
      });

      await provider.createSubscriptionCheckout({
        tenantId: 'tenant-1',
        planId: 'pro',
        providerCustomerId: 'CUS_123',
        email: 'admin@example.com',
        successUrl: 'https://a',
        cancelUrl: 'https://b',
      });

      expect(global.fetch).toHaveBeenCalledTimes(1);
      expect(mockPlanRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('verifyAndParseWebhook', () => {
    function sign(body: string): string {
      return createHmac('sha512', SECRET).update(body).digest('hex');
    }

    it('parses a charge.success event with a valid signature', () => {
      const body = JSON.stringify({
        event: 'charge.success',
        data: { reference: 'topup_abc' },
      });
      const event = provider.verifyAndParseWebhook(
        Buffer.from(body),
        sign(body),
      );
      expect(event).toEqual(
        expect.objectContaining({
          type: 'charge.succeeded',
          providerReference: 'topup_abc',
        }),
      );
    });

    it('throws on an invalid signature', () => {
      const body = JSON.stringify({ event: 'charge.success', data: {} });
      expect(() =>
        provider.verifyAndParseWebhook(Buffer.from(body), 'forged'),
      ).toThrow();
    });

    it('maps subscription.disable to subscription.canceled', () => {
      const body = JSON.stringify({
        event: 'subscription.disable',
        data: { subscription_code: 'SUB_123' },
      });
      const event = provider.verifyAndParseWebhook(
        Buffer.from(body),
        sign(body),
      );
      expect(event).toEqual(
        expect.objectContaining({
          type: 'subscription.canceled',
          providerSubscriptionId: 'SUB_123',
        }),
      );
    });

    // Fixture trimmed from a real Paystack sandbox subscription.create
    // payload — the fields this parser actually reads (subscription_code,
    // customer.metadata.tenantId, next_payment_date) are verbatim.
    it('maps subscription.create to subscription.created, extracting the subscription id, tenantId, and next payment date', () => {
      const body = JSON.stringify({
        event: 'subscription.create',
        data: {
          id: 1270312,
          subscription_code: 'SUB_ldbeenw0zsxrmvz',
          next_payment_date: '2026-09-14T16:51:00.000Z',
          customer: {
            id: 391023574,
            customer_code: 'CUS_5ec4xcoll5jx5ba',
            metadata: { tenantId: 'tenant-1' },
          },
        },
      });
      const event = provider.verifyAndParseWebhook(
        Buffer.from(body),
        sign(body),
      );
      expect(event).toEqual(
        expect.objectContaining({
          type: 'subscription.created',
          providerSubscriptionId: 'SUB_ldbeenw0zsxrmvz',
          tenantId: 'tenant-1',
          nextPaymentDate: new Date('2026-09-14T16:51:00.000Z'),
        }),
      );
    });

    it('omits nextPaymentDate when subscription.create carries no next_payment_date', () => {
      const body = JSON.stringify({
        event: 'subscription.create',
        data: {
          subscription_code: 'SUB_123',
          customer: { metadata: { tenantId: 'tenant-1' } },
        },
      });
      const event = provider.verifyAndParseWebhook(
        Buffer.from(body),
        sign(body),
      );
      expect(event.nextPaymentDate).toBeUndefined();
    });
  });

  describe('createOneOffCheckout', () => {
    it('sends the cancel link as Paystack metadata.cancel_action', async () => {
      mockFetchOnce(200, {
        status: true,
        data: { authorization_url: 'https://checkout.paystack.com/x' },
      });

      await provider.createOneOffCheckout({
        tenantId: 'tenant-1',
        providerCustomerId: 'CUS_1',
        email: 'admin@church.org',
        amountCents: 50000,
        description: 'Top-up',
        successUrl: 'https://admin/billing?checkout=success',
        cancelUrl: 'https://admin/billing?checkout=cancelled',
      });

      const body = JSON.parse(
        (global.fetch as jest.Mock).mock.calls[0][1].body,
      );
      expect(body.callback_url).toBe('https://admin/billing?checkout=success');
      expect(body.metadata).toMatchObject({
        tenantId: 'tenant-1',
        cancel_action: 'https://admin/billing?checkout=cancelled',
      });
    });
  });

  describe('refund', () => {
    it('posts to /refund with the transaction reference and amount', async () => {
      mockFetchOnce(200, { status: true, data: {} });

      await provider.refund('topup_abc', 50000);

      expect(global.fetch).toHaveBeenCalledWith(
        'https://api.paystack.co/refund',
        expect.objectContaining({
          method: 'POST',
          body: JSON.stringify({ transaction: 'topup_abc', amount: 50000 }),
        }),
      );
    });

    it('omits amount for a full refund', async () => {
      mockFetchOnce(200, { status: true, data: {} });

      await provider.refund('topup_abc');

      const [, options] = (global.fetch as jest.Mock).mock.calls[0];
      const body = JSON.parse(options.body);
      expect(body.amount).toBeUndefined();
    });
  });

  it("stops a customer's live subscriptions, keeping the plan just moved to and skipping stopped ones", async () => {
    mockFetchOnce(200, {
      status: true,
      data: {
        subscriptions: [
          { subscription_code: 'SUB_old' },
          { subscription_code: 'SUB_new' },
          { subscription_code: 'SUB_done' },
        ],
      },
    });
    mockFetchOnce(200, {
      status: true,
      data: {
        status: 'active',
        email_token: 'tok_old',
        plan: { plan_code: 'PLN_basic' },
      },
    });
    mockFetchOnce(200, { status: true, data: {} });
    mockFetchOnce(200, {
      status: true,
      data: {
        status: 'active',
        email_token: 'tok_new',
        plan: { plan_code: 'PLN_pro' },
      },
    });
    mockFetchOnce(200, {
      status: true,
      data: {
        status: 'cancelled',
        email_token: 'tok_done',
        plan: { plan_code: 'PLN_basic' },
      },
    });

    expect(
      await provider.cancelCustomerSubscriptions('CUS_123', {
        planCodes: ['PLN_pro'],
      }),
    ).toBe(1);
    const calls = (global.fetch as jest.Mock).mock.calls.map((c) => [
      c[0],
      c[1]?.method,
      c[1]?.body,
    ]);
    expect(calls.filter((c) => c[1] === 'POST')).toEqual([
      [
        expect.stringContaining('/subscription/disable'),
        'POST',
        JSON.stringify({ code: 'SUB_old', token: 'tok_old' }),
      ],
    ]);
  });

  it('reads the customer, church and plan from a recurring charge', () => {
    const body = JSON.stringify({
      event: 'charge.success',
      data: {
        reference: 'renewal_1',
        plan: { plan_code: 'PLN_pro' },
        customer: {
          customer_code: 'CUS_123',
          metadata: { tenantId: 'tenant-1' },
        },
      },
    });
    const event = provider.verifyAndParseWebhook(
      Buffer.from(body),
      createHmac('sha512', SECRET).update(body).digest('hex'),
    );
    expect(event).toEqual(
      expect.objectContaining({
        type: 'charge.succeeded',
        providerReference: 'renewal_1',
        providerPlanCode: 'PLN_pro',
        providerCustomerId: 'CUS_123',
        tenantId: 'tenant-1',
      }),
    );
  });
});
