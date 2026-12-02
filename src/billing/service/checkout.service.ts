import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  ServiceUnavailableException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, In, Repository } from 'typeorm';
import { ClsService } from 'nestjs-cls';
import { Tenant } from '../../tenant/entity/tenant.entity';
import {
  IPaymentProvider,
  NormalizedPaymentEvent,
} from '../interface/payment-provider.interface';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { CacheService } from '../../utility/service/cache.service';
import { Plan } from '../entity/plan.entity';
import { Subscription } from '../entity/subscription.entity';
import { SubscriptionStatus } from '../enum/subscription-status.enum';
import { BillingInterval } from '../enum/billing-interval.enum';
import {
  BillingCheckoutSession,
  BillingCheckoutStatus,
  BillingCheckoutType,
} from '../entity/billing-checkout-session.entity';
import { PaymentProviderRegistryService } from './payment-provider-registry.service';
import { OrganisationTypeEnum } from '../../tenant/enum/organisation-type.enum';
import { isFreePlan, tenantFreePlanId } from '../util/free-plan.util';
import { AccountTypeService } from '../../account-type/account-type.service';
import { planFeatureLabel } from '../constant/plan-feature-labels.constant';
import { takeBackCredits } from '../../credits/util/take-back';
import {
  CreditKind,
  CreditReason,
  CreditSource,
} from '../../credits/credits.constants';

export interface PublicPlanVariant {
  planId: string;
  currency: string;
  priceCents: number;
  billingInterval: BillingInterval;
}

export interface PlanFeatureItem {
  key: string;
  label: string;
}

// A plan as an account sees it: its features named, keeping only modules this account type has on by default.
export type AccountPlan = Plan & { featureList: PlanFeatureItem[] };

export interface PublicPlanTier {
  tierKey: string;
  name: string;
  features: string[];
  featureLimits: Record<string, number>;
  variants: PublicPlanVariant[];
}

export interface BillingSummary {
  planId: string;
  planName: string;
  isFree: boolean;
  subscriptionStatus: SubscriptionStatus;
  currentPeriodEnd: Date | null;
  // True once cancelSubscription() has been called but the tenant is still
  // within a period they already paid for — the frontend should show
  // "cancels on {currentPeriodEnd}" rather than an immediate downgrade.
  cancelAtPeriodEnd: boolean;
  // True when this plan was comped by a parent tenant (branch invite
  // sponsorPlan), not paid for independently — the frontend should hide
  // checkout/cancel actions entirely and show "managed by your parent
  // church" instead.
  sponsoredByParent: boolean;
}

// How far ahead of a period's end the provider may charge its renewal.
const RENEWAL_WINDOW_MS = 3 * 86_400_000;

interface ProviderBilling {
  tenantId: string;
  paymentProvider: string;
  billingProviderSubscriptionId: string | null;
  billingProviderCustomerId: string | null;
  // When moving to a new plan: its subscription at the provider must keep running.
  keepPlanCode?: string;
}

@Injectable()
export class CheckoutService {
  private readonly logger = new Logger(CheckoutService.name);
  // Subscription renewal in this pass is a flat period per successful
  // charge, not true provider-driven recurring billing reconciliation (which
  // would need live sandbox testing against Paystack/Flutterwave's actual
  // subscription-lifecycle webhook payloads to get exactly right — deferred,
  // same "don't guess at a shape you can't verify" discipline as everywhere
  // else in this codebase). A tenant is re-charged and this period extended
  // again the next time their subscription's own webhook fires a fresh
  // charge.succeeded for the same reference pattern. Keyed by the charged
  // plan's billingInterval, not a single global figure — an annual charge
  // must extend the period by ~365 days, not 30.
  private readonly periodDaysByInterval: Record<BillingInterval, number>;

  constructor(
    private readonly cls: ClsService<AppClsStore>,
    private readonly configService: ConfigService,
    private readonly cacheService: CacheService,
    private readonly paymentProviderRegistry: PaymentProviderRegistryService,
    private readonly accountTypeService: AccountTypeService,
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(Tenant) private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(Plan) private readonly planRepo: Repository<Plan>,
    @InjectRepository(Subscription)
    private readonly subscriptionRepo: Repository<Subscription>,
    @InjectRepository(BillingCheckoutSession)
    private readonly checkoutRepo: Repository<BillingCheckoutSession>,
  ) {
    this.periodDaysByInterval = {
      [BillingInterval.MONTHLY]: this.configService.get<number>(
        'SUBSCRIPTION_PERIOD_DAYS',
        30,
      ),
      [BillingInterval.ANNUAL]: this.configService.get<number>(
        'ANNUAL_SUBSCRIPTION_PERIOD_DAYS',
        365,
      ),
    };
  }

