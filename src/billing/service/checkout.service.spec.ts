import { Test, TestingModule } from '@nestjs/testing';
import { getDataSourceToken, getRepositoryToken } from '@nestjs/typeorm';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import { ForbiddenException, NotFoundException } from '@nestjs/common';
import { CheckoutService } from './checkout.service';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { Plan } from '../entity/plan.entity';
import { Subscription } from '../entity/subscription.entity';
import { SubscriptionStatus } from '../enum/subscription-status.enum';
import { BillingCheckoutSession } from '../entity/billing-checkout-session.entity';
import { CacheService } from '../../utility/service/cache.service';
import { PaymentProviderRegistryService } from './payment-provider-registry.service';
import { AccountTypeService } from '../../account-type/account-type.service';

const mockTenantRepo = {
  findOneByOrFail: jest.fn(),
  findOne: jest.fn().mockResolvedValue({ id: 'tenant-1', orgType: 'CHURCH' }),
};
const mockPlanQuery = {
  where: jest.fn().mockReturnThis(),
  orderBy: jest.fn().mockReturnThis(),
  getMany: jest.fn(),
};
const mockPlanRepo = {
  findOneBy: jest.fn(),
  findBy: jest.fn().mockResolvedValue([]),
  find: jest.fn(),
  createQueryBuilder: jest.fn(() => mockPlanQuery),
};
const mockSubscriptionRepo = {
  findOneBy: jest.fn(),
  findBy: jest.fn().mockResolvedValue([]),
  save: jest.fn(),
  update: jest.fn(),
};
const mockCheckoutRepo = {
  create: jest.fn((v) => v),
  save: jest.fn(),
  update: jest.fn(),
  findOneBy: jest.fn(),
  findOne: jest.fn().mockResolvedValue(null),
  find: jest.fn(),
};
const mockManager = {
  findOne: jest.fn(),
  findOneBy: jest.fn(),
  save: jest.fn(),
  create: jest.fn((_entity, v) => v),
};
const mockDataSource = {
  transaction: jest.fn((cb) => cb(mockManager)),
};

const mockAccountTypeService = {
  getProfile: jest.fn().mockResolvedValue({ modules: {} }),
};
const mockCls = { get: jest.fn().mockReturnValue('tenant-1') };
const mockCacheService = {
  get: jest.fn().mockResolvedValue(undefined),
  set: jest.fn().mockResolvedValue(undefined),
  del: jest.fn().mockResolvedValue(1),
  delForTenant: jest.fn().mockResolvedValue(1),
};

const mockProvider = {
  providerName: 'paystack',
  createCustomer: jest.fn().mockResolvedValue({ providerCustomerId: 'CUS_1' }),
  createSubscriptionCheckout: jest.fn(),
  createOneOffCheckout: jest.fn(),
  cancelSubscription: jest.fn().mockResolvedValue(undefined),
  refund: jest.fn().mockResolvedValue(undefined),
  verifyAndParseWebhook: jest.fn(),
  verifyCharge: jest.fn(),
};
const mockRegistry = {
  get: jest.fn().mockReturnValue(mockProvider),
  assertActive: jest.fn().mockResolvedValue(mockProvider),
};

async function buildService(
  // Defaults to real ConfigService.get(key, defaultValue) semantics —
  // returns whatever default the call site asked for — so a service field
  // computed from a defaulted config value (e.g. subscriptionPeriodDays)
  // doesn't silently end up `undefined` in every test that doesn't
  // override configGet for that specific key.
  configGet: (key: string, defaultValue?: unknown) => unknown = (
    _key,
    defaultValue,
  ) => defaultValue,
): Promise<CheckoutService> {
  const module: TestingModule = await Test.createTestingModule({
    providers: [
      CheckoutService,
      { provide: ClsService, useValue: mockCls },
      { provide: ConfigService, useValue: { get: jest.fn(configGet) } },
      { provide: CacheService, useValue: mockCacheService },
      { provide: PaymentProviderRegistryService, useValue: mockRegistry },
      { provide: AccountTypeService, useValue: mockAccountTypeService },
      { provide: getDataSourceToken(), useValue: mockDataSource },
      { provide: getRepositoryToken(Tenant), useValue: mockTenantRepo },
      { provide: getRepositoryToken(Plan), useValue: mockPlanRepo },
      {
        provide: getRepositoryToken(Subscription),
        useValue: mockSubscriptionRepo,
      },
      {
        provide: getRepositoryToken(BillingCheckoutSession),
        useValue: mockCheckoutRepo,
      },
    ],
  }).compile();
  return module.get(CheckoutService);
}

