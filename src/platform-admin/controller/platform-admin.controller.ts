import {
  TenantListQueryDto,
  TenantLookupQueryDto,
} from '../dto/tenant-list-query.dto';
import { ProtectedNameService } from '../../protected-name/protected-name.service';
import { PhotoRemovalService } from '../../discuva-account/service/photo-removal.service';
import { SaveProtectedNameDto } from '../../protected-name/protected-name.dto';
import { TenantReportService } from '../../tenant/service/tenant-report.service';
import { VerificationDecisionDto } from '../../tenant/dto/signup.dto';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Query,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Request,
  Res,
  UseGuards,
  ParseEnumPipe,
} from '@nestjs/common';
import { Response } from 'express';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import {
  TwoFactorCodeDto,
  TwoFactorLoginDto,
} from '../../utility/two-factor/two-factor.dto';
import { setRememberedDeviceCookie } from '../../utility/two-factor/remembered-device-cookie';
import { PlatformAdminGuard } from '../guard/platform-admin.guard';
import { PlatformAdminRefreshJwtAuthGuard } from '../guard/platform-admin-refresh-jwt-auth.guard';
import { PLATFORM_REFRESH_COOKIE_NAME } from '../strategy/platform-admin-refresh-jwt.strategy';
import { Public } from '../../auth/decorator/public.decorator';
import { RequiresPlatformPermission } from '../decorator/requires-platform-permission.decorator';
import { CurrentPlatformAdmin } from '../decorator/current-platform-admin.decorator';
import { PlatformAdminAuth } from '../interface/platform-admin-auth.interface';
import {
  PlatformAdminPermission,
  PlatformAdminPermissionGroups,
} from '../enum/platform-admin-permission.enum';
import { PlatformAdminAuthService } from '../service/platform-admin-auth.service';
import { PlatformTenantService } from '../service/platform-tenant.service';
import { PlatformPlanService } from '../service/platform-plan.service';
import { PlatformCapabilityService } from '../service/platform-capability.service';
import { PlatformCommunicationProviderService } from '../service/platform-communication-provider.service';
import { PlatformSocialAppService } from '../service/platform-social-app.service';
import { PlatformGivingProviderService } from '../service/platform-giving-provider.service';
import { PlatformPaymentProviderService } from '../service/platform-payment-provider.service';
import { TenantBroadcastService } from '../service/tenant-broadcast.service';
import { PlatformSettingsService } from '../service/platform-settings.service';
import { AccountTypeAdminService } from '../../account-type/account-type-admin.service';
import { UpdateAccountTypeDto } from '../../account-type/account-type.dto';
import { OrganisationTypeEnum } from '../../tenant/enum/organisation-type.enum';
import { PlatformAdminLoginDto } from '../dto/platform-admin-login.dto';
import {
  PlatformAdminForgotPasswordDto,
  PlatformAdminResetPasswordDto,
} from '../dto/platform-admin-password-reset.dto';
import { CreateTenantDto } from '../dto/create-tenant.dto';
import { UpdateTenantDto } from '../dto/update-tenant.dto';
import { SuspendTenantDto } from '../dto/suspend-tenant.dto';
import { ChangeTenantPlanDto } from '../dto/change-tenant-plan.dto';
import { ApplyDiscountDto } from '../dto/apply-discount.dto';
import { SetTenantModuleOverrideDto } from '../dto/set-tenant-module-override.dto';
import { SetModuleRolloutDto } from '../dto/set-module-rollout.dto';
import { CreatePlanDto } from '../dto/create-plan.dto';
import { UpdatePlanDto } from '../dto/update-plan.dto';
import { RegisterCommunicationProviderDto } from '../dto/register-communication-provider.dto';
import { SetCommunicationProviderActiveDto } from '../dto/set-communication-provider-active.dto';
import { RegisterSocialPlatformAppDto } from '../dto/register-social-platform-app.dto';
import { SetSocialPlatformAppActiveDto } from '../dto/set-social-platform-app-active.dto';
import { RefundCheckoutSessionDto } from '../dto/refund-checkout-session.dto';
import { BroadcastDto } from '../dto/broadcast.dto';
import { RegisterGivingProviderDto } from '../dto/register-giving-provider.dto';
import { SetGivingProviderActiveDto } from '../dto/set-giving-provider-active.dto';
import { SetPaymentProviderActiveDto } from '../dto/set-payment-provider-active.dto';
import { UpdatePlatformSettingDto } from '../dto/platform-setting.dto';
import { PlatformSettingKey } from '../enum/platform-setting-key.enum';
import { DiscoverQueueService } from '../../discover/service/discover-queue.service';
import {
  KNOWN_SOCIAL_SCOPES,
  SCOPE_SEPARATOR,
} from '../constant/known-social-scopes.constant';
import { CheckoutService } from '../../billing/service/checkout.service';
import { SocialPlatform } from '../../social-media/enum/social-media.enum';
import { ChangeTenantAddressDto } from '../dto/change-tenant-address.dto';