  private currentTenantId(): string {
    const tenantId = this.cls.get('tenantId');
    if (!tenantId) {
      throw new ForbiddenException('No tenant context for this request.');
    }
    return tenantId;
  }

  // Tenant-facing plan catalog — no tenant scoping needed, plans are global
  // reference data (same "no pagination, return the full list" treatment as
  // every other admin-controlled reference list in this codebase).
  async listPlans(): Promise<AccountPlan[]> {
    const type = await this.currentOrgType();
    const [plans, profile] = await Promise.all([
      this.plansFor(type),
      this.accountTypeService.getProfile(type),
    ]);
    return plans.map((plan) => ({
      ...plan,
      featureList: plan.features.flatMap((key) => {
        const label = planFeatureLabel(key);
        const availability = profile.modules[key] ?? 'on';
        return label && availability === 'on' ? [{ key, label }] : [];
      }),
    }));
  }

  private plansFor(type: OrganisationTypeEnum): Promise<Plan[]> {
    return this.planRepo
      .createQueryBuilder('p')
      .where(':type = ANY(p.organisationTypes)', { type })
      .orderBy('p.priceCents', 'ASC')
      .getMany();
  }

  private async currentOrgType(): Promise<OrganisationTypeEnum> {
    const tenant = await this.tenantRepo.findOne({
      where: { id: this.currentTenantId() },
      select: { id: true, orgType: true },
    });
    return tenant?.orgType ?? OrganisationTypeEnum.CHURCH;
  }

  listPaymentProviders(): Promise<{ id: string; name: string }[]> {
    return this.paymentProviderRegistry.listAvailable();
  }

  // Unauthenticated reference data for discuva-web (a separate marketing
  // site with no tenant/admin context at all) — groups currency variants of
  // the same conceptual tier together so the caller doesn't have to
  // re-derive tierKey grouping itself.
  async listPublicPlans(
    type: OrganisationTypeEnum = OrganisationTypeEnum.CHURCH,
  ): Promise<PublicPlanTier[]> {
    const plans = await this.plansFor(type);

    const tiers = new Map<string, PublicPlanTier>();
    for (const plan of plans) {
      let tier = tiers.get(plan.tierKey);
      if (!tier) {
        tier = {
          tierKey: plan.tierKey,
          name: plan.name,
          features: plan.features,
          featureLimits: plan.featureLimits,
          variants: [],
        };
        tiers.set(plan.tierKey, tier);
      }
      tier.variants.push({
        planId: plan.id,
        currency: plan.currency,
        priceCents: plan.priceCents,
        billingInterval: plan.billingInterval,
      });
    }

    return Array.from(tiers.values()).sort(
      (a, b) => a.variants[0].priceCents - b.variants[0].priceCents,
    );
  }

  async getBillingSummary(): Promise<BillingSummary> {
    const tenantId = this.currentTenantId();
    const subscription = await this.subscriptionRepo.findOneBy({ tenantId });

    const planId =
      subscription?.planId ??
      (await tenantFreePlanId(this.tenantRepo, tenantId));
    const plan = await this.planRepo.findOneBy({ id: planId });

    return {
      planId,
      planName: plan?.name ?? planId,
      isFree: isFreePlan(planId),
      subscriptionStatus: subscription?.status ?? SubscriptionStatus.ACTIVE,
      currentPeriodEnd: subscription?.currentPeriodEnd ?? null,
      cancelAtPeriodEnd: subscription?.cancelAtPeriodEnd ?? false,
      sponsoredByParent: !!subscription?.sponsoredByTenantId,
    };
  }

