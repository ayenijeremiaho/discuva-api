import { Module } from '@nestjs/common';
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
import { TicketSaleService } from './service/ticket-sale.service';
import { TicketsProcessor } from './processor/tickets.processor';
import {
  TicketPublicController,
  TicketWebhookController,
} from './controller/ticket-public.controller';

@Module({
  imports: [
    TypeOrmModule.forFeature([Tenant]),
    TenantTypeOrmModule.forFeature([
      EventTicketSettings,
      EventTicketType,
      TicketOrder,
      TicketOrderItem,
      Admin,
    ]),
    BullModule.registerQueue({ name: TICKETS_QUEUE }),
    GivingCheckoutModule,
    CommunicationProviderModule,
    BillingModule,
  ],
  controllers: [TicketPublicController, TicketWebhookController],
  providers: [TicketSaleService, TicketsProcessor],
  exports: [TicketSaleService],
})
export class TicketsModule {}
