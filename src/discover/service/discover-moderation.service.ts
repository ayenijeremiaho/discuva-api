import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { ClsService } from 'nestjs-cls';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { In, IsNull, MoreThanOrEqual, Not, Repository } from 'typeorm';
import { Tenant } from '../../tenant/entity/tenant.entity';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { runInTenantContext } from '../../tenant/utility/run-in-tenant-context';
import { Admin } from '../../admin/entity/admin.entity';
import { CacheService } from '../../utility/service/cache.service';
import { UtilityService } from '../../utility/service/utility.service';
import { DiscoverListing } from '../entity/discover-listing.entity';
import { DiscoverEvent } from '../entity/discover-event.entity';
import {
  DiscoverModerationAction,
  DiscoverModerationLog,
} from '../entity/discover-moderation-log.entity';
import { HideDto } from '../dto/discover-moderation.dto';
import { listingCacheKey } from './discover-public.service';

const reasonText = (dto: HideDto) =>
  (dto.details?.trim()
    ? `${dto.reason}: ${dto.details.trim()}`
    : dto.reason
  ).slice(0, 300);

// Console: staff hide or restore a listing or one event. Hidden items stay hidden until restored, even through rebuilds.
@Injectable()
export class DiscoverModerationService {
  private readonly logger = new Logger(DiscoverModerationService.name);

  constructor(
    @InjectRepository(Tenant)
    private readonly tenantRepo: Repository<Tenant>,
    @InjectRepository(DiscoverListing)
    private readonly listingRepo: Repository<DiscoverListing>,
    @InjectRepository(DiscoverEvent)
    private readonly eventRepo: Repository<DiscoverEvent>,
    @InjectRepository(DiscoverModerationLog)
    private readonly logRepo: Repository<DiscoverModerationLog>,
    @InjectRepository(Admin)
    private readonly adminRepo: Repository<Admin>,
    private readonly cache: CacheService,
    private readonly utility: UtilityService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
  ) {}

  // The church's page in the console: its listing, its upcoming events, and the latest decisions.
  async overview(tenantId: string) {
    const [listing, events, log] = await Promise.all([
      this.listingRepo.findOne({
        where: { tenantId },
        select: {
          tenantId: true,
          address: true,
          name: true,
          hiddenAt: true,
          hiddenReason: true,
          updatedAt: true,
          meetingTimes: true,
        },
      }),
      this.eventRepo.find({
        where: { tenantId, endsAt: MoreThanOrEqual(new Date()) },
        select: {
          eventId: true,
          title: true,
          startsAt: true,
          hiddenAt: true,
          hiddenReason: true,
        },
        order: { startsAt: 'ASC' },
        take: 50,
      }),
      this.logRepo.find({
        where: { tenantId },
        order: { createdAt: 'DESC' },
        take: 10,
      }),
    ]);
    return {
      listing: listing
        ? {
            address: listing.address,
            name: listing.name,
            hiddenAt: listing.hiddenAt,
            hiddenReason: listing.hiddenReason,
            updatedAt: listing.updatedAt,
            services: listing.meetingTimes?.length ?? 0,
          }
        : null,
      events,
      log,
    };
  }

  // Everything staff have hidden, newest first.
  async hidden() {
    const [listings, events] = await Promise.all([
      this.listingRepo.find({
        where: { hiddenAt: Not(IsNull()) },
        select: {
          tenantId: true,
          address: true,
          name: true,
          hiddenAt: true,
          hiddenReason: true,
        },
        order: { hiddenAt: 'DESC' },
        take: 200,
      }),
      this.eventRepo.find({
        where: { hiddenAt: Not(IsNull()) },
        select: {
          tenantId: true,
          eventId: true,
          title: true,
          startsAt: true,
          hiddenAt: true,
          hiddenReason: true,
        },
        order: { hiddenAt: 'DESC' },
        take: 200,
      }),
    ]);
    const churches = await this.tenantRepo.find({
      where: { id: In([...new Set(events.map((e) => e.tenantId))]) },
      select: { id: true, name: true },
    });
    const nameOf = new Map(churches.map((c) => [c.id, c.name]));
    return {
      listings,
      events: events.map((e) => ({
        ...e,
        churchName: nameOf.get(e.tenantId) ?? '',
      })),
    };
  }