  // Self-serve cancel/downgrade — the tenant-facing counterpart to the
  // platform-admin escape hatch (PATCH /platform/tenants/:id/plan). Still
  // within a paid period: marks cancelAtPeriodEnd so they keep access until
  // it ends, and SubscriptionLapseScheduler completes the downgrade once it
  // does. Already lapsed or never had a real period: downgrades immediately,
  // nothing left to let them keep using.
  async cancelSubscription(): Promise<BillingSummary> {
    const tenantId = this.currentTenantId();
    const subscription = await this.subscriptionRepo.findOneBy({ tenantId });
    if (!subscription || isFreePlan(subscription.planId)) {
      throw new BadRequestException('No active paid subscription to cancel.');
    }
    if (subscription.sponsoredByTenantId) {
      throw new BadRequestException(
        'This plan is managed by your parent church and cannot be canceled here.',
      );
    }

    // A provider failure never blocks the downgrade: the church has told us to stop.
    // Once stopped, the provider's "disabled" notice that follows must not end the paid period early; if it
    // didn't stop, the code is kept so staff (and a later cancel) can still find it.
    if (
      subscription.paymentProvider &&
      (await this.stopProviderBilling(this.billingOf(subscription)))
    )
      subscription.billingProviderSubscriptionId = null;

    const stillWithinPaidPeriod =
      subscription.currentPeriodEnd &&
      subscription.currentPeriodEnd > new Date();

    if (stillWithinPaidPeriod) {
      subscription.cancelAtPeriodEnd = true;
      subscription.canceledAt = new Date();
      await this.subscriptionRepo.save(subscription);
    } else {
      subscription.planId = await tenantFreePlanId(this.tenantRepo, tenantId);
      subscription.status = SubscriptionStatus.CANCELED;
      subscription.canceledAt = new Date();
      subscription.cancelAtPeriodEnd = false;
      await this.subscriptionRepo.save(subscription);
      this.cacheService.delForTenant(tenantId, `plan-features:${tenantId}`);
    }

    return this.getBillingSummary();
  }

  // A branch closing: whatever it pays for stops now, and any sponsorship from the church above ends.
  async stopForClosure(tenantId: string): Promise<void> {
    const subscription = await this.subscriptionRepo.findOneBy({ tenantId });
    if (!subscription) return;
    if (subscription.paymentProvider && !subscription.sponsoredByTenantId)
      await this.stopProviderBilling(this.billingOf(subscription));
    subscription.planId = await tenantFreePlanId(this.tenantRepo, tenantId);
    subscription.status = SubscriptionStatus.CANCELED;
    subscription.canceledAt = new Date();
    subscription.cancelAtPeriodEnd = false;
    subscription.sponsoredByTenantId = null;
    await this.subscriptionRepo.save(subscription);
    this.cacheService.delForTenant(tenantId, `plan-features:${tenantId}`);
  }

  async initiateSubscriptionCheckout(
    planId: string,
    email: string,
    providerName: string | undefined,
    successUrl: string,
    cancelUrl: string,
  ): Promise<{ checkoutUrl: string }> {
    const tenantId = this.currentTenantId();
    const plan = await this.planRepo.findOneBy({ id: planId });
    const tenant = await this.tenantRepo.findOneByOrFail({ id: tenantId });
    if (!plan || !plan.organisationTypes.includes(tenant.orgType)) {
      throw new NotFoundException(`Unknown plan "${planId}".`);
    }

    const provider =
      await this.paymentProviderRegistry.assertActive(providerName);
    const customer = await provider.createCustomer({
      id: tenant.id,
      name: tenant.name,
      email,
    });
    const session = await provider.createSubscriptionCheckout({
      tenantId,
      planId,
      providerCustomerId: customer.providerCustomerId,
      email,
      successUrl,
      cancelUrl,
    });

    await this.checkoutRepo.save(
      this.checkoutRepo.create({
        id: session.providerSessionId,
        tenantId,
        type: BillingCheckoutType.SUBSCRIPTION,
        planId,
        amountCents: plan.priceCents,
        currency: plan.currency,
        provider: provider.providerName,
        status: BillingCheckoutStatus.PENDING,
        providerCustomerId: customer.providerCustomerId ?? null,
      }),
    );

    return { checkoutUrl: session.checkoutUrl };
  }

  // Entry point for BillingWebhookController — verifies the signature (via
  // the named provider's own verifyAndParseWebhook, which throws on a bad
  // signature) then applies the effect. Every branch below resolves the
  // affected tenant/amount from OUR OWN previously-recorded
  // BillingCheckoutSession/Subscription rows, never from the webhook
  // payload itself — see the entity's class comment for why.
  async handleWebhookEvent(
    providerName: string,
    rawBody: Buffer,
    signature: string,
  ): Promise<void> {
    const provider = this.paymentProviderRegistry.get(providerName);
    const event = provider.verifyAndParseWebhook(rawBody, signature);

    if (event.type === 'charge.succeeded') {
      await this.applyChargeSucceeded(
        event.providerReference,
        event,
        providerName,
      );
    } else if (event.type === 'charge.failed' && event.providerReference) {
      await this.checkoutRepo.update(
        { id: event.providerReference, status: BillingCheckoutStatus.PENDING },
        { status: BillingCheckoutStatus.FAILED },
      );
    } else if (event.type === 'subscription.canceled') {
      await this.applySubscriptionCanceled(event.providerSubscriptionId);
    } else if (event.type === 'subscription.created') {
      await this.applySubscriptionCreated(
        event.providerSubscriptionId,
        event.tenantId,
        event.nextPaymentDate,
        event.providerPlanCode,
      );
    }
  }

