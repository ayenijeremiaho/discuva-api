import { TenantVerificationService } from '../../utility/service/tenant-verification.service';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { ClsService } from 'nestjs-cls';
import {
  GivingPaymentDetails,
  isRefundEvent,
} from '../interface/giving-provider.interface';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { randomUUID } from 'node:crypto';
import { GivingProvider } from '../entity/giving-provider.entity';
import {
  PaymentPurpose,
  TenantGivingProviderConfig,
} from '../entity/tenant-giving-provider-config.entity';
import {
  GivingCheckoutSession,
  GivingCheckoutStatus,
} from '../entity/giving-checkout-session.entity';
import { GivingProviderRegistryService } from './giving-provider-registry.service';
import { givingProviderCacheKey } from '../utility/giving-provider-cache-key';
import { EncryptionService } from '../../utility/service/encryption.service';
import { CacheService } from '../../utility/service/cache.service';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { Member } from '../../member/entity/member.entity';
import { TitheRecord } from '../../tithe/entity/tithe-record.entity';
import { PledgeStatus, TitheSource } from '../../finance/enum/finance.enum';
import { GivingOption } from '../../finance/entity/giving-option.entity';
import { Pledge } from '../../finance/entity/pledge.entity';
import { PledgeService } from '../../finance/service/pledge.service';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { InitiateGivingCheckoutDto } from '../dto/initiate-giving-checkout.dto';
import { ConnectionHealthService } from '../../connection-health/service/connection-health.service';
import { ConnectionKind } from '../../connection-health/connection-health.constants';
import { TenantCurrencyService } from '../../utility/service/tenant-currency.service';

export interface ActiveGivingProvider {
  providerId: string;
  providerName: string;
}

export interface ResolvedTicketsAccount {
  providerId: string;
  credentials: Record<string, string>;
  purpose: PaymentPurpose;
  healthKind: ConnectionKind;
}

export type ReferenceHandler = (
  tenantId: string,
  providerId: string,
  rawBody: Buffer,
  signature: string,
) => Promise<void>;

export interface ResolvedGivingConfig {
  providerId: string;
  credentials: Record<string, string>;
}

// Member-facing checkout initiation + the provider webhook that completes
// it. Pure BYOK, mirroring SmsCredentialResolverService/SmsService's
// resolve-or-403 shape — a tenant with no active giving provider simply
// can't be given to via checkout; there is no platform fallback merchant
// account (giving BYOK is money going straight to the church, not the
// platform, so a platform fallback wouldn't even make sense the way SMS's
// briefly did before it was removed).
@Injectable()
export class GivingCheckoutService {
  private readonly logger = new Logger(GivingCheckoutService.name);
  private readonly referenceHandlers = new Map<string, ReferenceHandler>();

  // Only checks what the provider reported; providers that report nothing are trusted as before.
  static chargeMismatch(
    session: Pick<GivingCheckoutSession, 'amountCents' | 'currency'>,
    payment?: GivingPaymentDetails,
  ): string | null {
    if (!payment) return null;
    if (
      payment.currency &&
      payment.currency.toUpperCase() !== session.currency.toUpperCase()
    ) {
      return `charged in ${payment.currency}, expected ${session.currency}`;
    }
    if (
      payment.amountCents !== null &&
      payment.amountCents !== Number(session.amountCents)
    ) {
      return `charged ${payment.amountCents}, expected ${session.amountCents} (minor units)`;
    }
    return null;
  }

  constructor(
    private readonly verification: TenantVerificationService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly encryptionService: EncryptionService,
    private readonly cacheService: CacheService,
    private readonly givingProviderRegistry: GivingProviderRegistryService,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
    @InjectDataSource() private readonly dataSource: DataSource,
    @InjectRepository(GivingProvider)
    private readonly providerRepo: Repository<GivingProvider>,
    @InjectRepository(TenantGivingProviderConfig)
    private readonly configRepo: Repository<TenantGivingProviderConfig>,
    @InjectRepository(GivingCheckoutSession)
    private readonly checkoutRepo: Repository<GivingCheckoutSession>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(GivingOption)
    private readonly givingOptionRepo: Repository<GivingOption>,
    @InjectRepository(Pledge)
    private readonly pledgeRepo: Repository<Pledge>,
    private readonly pledgeService: PledgeService,
    private readonly health: ConnectionHealthService,
    private readonly tenantCurrency: TenantCurrencyService,
  ) {}

  private currentTenantId(): string {
    const tenantId = this.cls.get('tenantId');
    if (!tenantId) {
      throw new ForbiddenException('No tenant context for this request.');
    }
    return tenantId;
  }

