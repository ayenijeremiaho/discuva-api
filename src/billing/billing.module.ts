import { Global, Module } from '@nestjs/common';
import { APP_INTERCEPTOR } from '@nestjs/core';
import { TypeOrmModule } from '@nestjs/typeorm';
import { UtilityModule } from '../utility/utility.module';
import { Plan } from './entity/plan.entity';
import { Subscription } from './entity/subscription.entity';
import { BillingCheckoutSession } from './entity/billing-checkout-session.entity';
import { FeatureUsage } from './entity/feature-usage.entity';
import { PlatformPaymentProvider } from './entity/payment-provider.entity';
import { PlanGuard } from './guard/plan.guard';
import { PaystackPaymentProvider } from './provider/paystack-payment.provider';
import { FlutterwavePaymentProvider } from './provider/flutterwave-payment.provider';
import { KoraPaymentProvider } from './provider/kora-payment.provider';
import { MonnifyPaymentProvider } from './provider/monnify-payment.provider';
import { PaymentProviderRegistryService } from './service/payment-provider-registry.service';
import { CheckoutService } from './service/checkout.service';
import { FeatureUsageService } from './service/feature-usage.service';
import { PlanFeatureResolverService } from './service/plan-feature-resolver.service';
import { PlanLimitInterceptor } from './interceptor/plan-limit.interceptor';
import { BillingController } from './controller/billing.controller';
import { BillingWebhookController } from './controller/billing-webhook.controller';
import { PublicBillingController } from './controller/public-billing.controller';
import { SubscriptionLapseScheduler } from './scheduler/subscription-lapse.scheduler';
import { Tenant } from '../tenant/entity/tenant.entity';
import { PlatformAdminModule } from '../platform-admin/platform-admin.module';

// Global, like AdminModule — PlanGuard is used via @UseGuards(PlanGuard) in
// controllers across many feature modules, the same cross-cutting shape as
// AdminGuard (docs/MULTI_TENANT_MIGRATION.md §4.11).
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Plan,
      Subscription,
      BillingCheckoutSession,
      FeatureUsage,
      PlatformPaymentProvider,
      Tenant,
    ]),
    UtilityModule,
    PlatformAdminModule,
  ],
  controllers: [
    BillingController,
    BillingWebhookController,
    PublicBillingController,
  ],
  providers: [
    PlanGuard,
    PaystackPaymentProvider,
    FlutterwavePaymentProvider,
    KoraPaymentProvider,
    MonnifyPaymentProvider,
    PaymentProviderRegistryService,
    CheckoutService,
    FeatureUsageService,
    PlanFeatureResolverService,
    SubscriptionLapseScheduler,
    { provide: APP_INTERCEPTOR, useClass: PlanLimitInterceptor },
  ],
  exports: [
    PlanGuard,
    TypeOrmModule,
    CheckoutService,
    FeatureUsageService,
    PlanFeatureResolverService,
    PaymentProviderRegistryService,
  ],
})
export class BillingModule {}