  private async applyChargeSucceeded(
    reference?: string,
    event?: NormalizedPaymentEvent,
    providerName?: string,
  ): Promise<void> {
    if (!reference) return;

    // A charge on a subscription plan with a reference we never issued: the provider renewing it on its own.
    if (event?.providerPlanCode && providerName) {
      const ours = await this.checkoutRepo.exists({ where: { id: reference } });
      if (!ours) {
        await this.applyRenewal(reference, event, providerName);
        return;
      }
    }

    // Credits are money's worth: confirm with the provider itself, never on the webhook alone.
    const pending = await this.checkoutRepo.findOne({
      where: { id: reference, status: BillingCheckoutStatus.PENDING },
    });
    if (pending?.type === BillingCheckoutType.CREDIT_PACK) {
      const verified = await this.paymentProviderRegistry
        .get(pending.provider)
        .verifyCharge(reference)
        .catch((err: Error) => {
          // The provider couldn't be reached: fail the webhook so the provider sends it again.
          this.logger.error(
            `Credit pack ${reference} not verified yet: ${err.message}`,
          );
          throw new ServiceUnavailableException(
            'Payment check unavailable; retry later.',
          );
        });
      if (
        !verified?.paid ||
        verified.amountCents !== pending.amountCents ||
        (verified.currency &&
          verified.currency.toUpperCase() !== pending.currency.toUpperCase())
      ) {
        this.logger.error(
          `Credit pack ${reference} held: provider says ${JSON.stringify(verified)}, expected ${pending.amountCents} ${pending.currency}.`,
        );
        return;
      }
    }

    let affectedTenantId: string | undefined;
    let replaced: ProviderBilling | undefined;

    await this.dataSource.transaction(async (manager) => {
      // Row-locked + status=PENDING guard makes this idempotent against
      // webhook redelivery — a second delivery for an already-completed
      // session finds nothing to lock and is a safe no-op.
      const session = await manager.findOne(BillingCheckoutSession, {
        where: { id: reference, status: BillingCheckoutStatus.PENDING },
        lock: { mode: 'pessimistic_write' },
      });
      if (!session) return;

      session.status = BillingCheckoutStatus.COMPLETED;
      session.completedAt = new Date();
      await manager.save(session);
      affectedTenantId = session.tenantId;

      if (session.type === BillingCheckoutType.CREDIT_PACK && session.credits) {
        // The (source, reason, kind) constraint makes a repeated webhook a no-op.
        await manager.query(
          `INSERT INTO credit_ledger (tenant_id, kind, amount, reason, source_type, source_id)
           VALUES ($1, 'paid', $2, 'pack_purchase', 'billing_session', $3)
           ON CONFLICT ON CONSTRAINT uq_credit_ledger_source DO NOTHING`,
          [session.tenantId, session.credits, session.id],
        );
      }

      if (session.type === BillingCheckoutType.SUBSCRIPTION) {
        let subscription = await manager.findOne(Subscription, {
          where: { tenantId: session.tenantId },
        });
        if (!subscription) {
          subscription = manager.create(Subscription, {
            tenantId: session.tenantId,
          });
        }
        const plan = await manager.findOneBy(Plan, { id: session.planId! });
        // Moving to another plan (even while a renewal is overdue): the old plan's billing at the provider stops.
        // The stored code is always the old plan's: a new one announced early waits on the checkout session.
        if (
          subscription.paymentProvider &&
          subscription.status !== SubscriptionStatus.CANCELED &&
          subscription.planId !== session.planId
        ) {
          replaced = {
            tenantId: session.tenantId,
            paymentProvider: subscription.paymentProvider,
            billingProviderSubscriptionId:
              subscription.billingProviderSubscriptionId,
            billingProviderCustomerId: subscription.billingProviderCustomerId,
            keepPlanCode: plan?.billingProviderPriceId ?? undefined,
          };
          subscription.billingProviderSubscriptionId = null;
        }
        if (session.providerSubscriptionId)
          subscription.billingProviderSubscriptionId =
            session.providerSubscriptionId;
        const periodDays =
          this.periodDaysByInterval[
            plan?.billingInterval ?? BillingInterval.MONTHLY
          ];
        const currentPeriodEnd = new Date();
        currentPeriodEnd.setDate(currentPeriodEnd.getDate() + periodDays);
        subscription.planId = session.planId!;
        subscription.status = SubscriptionStatus.ACTIVE;
        subscription.paymentProvider = session.provider;
        subscription.billingProviderCustomerId =
          session.providerCustomerId ?? subscription.billingProviderCustomerId;
        subscription.cancelAtPeriodEnd = false;
        subscription.canceledAt = null;
        subscription.currentPeriodEnd = currentPeriodEnd;
        await manager.save(subscription);
      }
    });

    // Fire-and-forget per this codebase's cache convention — the write
    // already committed, invalidating the cached feature list just makes
    // the upgrade visible on the tenant's very next request instead of
    // after PlanGuard's 300s TTL.
    if (affectedTenantId) {
      this.cacheService.delForTenant(
        affectedTenantId,
        `plan-features:${affectedTenantId}`,
      );
    }
    if (replaced) await this.stopProviderBilling(replaced);
  }

