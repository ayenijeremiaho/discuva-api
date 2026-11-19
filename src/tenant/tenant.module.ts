import { AdminVerificationController } from '../admin/controller/admin-verification.controller';
import { AccountLifecycleScheduler } from './scheduler/account-lifecycle.scheduler';
import { TenantDeletionService } from './service/tenant-deletion.service';
import { ChurchRequestService } from './service/church-request.service';
import {
  MiddlewareConsumer,
  Module,
  NestModule,
  RequestMethod,
} from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bull';
import { JwtModule } from '@nestjs/jwt';
import { ConfigModule } from '@nestjs/config';
import jwtConfig from '../config/jwt.config';
import refreshJwtConfig from '../config/refresh.jwt.config';
import { Tenant } from './entity/tenant.entity';
import { TenantAssetOverride } from './entity/tenant-asset-override.entity';
import { TenantOnboardingEvent } from './entity/tenant-onboarding-event.entity';
import { PlatformAdmin } from '../platform-admin/entity/platform-admin.entity';
import { PlatformAdminRole } from '../platform-admin/entity/platform-admin-role.entity';
import { TenantMiddleware } from './middleware/tenant.middleware';
import { TenantInfoController } from './controller/tenant-info.controller';
import { SignupController } from './controller/signup.controller';
import { TenantReport } from './entity/tenant-report.entity';
import { TenantReportService } from './service/tenant-report.service';
import {
  ACCOUNT_FILE_CLEANUP_QUEUE,
  AccountFileCleanupProcessor,
} from './processor/account-file-cleanup.processor';
import {
  TENANT_PROVISIONING_QUEUE,
  TenantProvisioningService,
} from './service/tenant-provisioning.service';
import { TenantAssetService } from './service/tenant-asset.service';
import { TenantProfileService } from './service/tenant-profile.service';
import { TenantProvisioningProcessor } from './processor/tenant-provisioning.processor';
import { FounderWelcomeEmailScheduler } from './scheduler/founder-welcome-email.scheduler';

