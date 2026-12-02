import { Module } from '@nestjs/common';
import { DiscoverTermsModule } from '../discover-terms/discover-terms.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { TenantTypeOrmModule } from '../tenant/utility/tenant-typeorm.module';
import { Tenant } from '../tenant/entity/tenant.entity';
import { GivingOption } from '../finance/entity/giving-option.entity';
import { TitheAccount } from '../tithe/entity/tithe-account.entity';
import { TitheRecord } from '../tithe/entity/tithe-record.entity';
import { Member } from '../member/entity/member.entity';
import { GivingCheckoutModule } from '../giving-checkout/giving-checkout.module';
import { CommunicationProviderModule } from '../communication-provider/communication-provider.module';
import { UtilityModule } from '../utility/utility.module';
import { AdminModule } from '../admin/admin.module';
import { PublicGift } from './entity/public-gift.entity';
import { PublicGivingSettings } from './entity/public-giving-settings.entity';
import { PublicGivingService } from './service/public-giving.service';
import { PublicGiftAdminService } from './service/public-gift-admin.service';
import { PublicGivingController } from './controller/public-giving.controller';
import { PublicGiftAdminController } from './controller/public-gift-admin.controller';

@Module({
  imports: [
    DiscoverTermsModule,
    TypeOrmModule.forFeature([Tenant]),
    TenantTypeOrmModule.forFeature([
      PublicGift,
      PublicGivingSettings,
      GivingOption,
      TitheAccount,
      TitheRecord,
      Member,
    ]),
    GivingCheckoutModule,
    CommunicationProviderModule,
    UtilityModule,
    AdminModule,
  ],
  controllers: [PublicGivingController, PublicGiftAdminController],
  providers: [PublicGivingService, PublicGiftAdminService],
})
export class PublicGivingModule {}