  // A renewal the provider made on its own: confirmed with the provider (paid, the plan's price), recorded
  // once by its reference, then the paid period runs on from where it was. Charged after the church asked
  // to stop: billing is stopped again and the charge is flagged for a refund rather than extending anything.
  private async applyRenewal(
    reference: string,
    event: NormalizedPaymentEvent,
    providerName: string,
  ): Promise<void> {
    const plan = await this.planRepo.findOneBy({
      billingProviderPriceId: event.providerPlanCode,
    });
    const subscription = plan ? await this.renewalOwner(event, plan.id) : null;
    if (!subscription || !plan) {
      this.logger.error(
        `${providerName} renewal ${reference} (plan ${event.providerPlanCode}) matches no church or plan; check the provider dashboard.`,
      );
      return;
    }
    const provider = this.paymentProviderRegistry.get(providerName);
    const verified = await provider
      .verifyCharge(reference)
      .catch((err: Error) => {
        this.logger.error(
          `Renewal ${reference} not verified yet: ${err.message}`,
        );
        throw new ServiceUnavailableException(
          'Payment check unavailable; retry later.',
        );
      });
    if (
      !verified?.paid ||
      (verified.amountCents !== null &&
        verified.amountCents !== plan.priceCents)
    ) {
      this.logger.error(
        `Renewal ${reference} for tenant ${subscription.tenantId} held: provider says ${JSON.stringify(verified)}, plan costs ${plan.priceCents}.`,
      );
      return;
    }
    const inserted = (await this.checkoutRepo
      .createQueryBuilder()
      .insert()
      .into(BillingCheckoutSession)
      .values({
        id: reference,
        tenantId: subscription.tenantId,
        type: BillingCheckoutType.SUBSCRIPTION,
        planId: plan.id,
        amountCents: plan.priceCents,
        currency: plan.currency,
        provider: providerName,
        status: BillingCheckoutStatus.COMPLETED,
        completedAt: new Date(),
        providerCustomerId: event.providerCustomerId ?? null,
      })
      .orIgnore()
      .execute()) as { raw: unknown[] };
    if (!inserted.raw?.length) return;

    const stopped =
      subscription.cancelAtPeriodEnd ||
      subscription.status === SubscriptionStatus.CANCELED ||
      subscription.planId !== plan.id;
    if (stopped) {
      this.logger.error(
        `Tenant ${subscription.tenantId} was charged ${plan.priceCents} ${plan.currency} by ${providerName} (${reference}) after asking to stop or changing plan; refund it and check the provider dashboard.`,
      );
      await this.stopProviderBilling({
        tenantId: subscription.tenantId,
        paymentProvider: providerName,
        billingProviderSubscriptionId: null,
        billingProviderCustomerId:
          event.providerCustomerId ?? subscription.billingProviderCustomerId,
        keepPlanCode:
          subscription.status === SubscriptionStatus.ACTIVE &&
          !subscription.cancelAtPeriodEnd
            ? ((await this.planRepo.findOneBy({ id: subscription.planId }))
                ?.billingProviderPriceId ?? undefined)
            : undefined,
      });
      return;
    }
    const periodDays =
      this.periodDaysByInterval[
        plan.billingInterval ?? BillingInterval.MONTHLY
      ];
    const from =
      subscription.currentPeriodEnd &&
      subscription.currentPeriodEnd > new Date()
        ? new Date(subscription.currentPeriodEnd)
        : new Date();
    from.setDate(from.getDate() + periodDays);
    subscription.currentPeriodEnd = from;
    subscription.status = SubscriptionStatus.ACTIVE;
    subscription.billingProviderCustomerId =
      subscription.billingProviderCustomerId ??
      event.providerCustomerId ??
      null;
    await this.subscriptionRepo.save(subscription);
    this.cacheService.delForTenant(
      subscription.tenantId,
      `plan-features:${subscription.tenantId}`,
    );
  }

