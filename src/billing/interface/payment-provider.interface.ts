// Provider-agnostic billing contract — mirrors the ISmsProvider/IEmailProvider
// pattern already established in this codebase (src/sms/interface/sms-provider.interface.ts,
// src/utility/email-provider/email-provider.interface.ts). Swapping/adding a
// vendor means writing a new class and registering it with
// PaymentProviderRegistryService, no call site changes. Unlike SMS/email
// (one platform-default concrete class chosen at boot via an env var), both
// Paystack and Flutterwave are registered simultaneously — a tenant/checkout
// call picks one by name (docs/MULTI_TENANT_MIGRATION.md §9 Phase 3).
export interface PaymentCustomer {
  providerCustomerId: string;
}

// Subscriptions on a shared customer to leave running: another church's, or the plan being moved to.
export interface CustomerSubscriptionKeep {
  codes?: string[];
  planCodes?: string[];
}

export interface CheckoutSession {
  checkoutUrl: string;
  providerSessionId: string;
}

export type PaymentEventType =
  | 'charge.succeeded'
  | 'charge.failed'
  | 'subscription.canceled'
  | 'subscription.created';

export interface NormalizedPaymentEvent {
  type: PaymentEventType;
  // Set for charge.succeeded/charge.failed — the reference CheckoutService
  // generated and handed to the provider at checkout-initiation time
  // (Paystack: `reference`, Flutterwave: `tx_ref`), echoed back verbatim on
  // the webhook. This is looked up against BillingCheckoutSession.id to
  // resolve which tenant and which intent (subscription vs wallet top-up)
  // this event belongs to, and for how much — deliberately never trusting
  // amount/tenant identity carried in the webhook payload itself, only that
  // a checkout CheckoutService itself recorded as pending has now resolved.
  providerReference?: string;
  // Set for subscription.canceled/subscription.created — looked up against
  // Subscription.billingProviderSubscriptionId (canceled) or persisted onto
  // it (created), since neither has a checkout reference of its own: a
  // cancellation raised from the provider's own hosted customer portal, or
  // a subscription object the provider created after our own charge.success
  // handling already ran, has nothing CheckoutService itself recorded.
  providerSubscriptionId?: string;
  // Set for subscription.created — the tenant this new provider-side
  // subscription belongs to. Confirmed via a real Paystack sandbox
  // subscription.create payload: carried in data.customer.metadata.tenantId,
  // the same metadata object attached at checkout-initiation time.
  tenantId?: string;
  // Set for subscription.created when the provider states its own next
  // billing date (confirmed via the same payload — Paystack's
  // next_payment_date) — trusted over our own flat SUBSCRIPTION_PERIOD_DAYS/
  // ANNUAL_SUBSCRIPTION_PERIOD_DAYS math when present, since it reflects the
  // provider's actual billing clock rather than whenever we happened to
  // receive a webhook.
  nextPaymentDate?: Date;
  // The provider's customer, and for a recurring charge the provider's plan: a renewal the provider
  // makes on its own carries a reference CheckoutService never issued, so it's recognised by these.
  providerCustomerId?: string;
  providerPlanCode?: string;
  raw: unknown;
}

export interface VerifiedCharge {
  paid: boolean;
  amountCents: number | null;
  currency: string | null;
}

export interface IPaymentProvider {
  readonly providerName: string;

  createCustomer(tenant: {
    id: string;
    name: string;
    email: string;
  }): Promise<PaymentCustomer>;

  // `email` is required alongside `providerCustomerId` because both
  // Paystack's Initialize Transaction and Flutterwave's Standard Payment
  // endpoints identify the payer by email at charge time — the earlier
  // createCustomer() call registers a customer record for future reference,
  // it doesn't remove the need to pass email again on every charge.
  createSubscriptionCheckout(params: {
    tenantId: string;
    planId: string;
    providerCustomerId: string;
    email: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<CheckoutSession>;

  // General-purpose one-off charge — used by CheckoutService for any
  // non-recurring platform charge (there is none today; the SMS wallet
  // top-up flow this originally served was removed in §9 Phase 9g).
  createOneOffCheckout(params: {
    tenantId: string;
    providerCustomerId: string;
    email: string;
    amountCents: number;
    description: string;
    successUrl: string;
    cancelUrl: string;
  }): Promise<CheckoutSession>;

  // Asks the provider directly whether a charge went through, so money is never trusted from a webhook alone.
  verifyCharge(providerReference: string): Promise<VerifiedCharge>;
  cancelSubscription(providerSubscriptionId: string): Promise<void>;
  // Stops every active recurring subscription the provider holds for this customer, except one on
  // `keepPlanCode` (a plan the church just moved to). Returns how many were stopped. Providers
  // that can't look subscriptions up by customer leave this out.
  cancelCustomerSubscriptions?(
    providerCustomerId: string,
    keep?: CustomerSubscriptionKeep,
  ): Promise<number>;

  // `providerReference` is the same checkout reference used throughout this
  // interface (BillingCheckoutSession.id) — Paystack refunds by
  // transaction reference directly; Flutterwave requires looking up the
  // transaction's own numeric id from the tx_ref first (handled inside each
  // provider, not exposed here). `amountCents` omitted means a full refund.
  refund(providerReference: string, amountCents?: number): Promise<void>;

  verifyAndParseWebhook(
    rawBody: Buffer,
    signatureHeader: string,
  ): NormalizedPaymentEvent;
}

// Registry keys — also PaymentProvider.providerName and
// BillingCheckoutSession.provider / Subscription.paymentProvider's stored
// values, and the ?provider= value accepted by the checkout-initiation
// endpoints.
export const PAYSTACK_PROVIDER_NAME = 'paystack';
export const FLUTTERWAVE_PROVIDER_NAME = 'flutterwave';
export const KORA_PROVIDER_NAME = 'kora';
export const MONNIFY_PROVIDER_NAME = 'monnify';