  // Cached 300s per tenant, invalidated immediately on write by
  // TenantGivingProviderService (or, for a platform-wide deactivate,
  // PlatformGivingProviderService — see its own comment) — same pattern as
  // SmsCredentialResolverService.resolveConfig(). Explicit `tenantId` param
  // (not read from CLS) because the webhook path calls this with no CLS
  // tenant context at all — only the request path's convenience wrapper
  // below reads it from CLS.
  //
  // Joins to GivingProvider and requires provider.isActive too, not just
  // config.isActive — a platform-deactivated provider genuinely stops
  // resolving for new checkout initiation, same enforcement
  // SmsCredentialResolverService/EmailCredentialResolverService added for
  // communication providers. Deliberately NOT applied to handleWebhook
  // below: an in-flight checkout that already charged the member on
  // Paystack's/Flutterwave's/etc. side should still complete and credit the
  // church's TitheRecord even if the provider was deactivated in the
  // meantime — rejecting that webhook would take the member's money without
  // ever crediting it anywhere, a worse outcome than letting one already-
  // charged transaction finish.
  private async resolveActiveConfig(
    tenantId: string,
    purpose = PaymentPurpose.GIVING,
  ): Promise<ResolvedGivingConfig | undefined> {
    return this.cacheService
      .getOrSet(
        givingProviderCacheKey(tenantId, purpose),
        async () => {
          const config = await this.configRepo
            .createQueryBuilder('config')
            .innerJoin(
              GivingProvider,
              'provider',
              'provider.id = config.providerId',
            )
            .addSelect('config.credentialsEncrypted')
            .where('config.tenantId = :tenantId', { tenantId })
            .andWhere('config.purpose = :purpose', { purpose })
            .andWhere('config.isActive = true')
            .andWhere('provider.isActive = true')
            .getOne();

          if (!config) return null;
          return {
            providerId: config.providerId,
            credentials: this.encryptionService.decryptFields(
              config.credentialsEncrypted as Record<string, string>,
            ),
          };
        },
        300,
      )
      .then((cached) => cached ?? undefined);
  }

  // The giving account's own payments: what the public giving page charges through.
  givingConfig(tenantId: string): Promise<ResolvedGivingConfig | undefined> {
    return this.resolveActiveConfig(tenantId);
  }

  // A gateway sends every payment on an account to that account's one webhook address, so ticket and
  // public-gift payments taken through the giving account arrive here; each module handles its own prefix.
  onReference(prefix: string, handler: ReferenceHandler): void {
    this.referenceHandlers.set(prefix, handler);
  }

  // A ticket webhook may come from the tickets account or the giving account on the same gateway: both are tried, tickets first.
  async ticketWebhookCredentials(
    tenantId: string,
    providerId: string,
  ): Promise<
    { purpose: PaymentPurpose; credentials: Record<string, string> }[]
  > {
    const configs = await this.configRepo
      .createQueryBuilder('config')
      .addSelect('config.credentialsEncrypted')
      .where('config.tenantId = :tenantId', { tenantId })
      .andWhere('config.providerId = :providerId', { providerId })
      .getMany();
    return configs
      .sort((a, b) =>
        a.purpose === b.purpose
          ? 0
          : a.purpose === PaymentPurpose.TICKETS
            ? -1
            : 1,
      )
      .map((c) => ({
        purpose: c.purpose,
        credentials: this.encryptionService.decryptFields(
          c.credentialsEncrypted as Record<string, string>,
        ),
      }));
  }

  // Where ticket money goes: the separate tickets account if one is on, otherwise the giving account.
  async resolveTicketsAccount(
    tenantId: string,
  ): Promise<ResolvedTicketsAccount | null> {
    const separate = await this.resolveActiveConfig(
      tenantId,
      PaymentPurpose.TICKETS,
    );
    if (separate)
      return {
        ...separate,
        purpose: PaymentPurpose.TICKETS,
        healthKind: ConnectionKind.PAYMENT_TICKETS,
      };
    const giving = await this.resolveActiveConfig(tenantId);
    if (!giving) return null;
    return {
      ...giving,
      purpose: PaymentPurpose.GIVING,
      healthKind: ConnectionKind.PAYMENT_GIVING,
    };
  }

  // Member-app-facing — whether to show a "Give via Checkout" option at
  // all. Never returns credentials.
  async getActiveProvider(): Promise<ActiveGivingProvider | null> {
    const tenantId = this.currentTenantId();
    const config = await this.resolveActiveConfig(tenantId);
    if (!config) return null;
    // While the church's account is broken, members get the bank details instead.
    if (
      !(await this.health.isUsable(ConnectionKind.PAYMENT_GIVING, { tenantId }))
    )
      return null;

    const provider = await this.providerRepo.findOneBy({
      id: config.providerId,
    });
    return {
      providerId: config.providerId,
      providerName: provider?.name ?? config.providerId,
    };
  }