  // Churches whose owners share an email share one provider customer, and its metadata names whichever church
  // checked out last. So the church on this plan whose paid period is due first wins; the customer's or the
  // metadata's own church is only the answer when no church is on the plan (a charge to flag and refund).
  private async renewalOwner(
    event: NormalizedPaymentEvent,
    planId: string,
  ): Promise<Subscription | null> {
    const owners: Subscription[] = [];
    if (event.providerCustomerId)
      owners.push(
        ...(await this.subscriptionRepo.findBy({
          billingProviderCustomerId: event.providerCustomerId,
        })),
      );
    if (event.tenantId && !owners.some((s) => s.tenantId === event.tenantId)) {
      const own = await this.subscriptionRepo.findOneBy({
        tenantId: event.tenantId,
      });
      if (own) owners.push(own);
    }
    // A renewal is charged at the end of a period: only a church whose period is ending can be the one renewing,
    // and of those the one ending nearest to now. Nobody due means a charge after stopping, flagged for refund.
    const now = Date.now();
    const due = owners
      .filter(
        (s) =>
          s.planId === planId &&
          s.status !== SubscriptionStatus.CANCELED &&
          !s.cancelAtPeriodEnd &&
          (!s.currentPeriodEnd ||
            s.currentPeriodEnd.getTime() <= now + RENEWAL_WINDOW_MS),
      )
      .sort(
        (a, b) =>
          Math.abs((a.currentPeriodEnd?.getTime() ?? 0) - now) -
          Math.abs((b.currentPeriodEnd?.getTime() ?? 0) - now),
      );
    return (
      due[0] ??
      owners.find((s) => s.tenantId === event.tenantId) ??
      owners[0] ??
      null
    );
  }

  // Ends the provider's own recurring billing; true when it's known to have stopped. Never throws: the church's
  // choice stands locally whatever the provider says, and anything left running is logged loudly for staff.
  private async stopProviderBilling(b: ProviderBilling): Promise<boolean> {
    let provider: IPaymentProvider;
    try {
      provider = this.paymentProviderRegistry.get(b.paymentProvider);
    } catch {
      return false;
    }
    if (b.billingProviderSubscriptionId) {
      try {
        await provider.cancelSubscription(b.billingProviderSubscriptionId);
        return true;
      } catch (err) {
        this.logger.warn(
          `Cancelling ${b.paymentProvider} subscription for tenant ${b.tenantId} by its code failed (${(err as Error)?.message ?? err}); trying by customer.`,
        );
      }
    }
    if (b.billingProviderCustomerId && provider.cancelCustomerSubscriptions) {
      try {
        const keep = await this.othersOnCustomer(b);
        if (b.keepPlanCode) keep.planCodes.push(b.keepPlanCode);
        const stopped = await provider.cancelCustomerSubscriptions(
          b.billingProviderCustomerId,
          keep,
        );
        if (stopped)
          this.logger.log(
            `Stopped ${stopped} ${b.paymentProvider} subscription(s) for tenant ${b.tenantId} by customer.`,
          );
        // Another church's plan was kept, and it may be this church's plan too: someone has to look.
        if (keep.shared)
          this.logger.error(
            `Tenant ${b.tenantId} shares its ${b.paymentProvider} customer (${b.billingProviderCustomerId}) with other churches, whose subscriptions were left running. Check in the provider's dashboard that this church's own subscription stopped.`,
          );
        return stopped > 0 || !keep.shared;
      } catch (err) {
        this.logger.error(
          `Couldn't stop ${b.paymentProvider} billing for tenant ${b.tenantId}: ${(err as Error)?.message ?? err}. Cancel it in the provider's dashboard.`,
        );
        return false;
      }
    }
    this.logger.error(
      `No way to stop ${b.paymentProvider} billing for tenant ${b.tenantId} automatically (no subscription or customer recorded). Cancel it in the provider's dashboard.`,
    );
    return false;
  }