/**
 * Wired live (§9 Phase 8's "fresh rollout" variant — no existing church's
 * data to migrate, so the only real step was this bridging one). Every
 * request now resolves a tenant from its Host header subdomain and gets
 * its DB work scoped to that tenant's schema via a transactional SET LOCAL
 * search_path — both done directly in TenantMiddleware, not split across a
 * middleware + a separate TenantTransactionInterceptor the way the first
 * version of this was built. That split didn't work: NestJS runs Guards
 * before Interceptors, so a transaction opened at the interceptor layer
 * never covered guard-level DB access (e.g. the local auth strategy's
 * credential lookup during login) — see TenantMiddleware's own doc comment
 * for how this was confirmed and fixed.
 *
 * Excludes are deliberate and each one is load-bearing:
 * - `v1/platform/{*path}` — the platform-admin control plane operates on
 *   `public` tables only and must never be subjected to tenant resolution.
 * - `v1/signup` — provisions a brand-new tenant; by definition there's no
 *   existing tenant row for its subdomain yet, so TenantMiddleware would
 *   always 404 it otherwise.
 * - `v1/signup/(.*)/status` — polled while that same tenant is still
 *   PROVISIONING, possibly from a caller not yet on the tenant's own
 *   subdomain (e.g. a marketing site) — same reasoning as `v1/signup`
 *   itself, confirmed live: without this exclude TenantMiddleware 404s the
 *   request before SignupController.getStatus ever runs.
 * - `v1/integrations/youtube/callback` — called directly by Google's
 *   PubSubHubbub hub, not by any tenant's browser, so there's no Host
 *   header carrying a tenant subdomain at all. YoutubeLiveDetectionService
 *   resolves the owning tenant itself from the channel id in the
 *   notification body and manually enters that tenant's context — the
 *   same reason this route was silently 404ing in production before this
 *   exclude was added (the feature was never configured in any environment
 *   this ran in, so it went unnoticed).
 * - `v1/webhooks/billing` — called directly by Paystack/Flutterwave, same
 *   no-Host-header reasoning as the YouTube callback above.
 *   CheckoutService resolves the owning tenant from its own
 *   BillingCheckoutSession row, not from anything in the webhook payload
 *   (docs/MULTI_TENANT_MIGRATION.md §9 Phase 3) — added proactively this
 *   time, having already been burned once by forgetting it for YouTube.
 * - `v1/webhooks/giving/{*path}` — called directly by a tenant's own
 *   Paystack/Flutterwave/Kora/Stripe account (BYOK giving-checkout, §9
 *   Phase 9h) — same no-Host-header reasoning, but unlike billing's single
 *   shared route there IS a tenant identifier on this one: :tenantId is a
 *   path param, not something TenantMiddleware's Host-header subdomain
 *   resolution could ever produce, so this route is still excluded and
 *   GivingCheckoutService resolves + enters that tenant's context itself
 *   once the webhook signature verifies.
 * - `v1/integrations/social/:platform/oauth/callback` — called directly by
 *   Meta/Google/X's OAuth redirect after an admin consents, same
 *   no-Host-header reasoning as every other webhook/callback above. Unlike
 *   the giving webhook, the tenant identifier isn't a path param here (an
 *   OAuth provider only ever echoes back `code`/`state`, nothing else) — it
 *   travels encoded inside `state` instead, decoded by
 *   SocialOAuthConnectService before it resolves and enters that tenant's
 *   context.
 * - `v1/integrations/social/meta/data-deletion` (POST) and its `/status/:code`
 *   (GET) — called directly by Meta when a user removes/deauthorizes the
 *   app, and by that user's own browser visiting the status link Meta's
 *   response hands back — same no-Host-header reasoning, and genuinely no
 *   tenant context at all (MetaDataDeletionService never resolves one; see
 *   its own comment on why there's nothing tenant-scoped to delete).
 * - `v1/billing/public/{*path}` — called directly by discuva-web, a separate
 *   marketing site with no tenant subdomain in its Host header at all, same
 *   no-Host-header reasoning as the webhook excludes above.
 * - `/`, `docs`, `health` — @Version(VERSION_NEUTRAL) routes in
 *   AppController, hit by infra health checks against the bare host with
 *   no tenant subdomain at all — no `v1/` prefix on these specifically
 *   because VERSION_NEUTRAL means they're registered without one.
 *
 * The `v1/` prefix matters and isn't optional: NestJS's URI versioning adds
 * it to the routes it registers, but middleware exclude patterns match the
 * raw incoming request path, which includes it. Confirmed empirically —
 * `platform/{*path}` (no prefix) silently failed to exclude
 * `/v1/platform/auth/login`, 404ing it exactly like a real tenant route.
 */
