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
import { PlannedVisit } from './entity/planned-visit.entity';
import { DiscoverEvent } from './entity/discover-event.entity';
import { EventMinister } from '../event/entity/event-minister.entity';
import { EventDiscoverService } from './service/event-discover.service';
import { EventDiscoverController } from './controller/event-discover.controller';
import { Admin } from '../admin/entity/admin.entity';
import { DiscoverVisitService } from './service/discover-visit.service';
import { DISCOVER_QUEUE } from './discover.constants';
import { DiscoverQueueService } from './service/discover-queue.service';
import { DiscoverListingService } from './service/discover-listing.service';
import { DiscoverSettingsService } from './service/discover-settings.service';
import { DiscoverProcessor } from './processor/discover.processor';
import { DiscoverSubscriber } from './discover.subscriber';
import { DiscoverSettingsController } from './controller/discover-settings.controller';
import { DiscoverPublicController } from './controller/discover-public.controller';
import { DiscoverPublicService } from './service/discover-public.service';

// Global so profile, verification and console code can queue listing rebuilds without importing Discover.
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([Tenant, DiscoverListing, DiscoverEvent]),
    TenantTypeOrmModule.forFeature([
      DiscoverSettings,
      EventSeries,
      Event,
      Venue,
      Page,
      PlannedVisit,
      Admin,
      EventMinister,
    ]),
    BullModule.registerQueue({ name: DISCOVER_QUEUE }),
  ],
  controllers: [
    DiscoverSettingsController,
    DiscoverPublicController,
    EventDiscoverController,
  ],
  providers: [
    DiscoverQueueService,
    DiscoverListingService,
    DiscoverSettingsService,
    DiscoverPublicService,
    DiscoverVisitService,
    EventDiscoverService,
    DiscoverProcessor,
    DiscoverSubscriber,
  ],
  exports: [DiscoverQueueService, DiscoverVisitService],
})
export class DiscoverModule {}
