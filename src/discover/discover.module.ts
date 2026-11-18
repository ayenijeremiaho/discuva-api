import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bull';
import { TenantTypeOrmModule } from '../tenant/utility/tenant-typeorm.module';
import { Tenant } from '../tenant/entity/tenant.entity';
import { Event } from '../event/entity/event.entity';
import { EventSeries } from '../event/entity/event-series.entity';
import { Venue } from '../venue/entity/venue.entity';
import { Page } from '../pages/entity/page.entity';
import { DiscoverListing } from './entity/discover-listing.entity';
import { DiscoverSettings } from './entity/discover-settings.entity';
import { DISCOVER_QUEUE } from './discover.constants';
import { DiscoverQueueService } from './service/discover-queue.service';
import { DiscoverListingService } from './service/discover-listing.service';
import { DiscoverSettingsService } from './service/discover-settings.service';
import { DiscoverProcessor } from './processor/discover.processor';
import { DiscoverSubscriber } from './discover.subscriber';
import { DiscoverSettingsController } from './controller/discover-settings.controller';

// Global so profile, verification and console code can queue listing rebuilds without importing Discover.
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([Tenant, DiscoverListing]),
    TenantTypeOrmModule.forFeature([
      DiscoverSettings,
      EventSeries,
      Event,
      Venue,
      Page,
    ]),
    BullModule.registerQueue({ name: DISCOVER_QUEUE }),
  ],
  controllers: [DiscoverSettingsController],
  providers: [
    DiscoverQueueService,
    DiscoverListingService,
    DiscoverSettingsService,
    DiscoverProcessor,
    DiscoverSubscriber,
  ],
  exports: [DiscoverQueueService],
})
export class DiscoverModule {}
