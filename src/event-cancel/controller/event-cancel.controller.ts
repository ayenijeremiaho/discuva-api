import {
  Body,
  Controller,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { CurrentUser } from '../../auth/decorator/current-user.decorator';
import { MemberAuth } from '../../auth/interface/auth.interface';
import { EventCancelService } from '../service/event-cancel.service';
import { CancelEventDto, CancelPreviewQueryDto } from '../dto/cancel-event.dto';

@Controller('events')
@UseGuards(AdminGuard)
export class EventCancelController {
  constructor(private readonly cancels: EventCancelService) {}

  @Get('cancelled/refunds-due')
  @RequiresPermission(AdminPermission.EVENTS_READ)
  refundsDue() {
    return this.cancels.refundsDue();
  }

  @Get(':id/cancel-preview')
  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  preview(
    @Param('id', ParseUUIDPipe) id: string,
    @Query() q: CancelPreviewQueryDto,
  ) {
    return this.cancels.preview(id, q.scope);
  }

  @Post(':id/cancel')
  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  cancel(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: CancelEventDto,
    @CurrentUser() user: MemberAuth,
  ) {
    return this.cancels.cancel(id, dto, user.id);
  }
}