// Route shapes match MULTI_TENANT_MIGRATION.md §4.10's capability list.
//
// @Public() at class level is load-bearing, not decorative: AuthModule
// registers JwtAuthGuard as a global APP_GUARD, which runs on every route
// regardless of any @UseGuards() also applied at the controller/handler
// level (global guards always run in addition to, never instead of,
// per-route ones). Without @Public() here, every /platform/* route would
// first be checked against a TENANT jwt that a platform admin never has,
// and reject before PlatformAdminGuard ever got a chance to run — confirmed
// this empirically (every route, including login, 401'd until this was
// added). @Public() only skips the global JwtAuthGuard; PlatformAdminGuard
// below still runs and is what actually protects everything but login.
@Public()
@Controller('platform')
export class PlatformAdminController {
  constructor(
    private readonly discover: DiscoverQueueService,
    private readonly tenantReports: TenantReportService,
    private readonly platformAdminAuthService: PlatformAdminAuthService,
    private readonly tenantService: PlatformTenantService,
    private readonly planService: PlatformPlanService,
    private readonly capabilityService: PlatformCapabilityService,
    private readonly communicationProviderService: PlatformCommunicationProviderService,
    private readonly socialAppService: PlatformSocialAppService,
    private readonly givingProviderService: PlatformGivingProviderService,
    private readonly paymentProviderService: PlatformPaymentProviderService,
    private readonly checkoutService: CheckoutService,
    private readonly tenantBroadcastService: TenantBroadcastService,
    private readonly platformSettingsService: PlatformSettingsService,
    private readonly accountTypeAdmin: AccountTypeAdminService,
    private readonly protectedNames: ProtectedNameService,
    private readonly configService: ConfigService,
    private readonly photoRemovals: PhotoRemovalService,
  ) {}

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('auth/login')
  async login(
    @Body() dto: PlatformAdminLoginDto,
    @Res({ passthrough: true }) res: Response,
    @Request() req?: any,
  ) {
    const result = await this.platformAdminAuthService.login(
      dto.email,
      dto.password,
      req?.cookies,
    );
    if ('challengeToken' in result) return result;
    const { refreshToken, ...body } = result;
    this.setRefreshCookie(res, refreshToken);
    return body;
  }

  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @UseGuards(PlatformAdminGuard)
  @HttpCode(HttpStatus.OK)
  @Post('auth/2fa/enable')
  async enableTwoFactor(
    @Body() dto: TwoFactorCodeDto,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { refreshToken, ...body } =
      await this.platformAdminAuthService.enableTwoFactor(admin.id, dto.code);
    this.setRefreshCookie(res, refreshToken);
    return body;
  }

  // Second sign-in step. Attempts are also limited per admin in the service.
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('auth/2fa/verify')
  async verifyTwoFactor(
    @Body() dto: TwoFactorLoginDto,
    @Res({ passthrough: true }) res: Response,
  ) {
    const { refreshToken, deviceCookie, ...body } =
      await this.platformAdminAuthService.completeTwoFactorLogin(
        dto.challengeToken,
        dto.code,
        dto.rememberDevice,
      );
    this.setRefreshCookie(res, refreshToken);
    if (deviceCookie) {
      setRememberedDeviceCookie(
        res,
        deviceCookie,
        this.isSecureEnv(),
        '/v1/platform/auth',
      );
    }
    return body;
  }

