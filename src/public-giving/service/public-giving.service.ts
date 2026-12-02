import {
  conflictOnDuplicate,
  uniqueReference,
} from '../../utility/unique-reference';
import {
  BadRequestException,
  Injectable,
  Logger,
  NotFoundException,
  OnModuleInit,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { IsNull, Repository } from 'typeorm';
import { randomBytes, randomInt } from 'crypto';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { GivingOption } from '../../finance/entity/giving-option.entity';
import { TitheAccount } from '../../tithe/entity/tithe-account.entity';
import { GivingCheckoutService } from '../../giving-checkout/service/giving-checkout.service';
import { GivingProviderRegistryService } from '../../giving-checkout/service/giving-provider-registry.service';
import { ConnectionHealthService } from '../../connection-health/service/connection-health.service';
import { ConnectionKind } from '../../connection-health/connection-health.constants';
import { EmailCredentialResolverService } from '../../communication-provider/service/email-credential-resolver.service';
import { EmailQueueService } from '../../utility/service/email-queue.service';
import { CacheService } from '../../utility/service/cache.service';
import { formatMoney, hashToken } from '../../tickets/util/ticket-code';
import { PublicGift } from '../entity/public-gift.entity';
import { PublicGivingSettings } from '../entity/public-giving-settings.entity';
import { GiveDto } from '../dto/public-giving.dto';
import {
  GIFT_PREFIX,
  PublicGiftStatus,
  RECEIPT_WAIT_HOURS,
  settingsCacheKey,
} from '../public-giving.constants';
import { isRefundEvent } from '../../giving-checkout/interface/giving-provider.interface';

type Church = Pick<
  Tenant,
  | 'id'
  | 'schemaName'
  | 'subdomain'
  | 'name'
  | 'logoUrl'
  | 'timezone'
  | 'supportEmail'
  | 'verifiedAt'
  | 'currency'
>;

interface PageSetup {
  isOn: boolean;
  minMinor: number;
  options: { id: string; name: string; description: string | null }[];
}

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

export function giftReference(churchName: string): string {
  const initials =
    churchName
      .toUpperCase()
      .replace(/[^A-Z ]/g, '')
      .split(/\s+/)
      .filter((w) => w && !['OF', 'THE', 'AND', 'A', 'AN', 'FOR'].includes(w))
      .map((w) => w[0])
      .join('')
      .slice(0, 2) || 'CH';
  const tail = Array.from(
    { length: 4 },
    () => ALPHABET[randomInt(ALPHABET.length)],
  ).join('');
  return `${GIFT_PREFIX}${initials.padEnd(2, 'X')}-${tail}`;
}

// The public giving page: gifts from people without an account, paid into the church's own giving account.
@Injectable()
export class PublicGivingService implements OnModuleInit {
  private readonly logger = new Logger(PublicGivingService.name);

  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(PublicGift)
    private readonly giftRepo: Repository<PublicGift>,
    @InjectRepository(PublicGivingSettings)
    private readonly settingsRepo: Repository<PublicGivingSettings>,
    @InjectRepository(GivingOption)
    private readonly optionRepo: Repository<GivingOption>,
    @InjectRepository(TitheAccount)
    private readonly accountRepo: Repository<TitheAccount>,
    private readonly giving: GivingCheckoutService,
    private readonly gateways: GivingProviderRegistryService,
    private readonly health: ConnectionHealthService,
    private readonly emailConfig: EmailCredentialResolverService,
    private readonly email: EmailQueueService,
    private readonly cache: CacheService,
    private readonly config: ConfigService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
  ) {}

  onModuleInit(): void {
    this.giving.onReference(GIFT_PREFIX, (tenantId, providerId, body, sig) =>
      this.handleWebhook(tenantId, providerId, body, sig),
    );
    this.health.onRecovered(ConnectionKind.EMAIL, (tenantId) =>
      this.resendReceipts(tenantId),
    );
  }

  // What the page shows. Paused (bank details instead) while the giving account isn't working.
  async view(address: string) {
    const church = await this.church(address);
    const setup = await this.setup(church);
    const base = {
      church: {
        name: church.name,
        address: church.subdomain,
        logoUrl: church.logoUrl,
      },
    };
    if (!setup.isOn || !church.verifiedAt || !setup.options.length)
      return { ...base, on: false as const };
    const paused = !(await this.ready(church.id));
    return {
      ...base,
      on: true as const,
      currency: this.currency(church),
      minMinor: setup.minMinor,
      options: setup.options,
      paused,
      bankAccounts: paused ? await this.bankAccounts(church) : [],
    };
  }

  async give(address: string, dto: GiveDto) {
    if (dto.website) return { checkoutUrl: null, reference: null, token: null };
    const church = await this.church(address);
    const setup = await this.setup(church);
    if (!setup.isOn || !church.verifiedAt)
      throw new BadRequestException(`${church.name} doesn't take gifts here.`);
    if (!setup.options.some((o) => o.id === dto.givingOptionId))
      throw new BadRequestException('Choose what your gift is for.');
    if (dto.amountMinor < setup.minMinor)
      throw new BadRequestException(
        `The smallest gift is ${formatMoney(setup.minMinor, this.currency(church))}.`,
      );
    const config = await this.giving.givingConfig(church.id);
    if (!config || !(await this.ready(church.id)))
      throw new BadRequestException(
        'Online giving is paused for now. Please give by bank transfer.',
      );

    const currency = this.currency(church);
    const secret = randomBytes(24).toString('base64url');
    const token = `${church.subdomain}.${secret}`;
    const option = setup.options.find((o) => o.id === dto.givingOptionId)!;
    const gift = await this.inChurch(church, async () =>
      conflictOnDuplicate(
        this.giftRepo.save(
          this.giftRepo.create({
            reference: await uniqueReference(
              () => giftReference(church.name),
              (r) => this.giftRepo.exists({ where: { reference: r } }),
            ),
            accessHash: hashToken(token),
            giverName: dto.name,
            giverEmail: dto.email.toLowerCase(),
            keepInTouch: !!dto.keepInTouch,
            givingOptionId: option.id,
            amount: (dto.amountMinor / 100).toFixed(2),
            amountMinor: String(dto.amountMinor),
            currency,
            status: PublicGiftStatus.PENDING,
            provider: config.providerId,
          }),
        ),
      ),
    );

    const web = this.webUrl();
    const target = { tenantId: church.id, provider: config.providerId };
    const session = await this.gateways
      .get(config.providerId)
      .createCheckoutSession({
        amountCents: dto.amountMinor,
        currency,
        payerEmail: gift.giverEmail,
        payerName: gift.giverName,
        reference: gift.reference,
        successUrl: `${web}/give/${church.subdomain}/thanks/${encodeURIComponent(token)}`,
        cancelUrl: `${web}/give/${church.subdomain}`,
        credentials: config.credentials,
        label: `Gift · ${option.name}`,
      })
      .catch((err: unknown) => {
        this.health.failed(ConnectionKind.PAYMENT_GIVING, err, target);
        throw new BadRequestException(
          "We couldn't reach the payment provider. Please try again.",
        );
      });
    this.health.succeeded(ConnectionKind.PAYMENT_GIVING, target);
    return {
      checkoutUrl: session.checkoutUrl,
      reference: gift.reference,
      token,
    };
  }

  // The thank-you page after paying.
  async status(token: string) {
    const [address, secret] = token.split('.');
    if (!address || !secret)
      throw new NotFoundException('This link is not valid.');
    const church = await this.church(address).catch(() => null);
    if (!church) throw new NotFoundException('This link is not valid.');
    const gift = await this.inChurch(church, () =>
      this.giftRepo.findOne({
        where: { accessHash: hashToken(token) },
        relations: ['givingOption'],
      }),
    );
    if (!gift) throw new NotFoundException('This link is not valid.');
    return {
      status:
        gift.status === PublicGiftStatus.NEEDS_REVIEW
          ? PublicGiftStatus.PAID
          : gift.status,
      reference: gift.reference,
      amount: formatMoney(gift.amountMinor, gift.currency),
      purpose: gift.givingOption?.name ?? null,
      firstName: gift.giverName.split(/\s+/)[0],
      email: gift.giverEmail,
      church: { name: church.name, address: church.subdomain },
    };
  }

  // Reached through the giving webhook for GIV- references; identity and amount come from our own row.
  async handleWebhook(
    tenantId: string,
    providerId: string,
    rawBody: Buffer,
    signature: string,
  ): Promise<void> {
    const church = await this.church(undefined, tenantId);
    const config = await this.giving.givingConfig(tenantId);
    if (!config || config.providerId !== providerId)
      throw new NotFoundException('Unknown giving webhook.');
    const event = this.gateways
      .get(providerId)
      .verifyAndParseWebhook(rawBody, signature, config.credentials);
    const reference = event.providerReference;
    if (!reference?.startsWith(GIFT_PREFIX) || isRefundEvent(event.type))
      return;

    const paidId = await this.inChurch(church, async () => {
      const gift = await this.giftRepo.findOneBy({ reference });
      if (!gift || gift.status !== PublicGiftStatus.PENDING) return null;
      if (event.type === 'charge.failed') {
        await this.giftRepo.update(
          { id: gift.id, status: PublicGiftStatus.PENDING },
          { status: PublicGiftStatus.FAILED },
        );
        return null;
      }
      const p = event.payment;
      const mismatch =
        p &&
        ((p.amountCents !== null &&
          p.amountCents !== Number(gift.amountMinor)) ||
          (p.currency !== null &&
            p.currency.toUpperCase() !== gift.currency.toUpperCase()));
      const res = await this.giftRepo.update(
        { id: gift.id, status: PublicGiftStatus.PENDING },
        {
          status: mismatch
            ? PublicGiftStatus.NEEDS_REVIEW
            : PublicGiftStatus.PAID,
          paidAt: p?.paidAt ?? new Date(),
          providerTransactionId: p?.transactionId ?? null,
          paymentChannel: p?.channel ?? null,
          feeMinor: p?.feesCents == null ? null : String(p.feesCents),
        },
      );
      if (mismatch)
        this.logger.error(
          `Public gift ${reference} (tenant ${tenantId}) held for review: the charge didn't match the gift.`,
        );
      return res.affected && !mismatch ? gift.id : null;
    });
    this.health.succeeded(ConnectionKind.PAYMENT_GIVING, {
      tenantId,
      provider: providerId,
    });
    if (paidId) await this.sendReceipt(church, paidId);
  }

  // The church's email works again: receipts that waited (72 hours at most).
  async resendReceipts(tenantId: string): Promise<void> {
    const church = await this.church(undefined, tenantId).catch(() => null);
    if (!church) return;
    const since = new Date(Date.now() - RECEIPT_WAIT_HOURS * 3_600_000);
    const ids = await this.inChurch(church, async () =>
      (
        await this.giftRepo
          .createQueryBuilder('g')
          .select('g.id', 'id')
          .where("g.status = 'paid'")
          .andWhere('g.receipt_sent_at IS NULL')
          .andWhere('g.paid_at >= :since', { since })
          .getRawMany<{ id: string }>()
      ).map((r) => r.id),
    );
    for (const id of ids) await this.sendReceipt(church, id);
  }

  // From the church's own email only; claimed first so a retry never sends twice.
  private async sendReceipt(church: Church, giftId: string): Promise<void> {
    await this.inChurch(church, async () => {
      if (!(await this.emailReady(church.id))) return;
      const claimed = await this.giftRepo.update(
        { id: giftId, receiptSentAt: IsNull() },
        { receiptSentAt: new Date() },
      );
      if (!claimed.affected) return;
      const gift = await this.giftRepo.findOne({
        where: { id: giftId },
        relations: ['givingOption'],
      });
      if (!gift) return;
      this.email
        .queueEmailWithTemplate(
          gift.giverEmail,
          `Thank you for your gift to ${church.name}`,
          'public-gift-receipt',
          {
            firstName: gift.giverName.split(/\s+/)[0],
            amount: formatMoney(gift.amountMinor, gift.currency),
            purpose: gift.givingOption?.name ?? 'General giving',
            giftDate: (gift.paidAt ?? new Date()).toLocaleDateString('en-GB', {
              day: 'numeric',
              month: 'long',
              year: 'numeric',
              timeZone: church.timezone || 'UTC',
            }),
            reference: gift.reference,
            churchName: church.name,
            contactEmail: church.supportEmail ?? '',
          },
          undefined,
          undefined,
          'tenant',
        )
        .catch(this.email.logFailure);
    });
  }

  private async setup(church: Church): Promise<PageSetup> {
    const key = `${settingsCacheKey}:${church.id}`;
    const cached = await this.cache
      .getGlobal<PageSetup>(key)
      .catch(() => undefined);
    if (cached) return cached;
    const setup = await this.inChurch(church, async () => {
      const [settings, options] = await Promise.all([
        this.settingsRepo.findOneBy({ id: 1 }),
        this.optionRepo.find({
          where: { isActive: true, showPublic: true },
          select: { id: true, name: true, description: true },
          order: { name: 'ASC' },
        }),
      ]);
      return {
        isOn: !!settings?.isOn,
        minMinor: Number(settings?.minMinor ?? 50000),
        options: options.map((o) => ({
          id: o.id,
          name: o.name,
          description: o.description,
        })),
      };
    });
    this.cache.setGlobal(key, setup, 60).catch(() => undefined);
    return setup;
  }

  // Giving stays open while only the email is down: receipts wait for it.
  private async ready(tenantId: string): Promise<boolean> {
    return (
      !!(await this.giving.givingConfig(tenantId)) &&
      (await this.health.isUsable(ConnectionKind.PAYMENT_GIVING, { tenantId }))
    );
  }

  // Called inside the church's context.
  private async emailReady(tenantId: string): Promise<boolean> {
    return (
      !!(await this.emailConfig.resolveConfig()) &&
      (await this.health.isUsable(ConnectionKind.EMAIL, { tenantId }))
    );
  }

  private bankAccounts(church: Church) {
    return this.inChurch(church, async () =>
      (
        await this.accountRepo.find({
          where: { isActive: true },
          select: {
            id: true,
            bankName: true,
            accountNumber: true,
            accountName: true,
          },
        })
      ).map((a) => ({
        bankName: a.bankName,
        accountNumber: a.accountNumber,
        accountName: a.accountName,
      })),
    );
  }

  private async church(address?: string, id?: string): Promise<Church> {
    const church = await this.tenantRepo.findOne({
      where: address
        ? {
            subdomain: address.toLowerCase(),
            isActive: true,
            archivedAt: IsNull(),
            closedAt: IsNull(),
          }
        : { id },
      select: {
        id: true,
        schemaName: true,
        subdomain: true,
        name: true,
        logoUrl: true,
        timezone: true,
        supportEmail: true,
        verifiedAt: true,
        currency: true,
      },
    });
    if (!church)
      throw new NotFoundException('This giving page does not exist.');
    return church;
  }

  private inChurch<T>(church: Church, fn: () => Promise<T>): Promise<T> {
    if (this.cls.isActive() && this.cls.get('tenantId') === church.id)
      return fn();
    return runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId: church.id, schemaName: church.schemaName },
      fn,
    );
  }

  private currency(church: Church): string {
    return church.currency || this.config.get<string>('CURRENCY_CODE', 'NGN');
  }

  private webUrl(): string {
    return (
      this.config.get<string>('WEB_APP_URL') ?? 'https://discuva.org'
    ).replace(/\/$/, '');
  }
}
