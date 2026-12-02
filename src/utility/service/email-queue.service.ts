import { AccountTypeService } from '../../account-type/account-type.service';
import {
  WordingRule,
  applyWordingAround,
  applyWordingToHtml,
} from '../../account-type/apply-wording';
import { TenantVerificationService } from './tenant-verification.service';
import { EmailAllowanceService } from './email-allowance.service';
import { NotificationUsageService } from './notification-usage.service';
import { fetchLogoBytes, fitLogo, measureLogo } from '../util/logo-size';
import { churchThemeColors } from '../../tenant/constants/church-theme-palette';
import { Injectable, Logger } from '@nestjs/common';
import { InjectQueue } from '@nestjs/bull';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { Queue } from 'bull';
import { DataSource, Repository } from 'typeorm';
import * as path from 'node:path';
import * as fs from 'node:fs';
import * as Handlebars from 'handlebars';
import { ConfigService } from '@nestjs/config';
import { ClsService } from 'nestjs-cls';
import {
  EmailAttachment,
  EmailJobData,
  EmailRoute,
} from '../processor/email.processor';
import { EmailCategory } from '../email-provider/email-category.enum';
import { EmailCategorySettingsService } from '../../email-category-settings/service/email-category-settings.service';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { buildJobEnvelope } from '../../tenant/utility/job-envelope';
import { CacheService } from './cache.service';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { buildAdminUrl, buildTenantUrl } from '../../tenant/utility/tenant-url';
import {
  EMAIL_CATALOGUE,
  EmailWording,
  isCatalogueEmail,
  renderCatalogueEmail,
  renderInLayout,
  usesSharedLayout,
} from '../../notification-catalogue/email-catalogue';
import { NotificationTemplateService } from '../../notification-catalogue/service/notification-template.service';
import { NotificationRecipientService } from '../../notification-catalogue/service/notification-recipient.service';
import { needsRecipient } from '../../notification-catalogue/recipient';
import { queryTenant } from '../../tenant/utility/query-tenant';
import { MUTABLE_CATEGORIES } from '../../notification-preferences/constant/member-notification-choices.constant';
import { withNetworkBranding } from '../../tenant/util/network-branding';

// The church's theme for the email layout: brand_color (header, buttons, links) and soft_color (highlight boxes).
function themeVars(preset: string | null): Record<string, string> {
  const { brand, accent, tint } = churchThemeColors(preset);
  return { brand_color: brand, accent_color: accent, soft_color: tint };
}

// A church's logo rarely changes; re-measured daily, or sooner when its URL changes (new upload).
const LOGO_SIZE_TTL_SECONDS = 24 * 60 * 60;

@Injectable()
export class EmailQueueService {
  private readonly logger = new Logger(EmailQueueService.name);
  private readonly cacheTtl: number;

