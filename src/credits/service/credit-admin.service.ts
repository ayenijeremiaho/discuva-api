import {
  BadRequestException,
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { DataSource, Repository } from 'typeorm';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { TenantOnboardingStatus } from '../../tenant/enum/tenant-onboarding-status.enum';
import { PlatformSettingsService } from '../../platform-admin/service/platform-settings.service';
import { PlatformSettingKey } from '../../platform-admin/enum/platform-setting-key.enum';
import { PlatformAdminSecurityEvent } from '../../platform-admin/entity/platform-admin-security-event.entity';
import { CreditPack } from '../entity/credit-pack.entity';
import { CreditLedger } from '../entity/credit-ledger.entity';
import {
  AdjustmentStatus,
  CreditAdjustment,
} from '../entity/credit-adjustment.entity';
import {
  CreditKind,
  CreditReason,
  CreditSource,
  REASON_LABEL,
} from '../credits.constants';
import { CreditService } from './credit.service';

export interface PackInput {
  credits: number;
  priceMinor: number;
  currency?: string;
  note?: string | null;
  position?: number;
  isActive?: boolean;
}

// Console side of credits: packs, staff adjustments (with a second approver above a set size), and the money check.
@Injectable()
export class CreditAdminService {
  constructor(
    @InjectRepository(CreditPack)
    private readonly packRepo: Repository<CreditPack>,
    @InjectRepository(CreditLedger)
    private readonly ledgerRepo: Repository<CreditLedger>,
    @InjectRepository(CreditAdjustment)
    private readonly adjustmentRepo: Repository<CreditAdjustment>,
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(PlatformAdminSecurityEvent)
    private readonly securityRepo: Repository<PlatformAdminSecurityEvent>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly credits: CreditService,
    private readonly settings: PlatformSettingsService,
  ) {}

  packs() {
    return this.packRepo.find({ order: { position: 'ASC', credits: 'ASC' } });
  }

  createPack(input: PackInput) {
    return this.packRepo.save(
      this.packRepo.create({
        credits: input.credits,
        priceMinor: String(input.priceMinor),
        currency: input.currency ?? 'NGN',
        note: input.note ?? null,
        position: input.position ?? 0,
        isActive: input.isActive ?? true,
      }),
    );
  }

  // Changing a pack never touches credits already bought: those were fixed on the checkout.
  async updatePack(id: string, input: Partial<PackInput>) {
    const pack = await this.packRepo.findOneBy({ id });
    if (!pack) throw new NotFoundException('Credit pack not found.');
    Object.assign(pack, {
      ...input,
      ...(input.priceMinor !== undefined && {
        priceMinor: String(input.priceMinor),
      }),
    });
    return this.packRepo.save(pack);
  }

  // Credits issued against money received, for spotting anything that doesn't add up.
  async summary() {
    const [money, issued, pending] = await Promise.all([
      this.dataSource.query(
        `SELECT COALESCE(sum(amount_cents - COALESCE(refunded_amount_cents, 0)), 0)::bigint AS minor,
                COALESCE(sum(COALESCE(refunded_amount_cents, 0)), 0)::bigint AS refunded,
                COALESCE(sum(credits), 0)::bigint AS credits
         FROM billing_checkout_sessions WHERE type = 'credit_pack' AND status IN ('completed', 'refunded')`,
      ) as Promise<{ minor: string; refunded: string; credits: string }[]>,
      this.dataSource.query(
        `SELECT reason, kind, COALESCE(sum(amount), 0)::bigint AS total
         FROM credit_ledger GROUP BY reason, kind`,
      ) as Promise<{ reason: string; kind: string; total: string }[]>,
      this.adjustmentRepo.count({
        where: { status: AdjustmentStatus.PENDING },
      }),
    ]);
    const sum = (pred: (r: { reason: string; kind: string }) => boolean) =>
      issued.filter(pred).reduce((n, r) => n + Number(r.total), 0);
    const bought = sum((r) => r.reason === 'pack_purchase');
    const paidFor = Number(money[0]?.credits ?? 0);
    return {
      moneyReceivedMinor: Number(money[0]?.minor ?? 0),
      moneyRefundedMinor: Number(money[0]?.refunded ?? 0),
      creditsPaidFor: paidFor,
      creditsBought: bought,
      welcomeGiven: sum((r) => r.reason === 'welcome'),
      spent: -sum((r) => r.reason === 'advert_spend'),
      returned: sum(
        (r) => r.reason.startsWith('advert_') && r.reason !== 'advert_spend',
      ),
      adjusted: sum((r) => r.reason === 'adjustment'),
      refundTakenBack: -sum((r) => r.reason === 'pack_refunded'),
      outstanding: sum(() => true),
      pendingAdjustments: pending,
      // Bought credits must match every pack ever paid for; refunds are counted separately, so they never trip this.
      mismatch: bought !== paidFor,
    };
  }

  // One church's credits for its console page.
  async forTenant(tenantId: string) {
    const [balance, history, adjustments] = await Promise.all([
      this.credits.balance(tenantId),
      this.ledgerRepo.find({
        where: { tenantId },
        order: { createdAt: 'DESC' },
        take: 30,
      }),
      this.adjustmentRepo.find({
        where: { tenantId },
        order: { createdAt: 'DESC' },
        take: 10,
      }),
    ]);
    return {
      balance,
      history: history.map((h) => ({
        id: h.id,
        amount: h.amount,
        kind: h.kind,
        what: REASON_LABEL[h.reason] ?? h.reason,
        note: h.note,
        at: h.createdAt,
      })),
      adjustments,
    };
  }

  pendingAdjustments() {
    return this.adjustmentRepo.find({
      where: { status: AdjustmentStatus.PENDING },
      order: { createdAt: 'DESC' },
      take: 50,
    });
  }

  async requestAdjustment(
    actorId: string,
    tenantId: string,
    amount: number,
    reason: string,
    kind: CreditKind = CreditKind.PAID,
  ) {
    if (!Number.isInteger(amount) || amount === 0)
      throw new BadRequestException('Enter a whole number of credits.');
    if (reason.trim().length < 10)
      throw new BadRequestException('Write the reason for the change.');
    await this.assertAdjustable(tenantId);
    const above = await this.settings.getNumber(
      PlatformSettingKey.CREDIT_ADJUST_APPROVAL_ABOVE,
    );
    // The limit covers everything one person changed without a second approval in the last day,
    // so many small adjustments can't add up to an unapproved large one.
    const { adjustment, needsApproval } = await this.dataSource.transaction(
      async (manager) => {
        await manager.query(
          `SELECT pg_advisory_xact_lock(hashtext('credit-adjust:' || $1))`,
          [actorId],
        );
        const [{ done }]: { done: number }[] = await manager.query(
          `SELECT COALESCE(sum(abs(amount)), 0)::int AS done FROM credit_adjustments
            WHERE requested_by = $1 AND created_at > now() - interval '1 day'
              AND status <> 'declined' AND (decided_by IS NULL OR decided_by = requested_by)`,
          [actorId],
        );
        const saved = await manager.save(
          manager.create(CreditAdjustment, {
            tenantId,
            amount,
            kind,
            reason: reason.trim(),
            requestedBy: actorId,
          }),
        );
        return {
          adjustment: saved,
          needsApproval: done + Math.abs(amount) > above,
        };
      },
    );
    await this.log(
      actorId,
      `requested credit adjustment ${amount} for ${tenantId}`,
    );
    if (needsApproval) return adjustment;
    return this.apply(adjustment, actorId);
  }

  async decide(actorId: string, id: string, approve: boolean) {
    const adjustment = await this.adjustmentRepo.findOneBy({ id });
    if (!adjustment || adjustment.status !== AdjustmentStatus.PENDING)
      throw new NotFoundException('No pending adjustment with that id.');
    if (adjustment.requestedBy === actorId)
      throw new ForbiddenException(
        'A second staff member has to approve this change.',
      );
    if (!approve) {
      await this.adjustmentRepo.update(adjustment.id, {
        status: AdjustmentStatus.DECLINED,
        decidedBy: actorId,
        decidedAt: new Date(),
      });
      await this.log(actorId, `declined credit adjustment ${adjustment.id}`);
      return { ...adjustment, status: AdjustmentStatus.DECLINED };
    }
    await this.assertAdjustable(adjustment.tenantId);
    return this.apply(adjustment, actorId);
  }

  // A suspended church or an unfinished sign-up can't spend credits, so none are added or taken.
  private async assertAdjustable(tenantId: string): Promise<void> {
    const tenant = await this.tenantRepo.findOne({
      where: { id: tenantId },
      select: { id: true, isActive: true, onboardingStatus: true },
    });
    if (!tenant) throw new NotFoundException('Church not found.');
    if (tenant.onboardingStatus !== TenantOnboardingStatus.ACTIVE)
      throw new ConflictException(
        'Credits can be adjusted once this church is set up.',
      );
    if (!tenant.isActive)
      throw new ConflictException(
        'Credits can be adjusted while the church is active.',
      );
  }

  private async apply(adjustment: CreditAdjustment, actorId: string) {
    const kind = adjustment.kind ?? CreditKind.PAID;
    const source = { type: CreditSource.ADJUSTMENT, id: adjustment.id };
    const applied = await this.dataSource.transaction(async (manager) => {
      let amount = adjustment.amount;
      if (amount < 0) {
        const taken = await this.credits.takeBack(
          manager,
          adjustment.tenantId,
          kind,
          -amount,
          source,
          CreditReason.ADJUSTMENT,
          adjustment.reason,
          actorId,
        );
        if (!taken)
          throw new ConflictException(
            `There are no ${KIND_LABEL[kind]} credits left to take back.`,
          );
        amount = -taken;
      } else {
        await manager.query(
          `SELECT pg_advisory_xact_lock(hashtext('credits:' || $1))`,
          [adjustment.tenantId],
        );
        await manager.query(
          `INSERT INTO credit_ledger (tenant_id, kind, amount, reason, source_type, source_id, note, platform_admin_id)
           VALUES ($1, $2, $3, 'adjustment', 'adjustment', $4, $5, $6)`,
          [
            adjustment.tenantId,
            kind,
            amount,
            adjustment.id,
            adjustment.reason,
            actorId,
          ],
        );
      }
      await manager.update(CreditAdjustment, adjustment.id, {
        status: AdjustmentStatus.APPLIED,
        appliedAmount: amount,
        decidedBy: actorId,
        decidedAt: new Date(),
      });
      return amount;
    });
    await this.log(
      actorId,
      `applied credit adjustment ${applied} ${kind} for ${adjustment.tenantId}`,
    );
    return {
      ...adjustment,
      status: AdjustmentStatus.APPLIED,
      appliedAmount: applied,
      short: Math.abs(adjustment.amount) - Math.abs(applied),
    };
  }

  private log(actorId: string, action: string) {
    return this.securityRepo.insert({
      platformAdminId: actorId,
      actorId,
      action: action.slice(0, 250),
    });
  }
}

const KIND_LABEL: Record<CreditKind, string> = {
  [CreditKind.PAID]: 'bought',
  [CreditKind.PROMO]: 'welcome',
};
