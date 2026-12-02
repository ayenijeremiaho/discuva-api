import { Module } from '@nestjs/common';
import { DiscoverTermsModule } from '../discover-terms/discover-terms.module';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bull';
import { TenantTypeOrmModule } from '../tenant/utility/tenant-typeorm.module';
import { Tenant } from '../tenant/entity/tenant.entity';
import { Admin } from '../admin/entity/admin.entity';
import { GivingCheckoutModule } from '../giving-checkout/giving-checkout.module';
import { CommunicationProviderModule } from '../communication-provider/communication-provider.module';
import { BillingModule } from '../billing/billing.module';
import { EventTicketSettings } from './entity/event-ticket-settings.entity';
import { EventTicketType } from './entity/event-ticket-type.entity';
import { TicketOrder } from './entity/ticket-order.entity';
import { TicketOrderItem } from './entity/ticket-order-item.entity';
import { TICKETS_QUEUE } from './tickets.constants';
import { TicketMessage } from './entity/ticket-message.entity';
import { Event } from '../event/entity/event.entity';
import { Member } from '../member/entity/member.entity';
import { SmsModule } from '../sms/sms.module';
import { DepartmentModule } from '../department/department.module';
import { TicketCheckinService } from './service/ticket-checkin.service';
import { TicketLinkService } from './service/ticket-link.service';
import { TicketNoticeService } from './service/ticket-notice.service';
import { TicketsSubscriber } from './tickets.subscriber';
import { TicketIncomeService } from './service/ticket-income.service';
import { TicketIncomeController } from './controller/ticket-income.controller';
import {
  TicketDoorAdminController,
  TicketDoorsAdminController,
  TicketDoorMemberController,
} from './controller/ticket-door.controller';
import { TicketAdminService } from './service/ticket-admin.service';
import { TicketMessageService } from './service/ticket-message.service';
import { TicketAdminController } from './controller/ticket-admin.controller';
import { TicketSaleService } from './service/ticket-sale.service';
import { TicketsProcessor } from './processor/tickets.processor';
import {
  TicketPublicController,
  TicketWebhookController,
} from './controller/ticket-public.controller';

@Module({
  imports: [
    DiscoverTermsModule,
    TypeOrmModule.forFeature([Tenant]),
    TenantTypeOrmModule.forFeature([
      EventTicketSettings,
      EventTicketType,
      TicketOrder,
      TicketOrderItem,
      TicketMessage,
      Event,
      Admin,
      Member,
    ]),
    BullModule.registerQueue({ name: TICKETS_QUEUE }),
    GivingCheckoutModule,
    CommunicationProviderModule,
    BillingModule,
    SmsModule,
    DepartmentModule,
  ],
  controllers: [
    TicketPublicController,
    TicketWebhookController,
    TicketAdminController,
    TicketDoorAdminController,
    TicketDoorsAdminController,
    TicketDoorMemberController,
    TicketIncomeController,
  ],
  providers: [
    TicketSaleService,
    TicketAdminService,
    TicketMessageService,
    TicketCheckinService,
    TicketLinkService,
    TicketNoticeService,
    TicketIncomeService,
    TicketsSubscriber,
    TicketsProcessor,
  ],
  exports: [TicketSaleService, TicketNoticeService],
})
export class TicketsModule {}