  constructor(
    @InjectQueue('email') private readonly emailQueue: Queue<EmailJobData>,
    private readonly config: ConfigService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly cacheService: CacheService,
    @InjectRepository(Tenant)
    private readonly tenantRepository: Repository<Tenant>,
    private readonly emailCategorySettingsService: EmailCategorySettingsService,
    private readonly notificationTemplates: NotificationTemplateService,
    private readonly recipients: NotificationRecipientService,
    private readonly allowance: EmailAllowanceService,
    private readonly usage: NotificationUsageService,
    private readonly accountTypes: AccountTypeService,
    private readonly verification: TenantVerificationService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {
    this.cacheTtl = this.config.get<number>('CACHE_TTL_REFERENCE_SECONDS', 300);
  }

  // For callers that don't wait on the queue, so a Redis or database error is logged, not left unhandled.
  readonly logFailure = (err: Error): void => {
    this.logger.error(`Email not queued: ${err?.message ?? err}`);
  };

  async queueEmail(
    to: string | string[],
    subject: string,
    html: string,
    cc?: string | string[],
    attachments?: EmailAttachment[],
    category?: EmailCategory,
    route?: EmailRoute,
  ): Promise<string> {
    const recipients = Array.isArray(to) ? to.length : 1;
    // Switched off first, so an email nobody will get doesn't use up the daily limit.
    if (category && !(await this.isCategoryEnabled(category))) {
      this.logger.debug(
        `Email suppressed (category ${category} disabled): "${subject}"`,
      );
      this.usage.record('email', category, 'off', recipients);
      return '';
    }
    if (category && !(await this.allowance.allows(category, recipients))) {
      this.logger.debug(`Email suppressed (daily limit): "${subject}"`);
      this.usage.record('email', category, 'limited', recipients);
      return '';
    }
    if (category && MUTABLE_CATEGORIES.has(category)) {
      const wanted = await this.withoutMutedRecipients(to, category);
      if (!wanted) {
        this.logger.debug(
          `Email suppressed (recipient turned ${category} off): "${subject}"`,
        );
        return '';
      }
      to = wanted;
    }
    const job = await this.emailQueue.add(
      'send',
      {
        to,
        cc,
        subject,
        html,
        attachments,
        category,
        route,
        ...buildJobEnvelope(this.cls),
      },
      {
        attempts: 5,
        backoff: { type: 'fixed', delay: 5000 },
        removeOnComplete: true,
        removeOnFail: false,
      },
    );
    this.logger.debug(
      `Email queued: "${subject}" to ${Array.isArray(to) ? to.join(', ') : to} (job ${job.id})`,
    );
    return String(job.id);
  }

  async queueEmailWithTemplate(
    to: string | string[],
    subject: string,
    templateName: string,
    templateData: Record<string, any>,
    cc?: string | string[],
    category?: EmailCategory,
    route?: EmailRoute,
  ): Promise<string> {
    try {
      const rendered = await this.renderTemplate(
        templateName,
        subject,
        templateData,
        to,
      );
      return this.queueEmail(
        to,
        rendered.subject,
        rendered.html,
        cc,
        undefined,
        category,
        route,
      );
    } catch (error) {
      this.logger.error(`Failed to read template ${templateName}: ${error}`);
      throw error;
    }
  }

  async queueEmailWithTemplateAndAttachments(
    to: string | string[],
    subject: string,
    templateName: string,
    templateData: Record<string, any>,
    attachments: Array<{ filename: string; content: Buffer }>,
    cc?: string | string[],
    category?: EmailCategory,
  ): Promise<string> {
    try {
      const rendered = await this.renderTemplate(
        templateName,
        subject,
        templateData,
        to,
      );
      const emailAttachments: EmailAttachment[] = attachments.map((a) => ({
        filename: a.filename,
        content: a.content.toString('base64'),
        encoding: 'base64',
      }));
      return this.queueEmail(
        to,
        rendered.subject,
        rendered.html,
        cc,
        emailAttachments,
        category,
      );
    } catch (error) {
      this.logger.error(`Failed to read template ${templateName}: ${error}`);
      throw error;
    }
  }

  async getQueueSize(): Promise<number> {
    return this.emailQueue.count();
  }

  async getStats(): Promise<{
    waiting: number;
    active: number;
    completed: number;
    failed: number;
    delayed: number;
  }> {
    return this.emailQueue.getJobCounts();
  }

  // Drops addresses whose member turned this kind of notification off; null when none are left.
  private async withoutMutedRecipients(
    to: string | string[],
    category: EmailCategory,
  ): Promise<string | string[] | null> {
    const addresses = Array.isArray(to) ? to : [to];
    const muted = await queryTenant<{ email: string }>(
      this.dataSource,
      this.cls.get('schemaName'),
      (schema) =>
        `SELECT LOWER(email) AS email FROM ${schema}.members WHERE LOWER(email) = ANY($1::text[]) AND $2 = ANY(muted_notifications)`,
      [addresses.map((a) => a.toLowerCase()), category],
    );
    if (!muted.length) return to;
    const off = new Set(muted.map((r) => r.email));
    const kept = addresses.filter((a) => !off.has(a.toLowerCase()));
    if (!kept.length) return null;
    return Array.isArray(to) ? kept : kept[0];
  }

  // Two independent layers: the env var is a platform-wide kill switch
  // (requires a redeploy, rarely touched), the EmailCategorySettingsService
  // check is the per-tenant override an admin can flip from the portal.
  // Either one being off suppresses the send.
  private async isCategoryEnabled(category?: EmailCategory): Promise<boolean> {
    if (!category) return true;
    const flagMap: Record<EmailCategory, string> = {
      [EmailCategory.ATTENDANCE_CHECKIN]: 'EMAIL_ATTENDANCE_CHECKIN_ENABLED',
      [EmailCategory.BIRTHDAY]: 'EMAIL_BIRTHDAY_ENABLED',
      [EmailCategory.EVENT_REMINDER]: 'EMAIL_EVENT_REMINDER_ENABLED',
      [EmailCategory.PRAYER_REMINDER]: 'EMAIL_PRAYER_REMINDER_ENABLED',
      [EmailCategory.FOLLOW_UP]: 'EMAIL_FOLLOW_UP_ENABLED',
      [EmailCategory.ASSET_ALERTS]: 'EMAIL_ASSET_ALERTS_ENABLED',
      [EmailCategory.GIVING_RECEIPT]: 'EMAIL_GIVING_RECEIPT_ENABLED',
      [EmailCategory.FINANCE_ALERTS]: 'EMAIL_FINANCE_ALERTS_ENABLED',
      [EmailCategory.SESSION_REPORT]: 'EMAIL_SESSION_REPORT_ENABLED',
      [EmailCategory.INCIDENT_REPORT]: 'EMAIL_INCIDENT_REPORT_ENABLED',
      [EmailCategory.CHILDREN_CHURCH]: 'EMAIL_CHILDREN_CHURCH_ENABLED',
      [EmailCategory.LOGIN_ALERT]: 'EMAIL_LOGIN_ALERT_ENABLED',
      [EmailCategory.SERVICE_PROGRAMME_ASSIGNMENT]:
        'EMAIL_SERVICE_PROGRAMME_ASSIGNMENT_ENABLED',
      [EmailCategory.PASTOR_FEEDBACK]: 'EMAIL_PASTOR_FEEDBACK_ENABLED',
      [EmailCategory.MEMBERSHIP_ANNIVERSARY]:
        'EMAIL_MEMBERSHIP_ANNIVERSARY_ENABLED',
      [EmailCategory.ASSIGNMENT_REMINDER]: 'EMAIL_ASSIGNMENT_REMINDER_ENABLED',
      [EmailCategory.CLASS_SESSION_REMINDER]:
        'EMAIL_CLASS_SESSION_REMINDER_ENABLED',
      [EmailCategory.FORM_SUBMISSION]: 'EMAIL_FORM_SUBMISSION_ENABLED',
      [EmailCategory.SUNDAY_SCHOOL_QA]: 'EMAIL_SUNDAY_SCHOOL_QA_ENABLED',
      [EmailCategory.SUNDAY_SCHOOL_ATTENDANCE]:
        'EMAIL_SUNDAY_SCHOOL_ATTENDANCE_ENABLED',
      [EmailCategory.TRAINING_CLASSES]: 'EMAIL_TRAINING_CLASSES_ENABLED',
      [EmailCategory.DEPARTMENT_GOAL_ACTIVITY]:
        'EMAIL_DEPARTMENT_GOAL_ACTIVITY_ENABLED',
      [EmailCategory.EVANGELISM]: 'EMAIL_EVANGELISM_ENABLED',
      [EmailCategory.NOTES]: 'EMAIL_NOTES_ENABLED',
      [EmailCategory.BIBLE_GAMES]: 'EMAIL_BIBLE_GAMES_ENABLED',
      [EmailCategory.LIVE_SERVICE_ALERTS]: 'EMAIL_LIVE_SERVICE_ALERTS_ENABLED',
      [EmailCategory.PRAYER_REQUESTS]: 'EMAIL_PRAYER_REQUESTS_ENABLED',
      [EmailCategory.FACILITY_RENTAL]: 'EMAIL_FACILITY_RENTAL_ENABLED',
      [EmailCategory.FELLOWSHIPS]: 'EMAIL_FELLOWSHIPS_ENABLED',
      [EmailCategory.TEAM_PULSE]: 'EMAIL_TEAM_PULSE_ENABLED',
      [EmailCategory.TEAM_SPACES]: 'EMAIL_TEAM_SPACES_ENABLED',
      [EmailCategory.COMMUNITY]: 'EMAIL_COMMUNITY_ENABLED',
      [EmailCategory.SERVING_ROTA]: 'EMAIL_SERVING_ROTA_ENABLED',
    };
    if (this.config.get<boolean>(flagMap[category]) === false) return false;
    return this.emailCategorySettingsService.isEnabled(category);
  }

  // Catalogue emails use the shared layout and the church's own wording (subject included); others load their file.
  private async renderTemplate(
    templateName: string,
    subject: string,
    templateData: Record<string, any>,
    to: string | string[],
  ): Promise<{ subject: string; html: string }> {
    const rules = await this.accountWording();
    const branding = await this.resolveBrandingData();
    subject = applyWordingAround(
      subject,
      [
        ...Object.values(templateData).filter(
          (v): v is string => typeof v === 'string',
        ),
        branding.church_name,
      ],
      rules,
    );
    if (isCatalogueEmail(templateName)) {
      const wording =
        await this.notificationTemplates.resolveEmailWording(templateName);
      return renderCatalogueEmail(
        templateName,
        wording,
        templateData,
        branding,
        subject,
        await this.recipientFor(templateName, wording, templateData, to),
        false,
        rules,
      );
    }
    if (usesSharedLayout(templateName)) {
      return renderInLayout(
        templateName,
        templateData,
        branding,
        subject,
        rules,
      );
    }
    const templatePath = path.resolve(
      __dirname,
      '..',
      'templates',
      `${templateName}.html`,
    );
    const template = applyWordingToHtml(
      fs.readFileSync(templatePath, 'utf-8'),
      rules,
    );
    return {
      subject,
      html: await this.compileTemplate(template, templateData),
    };
  }

  // Wording must never stop an email: on any failure it goes out in the default words.
  private async accountWording(): Promise<WordingRule[]> {
    try {
      return await this.accountTypes.wordingFor(
        await this.verification.orgType(),
      );
    } catch (error) {
      this.logger.warn(`Using default wording: ${error}`);
      return [];
    }
  }

  // Only a single-recipient email can be personalised; a failed lookup leaves the details blank.
  private async recipientFor(
    templateName: string,
    wording: EmailWording,
    data: Record<string, any>,
    to: string | string[],
  ): Promise<Record<string, string>> {
    const addresses = [to].flat();
    if (addresses.length !== 1) return {};
    const provided = EMAIL_CATALOGUE[templateName].toVars(data);
    if (!needsRecipient(Object.values(wording), provided)) return {};
    try {
      return await this.recipients.byEmail(addresses[0]);
    } catch (error) {
      this.logger.warn(`Recipient lookup failed for ${templateName}: ${error}`);
      return {};
    }
  }

  // Branding values shared by previews and test sends of catalogue emails.
  async getBrandingData(): Promise<Record<string, string>> {
    return this.resolveBrandingData();
  }

  private async compileTemplate(
    template: string,
    data: Record<string, any>,
  ): Promise<string> {
    const brandingData = await this.resolveBrandingData();
    return Handlebars.compile(template)({ ...brandingData, ...data });
  }

  // church_name/church_address/logo_url must come from the CURRENT tenant,
  // not a single global value — this used to be computed once in the
  // constructor from process.env, which meant every tenant's emails carried
  // whichever church happened to be in .env at boot. product_name stays
  // global (it's the SaaS product name, not a per-church value).
  //
  // support_email has no env fallback (unlike the fields above) — showing a
  // wrong/generic contact address would be actively misleading, not just
  // generic, so templates gate it behind {{#if support_email}} and simply
  // omit the line when a tenant hasn't set one.
  //
  // login_url: LOGIN_URL is a bare, tenant-less base URL (discuva-member is
  // on a real wildcard — one build serves every tenant, subdomain inserted
  // at send time). admin_login_url is different: discuva-admin is a single
  // fixed host with NO wildcard (docs/MULTI_TENANT_MIGRATION.md Phase 9l),
  // so its tenant identifier travels as a `subdomain` query param instead
  // (buildAdminUrl) — discuva-admin's login form reads and pre-fills its
  // "Church Subdomain" field from it, rather than the URL's host carrying
  // it the way member's does.
  private async resolveBrandingData(): Promise<Record<string, string>> {
    const branding = await this.resolveBrandingBase();
    return { ...branding, ...(await this.logoSizeVars(branding.logo_url)) };
  }

  private async resolveBrandingBase(): Promise<Record<string, string>> {
    // With no church in context (sign-up, platform emails) it comes from the product, not any one church.
    const fallback = {
      church_name: this.config.get<string>('PRODUCT_NAME'),
      church_address: '',
      logo_url: this.config.get<string>('PRODUCT_LOGO_URL'),
      product_name: this.config.get<string>('PRODUCT_NAME'),
      login_url: this.config.get<string>('LOGIN_URL'),
      admin_login_url: this.config.get<string>('ADMIN_LOGIN_URL'),
    };

    const tenant = await this.getCurrentTenant();
    if (!tenant) {
      return { ...fallback, support_email: '', ...themeVars(null) };
    }

    return {
      church_name: tenant.name || fallback.church_name,
      church_address: tenant.address || '',
      logo_url: tenant.logoUrl || fallback.logo_url,
      product_name: fallback.product_name,
      support_email: tenant.supportEmail ?? '',
      login_url: buildTenantUrl(fallback.login_url, tenant.subdomain),
      admin_login_url: buildAdminUrl(fallback.admin_login_url, '', {
        subdomain: tenant.subdomain,
      }),
      ...themeVars(tenant.themePreset),
    };
  }
  // Exact width/height for the logo, so it fits the header tile at its own proportions in every email app
  // (Outlook ignores CSS sizing). Measured once per logo URL; blank when it can't be read, and the layout then
  // falls back to shrink-to-fit CSS.
  private async logoSizeVars(
    logoUrl: string | undefined,
  ): Promise<Record<string, string>> {
    if (!logoUrl) return {};
    const natural = await this.cacheService.getOrSet(
      `email-logo-size:${logoUrl}`,
      async () => {
        const bytes = await fetchLogoBytes(logoUrl);
        return bytes ? measureLogo(bytes) : null;
      },
      LOGO_SIZE_TTL_SECONDS,
    );
    if (!natural) return {};
    const { width, height } = fitLogo(natural);
    return { logo_width: String(width), logo_height: String(height) };
  }

  // Public escape hatch for the one call site (AuthService's session
  // security alert) that has to pick between LOGIN_URL and ADMIN_LOGIN_URL
  // itself based on which surface a session belongs to — every other caller
  // just gets both via resolveBrandingData's auto-injected login_url/
  // admin_login_url and never needs this directly.
  async resolveTenantUrl(surface: 'member' | 'admin'): Promise<string> {
    const tenant = await this.getCurrentTenant();
    if (surface === 'admin') {
      const base = this.config.get<string>('ADMIN_LOGIN_URL');
      return tenant
        ? buildAdminUrl(base, '', { subdomain: tenant.subdomain })
        : base;
    }
    const base = this.config.get<string>('LOGIN_URL');
    return tenant ? buildTenantUrl(base, tenant.subdomain) : base;
  }

  // Escape hatch for member-facing deep links that aren't the login page
  // itself (e.g. a guest's class portal link) — same subdomain-insertion as
  // resolveTenantUrl('member'), but for an arbitrary path.
  async resolveMemberUrl(path: string): Promise<string> {
    const tenant = await this.getCurrentTenant();
    const base = this.config.get<string>('LOGIN_URL');
    return tenant ? buildTenantUrl(base, tenant.subdomain, path) : base;
  }

  // Public escape hatch for the many call sites across the codebase that
  // build a plain-string email SUBJECT (not run through compileTemplate/
  // resolveBrandingData) yet still need the current tenant's real name —
  // several services used to cache CHURCH_NAME or PRODUCT_NAME once in
  // their own constructor instead, which is exactly the bug
  // resolveBrandingData's own comment already documents for template
  // bodies: it's a single global value, wrong for every tenant except
  // whichever one happened to be in .env at boot. Returns the tenant's
  // actual name (never the SaaS product name) so a subject reads "Welcome
  // to {Church} Workforce", not "Welcome to Discuva Workforce".
  async resolveChurchName(): Promise<string> {
    const tenant = await this.getCurrentTenant();
    return tenant?.name || this.config.get<string>('CHURCH_NAME');
  }

  private async getCurrentTenant(): Promise<Tenant | null> {
    const tenantId = this.cls.get('tenantId');
    if (!tenantId) return null;
    const tenant = await this.cacheService.getOrSet(
      `tenant-branding:${tenantId}`,
      () =>
        this.tenantRepository
          .findOneBy({ id: tenantId })
          .then((t) => withNetworkBranding(this.tenantRepository, t)),
      this.cacheTtl,
    );
    return tenant ?? null;
  }
}
