import {
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { IsEnum, IsInt, IsOptional, IsString, Max, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { Public } from '../../auth/decorator/public.decorator';
import { PlatformAdminGuard } from '../../platform-admin/guard/platform-admin.guard';
import { RequiresPlatformPermission } from '../../platform-admin/decorator/requires-platform-permission.decorator';
import { PlatformAdminPermission } from '../../platform-admin/enum/platform-admin-permission.enum';
import { ConnectionKind } from '../connection-health.constants';
import { ConnectionViewService } from '../service/connection-view.service';
import { ConnectionHealthService } from '../service/connection-health.service';

export class ConsoleConnectionQueryDto {
  @IsOptional()
  @IsEnum(ConnectionKind)
  kind?: ConnectionKind;

  @IsOptional()
  @IsString()
  search?: string;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

@UseGuards(AdminGuard)
@Controller('connections')
export class ConnectionHealthController {
  constructor(private readonly view: ConnectionViewService) {}

  @RequiresPermission(AdminPermission.COMMUNICATION_PROVIDERS_READ)
  @Get()
  list() {
    return this.view.list();
  }

  @RequiresPermission(AdminPermission.COMMUNICATION_PROVIDERS_READ)
  @Get('problems')
  problems() {
    return this.view.problems();
  }
}

// @Public() skips the member sign-in check only; PlatformAdminGuard does the staff check.
@Public()
@UseGuards(PlatformAdminGuard)
@Controller('platform/connections')
export class ConsoleConnectionHealthController {
  constructor(
    private readonly view: ConnectionViewService,
    private readonly health: ConnectionHealthService,
  ) {}

  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post(':id/remind')
  remind(@Param('id', ParseUUIDPipe) id: string) {
    return this.health.remindNow(id);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get()
  problems(@Query() query: ConsoleConnectionQueryDto) {
    return this.view.consoleProblems(query);
  }

  @RequiresPlatformPermission(PlatformAdminPermission.TENANTS_READ)
  @Get('summary')
  summary() {
    return this.view.consoleSummary();
  }
}