@Module({
  imports: [
    TypeOrmModule.forFeature([
      Tenant,
      TenantAssetOverride,
      TenantOnboardingEvent,
      TenantReport,
      // Read-only here — just to find who to email when a signup needs
      // approval (TenantProvisioningService.holdForApproval). Registering
      // the entities directly avoids importing PlatformAdminModule wholesale
      // (which itself imports TenantModule — would be circular); the same
      // "own repository registration rather than fight the DI graph"
      // reasoning PlatformTenantService already uses for its JwtService.
      PlatformAdmin,
      PlatformAdminRole,
    ]),
    BullModule.registerQueue({ name: TENANT_PROVISIONING_QUEUE }),
    BullModule.registerQueue({ name: ACCOUNT_FILE_CLEANUP_QUEUE }),
    // Independent registration from AuthModule's own (same jwtConfig/
    // refreshJwtConfig factories, same secrets) — TenantMiddleware needs to
    // verify a JWT's tenant claim itself, before any guard runs, so it
    // can't just depend on AuthModule's AuthGuard/strategies having already
    // done that. Importing AuthModule wholesale here would risk a circular
    // dependency for no benefit; this is the same "any module can
    // independently register the same JwtModule config" pattern
    // JwtStrategy already relies on.
    JwtModule.registerAsync(jwtConfig.asProvider()),
    ConfigModule.forFeature(refreshJwtConfig),
  ],
  controllers: [
    TenantInfoController,
    SignupController,
    AdminVerificationController,
  ],
  providers: [
    AccountFileCleanupProcessor,
    TenantReportService,
    AccountLifecycleScheduler,
    TenantDeletionService,
    ChurchRequestService,
    TenantMiddleware,
    TenantProvisioningService,
    TenantAssetService,
    TenantProfileService,
    TenantProvisioningProcessor,
    FounderWelcomeEmailScheduler,
  ],
  exports: [
    TenantDeletionService,
    TenantMiddleware,
    TenantProvisioningService,
    ChurchRequestService,
    TenantReportService,
  ],
})
export class TenantModule implements NestModule {
  configure(consumer: MiddlewareConsumer): void {
    consumer
      .apply(TenantMiddleware)
      .exclude(
        // `{*path}` (path-to-regexp v8's named-wildcard syntax), not the
        // legacy `(.*)` glob — every `(.*)` in this list used to be
        // auto-converted with just a warning ("LegacyRouteConverter"), until
        // the data-deletion exclude below proved that auto-conversion isn't
        // reliable: a `(.*)` concatenated directly onto a literal segment
        // with no separating slash threw a hard PathError and crashed the
        // whole app on boot in the deployed environment, even though this
        // exact package version tolerates it fine locally. Converting every
        // instance here rather than leaving the ones that happen to still
        // "only warn" — that warning is exactly what the crashing one also
        // gave, right before it.
        { path: 'v1/platform/{*path}', method: RequestMethod.ALL },
        { path: 'v1/signup', method: RequestMethod.ALL },
        // Polled by a caller that just signed up, possibly before ever
        // resolving to this tenant's own subdomain (e.g. from a marketing
        // site) — same reasoning as v1/signup itself, and an exact-path
        // exclude doesn't cover this distinct sub-path.
        { path: 'v1/signup/:tenantId/status', method: RequestMethod.GET },
        { path: 'v1/signup/confirm', method: RequestMethod.POST },
        { path: 'v1/signup/settings', method: RequestMethod.GET },
        { path: 'v1/signup/subdomain-availability', method: RequestMethod.GET },
        {
          path: 'v1/signup/:tenantId/resend-confirmation',
          method: RequestMethod.POST,
        },
        { path: 'v1/integrations/youtube/callback', method: RequestMethod.ALL },
        { path: 'v1/webhooks/billing', method: RequestMethod.ALL },
        { path: 'v1/webhooks/giving/{*path}', method: RequestMethod.ALL },
        // Ticket payments, same reasoning as giving: only :tenantId says which church.
        { path: 'v1/webhooks/tickets/{*path}', method: RequestMethod.ALL },
        {
          path: 'v1/integrations/social/:platform/oauth/callback',
          method: RequestMethod.GET,
        },
        // Two exact/named-param entries rather than one wildcard — the
        // route shape here doesn't share a common prefix segment the way
        // the `{*path}` ones above do (POST .../data-deletion vs. GET
        // .../data-deletion/status/:code), so there's nothing a wildcard
        // buys over just listing both.
        {
          path: 'v1/integrations/social/meta/data-deletion',
          method: RequestMethod.POST,
        },
        {
          path: 'v1/integrations/social/meta/data-deletion/status/:code',
          method: RequestMethod.GET,
        },
        // Called by discuva-web, a separate marketing site with no tenant
        // subdomain in its Host header at all — same no-Host-header
        // reasoning as the excludes above.
        { path: 'v1/billing/public/{*path}', method: RequestMethod.ALL },
        // Discover is the public directory across churches, served to discuva-web.
        { path: 'v1/discover', method: RequestMethod.GET },
        { path: 'v1/discover/{*path}', method: RequestMethod.ALL },
        { path: '/', method: RequestMethod.GET },
        { path: 'docs', method: RequestMethod.GET },
        { path: 'health', method: RequestMethod.GET },
        { path: 'health/deep', method: RequestMethod.GET },
      )
      .forRoutes('*');
  }
}
