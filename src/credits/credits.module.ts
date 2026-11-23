import { Global, Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Tenant } from '../tenant/entity/tenant.entity';
import { BillingCheckoutSession } from '../billing/entity/billing-checkout-session.entity';
import { BillingModule } from '../billing/billing.module';
import { PlatformAdminSecurityEvent } from '../platform-admin/entity/platform-admin-security-event.entity';
import { CreditPack } from './entity/credit-pack.entity';
import { CreditLedger } from './entity/credit-ledger.entity';
import { CreditAdjustment } from './entity/credit-adjustment.entity';
import { CreditService } from './service/credit.service';
import { CreditAdminService } from './service/credit-admin.service';
import {
  ConsoleCreditsController,
  CreditsController,
} from './controller/credits.controller';

// Global so adverts can spend and return credits without importing it.
@Global()
@Module({
  imports: [
    TypeOrmModule.forFeature([
      CreditPack,
      CreditLedger,
      CreditAdjustment,
      Tenant,
      BillingCheckoutSession,
      PlatformAdminSecurityEvent,
    ]),
    BillingModule,
  ],
  controllers: [CreditsController, ConsoleCreditsController],
  providers: [CreditService, CreditAdminService],
  exports: [CreditService],
})
export class CreditsModule {}
