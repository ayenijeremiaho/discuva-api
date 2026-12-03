import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { Repository } from 'typeorm';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { GivingOption } from '../../finance/entity/giving-option.entity';
import { TitheRecord } from '../../tithe/entity/tithe-record.entity';
import { TitheSource } from '../../finance/enum/finance.enum';
import { Member } from '../../member/entity/member.entity';
import { GivingCheckoutService } from '../../giving-checkout/service/giving-checkout.service';
import { ConnectionHealthService } from '../../connection-health/service/connection-health.service';
import { ConnectionKind } from '../../connection-health/connection-health.constants';
import { AuditLogService } from '../../utility/service/audit-log.service';
import { CacheService } from '../../utility/service/cache.service';
import { DiscoverTermsService } from '../../discover-terms/service/discover-terms.service';
import { csvCell } from '../../member/utility/member-csv';
import { PublicGift } from '../entity/public-gift.entity';
import { PublicGivingSettings } from '../entity/public-giving-settings.entity';
import {
  PublicGiftsQueryDto,
  PublicGivingSettingsDto,
} from '../dto/public-giving.dto';
import { PublicGiftStatus, settingsCacheKey } from '../public-giving.constants';
import { TenantCurrencyService } from '../../utility/service/tenant-currency.service';
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';

// Months run midnight to midnight in the church's own timezone, not UTC.
export const monthRange = (month: string | undefined, timeZone: string) => {
  const m = /^\d{4}-\d{2}$/.test(month ?? '')
    ? month!
    : formatInTimeZone(new Date(), timeZone, 'yyyy-MM');
  const [y, mo] = m.split('-').map(Number);
  const next =
    mo === 12 ? `${y + 1}-01` : `${y}-${String(mo + 1).padStart(2, '0')}`;
  return {
    month: m,
    from: fromZonedTime(`${m}-01T00:00:00`, timeZone),
    to: fromZonedTime(`${next}-01T00:00:00`, timeZone),
  };
};