  // Lets a member who's just back from the provider see whether their own gift went through, and what it was for.
  async getCheckoutStatus(
    memberId: string,
    reference: string,
  ): Promise<{
    status: GivingCheckoutStatus;
    amountCents: number;
    currency: string;
    purpose: string;
    isPledge: boolean;
  }> {
    const session = await this.checkoutRepo.findOne({
      where: { id: reference, memberId, tenantId: this.currentTenantId() },
      select: {
        id: true,
        status: true,
        amountCents: true,
        currency: true,
        givingOptionId: true,
        pledgeId: true,
      },
    });
    if (!session) throw new NotFoundException('Checkout not found.');

    let purpose = 'General Giving';
    if (session.pledgeId) {
      const pledge = await this.pledgeRepo.findOne({
        where: { id: session.pledgeId },
        relations: { campaign: true },
      });
      purpose = pledge?.campaign?.name ?? 'your pledge';
    } else if (session.givingOptionId) {
      const option = await this.givingOptionRepo.findOne({
        where: { id: session.givingOptionId },
        select: { id: true, name: true },
      });
      purpose = option?.name ?? purpose;
    }
    return {
      status: session.status,
      amountCents: Number(session.amountCents),
      currency: session.currency,
      purpose,
      isPledge: !!session.pledgeId,
    };
  }

  async initiateCheckout(
    memberId: string,
    dto: InitiateGivingCheckoutDto,
  ): Promise<{ checkoutUrl: string; reference: string }> {
    await this.verification.assertVerified('accept online giving');
    const tenantId = this.currentTenantId();
    const config = await this.resolveActiveConfig(tenantId);
    if (!config) {
      throw new ForbiddenException({
        message:
          'No giving provider configured. Set up a giving provider under Giving Providers before accepting checkout gifts.',
        code: 'GIVING_PROVIDER_NOT_CONFIGURED',
      });
    }

    if (dto.givingOptionId && dto.pledgeId) {
      throw new BadRequestException(
        'Choose either a giving option or a pledge, not both.',
      );
    }

    const member = await this.memberRepo.findOneByOrFail({ id: memberId });

    const currency = await this.tenantCurrency.resolveCurrencyCode();

    if (dto.givingOptionId) {
      const exists = await this.givingOptionRepo.exists({
        where: { id: dto.givingOptionId, isActive: true },
      });
      if (!exists) {
        throw new NotFoundException('Giving option not found or inactive.');
      }
    }

    if (dto.pledgeId) {
      const pledge = await this.pledgeRepo.findOne({
        where: { id: dto.pledgeId, member: { id: memberId } },
      });
      if (!pledge) throw new NotFoundException('Pledge not found.');
      if (pledge.status !== PledgeStatus.ACTIVE) {
        throw new BadRequestException(
          'Cannot give toward a non-active pledge.',
        );
      }
    }

    const provider = this.givingProviderRegistry.get(config.providerId);
    const reference = `giving_${randomUUID()}`;

    const target = { tenantId, provider: config.providerId };
    const session = await provider
      .createCheckoutSession({
        amountCents: dto.amountCents,
        currency,
        payerEmail: member.email,
        payerName: `${member.firstname} ${member.lastname}`.trim(),
        reference,
        successUrl: dto.successUrl,
        cancelUrl: dto.cancelUrl,
        credentials: config.credentials,
      })
      .catch((err: unknown) => {
        this.health.failed(ConnectionKind.PAYMENT_GIVING, err, target);
        throw err;
      });
    this.health.succeeded(ConnectionKind.PAYMENT_GIVING, target);

    await this.checkoutRepo.save(
      this.checkoutRepo.create({
        id: reference,
        tenantId,
        memberId,
        givingOptionId: dto.givingOptionId ?? null,
        pledgeId: dto.pledgeId ?? null,
        amountCents: dto.amountCents,
        currency,
        provider: config.providerId,
        status: GivingCheckoutStatus.PENDING,
      }),
    );

    return { checkoutUrl: session.checkoutUrl, reference };
  }