  // Other churches paying through the same provider customer: their subscriptions (by code, else by plan) stay.
  private async othersOnCustomer(
    b: ProviderBilling,
  ): Promise<{ codes: string[]; planCodes: string[]; shared: boolean }> {
    const others = (
      await this.subscriptionRepo.findBy({
        billingProviderCustomerId: b.billingProviderCustomerId!,
      })
    ).filter(
      (s) =>
        s.tenantId !== b.tenantId &&
        s.paymentProvider &&
        s.status !== SubscriptionStatus.CANCELED,
    );
    const codes = others
      .map((s) => s.billingProviderSubscriptionId)
      .filter((c): c is string => !!c);
    const unknownPlans = others
      .filter((s) => !s.billingProviderSubscriptionId)
      .map((s) => s.planId);
    const planCodes = unknownPlans.length
      ? (await this.planRepo.findBy({ id: In(unknownPlans) }))
          .map((p) => p.billingProviderPriceId)
          .filter((c): c is string => !!c)
      : [];
    return { codes, planCodes, shared: others.length > 0 };
  }

  // Platform staff changing a church's plan: the old plan's billing at the provider stops with it.
  async stopBillingForPlanChange(
    tenantId: string,
    newPlanId: string,
  ): Promise<void> {
    const subscription = await this.subscriptionRepo.findOneBy({ tenantId });
    if (
      !subscription?.paymentProvider ||
      subscription.planId === newPlanId ||
      subscription.sponsoredByTenantId
    )
      return;
    await this.stopProviderBilling(this.billingOf(subscription));
    subscription.paymentProvider = null;
    subscription.billingProviderSubscriptionId = null;
    await this.subscriptionRepo.save(subscription);
  }

  private billingOf(subscription: Subscription): ProviderBilling {
    return {
      tenantId: subscription.tenantId,
      paymentProvider: subscription.paymentProvider!,
      billingProviderSubscriptionId: subscription.billingProviderSubscriptionId,
      billingProviderCustomerId: subscription.billingProviderCustomerId,
    };
  }

  // Fires correctly for Paystack now that subscription.create populates
  // Subscription.billingProviderSubscriptionId (see applySubscriptionCreated
  // below) — verified against a real Paystack sandbox webhook payload.
  // Flutterwave's equivalent creation event is NOT wired up (unverified
  // against live Flutterwave docs/sandbox, same discipline as its
  // interval-string mapping in flutterwave-payment.provider.ts), so a
  // Flutterwave-side cancellation raised from Flutterwave's own hosted
  // portal still won't resolve to a tenant here. A tenant is still
  // downgraded correctly via the existing platform-admin escape hatch
  // (PATCH /platform/tenants/:id/plan) if that needs reflecting manually
  // in the meantime.
  private async applySubscriptionCanceled(
    providerSubscriptionId?: string,
  ): Promise<void> {
    if (!providerSubscriptionId) return;

    const subscription = await this.subscriptionRepo.findOneBy({
      billingProviderSubscriptionId: providerSubscriptionId,
    });
    if (!subscription) return;

    // Cancelled in the provider's own portal mid-period: the church keeps what it paid for, then lapses.
    if (
      subscription.currentPeriodEnd &&
      subscription.currentPeriodEnd > new Date()
    ) {
      subscription.billingProviderSubscriptionId = null;
      subscription.cancelAtPeriodEnd = true;
      subscription.canceledAt = new Date();
      await this.subscriptionRepo.save(subscription);
      return;
    }

    subscription.planId = await tenantFreePlanId(
      this.tenantRepo,
      subscription.tenantId,
    );
    subscription.status = SubscriptionStatus.CANCELED;
    subscription.canceledAt = new Date();
    await this.subscriptionRepo.save(subscription);
    this.cacheService.delForTenant(
      subscription.tenantId,
      `plan-features:${subscription.tenantId}`,
    );
  }