describe('CheckoutService', () => {
  let service: CheckoutService;

  beforeEach(async () => {
    jest.clearAllMocks();
    mockCls.get.mockReturnValue('tenant-1');
    mockRegistry.get.mockReturnValue(mockProvider);
    mockRegistry.assertActive.mockResolvedValue(mockProvider);
    mockManager.create.mockImplementation((_entity, v) => v);
    mockTenantRepo.findOne.mockResolvedValue({
      id: 'tenant-1',
      orgType: 'CHURCH',
    });
    service = await buildService();
  });

  describe('tenant context guard', () => {
    it('throws when called with no tenant in CLS', async () => {
      mockCls.get.mockReturnValue(undefined);
      await expect(service.getBillingSummary()).rejects.toThrow(
        ForbiddenException,
      );
    });
  });

  describe('listPlans', () => {
    it("returns the account type's plans ordered by price ascending", async () => {
      const plans = [
        { id: 'free', name: 'Free', priceCents: 0, features: [] },
        { id: 'pro', name: 'Pro', priceCents: 500000, features: [] },
      ];
      mockPlanQuery.getMany.mockResolvedValue(plans);

      const result = await service.listPlans();

      expect(mockPlanQuery.where).toHaveBeenCalledWith(
        ':type = ANY(p.organisationTypes)',
        { type: 'CHURCH' },
      );
      expect(mockPlanQuery.orderBy).toHaveBeenCalledWith('p.priceCents', 'ASC');
      expect(result.map((p) => p.id)).toEqual(['free', 'pro']);
    });

    it('names each feature, leaving out modules that are off or hidden for the account type', async () => {
      mockAccountTypeService.getProfile.mockResolvedValueOnce({
        modules: { children_church: 'hidden', sermons: 'off', prayer: 'on' },
      });
      mockPlanQuery.getMany.mockResolvedValue([
        {
          id: 'pro',
          features: [
            'prayer',
            'children_church',
            'sermons',
            'sms',
            'not_a_feature',
          ],
        },
      ]);

      const [plan] = await service.listPlans();

      expect(plan.featureList).toEqual([
        { key: 'prayer', label: 'Prayer' },
        { key: 'sms', label: 'SMS' },
      ]);
    });

    it('offers a small group only the group plans', async () => {
      mockTenantRepo.findOne.mockResolvedValue({
        id: 'tenant-1',
        orgType: 'GROUP',
      });
      mockPlanQuery.getMany.mockResolvedValue([]);

      await service.listPlans();

      expect(mockPlanQuery.where).toHaveBeenCalledWith(
        ':type = ANY(p.organisationTypes)',
        { type: 'GROUP' },
      );
    });
  });

  describe('listPublicPlans', () => {
    it('groups currency variants by tierKey and sorts variants and tiers by price ascending', async () => {
      // Mocked in the same order the real query (priceCents ASC) would
      // return them — listPublicPlans relies on that ordering rather than
      // re-sorting variants itself.
      mockPlanQuery.getMany.mockResolvedValue([
        {
          id: 'free',
          name: 'Free',
          tierKey: 'free',
          priceCents: 0,
          currency: 'NGN',
          billingInterval: 'monthly',
          features: [],
          featureLimits: {},
        },
        {
          id: 'pro-usd',
          name: 'Pro',
          tierKey: 'pro',
          priceCents: 2900,
          currency: 'USD',
          billingInterval: 'monthly',
          features: ['sms'],
          featureLimits: {},
        },
        {
          id: 'pro',
          name: 'Pro',
          tierKey: 'pro',
          priceCents: 5000000,
          currency: 'NGN',
          billingInterval: 'monthly',
          features: ['sms'],
          featureLimits: {},
        },
      ]);

      const result = await service.listPublicPlans();
      expect(mockPlanQuery.where).toHaveBeenCalledWith(
        ':type = ANY(p.organisationTypes)',
        { type: 'CHURCH' },
      );

      expect(result).toEqual([
        {
          tierKey: 'free',
          name: 'Free',
          features: [],
          featureLimits: {},
          variants: [
            {
              planId: 'free',
              currency: 'NGN',
              priceCents: 0,
              billingInterval: 'monthly',
            },
          ],
        },
        {
          tierKey: 'pro',
          name: 'Pro',
          features: ['sms'],
          featureLimits: {},
          variants: [
            {
              planId: 'pro-usd',
              currency: 'USD',
              priceCents: 2900,
              billingInterval: 'monthly',
            },
            {
              planId: 'pro',
              currency: 'NGN',
              priceCents: 5000000,
              billingInterval: 'monthly',
            },
          ],
        },
      ]);
    });
  });

  describe('getBillingSummary', () => {
    it('defaults to the free plan when nothing is configured', async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue(null);
      mockPlanRepo.findOneBy.mockResolvedValue({ id: 'free', name: 'Free' });

      const result = await service.getBillingSummary();
      expect(result).toEqual(
        expect.objectContaining({
          planId: 'free',
          planName: 'Free',
          isFree: true,
        }),
      );
    });

    it('reflects an active paid subscription', async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        planId: 'pro',
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: new Date('2026-09-01'),
      });
      mockPlanRepo.findOneBy.mockResolvedValue({ id: 'pro', name: 'Pro' });

      const result = await service.getBillingSummary();
      expect(result.planId).toBe('pro');
      expect(result.isFree).toBe(false);
    });
  });

  describe('initiateSubscriptionCheckout', () => {
    it("refuses a plan that isn't offered to the account's type", async () => {
      mockPlanRepo.findOneBy.mockResolvedValue({
        id: 'pro',
        organisationTypes: ['CHURCH', 'MINISTRY'],
      });
      mockTenantRepo.findOneByOrFail.mockResolvedValue({
        id: 'tenant-1',
        orgType: 'GROUP',
      });
      await expect(
        service.initiateSubscriptionCheckout(
          'pro',
          'admin@example.com',
          undefined,
          'https://a',
          'https://b',
        ),
      ).rejects.toThrow(NotFoundException);
      expect(mockProvider.createCustomer).not.toHaveBeenCalled();
    });

    it('throws NotFoundException for an unknown plan', async () => {
      mockPlanRepo.findOneBy.mockResolvedValue(null);
      await expect(
        service.initiateSubscriptionCheckout(
          'nonexistent',
          'admin@example.com',
          undefined,
          'https://a',
          'https://b',
        ),
      ).rejects.toThrow(NotFoundException);
    });

    it('creates a customer, initiates checkout, and records a pending session', async () => {
      mockPlanRepo.findOneBy.mockResolvedValue({
        id: 'pro',
        priceCents: 500000,
        currency: 'NGN',
        organisationTypes: ['CHURCH', 'MINISTRY'],
      });
      mockTenantRepo.findOneByOrFail.mockResolvedValue({
        id: 'tenant-1',
        name: 'Test Church',
        orgType: 'CHURCH',
      });
      mockProvider.createSubscriptionCheckout.mockResolvedValue({
        checkoutUrl: 'https://pay',
        providerSessionId: 'sub_abc',
      });

      const result = await service.initiateSubscriptionCheckout(
        'pro',
        'admin@example.com',
        'paystack',
        'https://a',
        'https://b',
      );

      expect(mockRegistry.assertActive).toHaveBeenCalledWith('paystack');
      expect(mockCheckoutRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          id: 'sub_abc',
          tenantId: 'tenant-1',
          planId: 'pro',
          status: 'pending',
        }),
      );
      expect(result.checkoutUrl).toBe('https://pay');
    });

    it('propagates a deactivated-provider rejection from assertActive without creating a checkout session', async () => {
      mockPlanRepo.findOneBy.mockResolvedValue({
        id: 'pro',
        priceCents: 500000,
        currency: 'NGN',
        organisationTypes: ['CHURCH', 'MINISTRY'],
      });
      mockTenantRepo.findOneByOrFail.mockResolvedValue({
        id: 'tenant-1',
        name: 'Test Church',
        orgType: 'CHURCH',
      });
      mockRegistry.assertActive.mockRejectedValue(
        new Error('Payment provider "paystack" is temporarily unavailable.'),
      );

      await expect(
        service.initiateSubscriptionCheckout(
          'pro',
          'admin@example.com',
          'paystack',
          'https://a',
          'https://b',
        ),
      ).rejects.toThrow('temporarily unavailable');
      expect(mockCheckoutRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('handleWebhookEvent', () => {
    const pack = {
      id: 'topup_1',
      tenantId: 'tenant-1',
      type: 'credit_pack',
      credits: 150,
      amountCents: 1500000,
      currency: 'NGN',
      provider: 'paystack',
      status: 'pending',
    };

    it('adds bought credits only after the provider itself confirms the payment', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'topup_1',
        raw: {},
      });
      mockCheckoutRepo.findOne.mockResolvedValueOnce(pack);
      mockProvider.verifyCharge.mockResolvedValueOnce({
        paid: true,
        amountCents: 1500000,
        currency: 'NGN',
      });
      mockManager.findOne.mockResolvedValueOnce({ ...pack });
      (mockManager as any).query = jest.fn();

      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');

      expect(mockProvider.verifyCharge).toHaveBeenCalledWith('topup_1');
      expect((mockManager as any).query).toHaveBeenCalledWith(
        expect.stringContaining(
          'ON CONFLICT ON CONSTRAINT uq_credit_ledger_source DO NOTHING',
        ),
        ['tenant-1', 150, 'topup_1'],
      );
    });

    it('holds the credits when the provider reports a different amount', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'topup_1',
        raw: {},
      });
      mockCheckoutRepo.findOne.mockResolvedValueOnce(pack);
      mockProvider.verifyCharge.mockResolvedValueOnce({
        paid: true,
        amountCents: 100,
        currency: 'NGN',
      });
      mockManager.findOne.mockClear();

      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');

      expect(mockManager.findOne).not.toHaveBeenCalled();
    });

    it('fails the webhook when the provider cannot be reached, so it is sent again', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'topup_1',
        raw: {},
      });
      mockCheckoutRepo.findOne.mockResolvedValueOnce(pack);
      mockProvider.verifyCharge.mockRejectedValueOnce(new Error('timeout'));
      mockManager.findOne.mockClear();

      await expect(
        service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig'),
      ).rejects.toThrow('retry later');
      expect(mockManager.findOne).not.toHaveBeenCalled();
    });

    it('is a safe no-op when the session reference is unknown (already processed or forged)', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'unknown-ref',
        raw: {},
      });
      mockManager.findOne.mockResolvedValue(null);

      await expect(
        service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig'),
      ).resolves.toBeUndefined();
      expect(mockManager.save).not.toHaveBeenCalled();
    });

    it('activates a subscription on charge.succeeded for a pending subscription session', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'sub_abc',
        raw: {},
      });
      mockManager.findOne
        .mockResolvedValueOnce({
          id: 'sub_abc',
          tenantId: 'tenant-1',
          type: 'subscription',
          planId: 'pro',
          provider: 'paystack',
          status: 'pending',
        }) // BillingCheckoutSession lookup
        .mockResolvedValueOnce(null); // no existing Subscription row yet

      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');

      expect(mockManager.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: 'completed' }),
      );
      expect(mockManager.save).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: 'tenant-1',
          planId: 'pro',
          status: SubscriptionStatus.ACTIVE,
          currentPeriodEnd: expect.any(Date),
        }),
      );
      const savedSub = mockManager.save.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as { status?: string })?.status ===
          SubscriptionStatus.ACTIVE,
      )[0];
      expect(Number.isNaN(savedSub.currentPeriodEnd.getTime())).toBe(false);
      const expectedDays = Math.round(
        (savedSub.currentPeriodEnd.getTime() - Date.now()) /
          (24 * 60 * 60 * 1000),
      );
      expect(expectedDays).toBe(30); // default SUBSCRIPTION_PERIOD_DAYS
      expect(mockCacheService.delForTenant).toHaveBeenCalledWith(
        'tenant-1',
        'plan-features:tenant-1',
      );
    });

    it('honors a configured SUBSCRIPTION_PERIOD_DAYS override instead of the hardcoded default', async () => {
      const overriddenService = await buildService((key, defaultValue) =>
        key === 'SUBSCRIPTION_PERIOD_DAYS' ? 14 : defaultValue,
      );
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'sub_abc',
        raw: {},
      });
      mockManager.findOne
        .mockResolvedValueOnce({
          id: 'sub_abc',
          tenantId: 'tenant-1',
          type: 'subscription',
          planId: 'pro',
          provider: 'paystack',
          status: 'pending',
        })
        .mockResolvedValueOnce(null);

      await overriddenService.handleWebhookEvent(
        'paystack',
        Buffer.from('{}'),
        'sig',
      );

      const savedSub = mockManager.save.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as { status?: string })?.status ===
          SubscriptionStatus.ACTIVE,
      )[0];
      const days = Math.round(
        (savedSub.currentPeriodEnd.getTime() - Date.now()) /
          (24 * 60 * 60 * 1000),
      );
      expect(days).toBe(14);
    });

    it('extends by ANNUAL_SUBSCRIPTION_PERIOD_DAYS, not the monthly default, when the charged plan is annual', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'sub_abc',
        raw: {},
      });
      mockManager.findOne
        .mockResolvedValueOnce({
          id: 'sub_abc',
          tenantId: 'tenant-1',
          type: 'subscription',
          planId: 'pro-annual',
          provider: 'paystack',
          status: 'pending',
        })
        .mockResolvedValueOnce(null);
      mockManager.findOneBy.mockResolvedValue({
        id: 'pro-annual',
        billingInterval: 'annual',
      });

      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');

      const savedSub = mockManager.save.mock.calls.find(
        (call: unknown[]) =>
          (call[0] as { status?: string })?.status ===
          SubscriptionStatus.ACTIVE,
      )[0];
      const days = Math.round(
        (savedSub.currentPeriodEnd.getTime() - Date.now()) /
          (24 * 60 * 60 * 1000),
      );
      expect(days).toBe(365);
    });

    it('marks the session failed on charge.failed', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.failed',
        providerReference: 'sub_abc',
        raw: {},
      });

      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');

      expect(mockCheckoutRepo.update).toHaveBeenCalledWith(
        { id: 'sub_abc', status: 'pending' },
        { status: 'failed' },
      );
    });

    it('downgrades to free on subscription.canceled for a known subscription', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'subscription.canceled',
        providerSubscriptionId: 'SUB_123',
        raw: {},
      });
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        status: SubscriptionStatus.ACTIVE,
      });
      mockSubscriptionRepo.save.mockResolvedValue({});

      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');

      expect(mockSubscriptionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          planId: 'free',
          status: SubscriptionStatus.CANCELED,
          canceledAt: expect.any(Date),
        }),
      );
    });

    it('is a safe no-op on subscription.canceled with no matching subscription', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'subscription.canceled',
        providerSubscriptionId: 'SUB_unknown',
        raw: {},
      });
      mockSubscriptionRepo.findOneBy.mockResolvedValue(null);

      await expect(
        service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig'),
      ).resolves.toBeUndefined();
      expect(mockSubscriptionRepo.save).not.toHaveBeenCalled();
    });

    it("captures billingProviderSubscriptionId and trusts the provider's own next payment date on subscription.created", async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'subscription.created',
        providerSubscriptionId: 'SUB_ldbeenw0zsxrmvz',
        tenantId: 'tenant-1',
        nextPaymentDate: new Date('2026-09-14T16:51:00.000Z'),
        raw: {},
      });
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: new Date('2026-08-20T00:00:00.000Z'),
      });
      mockSubscriptionRepo.save.mockResolvedValue({});

      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');

      expect(mockSubscriptionRepo.update).toHaveBeenCalledWith(
        { tenantId: 'tenant-1' },
        {
          billingProviderSubscriptionId: 'SUB_ldbeenw0zsxrmvz',
          currentPeriodEnd: new Date('2026-09-14T16:51:00.000Z'),
        },
      );
    });

    it('still captures billingProviderSubscriptionId when no nextPaymentDate is given, without touching currentPeriodEnd', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'subscription.created',
        providerSubscriptionId: 'SUB_123',
        tenantId: 'tenant-1',
        raw: {},
      });
      const existingPeriodEnd = new Date('2026-08-20T00:00:00.000Z');
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: existingPeriodEnd,
      });
      mockSubscriptionRepo.save.mockResolvedValue({});

      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');

      expect(mockSubscriptionRepo.update).toHaveBeenCalledWith(
        { tenantId: 'tenant-1' },
        { billingProviderSubscriptionId: 'SUB_123' },
      );
    });

    it('is a safe no-op on subscription.created with no matching subscription for that tenant', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'subscription.created',
        providerSubscriptionId: 'SUB_123',
        tenantId: 'tenant-unknown',
        raw: {},
      });
      mockSubscriptionRepo.findOneBy.mockResolvedValue(null);

      await expect(
        service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig'),
      ).resolves.toBeUndefined();
      expect(mockSubscriptionRepo.save).not.toHaveBeenCalled();
    });

    it('is a safe no-op on subscription.created with no tenantId at all', async () => {
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'subscription.created',
        providerSubscriptionId: 'SUB_123',
        raw: {},
      });

      await expect(
        service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig'),
      ).resolves.toBeUndefined();
      expect(mockSubscriptionRepo.findOneBy).not.toHaveBeenCalled();
      expect(mockSubscriptionRepo.save).not.toHaveBeenCalled();
    });
  });

  describe('cancelSubscription', () => {
    it('throws when the tenant has no paid subscription to cancel', async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'free',
      });
      await expect(service.cancelSubscription()).rejects.toThrow(
        'No active paid subscription to cancel.',
      );
    });

    it('throws when the plan is sponsored by a parent tenant', async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        sponsoredByTenantId: 'parent-1',
      });
      await expect(service.cancelSubscription()).rejects.toThrow(
        'managed by your parent church',
      );
    });

    it('marks cancelAtPeriodEnd when still within a paid period, keeping access', async () => {
      const future = new Date();
      future.setDate(future.getDate() + 10);
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: future,
        paymentProvider: 'paystack',
        billingProviderSubscriptionId: 'SUB_123',
      });
      mockSubscriptionRepo.save.mockResolvedValue({});
      mockPlanRepo.findOneBy.mockResolvedValue({ id: 'pro', name: 'Pro' });

      await service.cancelSubscription();

      expect(mockProvider.cancelSubscription).toHaveBeenCalledWith('SUB_123');
      expect(mockSubscriptionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          cancelAtPeriodEnd: true,
          planId: 'pro',
          canceledAt: expect.any(Date),
        }),
      );
    });

    it('downgrades immediately when there is no active paid period left', async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: null,
        paymentProvider: null,
        billingProviderSubscriptionId: null,
      });
      mockSubscriptionRepo.save.mockResolvedValue({});
      mockPlanRepo.findOneBy.mockResolvedValue({ id: 'free', name: 'Free' });

      await service.cancelSubscription();

      expect(mockProvider.cancelSubscription).not.toHaveBeenCalled();
      expect(mockSubscriptionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          planId: 'free',
          status: SubscriptionStatus.CANCELED,
          canceledAt: expect.any(Date),
          cancelAtPeriodEnd: false,
        }),
      );
    });

    it("drops a small group to the group's own free plan", async () => {
      mockTenantRepo.findOne.mockResolvedValue({
        id: 'tenant-1',
        orgType: 'GROUP',
      });
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'group-pro',
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: null,
        paymentProvider: null,
        billingProviderSubscriptionId: null,
      });
      mockPlanRepo.findOneBy.mockResolvedValue({ id: 'group-free' });

      await service.cancelSubscription();

      expect(mockSubscriptionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ planId: 'group-free' }),
      );
    });

    it("won't cancel a group that's already on its free plan", async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'group-free',
      });
      await expect(service.cancelSubscription()).rejects.toThrow(
        'No active paid subscription to cancel.',
      );
    });

    it('downgrades locally even when the provider cancel call fails', async () => {
      mockProvider.cancelSubscription.mockRejectedValueOnce(
        new Error('provider down'),
      );
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        status: SubscriptionStatus.ACTIVE,
        currentPeriodEnd: null,
        paymentProvider: 'paystack',
        billingProviderSubscriptionId: 'SUB_123',
      });
      mockSubscriptionRepo.save.mockResolvedValue({});
      mockPlanRepo.findOneBy.mockResolvedValue({ id: 'free', name: 'Free' });

      await expect(service.cancelSubscription()).resolves.toBeDefined();
      expect(mockSubscriptionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ status: SubscriptionStatus.CANCELED }),
      );
    });
  });

  describe('refundCheckoutSession', () => {
    // Credits left of the paid kind, as the take-back query sees them.
    const ledger = (left: number, inserted = true) => {
      (mockManager as any).query = jest.fn(async (sql: string) => {
        if (sql.includes('AS left')) return [{ left }];
        if (sql.includes('INSERT INTO credit_ledger'))
          return inserted ? [{ id: 'l1' }] : [];
        return [];
      });
    };
    const ledgerInsert = () =>
      (mockManager as any).query.mock.calls.find(([sql]: [string]) =>
        sql.includes('INSERT INTO credit_ledger'),
      );

    beforeEach(() => {
      ledger(0);
      mockManager.save.mockImplementation(async (v) => v);
      mockProvider.refund.mockResolvedValue(undefined);
    });

    it('throws NotFoundException for an unknown session', async () => {
      mockManager.findOne.mockResolvedValue(null);
      await expect(
        service.refundCheckoutSession('unknown-session'),
      ).rejects.toThrow(NotFoundException);
    });

    it('throws BadRequestException for a session that is not completed', async () => {
      mockManager.findOne.mockResolvedValue({
        id: 'sess-1',
        status: 'pending',
      });
      await expect(service.refundCheckoutSession('sess-1')).rejects.toThrow(
        'Only a completed checkout session can be refunded.',
      );
    });

    it('locks the session so two refunds of one payment cannot both run', async () => {
      mockManager.findOne.mockResolvedValue({
        id: 'sess-1',
        status: 'completed',
        provider: 'paystack',
        type: 'subscription',
      });
      await service.refundCheckoutSession('sess-1');
      expect(mockManager.findOne).toHaveBeenCalledWith(
        expect.anything(),
        expect.objectContaining({ lock: { mode: 'pessimistic_write' } }),
      );
    });

    it('calls the provider refund and marks the session refunded', async () => {
      mockManager.findOne.mockResolvedValue({
        id: 'sess-1',
        status: 'completed',
        provider: 'paystack',
        type: 'subscription',
        amountCents: 200000,
      });

      const result = await service.refundCheckoutSession('sess-1', 50000);
      expect(result.refundedAmountCents).toBe(50000);

      expect(mockProvider.refund).toHaveBeenCalledWith('sess-1', 50000);
      expect(result.status).toBe('refunded');
      expect(result.creditsDue).toBe(0);
      expect(ledgerInsert()).toBeUndefined();
    });

    describe('a credit pack payment', () => {
      const pack = () => ({
        id: 'topup_1',
        tenantId: 'tenant-1',
        status: 'completed',
        provider: 'paystack',
        type: 'credit_pack',
        credits: 500,
        amountCents: 1000000,
      });

      it('takes all the credits back on a full refund', async () => {
        mockManager.findOne.mockResolvedValue(pack());
        ledger(800);
        const result = await service.refundCheckoutSession('topup_1');
        expect(result).toEqual(
          expect.objectContaining({
            creditsDue: 500,
            creditsTakenBack: 500,
            refundedAmountCents: 1000000,
          }),
        );
        const [, params] = ledgerInsert();
        expect(params.slice(0, 6)).toEqual([
          'tenant-1',
          'paid',
          -500,
          'pack_refunded',
          'billing_session',
          'topup_1',
        ]);
      });

      it('takes back a share of the credits on a part refund', async () => {
        mockManager.findOne.mockResolvedValue(pack());
        ledger(800);
        const result = await service.refundCheckoutSession('topup_1', 250000);
        expect(result.creditsDue).toBe(125);
        expect(result.creditsTakenBack).toBe(125);
      });

      it('takes only what is left when some were already spent, and says so', async () => {
        mockManager.findOne.mockResolvedValue(pack());
        ledger(200);
        const result = await service.refundCheckoutSession('topup_1');
        expect(result.creditsDue).toBe(500);
        expect(result.creditsTakenBack).toBe(200);
        expect(ledgerInsert()[1][2]).toBe(-200);
      });

      it('still refunds the money when every credit was already spent', async () => {
        mockManager.findOne.mockResolvedValue(pack());
        ledger(0);
        const result = await service.refundCheckoutSession('topup_1');
        expect(result.creditsTakenBack).toBe(0);
        expect(mockProvider.refund).toHaveBeenCalledWith('topup_1', undefined);
        expect(result.status).toBe('refunded');
      });

      it('takes nothing when the provider refuses the refund', async () => {
        mockManager.findOne.mockResolvedValue(pack());
        ledger(800);
        mockProvider.refund.mockRejectedValueOnce(new Error('refused'));
        mockDataSource.transaction.mockImplementationOnce(async (cb) => {
          // A thrown error rolls the transaction back; the ledger row never commits.
          await expect(cb(mockManager)).rejects.toThrow('refused');
          throw new Error('refused');
        });
        await expect(service.refundCheckoutSession('topup_1')).rejects.toThrow(
          'refused',
        );
        expect(mockManager.save).not.toHaveBeenCalledWith(
          expect.objectContaining({ status: 'refunded' }),
        );
      });

      it('runs the take-back under the church credits lock', async () => {
        mockManager.findOne.mockResolvedValue(pack());
        ledger(800);
        await service.refundCheckoutSession('topup_1');
        expect((mockManager as any).query).toHaveBeenCalledWith(
          expect.stringContaining('pg_advisory_xact_lock'),
          ['tenant-1'],
        );
      });
    });
  });

  describe('listCheckoutSessions', () => {
    it('lists sessions for the given tenant, newest first', async () => {
      mockCheckoutRepo.find.mockResolvedValue([{ id: 'sess-1' }]);
      const result = await service.listCheckoutSessions('tenant-1');
      expect(mockCheckoutRepo.find).toHaveBeenCalledWith({
        where: { tenantId: 'tenant-1' },
        order: { createdAt: 'DESC' },
      });
      expect(result).toEqual([{ id: 'sess-1' }]);
    });
  });

  describe("the provider's own recurring billing", () => {
    const future = () => new Date(Date.now() + 10 * 86_400_000);
    const qb = (raw: unknown[]) => ({
      insert: jest.fn().mockReturnThis(),
      into: jest.fn().mockReturnThis(),
      values: jest.fn().mockReturnThis(),
      orIgnore: jest.fn().mockReturnThis(),
      execute: jest.fn().mockResolvedValue({ raw }),
    });
    let errorLog: jest.SpyInstance;

    beforeEach(() => {
      errorLog = jest
        .spyOn((service as any).logger, 'error')
        .mockImplementation(() => undefined);
      (mockProvider as any).cancelCustomerSubscriptions = jest
        .fn()
        .mockResolvedValue(1);
      (mockCheckoutRepo as any).exists = jest.fn().mockResolvedValue(false);
      mockPlanRepo.findOneBy.mockResolvedValue({
        id: 'pro',
        priceCents: 5000000,
        currency: 'NGN',
        billingInterval: 'monthly',
        billingProviderPriceId: 'PLN_pro',
      });
      mockProvider.verifyCharge.mockResolvedValue({
        paid: true,
        amountCents: 5000000,
        currency: 'NGN',
      });
    });

    const renewal = (o: object = {}) => ({
      type: 'charge.succeeded',
      providerReference: 'paystack_renewal_1',
      providerPlanCode: 'PLN_pro',
      tenantId: 'tenant-1',
      providerCustomerId: 'CUS_1',
      raw: {},
      ...o,
    });

    it('stops the subscription by customer when its code was never recorded', async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        paymentProvider: 'paystack',
        billingProviderSubscriptionId: null,
        billingProviderCustomerId: 'CUS_1',
        currentPeriodEnd: future(),
      });
      jest.spyOn(service, 'getBillingSummary').mockResolvedValue({} as never);
      await service.cancelSubscription();
      expect(mockProvider.cancelSubscription).not.toHaveBeenCalled();
      expect(
        (mockProvider as any).cancelCustomerSubscriptions,
      ).toHaveBeenCalledWith('CUS_1', expect.objectContaining({ codes: [] }));
      expect(mockSubscriptionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ billingProviderSubscriptionId: null }),
      );
    });

    it('says loudly when there is no way to stop it, and still downgrades', async () => {
      const sub = {
        tenantId: 'tenant-1',
        planId: 'pro',
        paymentProvider: 'paystack',
        billingProviderSubscriptionId: null,
        billingProviderCustomerId: null,
        currentPeriodEnd: future(),
      };
      mockSubscriptionRepo.findOneBy.mockResolvedValue(sub);
      jest.spyOn(service, 'getBillingSummary').mockResolvedValue({} as never);
      await service.cancelSubscription();
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining("Cancel it in the provider's dashboard"),
      );
      expect(mockSubscriptionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ cancelAtPeriodEnd: true }),
      );
    });

    it('extends the paid period once for a verified renewal the provider made itself', async () => {
      const end = future();
      const sub = {
        tenantId: 'tenant-1',
        planId: 'pro',
        status: 'active',
        paymentProvider: 'paystack',
        cancelAtPeriodEnd: false,
        currentPeriodEnd: end,
        billingProviderCustomerId: 'CUS_1',
      };
      mockSubscriptionRepo.findOneBy.mockResolvedValue(sub);
      (mockCheckoutRepo as any).createQueryBuilder = jest.fn(() =>
        qb([{ id: 'paystack_renewal_1' }]),
      );
      mockProvider.verifyAndParseWebhook.mockReturnValue(renewal());
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(mockProvider.verifyCharge).toHaveBeenCalledWith(
        'paystack_renewal_1',
      );
      const saved = mockSubscriptionRepo.save.mock.calls.at(-1)[0];
      expect(saved.status).toBe('active');
      expect(saved.currentPeriodEnd.getTime()).toBeGreaterThan(
        end.getTime() + 25 * 86_400_000,
      );

      mockSubscriptionRepo.save.mockClear();
      (mockCheckoutRepo as any).createQueryBuilder = jest.fn(() => qb([]));
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(mockSubscriptionRepo.save).not.toHaveBeenCalled();
    });

    it('never extends for a renewal that does not check out with the provider', async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        status: 'active',
        paymentProvider: 'paystack',
      });
      mockProvider.verifyCharge.mockResolvedValue({
        paid: true,
        amountCents: 100,
        currency: 'NGN',
      });
      (mockCheckoutRepo as any).createQueryBuilder = jest.fn(() => qb([{}]));
      mockProvider.verifyAndParseWebhook.mockReturnValue(renewal());
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(
        (mockCheckoutRepo as any).createQueryBuilder,
      ).not.toHaveBeenCalled();
      expect(mockSubscriptionRepo.save).not.toHaveBeenCalled();
    });

    it('stops billing again and flags a refund when charged after asking to stop', async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        status: 'active',
        paymentProvider: 'paystack',
        cancelAtPeriodEnd: true,
        currentPeriodEnd: future(),
        billingProviderCustomerId: 'CUS_1',
      });
      (mockCheckoutRepo as any).createQueryBuilder = jest.fn(() => qb([{}]));
      mockProvider.verifyAndParseWebhook.mockReturnValue(renewal());
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('refund it'),
      );
      expect(
        (mockProvider as any).cancelCustomerSubscriptions,
      ).toHaveBeenCalledWith('CUS_1', expect.objectContaining({ codes: [] }));
      expect(mockSubscriptionRepo.save).not.toHaveBeenCalled();
    });

    it("moving to another plan stops the old plan's billing but keeps the new one", async () => {
      mockCheckoutRepo.findOne.mockResolvedValue(null);
      mockManager.findOne.mockImplementation(
        async (entity: { name?: string }) =>
          entity?.name === 'Subscription'
            ? {
                tenantId: 'tenant-1',
                planId: 'basic',
                status: 'active',
                paymentProvider: 'paystack',
                billingProviderSubscriptionId: 'SUB_old',
                billingProviderCustomerId: 'CUS_1',
              }
            : {
                id: 'sub_checkout_1',
                tenantId: 'tenant-1',
                type: 'subscription',
                planId: 'pro',
                provider: 'paystack',
                status: 'pending',
                providerCustomerId: 'CUS_1',
              },
      );
      mockManager.findOneBy.mockResolvedValue({
        id: 'pro',
        billingInterval: 'monthly',
        billingProviderPriceId: 'PLN_pro',
      });
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'sub_checkout_1',
        raw: {},
      });
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(mockProvider.cancelSubscription).toHaveBeenCalledWith('SUB_old');
      const saved = mockManager.save.mock.calls
        .map(
          (c: unknown[]) =>
            c[c.length - 1] as {
              planId?: string;
              billingProviderSubscriptionId?: unknown;
            },
        )
        .find((v) => v?.planId === 'pro' && 'billingProviderCustomerId' in v);
      expect(saved?.billingProviderSubscriptionId).toBeNull();
    });

    const planSwitch = (status: string, sessionExtra: object = {}) => {
      mockCheckoutRepo.findOne.mockResolvedValue(null);
      mockManager.findOne.mockImplementation(
        async (entity: { name?: string }) =>
          entity?.name === 'Subscription'
            ? {
                tenantId: 'tenant-1',
                planId: 'basic',
                status,
                paymentProvider: 'paystack',
                billingProviderSubscriptionId: 'SUB_old',
                billingProviderCustomerId: 'CUS_1',
              }
            : {
                id: 'sub_checkout_1',
                tenantId: 'tenant-1',
                type: 'subscription',
                planId: 'pro',
                provider: 'paystack',
                status: 'pending',
                providerCustomerId: 'CUS_1',
                ...sessionExtra,
              },
      );
      mockManager.findOneBy.mockResolvedValue({
        id: 'pro',
        billingInterval: 'monthly',
        billingProviderPriceId: 'PLN_pro',
      });
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'charge.succeeded',
        providerReference: 'sub_checkout_1',
        raw: {},
      });
    };
    const savedSub = () =>
      mockManager.save.mock.calls
        .map((c: unknown[]) => c[c.length - 1] as Record<string, unknown>)
        .find((v) => v?.planId === 'pro' && 'billingProviderCustomerId' in v);

    it('stops the old plan even while its renewal is overdue', async () => {
      planSwitch('past_due');
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(mockProvider.cancelSubscription).toHaveBeenCalledWith('SUB_old');
    });

    it("a new plan's subscription announced before its payment waits on the checkout, never cancelled", async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'basic',
        billingProviderSubscriptionId: 'SUB_old',
      });
      mockPlanRepo.findOneBy.mockResolvedValue({
        id: 'pro',
        billingProviderPriceId: 'PLN_pro',
      });
      mockCheckoutRepo.findOne.mockResolvedValue({ id: 'sub_checkout_1' });
      mockCheckoutRepo.update.mockResolvedValueOnce({ affected: 1 });
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'subscription.created',
        providerSubscriptionId: 'SUB_new',
        tenantId: 'tenant-1',
        providerPlanCode: 'PLN_pro',
        raw: {},
      });
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(mockCheckoutRepo.update).toHaveBeenCalledWith(
        { id: 'sub_checkout_1', status: 'pending' },
        { providerSubscriptionId: 'SUB_new' },
      );
      expect(mockSubscriptionRepo.update).not.toHaveBeenCalled();

      planSwitch('active', { providerSubscriptionId: 'SUB_new' });
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(mockProvider.cancelSubscription).toHaveBeenCalledWith('SUB_old');
      expect(mockProvider.cancelSubscription).not.toHaveBeenCalledWith(
        'SUB_new',
      );
      expect(savedSub()?.billingProviderSubscriptionId).toBe('SUB_new');
    });

    it("never stops another church's subscription on a shared customer", async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'pro',
        paymentProvider: 'paystack',
        billingProviderSubscriptionId: null,
        billingProviderCustomerId: 'CUS_1',
        currentPeriodEnd: future(),
      });
      mockSubscriptionRepo.findBy.mockResolvedValue([
        {
          tenantId: 'tenant-2',
          planId: 'pro',
          status: 'active',
          paymentProvider: 'paystack',
          billingProviderSubscriptionId: 'SUB_branch',
        },
        {
          tenantId: 'tenant-3',
          planId: 'basic',
          status: 'active',
          paymentProvider: 'paystack',
          billingProviderSubscriptionId: null,
        },
      ]);
      mockPlanRepo.findBy.mockResolvedValue([
        { id: 'basic', billingProviderPriceId: 'PLN_basic' },
      ]);
      jest.spyOn(service, 'getBillingSummary').mockResolvedValue({} as never);
      await service.cancelSubscription();
      expect(
        (mockProvider as any).cancelCustomerSubscriptions,
      ).toHaveBeenCalledWith(
        'CUS_1',
        expect.objectContaining({
          codes: ['SUB_branch'],
          planCodes: ['PLN_basic'],
        }),
      );
      mockSubscriptionRepo.findBy.mockResolvedValue([]);
      mockPlanRepo.findBy.mockResolvedValue([]);
    });

    it('credits a renewal on a shared customer to the church on that plan, not the metadata church', async () => {
      const onPlan = {
        tenantId: 'tenant-2',
        planId: 'pro',
        status: 'active',
        paymentProvider: 'paystack',
        cancelAtPeriodEnd: false,
        currentPeriodEnd: new Date(Date.now() + 3_600_000),
        billingProviderCustomerId: 'CUS_1',
      };
      mockSubscriptionRepo.findBy.mockResolvedValue([
        {
          tenantId: 'tenant-1',
          planId: 'free',
          status: 'canceled',
          billingProviderCustomerId: 'CUS_1',
        },
        onPlan,
      ]);
      (mockCheckoutRepo as any).createQueryBuilder = jest.fn(() => qb([{}]));
      mockProvider.verifyAndParseWebhook.mockReturnValue(renewal());
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(mockSubscriptionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: 'tenant-2' }),
      );
      mockSubscriptionRepo.findBy.mockResolvedValue([]);
    });

    it('a new code whose checkout completed meanwhile goes on the subscription instead', async () => {
      mockSubscriptionRepo.findOneBy.mockResolvedValue({
        tenantId: 'tenant-1',
        planId: 'basic',
      });
      mockPlanRepo.findOneBy.mockResolvedValue({
        id: 'pro',
        billingProviderPriceId: 'PLN_pro',
      });
      mockCheckoutRepo.findOne.mockResolvedValue({ id: 'sub_checkout_1' });
      mockCheckoutRepo.update.mockResolvedValueOnce({ affected: 0 });
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'subscription.created',
        providerSubscriptionId: 'SUB_new',
        tenantId: 'tenant-1',
        providerPlanCode: 'PLN_pro',
        raw: {},
      });
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(mockSubscriptionRepo.update).toHaveBeenCalledWith(
        { tenantId: 'tenant-1' },
        { billingProviderSubscriptionId: 'SUB_new' },
      );
    });

    it('a church whose period is not ending never takes a shared renewal; the charge is flagged instead', async () => {
      mockSubscriptionRepo.findBy.mockResolvedValue([
        {
          tenantId: 'tenant-1',
          planId: 'pro',
          status: 'active',
          cancelAtPeriodEnd: true,
          currentPeriodEnd: new Date(Date.now() + 3_600_000),
          billingProviderCustomerId: 'CUS_1',
        },
        {
          tenantId: 'tenant-2',
          planId: 'pro',
          status: 'active',
          cancelAtPeriodEnd: false,
          currentPeriodEnd: new Date(Date.now() + 20 * 86_400_000),
          billingProviderCustomerId: 'CUS_1',
        },
      ]);
      (mockCheckoutRepo as any).createQueryBuilder = jest.fn(() => qb([{}]));
      mockProvider.verifyAndParseWebhook.mockReturnValue(renewal());
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(errorLog).toHaveBeenCalledWith(
        expect.stringContaining('tenant-1 was charged'),
      );
      expect(mockSubscriptionRepo.save).not.toHaveBeenCalled();
      mockSubscriptionRepo.findBy.mockResolvedValue([]);
    });

    it('a cancellation notice mid-period keeps the plan until the period ends', async () => {
      const sub = {
        tenantId: 'tenant-1',
        planId: 'pro',
        status: 'active',
        billingProviderSubscriptionId: 'SUB_1',
        currentPeriodEnd: future(),
      };
      mockSubscriptionRepo.findOneBy.mockResolvedValue(sub);
      mockProvider.verifyAndParseWebhook.mockReturnValue({
        type: 'subscription.canceled',
        providerSubscriptionId: 'SUB_1',
        raw: {},
      });
      await service.handleWebhookEvent('paystack', Buffer.from('{}'), 'sig');
      expect(mockSubscriptionRepo.save).toHaveBeenCalledWith(
        expect.objectContaining({
          planId: 'pro',
          cancelAtPeriodEnd: true,
          billingProviderSubscriptionId: null,
        }),
      );
    });
  });
});