  // No @Public() needed beyond the class-level one — PlatformAdminRefreshJwtAuthGuard
  // validates the refresh cookie itself, a completely separate check from
  // PlatformAdminGuard's access-token validation.
  @HttpCode(HttpStatus.OK)
  @UseGuards(PlatformAdminRefreshJwtAuthGuard)
  @Post('auth/refresh')
  async refresh(
    @Request() req: any,
    @Res({ passthrough: true }) res: Response,
  ) {
    const admin: PlatformAdminAuth = req.user;
    const { refreshToken, ...body } =
      await this.platformAdminAuthService.refreshAccessToken(admin.id);
    this.setRefreshCookie(res, refreshToken);
    return body;
  }

  @HttpCode(HttpStatus.NO_CONTENT)
  @Post('auth/logout')
  async logout(@Res({ passthrough: true }) res: Response): Promise<void> {
    this.clearRefreshCookie(res);
  }

  private isSecureEnv(): boolean {
    return this.configService.get<string>('NODE_ENV') !== 'development';
  }

  private setRefreshCookie(res: Response, token: string): void {
    const secure = this.isSecureEnv();
    const expiry =
      this.configService.get<string>('PLATFORM_ADMIN_REFRESH_JWT_EXPIRY_IN') ??
      '7d';
    const match = /^(\d+)([smhd])$/i.exec(expiry);
    const units: Record<string, number> = {
      s: 1_000,
      m: 60_000,
      h: 3_600_000,
      d: 86_400_000,
    };
    const maxAge = match
      ? Number.parseInt(match[1], 10) * (units[match[2].toLowerCase()] ?? 0)
      : 7 * 86_400_000;

    res.cookie(PLATFORM_REFRESH_COOKIE_NAME, token, {
      httpOnly: true,
      secure,
      sameSite: secure ? 'none' : 'lax',
      path: '/v1/platform/auth',
      maxAge,
    });
  }

  private clearRefreshCookie(res: Response): void {
    const secure = this.isSecureEnv();
    res.clearCookie(PLATFORM_REFRESH_COOKIE_NAME, {
      httpOnly: true,
      secure,
      sameSite: secure ? 'none' : 'lax',
      path: '/v1/platform/auth',
    });
  }

  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('auth/forgot-password')
  async forgotPassword(@Body() dto: PlatformAdminForgotPasswordDto) {
    await this.platformAdminAuthService.forgotPassword(dto.email);
    return {
      message:
        'If an account exists for this email, a reset code has been sent.',
    };
  }

  // Also how a newly-onboarded platform admin sets their initial password —
  // see PlatformAdminManagementService.create().
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('auth/reset-password')
  async resetPassword(@Body() dto: PlatformAdminResetPasswordDto) {
    await this.platformAdminAuthService.resetPassword(dto);
    return { message: 'Password reset successfully. You can now log in.' };
  }

  // No @RequiresPlatformPermission — this is metadata (the permission
  // catalog itself), not data gated behind a permission. Any authenticated
  // platform admin needs this to render a role editor, whether or not they
  // themselves hold PLATFORM_ADMINS_WRITE. Single source of truth for the
  // frontend role-editor's permission list — see
  // PlatformAdminPermissionGroups' own doc comment for why this replaced a
  // hand-copied frontend constant (it silently drifted out of sync as
  // permissions were added over time).
  @UseGuards(PlatformAdminGuard)
  @Get('permissions/groups')
  getPermissionGroups() {
    return PlatformAdminPermissionGroups;
  }

