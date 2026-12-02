import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { DataSource, EntityManager, Repository } from 'typeorm';
import { takeBackCredits } from '../util/take-back';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { PlatformSettingsService } from '../../platform-admin/service/platform-settings.service';
import { PlatformSettingKey } from '../../platform-admin/enum/platform-setting-key.enum';
import { PaymentProviderRegistryService } from '../../billing/service/payment-provider-registry.service';
import {
  BillingCheckoutSession,
  BillingCheckoutStatus,
  BillingCheckoutType,
} from '../../billing/entity/billing-checkout-session.entity';
import { CreditLedger } from '../entity/credit-ledger.entity';
import { CreditPack } from '../entity/credit-pack.entity';
import {
  CreditKind,
  CreditReason,
  CreditSource,
  REASON_LABEL,
} from '../credits.constants';

export interface Balance {
  total: number;
  paid: number;
  promo: number;
}

const HISTORY_PAGE = 20;

// Discuva credits: never cash, never expire, can't be moved. Every change is a ledger row with a verified source.
@Injectable()
export class CreditService {
  private readonly logger = new Logger(CreditService.name);

  constructor(
    @InjectRepository(CreditLedger)
    private readonly ledgerRepo: Repository<CreditLedger>,
    @InjectRepository(CreditPack)
    private readonly packRepo: Repository<CreditPack>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(BillingCheckoutSession)
    private readonly checkoutRepo: Repository<BillingCheckoutSession>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly providers: PaymentProviderRegistryService,
    private readonly settings: PlatformSettingsService,
    private readonly cls: ClsService<AppClsStore>,
  ) {}

  async balance(tenantId: string, manager?: EntityManager): Promise<Balance> {
    const rows: { kind: CreditKind; total: string }[] = await (
      manager ?? this.dataSource
    ).query(
      `SELECT kind, COALESCE(sum(amount), 0)::bigint AS total FROM credit_ledger WHERE tenant_id = $1 GROUP BY kind`,
      [tenantId],
    );
    const of = (k: CreditKind) =>
      Number(rows.find((r) => r.kind === k)?.total ?? 0);
    const paid = of(CreditKind.PAID);
    const promo = of(CreditKind.PROMO);
    return { total: paid + promo, paid, promo };
  }

  // The church's credits page: balance, history and the packs on sale.
  async overview(page = 1) {
    const tenantId = this.tenantId();
    await this.ensureWelcome(tenantId);
    const [balance, history, total, packs] = await Promise.all([
      this.balance(tenantId),
      this.ledgerRepo.find({
        where: { tenantId },
        order: { createdAt: 'DESC' },
        skip: (Math.max(page, 1) - 1) * HISTORY_PAGE,
        take: HISTORY_PAGE,
      }),
      this.ledgerRepo.count({ where: { tenantId } }),
      this.activePacks(),
    ]);
    return {
      balance,
      packs,
      history: history.map((h) => ({
        id: h.id,
        amount: h.amount,
        kind: h.kind,
        what: REASON_LABEL[h.reason] ?? h.reason,
        note: h.note,
        at: h.createdAt,
      })),
      total,
      page: Math.max(page, 1),
      limit: HISTORY_PAGE,
    };
  }

  activePacks() {
    return this.packRepo
      .find({
        where: { isActive: true },
        order: { position: 'ASC', credits: 'ASC' },
      })
      .then((packs) =>
        packs.map((p) => ({
          id: p.id,
          credits: p.credits,
          priceMinor: Number(p.priceMinor),
          currency: p.currency,
          note: p.note,
        })),
      );
  }

  // One welcome lot per verified organisation; the unique (source, reason, kind) makes a second impossible.
  async ensureWelcome(tenantId: string): Promise<void> {
    const amount = await this.settings.getNumber(
      PlatformSettingKey.WELCOME_CREDITS,
    );
    if (!amount) return;
    const tenant = await this.tenantRepo.findOne({
      where: { id: tenantId },
      select: { id: true, verifiedAt: true },
    });
    if (!tenant?.verifiedAt) return;
    await this.dataSource.query(
      `INSERT INTO credit_ledger (tenant_id, kind, amount, reason, source_type, source_id)
       VALUES ($1, 'promo', $2, 'welcome', 'welcome', $3)
       ON CONFLICT ON CONSTRAINT uq_credit_ledger_source DO NOTHING`,
      [tenantId, amount, tenantId],
    );
  }

