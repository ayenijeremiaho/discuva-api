import { Module } from '@nestjs/common';
import { TenantTypeOrmModule } from '../tenant/utility/tenant-typeorm.module';
import { Event } from '../event/entity/event.entity';
import { Member } from '../member/entity/member.entity';
import { Announcement } from '../announcement/entity/announcement.entity';
import { EventModule } from '../event/event.module';
import { TicketsModule } from '../tickets/tickets.module';
import { DiscoverModule } from '../discover/discover.module';
import { AdvertsModule } from '../adverts/adverts.module';
import { UtilityModule } from '../utility/utility.module';
import { EventCancelService } from './service/event-cancel.service';
import { EventCancelController } from './controller/event-cancel.controller';

@Module({
  imports: [
    TenantTypeOrmModule.forFeature([Event, Member, Announcement]),
    EventModule,
    TicketsModule,
    DiscoverModule,
    AdvertsModule,
    UtilityModule,
  ],
  controllers: [EventCancelController],
  providers: [EventCancelService],
})
export class EventCancelModule {}
