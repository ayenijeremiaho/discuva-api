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
  AdvertQuoteDto,
  ResubmitAdvertDto,
  SubmitAdvertDto,
} from '../dto/advert.dto';
import {
  PublishTermsDto,
  ReviewNoteDto,
  UpdateAdPackageDto,
  UpdateAdPlaceDto,
} from '../dto/advert-review.dto';
import { AdvertService } from '../service/advert.service';
import { AdvertReviewService } from '../service/advert-review.service';

// A church promoting its own events. Submitting and cancelling move credits, so they need billing:write.
@UseGuards(AdminGuard)
@Controller('adverts')
export class AdvertsController {
  constructor(private readonly adverts: AdvertService) {}

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Get('events/:eventId/promote')
  catalogue(@Param('eventId', ParseUUIDPipe) eventId: string) {
    return this.adverts.catalogue(eventId);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post('quote')
  quote(@Body() dto: AdvertQuoteDto) {
    return this.adverts.quote(dto);
  }

  @RequiresPermission(AdminPermission.BILLING_WRITE)
  @Post()
  submit(@Body() dto: SubmitAdvertDto, @CurrentAdmin() admin: Admin) {
    return this.adverts.submit(dto, admin);
  }

  @RequiresPermission(AdminPermission.EVENTS_READ)
  @Get()
  mine() {
    return this.adverts.mine();
  }

  @RequiresPermission(AdminPermission.BILLING_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post(':id/cancel')
  cancel(@Param('id', ParseUUIDPipe) id: string) {
    return this.adverts.cancel(id);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post(':id/resubmit')
  resubmit(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ResubmitAdvertDto,
  ) {
    return this.adverts.resubmit(id, dto);
  }
}

// @Public() skips the member sign-in check only; PlatformAdminGuard does the staff check.
@Public()
@UseGuards(PlatformAdminGuard)
@Controller('platform/adverts')
export class ConsoleAdvertsController {
  constructor(private readonly review: AdvertReviewService) {}

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_REVIEW)
  @Get('review')
  queue(@Query('view') view?: string) {
    return this.review.reviewQueue(view === 'live' ? 'live' : 'waiting');
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_REVIEW)
  @Get(':id')
  detail(@Param('id', ParseUUIDPipe) id: string) {
    return this.review.detail(id);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_REVIEW)
  @HttpCode(HttpStatus.OK)
  @Post(':id/approve')
  approve(
    @Param('id', ParseUUIDPipe) id: string,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.review.approve(id, staff.id);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_REVIEW)
  @HttpCode(HttpStatus.OK)
  @Post(':id/needs-changes')
  needsChanges(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewNoteDto,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.review.needsChanges(id, staff.id, dto.note);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_REVIEW)
  @HttpCode(HttpStatus.OK)
  @Post(':id/reject')
  reject(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewNoteDto,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.review.reject(id, staff.id, dto.note);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_REVIEW)
  @HttpCode(HttpStatus.OK)
  @Post(':id/stop')
  stop(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ReviewNoteDto,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.review.stop(id, staff.id, dto.note);
  }
}

@Public()
@UseGuards(PlatformAdminGuard)
@Controller('platform/ad-settings')
export class ConsoleAdSettingsController {
  constructor(private readonly review: AdvertReviewService) {}

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_REVIEW)
  @Get('places')
  places() {
    return this.review.places();
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_MANAGE)
  @Patch('places/:code')
  updatePlace(
    @Param('code') code: string,
    @Body() dto: UpdateAdPlaceDto,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.review.updatePlace(code, dto, staff.id);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_REVIEW)
  @Get('packages')
  packages() {
    return this.review.packages();
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_MANAGE)
  @Patch('packages/:key')
  updatePackage(
    @Param('key') key: string,
    @Body() dto: UpdateAdPackageDto,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.review.updatePackage(key, dto, staff.id);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_REVIEW)
  @Get('terms')
  terms() {
    return this.review.terms();
  }

  @RequiresPlatformPermission(PlatformAdminPermission.ADS_MANAGE)
  @Post('terms')
  publishTerms(
    @Body() dto: PublishTermsDto,
    @CurrentPlatformAdmin() staff: PlatformAdminAuth,
  ) {
    return this.review.publishTerms(dto.url, staff.id);
  }
}
