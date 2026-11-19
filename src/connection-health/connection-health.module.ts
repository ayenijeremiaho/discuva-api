import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bull';
import { TenantTypeOrmModule } from '../tenant/utility/tenant-typeorm.module';
import { Tenant } from '../tenant/entity/tenant.entity';
import { Admin } from '../admin/entity/admin.entity';
import { TenantGivingProviderConfig } from '../giving-checkout/entity/tenant-giving-provider-config.entity';
import { GivingProvider } from '../giving-checkout/entity/giving-provider.entity';
import { TenantCommunicationProviderConfig } from '../platform-admin/entity/tenant-communication-provider-config.entity';
import { CommunicationProvider } from '../platform-admin/entity/communication-provider.entity';
import { TenantYoutubeIntegration } from '../integrations/youtube/entity/tenant-youtube-integration.entity';
import { SocialAccount } from '../social-media/entity/social-account.entity';
import { ConnectionHealth } from './entity/connection-health.entity';
import { CONNECTION_HEALTH_QUEUE } from './connection-health.constants';
import { ConnectionHealthService } from './service/connection-health.service';
import { ConnectionAlertService } from './service/connection-alert.service';
import { ConnectionViewService } from './service/connection-view.service';
import { ConnectionHealthProcessor } from './processor/connection-health.processor';
import {
  ConnectionHealthController,
  ConsoleConnectionHealthController,
} from './controller/connection-health.controller';

// Global so every sender (email, SMS, payments, social, YouTube) can report without importing it.
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      ConnectionHealth,
      Tenant,
      TenantGivingProviderConfig,
      GivingProvider,
      TenantCommunicationProviderConfig,
      CommunicationProvider,
      TenantYoutubeIntegration,
    ]),
    TenantTypeOrmModule.forFeature([Admin, SocialAccount]),
    BullModule.registerQueue({ name: CONNECTION_HEALTH_QUEUE }),
  ],
  controllers: [ConnectionHealthController, ConsoleConnectionHealthController],
  providers: [
    ConnectionHealthService,
    ConnectionAlertService,
    ConnectionViewService,
    ConnectionHealthProcessor,
  ],
  exports: [ConnectionHealthService],
})
export class ConnectionHealthModule {}