  // Entry point for GivingWebhookController. No CLS/tenant context exists
  // yet — `tenantId` comes straight from the :tenantId path param, verified
  // by resolving that tenant's own stored credentials before anything else
  // trusts the request. Mirrors CheckoutService.handleWebhookEvent's
  // never-trust-the-payload discipline: identity/amount always come from
  // the GivingCheckoutSession row this service itself wrote at initiation,
  // never from the webhook body.
  async handleWebhook(
    tenantId: string,
    providerId: string,
    rawBody: Buffer,
    signature: string,
  ): Promise<void> {
    const config = await this.configRepo
      .createQueryBuilder('config')
      .addSelect('config.credentialsEncrypted')
      .where('config.tenantId = :tenantId', { tenantId })
      .andWhere('config.providerId = :providerId', { providerId })
      .andWhere('config.purpose = :purpose', {
        purpose: PaymentPurpose.GIVING,
      })
      .andWhere('config.isActive = true')
      .getOne();

    if (!config) {
      throw new NotFoundException(
        `No active "${providerId}" giving provider configured for this tenant.`,
      );
    }

    const credentials = this.encryptionService.decryptFields(
      config.credentialsEncrypted as Record<string, string>,
    );
    const provider = this.givingProviderRegistry.get(providerId);
    const event = provider.verifyAndParseWebhook(
      rawBody,
      signature,
      credentials,
    );

    const ref = event.providerReference ?? '';
    for (const [prefix, handler] of this.referenceHandlers)
      if (ref.startsWith(prefix))
        return handler(tenantId, providerId, rawBody, signature);

    // A refund that names only the provider's own payment id may be for a ticket: tickets look it up.
    if (isRefundEvent(event.type)) {
      const tickets = this.referenceHandlers.get('TKT-');
      if (!ref && event.providerTransactionId && tickets)
        return tickets(tenantId, providerId, rawBody, signature);
      return;
    }
    if (event.type !== 'charge.succeeded' || !event.providerReference) {
      if (event.providerReference) {
        await this.checkoutRepo.update(
          { id: event.providerReference, status: GivingCheckoutStatus.PENDING },
          { status: GivingCheckoutStatus.FAILED },
        );
      }
      return;
    }

    let completedSession: GivingCheckoutSession | undefined;

    await this.dataSource.transaction(async (manager) => {
      // Row-locked + status=PENDING guard makes this idempotent against
      // webhook redelivery — a second delivery for an already-completed
      // session finds nothing to lock and is a safe no-op.
      const session = await manager.findOne(GivingCheckoutSession, {
        where: {
          id: event.providerReference,
          status: GivingCheckoutStatus.PENDING,
        },
        lock: { mode: 'pessimistic_write' },
      });
      if (!session) return;

      const payment = event.payment;
      if (payment) {
        session.providerTransactionId = payment.transactionId;
        session.paymentChannel = payment.channel;
        session.paidAt = payment.paidAt;
        session.paidAmountCents =
          payment.amountCents === null ? null : String(payment.amountCents);
        session.paidCurrency = payment.currency;
        session.feesCents =
          payment.feesCents === null ? null : String(payment.feesCents);
        session.paymentDetails = payment.details;
      }
      session.completedAt = new Date();

      const mismatch = GivingCheckoutService.chargeMismatch(session, payment);
      if (mismatch) {
        session.status = GivingCheckoutStatus.NEEDS_REVIEW;
        await manager.save(session);
        this.logger.error(
          `Giving checkout ${session.id} (tenant ${tenantId}) held for review: ${mismatch}. Not recorded as a gift.`,
        );
        return;
      }

      session.status = GivingCheckoutStatus.COMPLETED;
      await manager.save(session);
      completedSession = session;
    });

    if (!completedSession) return;
    this.health.succeeded(ConnectionKind.PAYMENT_GIVING, {
      tenantId,
      provider: providerId,
    });

    const tenant = await this.tenantRepo.findOneByOrFail({ id: tenantId });

    await runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId, schemaName: tenant.schemaName },
      async () => {
        // A pledge-designated gift feeds pledge fulfillment (PledgeContribution)
        // instead of the general TitheRecord ledger — the two must never be
        // conflated (see GivingCheckoutSession's header comment).
        if (completedSession!.pledgeId) {
          await this.pledgeService.recordConfirmedContribution(
            completedSession!.memberId,
            completedSession!.pledgeId,
            completedSession!.amountCents / 100,
            completedSession!.id,
          );
          return;
        }

        const manager = this.txHost.tx;
        await manager.save(
          TitheRecord,
          manager.create(TitheRecord, {
            member: { id: completedSession!.memberId },
            batch: null,
            amount: completedSession!.amountCents / 100,
            paymentDate: new Date().toISOString().slice(0, 10),
            source: TitheSource.PAYMENT_GATEWAY,
            externalReference: completedSession!.id,
            paymentChannel: completedSession!.provider,
            givingOption: completedSession!.givingOptionId
              ? { id: completedSession!.givingOptionId }
              : null,
          }),
        );
      },
    );
  }
}
