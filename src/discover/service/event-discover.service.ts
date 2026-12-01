import {
  BadRequestException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { TransactionHost } from '@nestjs-cls/transactional';
import { TransactionalAdapterTypeOrm } from '@nestjs-cls/transactional-adapter-typeorm';
import { ClsService } from 'nestjs-cls';
import { Repository } from 'typeorm';
import { Event } from '../../event/entity/event.entity';
import { EventMinister } from '../../event/entity/event-minister.entity';
import { EventAudienceEnum } from '../../event/enums/event-audience.enum';
import { CloudinaryService } from '../../utility/service/cloudinary.service';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { UpdateEventDiscoverDto } from '../dto/event-discover.dto';
import { DiscoverEvent } from '../entity/discover-event.entity';
import { DiscoverQueueService } from './discover-queue.service';

// The admin event form's Discover section: the switch, the poster and the guest ministers.
@Injectable()
export class EventDiscoverService {
  constructor(
    @InjectRepository(Event)
    private readonly eventRepo: Repository<Event>,
    @InjectRepository(EventMinister)
    private readonly ministerRepo: Repository<EventMinister>,
    @InjectRepository(DiscoverEvent)
    private readonly copyRepo: Repository<DiscoverEvent>,
    private readonly cloudinary: CloudinaryService,
    private readonly queue: DiscoverQueueService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly txHost: TransactionHost<TransactionalAdapterTypeOrm>,
  ) {}

  async get(eventId: string) {
    const event = await this.event(eventId);
    const [ministers, copy] = await Promise.all([
      this.ministerRepo.find({
        where: { event: { id: eventId } },
        order: { sortOrder: 'ASC' },
      }),
      this.copyRepo.findOne({
        where: { tenantId: this.cls.get('tenantId'), eventId },
        select: { eventId: true, hiddenAt: true, hiddenReason: true },
      }),
    ]);
    const discoverOn = await this.queue.isOnFor(this.cls.get('tenantId'));
    return {
      discoverOn,
      // The public page exists only once the listing rebuild has copied the event and staff haven't hidden it.
      live: discoverOn && !!copy && !copy.hiddenAt,
      openToEveryone: event.audience === EventAudienceEnum.EVERYONE,
      showOnDiscover: event.showOnDiscover,
      posterUrl: event.posterUrl,
      hiddenByStaff: copy?.hiddenAt
        ? { at: copy.hiddenAt, reason: copy.hiddenReason }
        : null,
      ministers: ministers.map((m) => ({
        id: m.id,
        name: m.name,
        role: m.role,
        link: m.link,
        photoUrl: m.photoUrl,
        photoPublicId: m.photoPublicId,
      })),
    };
  }

  async update(eventId: string, dto: UpdateEventDiscoverDto) {
    const event = await this.event(eventId);
    if (dto.showOnDiscover && event.audience !== EventAudienceEnum.EVERYONE) {
      throw new BadRequestException(
        'Only events open to everyone can be shown on Discover.',
      );
    }
    const before = await this.ministerRepo.find({
      where: { event: { id: eventId } },
      select: { id: true, photoPublicId: true },
    });
    const manager = this.txHost.tx;
    await manager.update(Event, eventId, {
      showOnDiscover: dto.showOnDiscover,
    });
    await manager.delete(EventMinister, { event: { id: eventId } });
    if (dto.ministers.length) {
      await manager.insert(
        EventMinister,
        dto.ministers.map((m, i) => ({
          event: { id: eventId },
          name: m.name.trim(),
          role: m.role,
          link: m.link?.trim() || null,
          photoUrl: m.photoUrl ?? null,
          photoPublicId: m.photoUrl ? (m.photoPublicId ?? null) : null,
          sortOrder: i,
        })),
      );
    }
    const kept = new Set(
      dto.ministers.map((m) => m.photoPublicId).filter(Boolean),
    );
    for (const m of before) {
      if (m.photoPublicId && !kept.has(m.photoPublicId)) {
        this.cloudinary.deleteByPublicId(m.photoPublicId, 'image');
      }
    }
    return this.get(eventId);
  }

  async setPoster(eventId: string, file: Express.Multer.File) {
    const event = await this.event(eventId);
    const uploaded = await this.cloudinary.uploadBuffer(
      file.buffer,
      'event-posters',
      undefined,
      file.mimetype,
    );
    await this.eventRepo.update(eventId, {
      posterUrl: uploaded.secureUrl,
      posterPublicId: uploaded.publicId,
    });
    if (event.posterPublicId)
      this.cloudinary.deleteByPublicId(event.posterPublicId, 'image');
    return { posterUrl: uploaded.secureUrl };
  }

  async removePoster(eventId: string) {
    const event = await this.event(eventId);
    await this.eventRepo.update(eventId, {
      posterUrl: null,
      posterPublicId: null,
    });
    if (event.posterPublicId)
      this.cloudinary.deleteByPublicId(event.posterPublicId, 'image');
    return { posterUrl: null };
  }

  async uploadMinisterPhoto(eventId: string, file: Express.Multer.File) {
    await this.event(eventId);
    const uploaded = await this.cloudinary.uploadBuffer(
      file.buffer,
      'event-ministers',
      undefined,
      file.mimetype,
    );
    return { photoUrl: uploaded.secureUrl, photoPublicId: uploaded.publicId };
  }

  private async event(id: string): Promise<Event> {
    const event = await this.eventRepo.findOne({
      where: { id },
      select: {
        id: true,
        audience: true,
        showOnDiscover: true,
        posterUrl: true,
        posterPublicId: true,
      },
    });
    if (!event) throw new NotFoundException('Event not found');
    return event;
  }
}
