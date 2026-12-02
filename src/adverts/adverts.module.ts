import { Module } from '@nestjs/common';
import { DiscoverTermsModule } from '../discover-terms/discover-terms.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bull';
import { TenantTypeOrmModule } from '../tenant/utility/tenant-typeorm.module';
import { Tenant } from '../tenant/entity/tenant.entity';
import { Admin } from '../admin/entity/admin.entity';
import { DiscoverEvent } from '../discover/entity/discover-event.entity';
import { PlatformAdminSecurityEvent } from '../platform-admin/entity/platform-admin-security-event.entity';
import { AdPlace } from './entity/ad-place.entity';
import { AdPackage } from './entity/ad-package.entity';
import { DiscoverTerms } from './entity/discover-terms.entity';
import { Advert } from './entity/advert.entity';
import { AdvertDay } from './entity/advert-day.entity';
import { ADVERTS_QUEUE } from './adverts.constants';
import { AdvertService } from './service/advert.service';
import { AdvertReviewService } from './service/advert-review.service';
import { AdvertPublicService } from './service/advert-public.service';
import { AdvertsProcessor } from './processor/adverts.processor';
import {
  AdvertsController,
  ConsoleAdSettingsController,
  ConsoleAdvertsController,
} from './controller/adverts.controller';

@Module({
  imports: [
    DiscoverTermsModule,
    TypeOrmModule.forFeature([
      AdPlace,
      AdPackage,
      DiscoverTerms,
      Advert,
      AdvertDay,
      Tenant,
      DiscoverEvent,
      PlatformAdminSecurityEvent,
    ]),
    TenantTypeOrmModule.forFeature([Admin]),
    BullModule.registerQueue({ name: ADVERTS_QUEUE }),
  ],
  controllers: [
    AdvertsController,
    ConsoleAdvertsController,
    ConsoleAdSettingsController,
  ],
  providers: [
    AdvertService,
    AdvertReviewService,
    AdvertPublicService,
    AdvertsProcessor,
  ],
  exports: [AdvertService, AdvertPublicService],
})
export class AdvertsModule {}