  // Buying a pack: Discuva's own checkout; credits arrive only after the webhook and a direct check with the provider.
  async startPackCheckout(
    packId: string,
    email: string,
    providerName: string | undefined,
    successUrl: string,
    cancelUrl: string,
  ): Promise<{ checkoutUrl: string }> {
    const tenantId = this.tenantId();
    const pack = await this.packRepo.findOneBy({ id: packId, isActive: true });
    if (!pack) throw new NotFoundException('That credit pack is not on sale.');
    const tenant = await this.tenantRepo.findOne({
      where: { id: tenantId },
      select: { id: true, name: true, verifiedAt: true },
    });
    if (!tenant?.verifiedAt)
      throw new ForbiddenException(
        'Only verified churches and groups can buy credits.',
      );
    const provider = await this.providers.assertActive(providerName);
    const customer = await provider.createCustomer({
      id: tenant.id,
      name: tenant.name,
      email,
    });
    const session = await provider.createOneOffCheckout({
      tenantId,
      providerCustomerId: customer.providerCustomerId,
      email,
      amountCents: Number(pack.priceMinor),
      description: `${pack.credits} Discuva credits`,
      successUrl,
      cancelUrl,
    });
    await this.checkoutRepo.save(
      this.checkoutRepo.create({
        id: session.providerSessionId,
        tenantId,
        type: BillingCheckoutType.CREDIT_PACK,
        planId: null,
        creditPackId: pack.id,
        credits: pack.credits,
        amountCents: Number(pack.priceMinor),
        currency: pack.currency,
        provider: provider.providerName,
        status: BillingCheckoutStatus.PENDING,
      }),
    );
    return { checkoutUrl: session.checkoutUrl };
  }

  // Spends welcome credits first, inside one transaction holding the church's credit lock.
  async spend(
    manager: EntityManager,
    tenantId: string,
    credits: number,
    source: { type: CreditSource; id: string },
  ): Promise<{ paid: number; promo: number }> {
    if (!Number.isInteger(credits) || credits <= 0)
      throw new BadRequestException('Nothing to pay.');
    await this.lock(manager, tenantId);
    const balance = await this.balance(tenantId, manager);
    if (balance.total < credits)
      throw new ConflictException(
        `Not enough credits: ${credits} needed, ${Math.max(balance.total, 0)} available.`,
      );
    const promo = Math.min(Math.max(balance.promo, 0), credits);
    const paid = credits - promo;
    const rows = [
      [CreditKind.PROMO, promo],
      [CreditKind.PAID, paid],
    ].filter(([, n]) => (n as number) > 0);
    for (const [kind, n] of rows)
      await manager.query(
        `INSERT INTO credit_ledger (tenant_id, kind, amount, reason, source_type, source_id)
         VALUES ($1, $2, $3, 'advert_spend', $4, $5)`,
        [tenantId, kind, -(n as number), source.type, source.id],
      );
    return { paid, promo };
  }

  // Gives back up to what that source spent, by kind; a second return for the same source and reason is refused.
  async giveBack(
    manager: EntityManager,
    tenantId: string,
    credits: number,
    source: { type: CreditSource; id: string },
    reason: CreditReason,
  ): Promise<number> {
    if (credits <= 0) return 0;
    await this.lock(manager, tenantId);
    const spent: { kind: CreditKind; spent: string }[] = await manager.query(
      `SELECT kind,
              (-COALESCE(sum(amount) FILTER (WHERE reason = 'advert_spend'), 0)
               - COALESCE(sum(amount) FILTER (WHERE reason <> 'advert_spend'), 0))::bigint AS spent
       FROM credit_ledger WHERE source_type = $1 AND source_id = $2 AND tenant_id = $3
       GROUP BY kind`,
      [source.type, source.id, tenantId],
    );
    // Paid credits come back before promotional ones.
    let left = credits;
    let returned = 0;
    for (const kind of [CreditKind.PAID, CreditKind.PROMO]) {
      const open = Number(spent.find((s) => s.kind === kind)?.spent ?? 0);
      const n = Math.min(open, left);
      if (n <= 0) continue;
      const res = await manager.query(
        `INSERT INTO credit_ledger (tenant_id, kind, amount, reason, source_type, source_id)
         VALUES ($1, $2, $3, $4, $5, $6)
         ON CONFLICT ON CONSTRAINT uq_credit_ledger_source DO NOTHING RETURNING id`,
        [tenantId, kind, n, reason, source.type, source.id],
      );
      if (res.length) {
        left -= n;
        returned += n;
      }
    }
    return returned;
  }

  takeBack(
    manager: EntityManager,
    tenantId: string,
    kind: CreditKind,
    credits: number,
    source: { type: CreditSource; id: string },
    reason: CreditReason,
    note: string | null = null,
    platformAdminId: string | null = null,
  ): Promise<number> {
    return takeBackCredits(
      manager,
      tenantId,
      kind,
      credits,
      source,
      reason,
      note,
      platformAdminId,
    );
  }

  // Serialises every change to one church's credits for the rest of the transaction.
  private lock(manager: EntityManager, tenantId: string) {
    return manager.query(
      `SELECT pg_advisory_xact_lock(hashtext('credits:' || $1))`,
      [tenantId],
    );
  }

  private tenantId(): string {
    const id = this.cls.get('tenantId');
    if (!id) throw new ForbiddenException('No church for this request.');
    return id;
  }
}