  async hideListing(tenantId: string, dto: HideDto, adminId: string) {
    const listing = await this.listingRepo.findOne({
      where: { tenantId },
      select: { tenantId: true, address: true, name: true },
    });
    if (!listing)
      throw new NotFoundException('This church is not listed on Discover.');
    const reason = reasonText(dto);
    await this.listingRepo.update(
      { tenantId },
      { hiddenAt: new Date(), hiddenReason: reason },
    );
    await this.record(
      tenantId,
      null,
      DiscoverModerationAction.HIDE_LISTING,
      reason,
      adminId,
    );
    this.refresh(listing.address);
    this.tellOwners(
      tenantId,
      'Your Discover listing has been hidden',
      `Discuva staff have hidden ${listing.name} from Discover. Reason: ${reason}. It stays hidden until staff restore it. Reply to this email or contact support if you think this is a mistake.`,
    );
    return { hidden: true };
  }

  async restoreListing(tenantId: string, adminId: string) {
    const listing = await this.listingRepo.findOne({
      where: { tenantId },
      select: { tenantId: true, address: true, name: true },
    });
    if (!listing)
      throw new NotFoundException('This church is not listed on Discover.');
    await this.listingRepo.update(
      { tenantId },
      { hiddenAt: null, hiddenReason: null },
    );
    await this.record(
      tenantId,
      null,
      DiscoverModerationAction.RESTORE_LISTING,
      null,
      adminId,
    );
    this.refresh(listing.address);
    this.tellOwners(
      tenantId,
      'Your Discover listing is back',
      `${listing.name} is showing on Discover again.`,
    );
    return { hidden: false };
  }

  async hideEvent(eventId: string, dto: HideDto, adminId: string) {
    const event = await this.eventRepo.findOne({
      where: { eventId },
      select: { tenantId: true, eventId: true, title: true },
    });
    if (!event) throw new NotFoundException('This event is not on Discover.');
    const reason = reasonText(dto);
    await this.eventRepo.update(
      { eventId },
      { hiddenAt: new Date(), hiddenReason: reason },
    );
    await this.record(
      event.tenantId,
      eventId,
      DiscoverModerationAction.HIDE_EVENT,
      reason,
      adminId,
    );
    this.refresh(null);
    this.tellOwners(
      event.tenantId,
      'An event was hidden from Discover',
      `Discuva staff have hidden "${event.title}" from Discover. Reason: ${reason}. Your members still see it in the app.`,
    );
    return { hidden: true };
  }

  async restoreEvent(eventId: string, adminId: string) {
    const event = await this.eventRepo.findOne({
      where: { eventId },
      select: { tenantId: true, eventId: true, title: true },
    });
    if (!event) throw new NotFoundException('This event is not on Discover.');
    await this.eventRepo.update(
      { eventId },
      { hiddenAt: null, hiddenReason: null },
    );
    await this.record(
      event.tenantId,
      eventId,
      DiscoverModerationAction.RESTORE_EVENT,
      null,
      adminId,
    );
    this.refresh(null);
    this.tellOwners(
      event.tenantId,
      'Your event is back on Discover',
      `"${event.title}" is showing on Discover again.`,
    );
    return { hidden: false };
  }

  private record(
    tenantId: string,
    eventId: string | null,
    action: DiscoverModerationAction,
    reason: string | null,
    adminId: string,
  ) {
    return this.logRepo.insert({
      tenantId,
      eventId,
      action,
      reason,
      platformAdminId: adminId,
    });
  }

  // Hidden means gone at once, so the cached searches go too.
  private refresh(address: string | null): void {
    if (address) this.cache.delGlobal(listingCacheKey(address));
    this.cache.flushGlobalNamespace('discover').catch(() => undefined);
  }

  private tellOwners(tenantId: string, heading: string, message: string): void {
    this.ownersOf(tenantId)
      .then((owners) =>
        owners.forEach((o) =>
          this.utility.sendEmailWithTemplate(
            o.email,
            heading,
            'admin-security-notice',
            { name: o.firstname ?? 'Admin', heading, message },
          ),
        ),
      )
      .catch((err: Error) =>
        this.logger.warn(`Discover moderation email not sent: ${err.message}`),
      );
  }

  private async ownersOf(
    tenantId: string,
  ): Promise<{ email: string; firstname: string | null }[]> {
    const church = await this.tenantRepo.findOne({
      where: { id: tenantId },
      select: { id: true, schemaName: true },
    });
    if (!church) return [];
    return runInTenantContext(
      this.cls,
      this.txHost,
      { tenantId, schemaName: church.schemaName },
      async () => {
        const owners = await this.adminRepo.find({
          where: { isOwner: true, isActive: true },
          relations: ['member'],
        });
        return owners
          .filter((o) => o.member?.email)
          .map((o) => ({
            email: o.member.email,
            firstname: o.member.firstname,
          }));
      },
    );
  }
}