  // Captures the provider's own subscription id — needed by
  // applySubscriptionCanceled above to match a provider-initiated
  // cancellation back to a tenant, since a cancellation from the
  // provider's own hosted portal carries no checkout reference of ours.
  // Also trusts the provider's own next billing date (nextPaymentDate)
  // over our SUBSCRIPTION_PERIOD_DAYS/ANNUAL_SUBSCRIPTION_PERIOD_DAYS math
  // when it's given one, since that reflects the provider's actual billing
  // clock rather than whenever we happened to receive a webhook. Matched
  // by tenantId, not a checkout reference — a freshly-created provider
  // subscription has none of its own (confirmed via a real Paystack
  // sandbox payload). Safe no-op if the Subscription row doesn't exist
  // yet — charge.succeeded (which creates it) isn't guaranteed to be
  // processed first, webhook delivery order isn't guaranteed.
  private async applySubscriptionCreated(
    providerSubscriptionId?: string,
    tenantId?: string,
    nextPaymentDate?: Date,
    providerPlanCode?: string,
  ): Promise<void> {
    if (!providerSubscriptionId || !tenantId) return;

    const subscription = await this.subscriptionRepo.findOneBy({ tenantId });
    const plan = providerPlanCode
      ? await this.planRepo.findOneBy({
          billingProviderPriceId: providerPlanCode,
        })
      : null;
    // A new plan announced before its payment: it waits on that checkout, so the old plan's code
    // stays in place to be stopped when the payment lands.
    if (plan && subscription?.planId !== plan.id) {
      const pending = await this.checkoutRepo.findOne({
        where: {
          tenantId,
          planId: plan.id,
          type: BillingCheckoutType.SUBSCRIPTION,
          status: BillingCheckoutStatus.PENDING,
        },
        order: { createdAt: 'DESC' },
      });
      // Guarded on PENDING: if the payment completed the checkout meanwhile, the code goes on the subscription.
      const parked = pending
        ? await this.checkoutRepo.update(
            { id: pending.id, status: BillingCheckoutStatus.PENDING },
            { providerSubscriptionId },
          )
        : null;
      if (parked?.affected) return;
    }
    if (!subscription) return;

    // Only these columns: the payment may have changed the plan since the row was read.
    await this.subscriptionRepo.update(
      { tenantId },
      {
        billingProviderSubscriptionId: providerSubscriptionId,
        ...(nextPaymentDate &&
          !Number.isNaN(nextPaymentDate.getTime()) && {
            currentPeriodEnd: nextPaymentDate,
          }),
      },
    );
  }

  // Platform-admin-only (PlatformAdminController) — a tenant never triggers
  // this themselves. Deliberately does NOT downgrade a plan from a refunded
  // subscription checkout — that requires a product decision (does
  // downgrading strand data a tenant has since created on the paid tier?)
  // this pass doesn't take on. A platform admin issuing a refund is expected
  // to also apply the tenant-facing consequence manually via the existing
  // escape hatch (PATCH /platform/tenants/:id/plan) if warranted.
  async refundCheckoutSession(
    sessionId: string,
    amountCents?: number,
  ): Promise<RefundedCheckoutSession> {
    // Credits come back in the same transaction as the refund: if the provider refuses, nothing is taken.
    return this.dataSource.transaction(async (manager) => {
      const session = await manager.findOne(BillingCheckoutSession, {
        where: { id: sessionId },
        lock: { mode: 'pessimistic_write' },
      });
      if (!session) {
        throw new NotFoundException('Checkout session not found.');
      }
      if (session.status !== BillingCheckoutStatus.COMPLETED) {
        throw new BadRequestException(
          'Only a completed checkout session can be refunded.',
        );
      }

      let creditsDue = 0;
      let creditsTakenBack = 0;
      if (session.type === BillingCheckoutType.CREDIT_PACK && session.credits) {
        const share =
          amountCents == null || !session.amountCents
            ? 1
            : Math.min(amountCents / session.amountCents, 1);
        creditsDue = Math.round(session.credits * share);
        creditsTakenBack = await takeBackCredits(
          manager,
          session.tenantId,
          CreditKind.PAID,
          creditsDue,
          { type: CreditSource.BILLING_SESSION, id: session.id },
          CreditReason.PACK_REFUNDED,
        );
      }

      const provider = this.paymentProviderRegistry.get(session.provider);
      await provider.refund(session.id, amountCents);

      session.status = BillingCheckoutStatus.REFUNDED;
      session.refundedAmountCents = Math.min(
        amountCents ?? session.amountCents,
        session.amountCents,
      );
      const saved = await manager.save(session);
      return { ...saved, creditsDue, creditsTakenBack };
    });
  }

  // Platform-admin-only — explicit tenantId param rather than
  // currentTenantId(), since platform admin operates outside any tenant's
  // own CLS context entirely (control-plane, same as everything else in
  // PlatformAdminController).
  async listCheckoutSessions(
    tenantId: string,
  ): Promise<BillingCheckoutSession[]> {
    return this.checkoutRepo.find({
      where: { tenantId },
      order: { createdAt: 'DESC' },
    });
  }
}

// Credits already spent can't be taken back, so creditsTakenBack can be less than creditsDue.
export type RefundedCheckoutSession = BillingCheckoutSession & {
  creditsDue: number;
  creditsTakenBack: number;
};
