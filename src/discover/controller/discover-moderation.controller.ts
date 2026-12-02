import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  UseGuards,
} from '@nestjs/common';
import { PlatformAdminGuard } from '../../platform-admin/guard/platform-admin.guard';
import { RequiresPlatformPermission } from '../../platform-admin/decorator/requires-platform-permission.decorator';
import { PlatformAdminPermission } from '../../platform-admin/enum/platform-admin-permission.enum';
import { CurrentPlatformAdmin } from '../../platform-admin/decorator/current-platform-admin.decorator';
import { PlatformAdminAuth } from '../../platform-admin/interface/platform-admin-auth.interface';
import { HideDto } from '../dto/discover-moderation.dto';
import { Public } from '../../auth/decorator/public.decorator';
import { DiscoverModerationService } from '../service/discover-moderation.service';

// @Public() skips the member sign-in check only; PlatformAdminGuard does the staff check, like every /platform/* controller.
@Public()
@UseGuards(PlatformAdminGuard)
@Controller('platform/discover')
export class DiscoverModerationController {
  constructor(private readonly moderation: DiscoverModerationService) {}

  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('hidden')
  hidden() {
    return this.moderation.hidden();
  }

  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('tenants/:tenantId')
  overview(@Param('tenantId', ParseUUIDPipe) tenantId: string) {
    return this.moderation.overview(tenantId);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post('tenants/:tenantId/hide')
  hideListing(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Body() dto: HideDto,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.moderation.hideListing(tenantId, dto, admin.id);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post('tenants/:tenantId/restore')
  restoreListing(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.moderation.restoreListing(tenantId, admin.id);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post('events/:eventId/hide')
  hideEvent(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: HideDto,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.moderation.hideEvent(eventId, dto, admin.id);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post('events/:eventId/restore')
  restoreEvent(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @CurrentPlatformAdmin() admin: PlatformAdminAuth,
  ) {
    return this.moderation.restoreEvent(eventId, admin.id);
  }
}
