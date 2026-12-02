import { Body, Controller, Get, Patch, Query, UseGuards } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { CurrentAdmin } from '../../admin/decorator/current-admin.decorator';
import { Admin } from '../../admin/entity/admin.entity';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { UpdateDiscoverSettingsDto } from '../dto/update-discover-settings.dto';
import { DiscoverSettingsService } from '../service/discover-settings.service';
import { DiscoverInsightsService } from '../service/discover-insights.service';
import { DiscoverInsightsQueryDto } from '../dto/discover-query.dto';

@UseGuards(AdminGuard)
@Controller('discover-listing')
export class DiscoverSettingsController {
  constructor(
    private readonly settings: DiscoverSettingsService,
    private readonly cls: ClsService<AppClsStore>,
    private readonly insights: DiscoverInsightsService,
  ) {}

  @RequiresPermission(AdminPermission.CHURCH_PROFILE_WRITE)
  @Get()
  view() {
    return this.settings.view(this.cls.get('tenantId'));
  }

  // Views, visits, tickets and advert results; free plans see this month's totals only.
  @RequiresPermission(AdminPermission.CHURCH_PROFILE_WRITE)
  @Get('insights')
  insightsFor(@Query() q: DiscoverInsightsQueryDto) {
    return this.insights.insights(this.cls.get('tenantId'), q.month);
  }

  @RequiresPermission(AdminPermission.CHURCH_PROFILE_WRITE)
  @Patch()
  update(@CurrentAdmin() admin: Admin, @Body() dto: UpdateDiscoverSettingsDto) {
    return this.settings.update(this.cls.get('tenantId'), admin.isOwner, dto);
  }
}
