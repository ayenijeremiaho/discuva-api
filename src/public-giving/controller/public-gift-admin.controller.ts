import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { CurrentAdmin } from '../../admin/decorator/current-admin.decorator';
import { Admin } from '../../admin/entity/admin.entity';
import { RequiresModule } from '../../church-settings/decorator/requires-module.decorator';
import { ModuleEnabledGuard } from '../../church-settings/guard/module-enabled.guard';
import { PublicGiftAdminService } from '../service/public-gift-admin.service';
import {
  LinkGiftDto,
  PublicGiftsQueryDto,
  PublicGivingSettingsDto,
  ShowOptionDto,
} from '../dto/public-giving.dto';

@RequiresModule('tithe')
@UseGuards(AdminGuard, ModuleEnabledGuard)
@Controller('finance')
export class PublicGiftAdminController {
  constructor(private readonly gifts: PublicGiftAdminService) {}

  @RequiresPermission(AdminPermission.TITHE_READ)
  @Get('public-giving')
  settings() {
    return this.gifts.settings();
  }

  @RequiresPermission(AdminPermission.TITHE_WRITE)
  @Patch('public-giving')
  update(@Body() dto: PublicGivingSettingsDto, @CurrentAdmin() admin: Admin) {
    return this.gifts.updateSettings(dto, admin.id);
  }

  @RequiresPermission(AdminPermission.TITHE_WRITE)
  @Patch('public-giving/options/:id')
  showOption(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: ShowOptionDto,
    @CurrentAdmin() admin: Admin,
  ) {
    return this.gifts.showOption(id, dto.showPublic, admin.id);
  }

  @RequiresPermission(AdminPermission.TITHE_READ)
  @Get('public-gifts')
  list(@Query() q: PublicGiftsQueryDto) {
    return this.gifts.list(q);
  }

  @RequiresPermission(AdminPermission.TITHE_READ)
  @Get('public-gifts.csv')
  async csv(@Query() q: PublicGiftsQueryDto, @Res() res: Response) {
    const csv = await this.gifts.csv(q.month);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition':
        'attachment; filename="gifts-without-an-account.csv"',
    });
    res.end(csv);
  }

  @RequiresPermission(AdminPermission.TITHE_READ)
  @Get('public-gifts/:id/suggestions')
  suggestions(@Param('id', ParseUUIDPipe) id: string) {
    return this.gifts.suggestions(id);
  }

  @RequiresPermission(AdminPermission.TITHE_WRITE)
  @Post('public-gifts/:id/link')
  link(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: LinkGiftDto,
    @CurrentAdmin() admin: Admin,
  ) {
    return this.gifts.link(id, dto.memberId, admin.id);
  }

  @RequiresPermission(AdminPermission.TITHE_WRITE)
  @Delete('public-gifts/:id/link')
  unlink(@Param('id', ParseUUIDPipe) id: string, @CurrentAdmin() admin: Admin) {
    return this.gifts.unlink(id, admin.id);
  }
}