  // People whose profile photo admins keep removing, past the console's threshold.
  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('photo-reports')
  photoReports() {
    return this.photoRemovals.reports();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('tenants')
  async listTenants(@Query() query: TenantListQueryDto) {
    return this.tenantService.listTenants(query);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('tenants/lookup')
  lookupTenants(@Query() query: TenantLookupQueryDto) {
    return this.tenantService.lookupTenants(query.search, query.ids);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('tenants/:id')
  getTenant(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenantService.getTenant(id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Post('tenants')
  async provisionTenant(
    @Body() dto: CreateTenantDto,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.tenantService.createTenant(dto, admin.id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('tenants/:id/onboarding-events')
  async getOnboardingEvents(@Param('id') id: string) {
    return this.tenantService.getOnboardingEvents(id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('tenants/:id/admins')
  async getTenantAdminContacts(@Param('id') id: string) {
    return this.tenantService.getTenantAdminContacts(id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Patch('tenants/:id')
  async updateTenant(@Param('id') id: string, @Body() dto: UpdateTenantDto) {
    return this.tenantService.updateTenant(id, dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Patch('tenants/:id/suspend')
  async suspendTenant(@Param('id') id: string, @Body() dto: SuspendTenantDto) {
    return this.tenantService.suspendTenant(id, dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Patch('tenants/:id/plan')
  async changeTenantPlan(
    @Param('id') id: string,
    @Body() dto: ChangeTenantPlanDto,
  ) {
    return this.tenantService.changeTenantPlan(id, dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Patch('tenants/:id/discount')
  async applyDiscount(@Param('id') id: string, @Body() dto: ApplyDiscountDto) {
    return this.tenantService.applyDiscount(id, dto);
  }

  // Manual per-tenant module access override — independent of this
  // tenant's billing plan (see ModuleEnabledGuard/Tenant.moduleOverrides).
  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Patch('tenants/:id/module-overrides')
  async setTenantModuleOverride(
    @Param('id') id: string,
    @Body() dto: SetTenantModuleOverrideDto,
  ) {
    return this.tenantService.setModuleOverride(id, dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Delete('tenants/:id/discount')
  async removeDiscount(@Param('id') id: string) {
    return this.tenantService.removeDiscount(id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_DELETE)
  @Delete('tenants/:id')
  async deleteTenant(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    await this.tenantService.deleteTenant(id, admin.id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('tenants/:id/request-review')
  getRequestReview(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenantService.getRequestReview(id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Patch('tenants/:id/verification')
  decideVerification(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: VerificationDecisionDto,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.tenantService.decideVerification(
      id,
      dto.approved,
      admin.id,
      dto.note,
    );
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('tenant-reports')
  listTenantReports() {
    return this.tenantReports.listOpen();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Patch('tenant-reports/:id/reviewed')
  markTenantReportReviewed(@Param('id', ParseUUIDPipe) id: string) {
    return this.tenantReports.markReviewed(id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Patch('tenants/:id/address')
  changeTenantAddress(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ChangeTenantAddressDto,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.tenantService.changeAddress(id, dto, admin.id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Patch('tenants/:id/approve')
  async approveTenant(
    @Param('id') id: string,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.tenantService.approveTenant(id, admin.id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_IMPERSONATE)
  @Post('tenants/:id/impersonate')
  async impersonateTenant(@Param('id') id: string) {
    return this.tenantService.impersonateTenant(id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.PLANS_READ)
  @Get('plans')
  async listPlans() {
    return this.planService.listPlans();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.PLANS_READ)
  @Get('capabilities')
  listCapabilities() {
    return this.capabilityService.list();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.PLANS_WRITE)
  @Post('plans')
  async createPlan(@Body() dto: CreatePlanDto) {
    return this.planService.createPlan(dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.PLANS_WRITE)
  @Patch('plans/:id')
  async updatePlan(@Param('id') id: string, @Body() dto: UpdatePlanDto) {
    return this.planService.updatePlan(id, dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('subscriptions')
  async listSubscriptions() {
    return this.planService.listSubscriptions();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(
    PlatformAdminPermission.COMMUNICATION_PROVIDERS_READ,
  )
  @Get('communication-providers')
  async listCommunicationProviders() {
    return this.communicationProviderService.listProviders();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(
    PlatformAdminPermission.COMMUNICATION_PROVIDERS_WRITE,
  )
  @Post('communication-providers')
  async registerCommunicationProvider(
    @Body() dto: RegisterCommunicationProviderDto,
  ) {
    return this.communicationProviderService.registerProvider(dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(
    PlatformAdminPermission.COMMUNICATION_PROVIDERS_WRITE,
  )
  @Patch('communication-providers/:id')
  async setCommunicationProviderActive(
    @Param('id') id: string,
    @Body() dto: SetCommunicationProviderActiveDto,
  ) {
    return this.communicationProviderService.setActive(id, dto.isActive);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(
    PlatformAdminPermission.COMMUNICATION_PROVIDERS_READ,
  )
  @Get('tenants/:id/communication-providers')
  async getTenantCommunicationProviders(@Param('id') id: string) {
    return this.communicationProviderService.getTenantProviders(id);
  }

  // No @RequiresPlatformPermission — metadata needed to render the
  // register-app form's scope picker, same reasoning as
  // getPermissionGroups() above. Merges KNOWN_SOCIAL_SCOPES with
  // SCOPE_SEPARATOR per platform so the frontend doesn't hardcode either.
  @UseGuards(PlatformAdminGuard)
  @Get('social-media-apps/scope-catalog')
  getSocialMediaScopeCatalog() {
    return Object.fromEntries(
      Object.entries(KNOWN_SOCIAL_SCOPES).map(([platform, scopes]) => [
        platform,
        {
          scopes,
          separator: SCOPE_SEPARATOR[platform as SocialPlatform] ?? ' ',
        },
      ]),
    );
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.SOCIAL_MEDIA_APPS_READ)
  @Get('social-media-apps')
  async listSocialPlatformApps() {
    return this.socialAppService.listApps();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.SOCIAL_MEDIA_APPS_WRITE)
  @Post('social-media-apps')
  async registerSocialPlatformApp(@Body() dto: RegisterSocialPlatformAppDto) {
    return this.socialAppService.upsertApp(dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.SOCIAL_MEDIA_APPS_WRITE)
  @Patch('social-media-apps/:platform')
  async setSocialPlatformAppActive(
    @Param('platform') platform: SocialPlatform,
    @Body() dto: SetSocialPlatformAppActiveDto,
  ) {
    return this.socialAppService.setActive(platform, dto.isActive);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.SOCIAL_MEDIA_APPS_WRITE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Delete('social-media-apps/:platform')
  async deleteSocialPlatformApp(@Param('platform') platform: SocialPlatform) {
    await this.socialAppService.deleteApp(platform);
  }

  // The single control surface for the Social Media rollout — see
  // PlatformTenantService.setSocialMediaRollout()'s comment. Read/write
  // permissions mirror the Social Media Apps ones since this lives on the
  // same admin page.
  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.SOCIAL_MEDIA_APPS_READ)
  @Get('social-media/rollout')
  async getSocialMediaRollout() {
    return this.tenantService.getSocialMediaRollout();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.SOCIAL_MEDIA_APPS_WRITE)
  @Put('social-media/rollout')
  async setSocialMediaRollout(@Body() dto: SetModuleRolloutDto) {
    return this.tenantService.setSocialMediaRollout(dto);
  }

  // Same rollout mechanism as Social Media above, for the Pages module's
  // own early-access rollout — gated by its own dedicated permission,
  // mirroring SOCIAL_MEDIA_APPS_READ/WRITE exactly (previously reused
  // TENANTS_READ/WRITE, which left Pages with no distinct checkbox on the
  // Admin Roles screen and coupled it to full Tenants access — see
  // SplitPagesRolloutPermission migration for the backfill that keeps
  // existing roles' access unchanged across this split).
  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.PAGES_READ)
  @Get('pages/rollout')
  async getPagesRollout() {
    return this.tenantService.getPagesRollout();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.PAGES_WRITE)
  @Put('pages/rollout')
  async setPagesRollout(@Body() dto: SetModuleRolloutDto) {
    return this.tenantService.setPagesRollout(dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('tenants/:id/billing-sessions')
  async listTenantBillingSessions(@Param('id') id: string) {
    return this.checkoutService.listCheckoutSessions(id);
  }

  // Giving-checkout is money the tenant receives directly (not platform
  // revenue), but it's still a billing/money concern from the platform's
  // support perspective — reuses BILLING_READ/BILLING_WRITE rather than
  // adding a new permission pair, same reasoning as the tenant-lookup route
  // below already established.
  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('giving-providers')
  async listGivingProviders() {
    return this.givingProviderService.listProviders();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_WRITE)
  @Post('giving-providers')
  async registerGivingProvider(@Body() dto: RegisterGivingProviderDto) {
    return this.givingProviderService.registerProvider(dto);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_WRITE)
  @Patch('giving-providers/:id')
  async setGivingProviderActive(
    @Param('id') id: string,
    @Body() dto: SetGivingProviderActiveDto,
  ) {
    return this.givingProviderService.setActive(id, dto.isActive);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('tenants/:id/giving-providers')
  async getTenantGivingProviders(@Param('id') id: string) {
    return this.givingProviderService.getTenantGivingProviders(id);
  }

  // Subscription-billing vendors (paystack/flutterwave/kora) — same
  // BILLING_READ/BILLING_WRITE reuse as giving providers, same reasoning.
  // No register route: these are hard-coded IPaymentProvider classes wired
  // in BillingModule, not arbitrary BYOK entries.
  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('payment-providers')
  async listPaymentProviders() {
    return this.paymentProviderService.listProviders();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_WRITE)
  @Patch('payment-providers/:id')
  async setPaymentProviderActive(
    @Param('id') id: string,
    @Body() dto: SetPaymentProviderActiveDto,
  ) {
    return this.paymentProviderService.setActive(id, dto.isActive);
  }

  // Support action — refund a specific completed checkout. Does not
  // automatically reverse the tenant-facing effect (plan upgrade) — see
  // CheckoutService.refundCheckoutSession for why.
  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_WRITE)
  @Post('billing-sessions/:sessionId/refund')
  async refundCheckoutSession(
    @Param('sessionId') sessionId: string,
    @Body() dto: RefundCheckoutSessionDto,
  ) {
    return this.checkoutService.refundCheckoutSession(
      sessionId,
      dto.amountCents,
    );
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('settings')
  async listPlatformSettings() {
    return this.platformSettingsService.findAll();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_WRITE)
  @HttpCode(HttpStatus.OK)
  @Patch('settings/:key')
  async updatePlatformSetting(
    @Param('key') key: PlatformSettingKey,
    @Body() dto: UpdatePlatformSettingDto,
  ) {
    const before =
      key === PlatformSettingKey.DISCOVER_MODE
        ? await this.platformSettingsService.getNumber(key)
        : 0;
    const saved = await this.platformSettingsService.upsert(key, dto);
    if (key === PlatformSettingKey.DISCOVER_MODE)
      await this.discover.switchChanged(before, dto.value);
    return saved;
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('account-types')
  listAccountTypes() {
    return this.accountTypeAdmin.listForConsole();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('account-types/:type/changes')
  accountTypeChanges(
    @Param('type', new ParseEnumPipe(OrganisationTypeEnum))
    type: OrganisationTypeEnum,
  ) {
    return this.accountTypeAdmin.recentChanges(type);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_WRITE)
  @HttpCode(HttpStatus.OK)
  @Patch('account-types/:type')
  updateAccountType(
    @Param('type', new ParseEnumPipe(OrganisationTypeEnum))
    type: OrganisationTypeEnum,
    @Body() dto: UpdateAccountTypeDto,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.accountTypeAdmin.update(type, dto, admin.id);
  }

  // Reference data staff control, so the full list.
  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('protected-names')
  listProtectedNames() {
    return this.protectedNames.list();
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Post('protected-names')
  createProtectedName(
    @Body() dto: SaveProtectedNameDto,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.protectedNames.create(dto, admin.id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @Patch('protected-names/:id')
  updateProtectedName(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: SaveProtectedNameDto,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.protectedNames.update(id, dto, admin.id);
  }

  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @HttpCode(HttpStatus.NO_CONTENT)
  @Delete('protected-names/:id')
  removeProtectedName(@Param('id', ParseUUIDPipe) id: string) {
    return this.protectedNames.remove(id);
  }

  // Plain text only, not raw HTML — see BroadcastDto's own comment and
  // TenantBroadcastService.plainTextToHtml for why. One email per tenant's
  // oldest active admin, never a single batched call — see
  // TenantBroadcastService's class comment for the privacy reasoning.
  @UseGuards(PlatformAdminGuard)
  @RequiresPlatformPermission(PlatformAdminPermission.BROADCAST_WRITE)
  @Post('broadcast')
  async broadcastToTenants(@Body() dto: BroadcastDto) {
    return this.tenantBroadcastService.broadcastPlainTextToAllTenantAdmins(
      dto.subject,
      dto.message,
    );
  }
}
