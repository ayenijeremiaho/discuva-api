import { Injectable, Logger } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import {
  DataSource,
  EntitySubscriberInterface,
  InsertEvent,
  RemoveEvent,
  UpdateEvent,
} from 'typeorm';
import { Event } from '../event/entity/event.entity';
import { EventSeries } from '../event/entity/event-series.entity';
import { ServiceSlot } from '../event/entity/service-slot.entity';
import { EventConfig } from '../event/entity/event-config.entity';
import { Venue } from '../venue/entity/venue.entity';
import { Page } from '../pages/entity/page.entity';
import { DiscoverSettings } from './entity/discover-settings.entity';
import { EventMinister } from '../event/entity/event-minister.entity';
import { DiscoverQueueService } from './service/discover-queue.service';

// What a listing is built from: a write to any of these marks the church for one rebuild.
const LISTING_SOURCES = new Set<unknown>([
  Event,
  EventSeries,
  ServiceSlot,
  EventConfig,
  Venue,
  Page,
  DiscoverSettings,
  EventMinister,
]);

@Injectable()
export class DiscoverSubscriber implements EntitySubscriberInterface {
  private readonly logger = new Logger(DiscoverSubscriber.name);

  constructor(
    @InjectDataSource() dataSource: DataSource,
    private readonly queue: DiscoverQueueService,
  ) {
    dataSource.subscribers.push(this);
  }

  private changed(target: unknown): void {
    if (!LISTING_SOURCES.has(target)) return;
    this.queue
      .changed()
      .catch((err: Error) =>
        this.logger.warn(`Discover rebuild not queued: ${err.message}`),
      );
  }

  afterInsert(event: InsertEvent<unknown>): void {
    this.changed(event.metadata.target);
  }

  afterUpdate(event: UpdateEvent<unknown>): void {
    this.changed(event.metadata.target);
  }

  afterRemove(event: RemoveEvent<unknown>): void {
    this.changed(event.metadata.target);
  }
}
