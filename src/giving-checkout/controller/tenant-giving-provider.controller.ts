import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  Patch,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { RequiresModule } from '../../church-settings/decorator/requires-module.decorator';
import { ModuleEnabledGuard } from '../../church-settings/guard/module-enabled.guard';
import {
  PaymentPurposeQueryDto,
  SetGivingProviderActiveDto,
  UpsertGivingProviderConfigDto,
} from '../dto/upsert-giving-provider-config.dto';
import { TenantGivingProviderService } from '../service/tenant-giving-provider.service';

// Tenant self-service — a church admin sets their own giving-checkout
// vendor credentials. Not under /platform (excluded from TenantMiddleware
// entirely) — this needs the requesting tenant resolved.
@RequiresModule('tithe')
@UseGuards(AdminGuard, ModuleEnabledGuard)
@Controller('finance/giving-providers')
export class TenantGivingProviderController {
  constructor(private readonly service: TenantGivingProviderService) {}

  @RequiresPermission(AdminPermission.TITHE_READ)
  @Get()
  list() {
    return this.service.listProviders();
  }

  // Before :providerId so "tickets" isn't read as a provider id.
  @RequiresPermission(AdminPermission.TITHE_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post('tickets/use-giving')
  useGivingForTickets() {
    return this.service.useGivingAccountForTickets();
  }

  @RequiresPermission(AdminPermission.TITHE_WRITE)
  @Put(':providerId')
  upsert(
    @Param('providerId') providerId: string,
    @Body() dto: UpsertGivingProviderConfigDto,
    @Query() query: PaymentPurposeQueryDto,
  ) {
    return this.service.upsertConfig(providerId, dto, query.purpose);
  }

  @RequiresPermission(AdminPermission.TITHE_WRITE)
  @Patch(':providerId')
  setActive(
    @Param('providerId') providerId: string,
    @Body() dto: SetGivingProviderActiveDto,
    @Query() query: PaymentPurposeQueryDto,
  ) {
    return this.service.setActive(providerId, dto.isActive, query.purpose);
  }
}
