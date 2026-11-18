import { Body, Controller, Get, Patch, UseGuards } from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { CurrentAdmin } from '../../admin/decorator/current-admin.decorator';
import { Admin } from '../../admin/entity/admin.entity';
import { AppClsStore } from '../../tenant/interface/tenant-cls-store.interface';
import { UpdateDiscoverSettingsDto } from '../dto/update-discover-settings.dto';
import { DiscoverSettingsService } from '../service/discover-settings.service';

@UseGuards(AdminGuard)
@Controller('discover-listing')
export class DiscoverSettingsController {
  constructor(
    private readonly settings: DiscoverSettingsService,
    private readonly cls: ClsService<AppClsStore>,
  ) {}

  @RequiresPermission(AdminPermission.CHURCH_PROFILE_WRITE)
  @Get()
  view() {
    return this.settings.view(this.cls.get('tenantId'));
  }

  @RequiresPermission(AdminPermission.CHURCH_PROFILE_WRITE)
  @Patch()
  update(@CurrentAdmin() admin: Admin, @Body() dto: UpdateDiscoverSettingsDto) {
    return this.settings.update(this.cls.get('tenantId'), admin.isOwner, dto);
  }
}
