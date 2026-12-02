import {
  BadRequestException,
  ForbiddenException,
  Injectable,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { Repository } from 'typeorm';
import { EventSeries } from '../../event/entity/event-series.entity';
import { EventAudienceEnum } from '../../event/enums/event-audience.enum';
import { Page } from '../../pages/entity/page.entity';
import {
  DISCOVER_SETTINGS_ID,
  DiscoverSettings,
} from '../entity/discover-settings.entity';
import { DiscoverListing } from '../entity/discover-listing.entity';
import { UpdateDiscoverSettingsDto } from '../dto/update-discover-settings.dto';
import { DiscoverListingService } from './discover-listing.service';
import { DiscoverQueueService } from './discover-queue.service';
import { DiscoverTermsService } from '../../discover-terms/service/discover-terms.service';

const NOTE_MAX = 120;

// Settings → Discover listing: what the church shows, with a live preview of its listing.
@Injectable()
export class DiscoverSettingsService {
  constructor(
    @InjectRepository(DiscoverSettings)
    private readonly settingsRepo: Repository<DiscoverSettings>,
    @InjectRepository(DiscoverListing)
    private readonly listingRepo: Repository<DiscoverListing>,
    @InjectRepository(EventSeries)
    private readonly seriesRepo: Repository<EventSeries>,
    @InjectRepository(Page)
    private readonly pageRepo: Repository<Page>,
    private readonly listings: DiscoverListingService,
    private readonly queue: DiscoverQueueService,
    private readonly terms: DiscoverTermsService,
  ) {}

  async view(tenantId: string) {
    const [settings, series, pages, preview, live, terms] = await Promise.all([
      this.settingsRepo.findOne({ where: { id: DISCOVER_SETTINGS_ID } }),
      this.seriesRepo.find({
        where: { isActive: true, audience: EventAudienceEnum.EVERYONE },
        select: {
          id: true,
          name: true,
          recurrencePattern: true,
          recurrenceInterval: true,
        },
        order: { name: 'ASC' },
      }),
      this.pageRepo.find({
        where: { isPublished: true },
        select: { id: true, title: true, slug: true },
        order: { title: 'ASC' },
      }),
      this.listings.previewHere(),
      this.listingRepo.findOne({
        where: { tenantId },
        select: {
          tenantId: true,
          hiddenAt: true,
          hiddenReason: true,
          updatedAt: true,
        },
      }),
      this.terms.status(tenantId),
    ]);
    const hidden = new Set(settings?.hiddenSeries ?? []);
    return {
      discoverOn: preview.reason !== 'DISCOVER_OFF',
      listed: preview.reason !== 'SWITCHED_OFF' && settings?.listed !== false,
      notListedReason: preview.reason,
      hiddenByStaff: live?.hiddenAt
        ? { at: live.hiddenAt, reason: live.hiddenReason }
        : null,
      lastBuiltAt: live?.updatedAt ?? null,
      services: series.map((s) => ({
        id: s.id,
        name: s.name,
        pattern: s.recurrencePattern,
        interval: s.recurrenceInterval,
        shown: !hidden.has(s.id),
        note: settings?.seriesNotes?.[s.id] ?? null,
      })),
      pages,
      pageId: settings?.pageId ?? null,
      town: settings?.town ?? null,
      region: settings?.region ?? null,
      visitExpiryDays: settings?.visitExpiryDays ?? 7,
      posterStyle: settings?.posterStyle ?? null,
      preview: preview.row,
      terms,
    };
  }

  async update(
    tenantId: string,
    isOwner: boolean,
    dto: UpdateDiscoverSettingsDto,
  ) {
    if (dto.listed !== undefined && !isOwner) {
      throw new ForbiddenException(
        'Only an account owner can show or hide the listing.',
      );
    }
    if (dto.pageId) {
      const published = await this.pageRepo.exists({
        where: { id: dto.pageId, isPublished: true },
      });
      if (!published)
        throw new BadRequestException('Pick one of your published pages.');
    }
    const notes = dto.seriesNotes
      ? Object.fromEntries(
          Object.entries(dto.seriesNotes)
            .filter(
              ([id, note]) =>
                /^[0-9a-f-]{36}$/i.test(id) && typeof note === 'string',
            )
            .map(([id, note]) => [id, note.trim().slice(0, NOTE_MAX)])
            .filter(([, note]) => note),
        )
      : undefined;
    const current =
      (await this.settingsRepo.findOne({
        where: { id: DISCOVER_SETTINGS_ID },
      })) ?? this.settingsRepo.create({ id: DISCOVER_SETTINGS_ID });
    if (dto.listed === true && current.listed !== true)
      await this.terms.require(tenantId);
    Object.assign(current, {
      ...(dto.listed !== undefined && { listed: dto.listed }),
      ...(dto.hiddenSeries && { hiddenSeries: [...new Set(dto.hiddenSeries)] }),
      ...(notes && { seriesNotes: notes }),
      ...(dto.pageId !== undefined && { pageId: dto.pageId }),
      ...(dto.town !== undefined && { town: dto.town?.trim() || null }),
      ...(dto.region !== undefined && { region: dto.region?.trim() || null }),
      ...(dto.posterStyle !== undefined && { posterStyle: dto.posterStyle }),
      ...(dto.visitExpiryDays !== undefined && {
        visitExpiryDays: dto.visitExpiryDays,
      }),
    });
    await this.settingsRepo.save(current);
    await this.queue.rebuildNow(tenantId);
    return this.view(tenantId);
  }
}
