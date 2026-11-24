import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { CurrentAdmin } from '../../admin/decorator/current-admin.decorator';
import { Admin } from '../../admin/entity/admin.entity';
import { Public } from '../../auth/decorator/public.decorator';
import { PlatformAdminGuard } from '../../platform-admin/guard/platform-admin.guard';
import { RequiresPlatformPermission } from '../../platform-admin/decorator/requires-platform-permission.decorator';
import { PlatformAdminPermission } from '../../platform-admin/enum/platform-admin-permission.enum';
import { CurrentPlatformAdmin } from '../../platform-admin/decorator/current-platform-admin.decorator';
import { PlatformAdminAuth } from '../../platform-admin/interface/platform-admin-auth.interface';
import {
  BuyCreditsDto,
  CreditAdjustmentDto,
  CreditPackDto,
  CreditsPageDto,
  UpdateCreditPackDto,
} from '../dto/credits.dto';
import { CreditService } from '../service/credit.service';
import { CreditAdminService } from '../service/credit-admin.service';

// The church's credits page and buying packs.
@UseGuards(AdminGuard)
@Controller('credits')
export class CreditsController {
  constructor(private readonly credits: CreditService) {}

  @RequiresPermission(AdminPermission.BILLING_READ)
  @Get()
  overview(@Query() query: CreditsPageDto) {
    return this.credits.overview(query.page);
  }

  @RequiresPermission(AdminPermission.BILLING_WRITE)
  @Post('checkout')
  buy(@Body() dto: BuyCreditsDto, @CurrentAdmin() admin: Admin) {
    return this.credits.startPackCheckout(
      dto.packId,
      admin.member.email,
      dto.provider,
      dto.successUrl,
      dto.cancelUrl,
    );
  }
}

// @Public() skips the member sign-in check only; PlatformAdminGuard does the staff check.
@Public()
@UseGuards(PlatformAdminGuard)
@Controller('platform/credits')
export class ConsoleCreditsController {
  constructor(private readonly admin: CreditAdminService) {}

  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('summary')
  summary() {
    return this.admin.summary();
  }

  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('packs')
  packs() {
    return this.admin.packs();
  }

  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_WRITE)
  @Post('packs')
  createPack(@Body() dto: CreditPackDto) {
    return this.admin.createPack(dto);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_WRITE)
  @Patch('packs/:id')
  updatePack(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateCreditPackDto,
  ) {
    return this.admin.updatePack(id, dto);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.BILLING_READ)
  @Get('tenants/:tenantId')
  forTenant(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.admin.forTenant(tenantId);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.CREDITS_ADJUST)
  @Get('adjustments')
  pending() {
    return this.admin.pendingAdjustments();
  }

  @RequiresPlatformPermission(PlatformAdminPermission.CREDITS_ADJUST)
  @Post('adjustments')
  adjust(
    @Body() dto: CreditAdjustmentDto,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.admin.requestAdjustment(
      staff.id,
      dto.tenantId,
      dto.amount,
      dto.reason,
      dto.kind,
    );
  }

  @RequiresPlatformPermission(PlatformAdminPermission.CREDITS_ADJUST)
  @HttpCode(HttpStatus.OK)
  @Post('adjustments/:id/approve')
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.admin.decide(staff.id, id, true);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.CREDITS_ADJUST)
  @HttpCode(HttpStatus.OK)
  @Post('adjustments/:id/decline')
  decline(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.admin.decide(staff.id, id, false);
  }
}