// The church's side of the public giving page: switching it on, and the gifts it brings in.
@Injectable()
export class PublicGiftAdminService {
  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(PublicGift)
    private readonly giftRepo: Repository<PublicGift>,
    @InjectRepository(PublicGivingSettings)
    private readonly settingsRepo: Repository<PublicGivingSettings>,
    @InjectRepository(GivingOption)
    private readonly optionRepo: Repository<GivingOption>,
    @InjectRepository(Member)
    private readonly memberRepo: Repository<Member>,
    @InjectRepository(TitheRecord)
    private readonly recordRepo: Repository<TitheRecord>,
    private readonly giving: GivingCheckoutService,
    private readonly health: ConnectionHealthService,
    private readonly audit: AuditLogService,
    private readonly cache: CacheService,
    private readonly config: ConfigService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly tenantCurrency: TenantCurrencyService,
    private readonly terms: DiscoverTermsService,
  ) {}

  async settings() {
    const tenantId = this.cls.get('tenantId');
    const [row, church, options, config] = await Promise.all([
      this.settingsRepo.findOneBy({ id: 1 }),
      this.tenantRepo.findOne({
        where: { id: tenantId },
        select: { id: true, subdomain: true, verifiedAt: true },
      }),
      this.optionRepo.find({
        where: { isActive: true },
        select: { id: true, name: true, showPublic: true },
        order: { name: 'ASC' },
      }),
      this.giving.givingConfig(tenantId),
    ]);
    const paymentsWorking =
      !!config &&
      (await this.health.isUsable(ConnectionKind.PAYMENT_GIVING, { tenantId }));
    return {
      isOn: !!row?.isOn,
      minMinor: Number(row?.minMinor ?? 50000),
      currency: await this.currency(),
      link: church ? `${this.webUrl()}/give/${church.subdomain}` : null,
      options,
      ready: {
        verified: !!church?.verifiedAt,
        givingAccount: !!config,
        paymentsWorking,
        optionsShown: options.some((o) => o.showPublic),
      },
    };
  }

  async updateSettings(dto: PublicGivingSettingsDto, adminId: string) {
    const current = await this.settingsRepo.findOneBy({ id: 1 });
    if (dto.isOn === true && !current?.isOn) await this.terms.require();
    await this.settingsRepo.save({
      id: 1,
      isOn: dto.isOn ?? current?.isOn ?? false,
      minMinor: String(dto.minMinor ?? current?.minMinor ?? 50000),
    });
    this.clearCache();
    this.audit.log('PUBLIC_GIVING_UPDATED', {
      actorId: adminId,
      metadata: dto as unknown as Record<string, unknown>,
    });
    return this.settings();
  }

  // Which giving options the public page offers; set here so it works without the Finance plan.
  async showOption(id: string, showPublic: boolean, adminId: string) {
    const option = await this.optionRepo.findOneBy({ id });
    if (!option) throw new NotFoundException('Giving option not found.');
    await this.optionRepo.update(id, { showPublic });
    this.clearCache();
    this.audit.log('PUBLIC_GIVING_UPDATED', {
      actorId: adminId,
      targetId: id,
      targetName: option.name,
      metadata: { showPublic },
    });
    return { id, showPublic };
  }

  // Giving options' "show on the public page" changes go through the options API; the page cache follows.
  clearCache(): void {
    this.cache
      .delGlobal(`${settingsCacheKey}:${this.cls.get('tenantId')}`)
      .catch(() => undefined);
  }

  async list(q: PublicGiftsQueryDto) {
    const { month, from, to } = monthRange(q.month, await this.timeZone());
    const page = q.page ?? 1;
    const limit = q.limit ?? 20;
    const [[items, total], [totals]] = await Promise.all([
      this.paidQb(from, to)
        .leftJoinAndSelect('g.givingOption', 'o')
        .leftJoinAndSelect('g.linkedMember', 'm')
        .orderBy('g.paidAt', 'DESC')
        .skip((page - 1) * limit)
        .take(limit)
        .getManyAndCount(),
      this.giftRepo.query(
        `SELECT count(*)::int AS gifts, COALESCE(sum(amount_minor), 0)::bigint AS "amountMinor"
           FROM public_gifts WHERE status = 'paid' AND paid_at >= $1 AND paid_at < $2`,
        [from, to],
      ) as Promise<{ gifts: number; amountMinor: string }[]>,
    ]);
    return {
      month,
      currency: await this.currency(),
      totals: { gifts: totals.gifts, amountMinor: Number(totals.amountMinor) },
      items: items.map((g) => this.row(g)),
      total,
      page,
      limit,
    };
  }

  async csv(month?: string): Promise<string> {
    const { from, to } = monthRange(month, await this.timeZone());
    const rows = await this.paidQb(from, to)
      .leftJoinAndSelect('g.givingOption', 'o')
      .leftJoinAndSelect('g.linkedMember', 'm')
      .orderBy('g.paidAt', 'ASC')
      .take(5000)
      .getMany();
    const header = [
      'Date',
      'Reference',
      'Name',
      'Email',
      'For',
      'Amount',
      'Fee',
      'Currency',
      'Paid via',
      'Linked member',
    ];
    const lines = rows.map((g) => {
      const r = this.row(g);
      return [
        g.paidAt?.toISOString().slice(0, 10),
        r.reference,
        r.name,
        r.email,
        r.purpose,
        (r.amountMinor / 100).toFixed(2),
        r.feeMinor === null ? '' : (r.feeMinor / 100).toFixed(2),
        r.currency,
        r.paidVia,
        r.linkedMember?.name ?? '',
      ]
        .map(csvCell)
        .join(',');
    });
    return [header.map(csvCell).join(','), ...lines].join('\n');
  }

  // Members whose email matches the giver's: offered, never applied by themselves.
  async suggestions(id: string) {
    const gift = await this.gift(id);
    const members = await this.memberRepo
      .createQueryBuilder('m')
      .select(['m.id', 'm.firstname', 'm.lastname', 'm.email'])
      .where('LOWER(m.email) = :email', {
        email: gift.giverEmail.toLowerCase(),
      })
      .take(5)
      .getMany();
    return members.map((m) => ({
      id: m.id,
      name: `${m.firstname} ${m.lastname}`.trim(),
      email: m.email,
    }));
  }

  // Moves the gift into the member's giving history as a gift record; the public total drops it in the same step.
  async link(id: string, memberId: string, adminId: string) {
    const gift = await this.gift(id);
    if (gift.linkedRecordId)
      throw new BadRequestException('This gift is already linked to a member.');
    const member = await this.memberRepo.findOne({
      where: { id: memberId },
      select: { id: true, firstname: true, lastname: true },
    });
    if (!member) throw new NotFoundException('Member not found.');
    const record = await this.recordRepo.save(
      this.recordRepo.create({
        member: { id: member.id },
        batch: null,
        amount: Number(gift.amount),
        paymentDate: (gift.paidAt ?? new Date()).toISOString().slice(0, 10),
        source: TitheSource.PAYMENT_GATEWAY,
        externalReference: gift.reference,
        paymentChannel: gift.provider,
        givingOption: gift.givingOptionId ? { id: gift.givingOptionId } : null,
      }),
    );
    await this.giftRepo.update(gift.id, {
      linkedMemberId: member.id,
      linkedRecordId: record.id,
      linkedBy: adminId,
      linkedAt: new Date(),
    });
    const name = `${member.firstname} ${member.lastname}`.trim();
    this.audit.log('PUBLIC_GIFT_LINKED', {
      actorId: adminId,
      targetId: gift.id,
      targetName: gift.reference,
      metadata: { memberId: member.id, member: name },
    });
    return { linkedMember: { id: member.id, name } };
  }

  async unlink(id: string, adminId: string) {
    const gift = await this.gift(id);
    if (!gift.linkedRecordId)
      throw new BadRequestException('This gift is not linked to a member.');
    const recordId = gift.linkedRecordId;
    await this.giftRepo.update(gift.id, {
      linkedMemberId: null,
      linkedRecordId: null,
      linkedBy: null,
      linkedAt: null,
    });
    await this.recordRepo.delete({ id: recordId });
    this.audit.log('PUBLIC_GIFT_UNLINKED', {
      actorId: adminId,
      targetId: gift.id,
      targetName: gift.reference,
      metadata: { memberId: gift.linkedMemberId },
    });
    return { linkedMember: null };
  }

  private async timeZone(): Promise<string> {
    const t = await this.tenantRepo.findOne({
      where: { id: this.cls.get('tenantId') },
      select: { id: true, timezone: true },
    });
    return t?.timezone || 'UTC';
  }

  private paidQb(from: Date, to: Date) {
    return this.giftRepo
      .createQueryBuilder('g')
      .where('g.status = :paid', { paid: PublicGiftStatus.PAID })
      .andWhere('g.paid_at >= :from AND g.paid_at < :to', { from, to });
  }

  private async gift(id: string): Promise<PublicGift> {
    const gift = await this.giftRepo.findOneBy({ id });
    if (!gift || gift.status !== PublicGiftStatus.PAID)
      throw new NotFoundException('Gift not found.');
    return gift;
  }

  private row(g: PublicGift) {
    return {
      id: g.id,
      reference: g.reference,
      paidAt: g.paidAt,
      name: g.giverName,
      email: g.giverEmail,
      keepInTouch: g.keepInTouch,
      purpose: g.givingOption?.name ?? null,
      amountMinor: Number(g.amountMinor),
      feeMinor: g.feeMinor === null ? null : Number(g.feeMinor),
      currency: g.currency,
      paidVia: [g.provider, g.paymentChannel].filter(Boolean).join(' · '),
      linkedMember: g.linkedMember
        ? {
            id: g.linkedMember.id,
            name: `${g.linkedMember.firstname} ${g.linkedMember.lastname}`.trim(),
          }
        : null,
    };
  }

  private currency(): Promise<string> {
    return this.tenantCurrency.resolveCurrencyCode();
  }

  private webUrl(): string {
    return (
      this.config.get<string>('WEB_APP_URL') ?? 'https://discuva.org'
    ).replace(/\/$/, '');
  }
}
