import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Request,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { CurrentAdmin } from '../../admin/decorator/current-admin.decorator';
import { Admin } from '../../admin/entity/admin.entity';
import { JwtAuthGuard } from '../../auth/guard/jwt-auth.guard';
import { DoorCheckInDto, DoorLookupDto } from '../dto/checkin.dto';
import { TicketCheckinService } from '../service/ticket-checkin.service';

const nameOf = (m?: { firstname?: string | null; lastname?: string | null }) =>
  [m?.firstname, m?.lastname].filter(Boolean).join(' ') || 'Usher';

// Admin portal door check-in: admins with "Check in tickets".
@UseGuards(AdminGuard)
@Controller('events/:eventId/tickets/door')
export class TicketDoorAdminController {
  constructor(private readonly checkin: TicketCheckinService) {}

  @RequiresPermission(AdminPermission.TICKETS_CHECK_IN)
  @Get()
  door(@Param('eventId', ParseUUIDPipe) eventId: string) {
    return this.checkin.door(eventId);
  }

  @RequiresPermission(AdminPermission.TICKETS_CHECK_IN)
  @Get('lookup')
  lookup(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: DoorLookupDto,
  ) {
    return this.checkin.lookup(eventId, query.q);
  }

  @RequiresPermission(AdminPermission.TICKETS_CHECK_IN)
  @HttpCode(HttpStatus.OK)
  @Post(':orderId/check-in')
  checkIn(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: DoorCheckInDto,
    @CurrentAdmin() admin: Admin,
  ) {
    return this.checkin.checkIn(
      eventId,
      orderId,
      dto.count,
      nameOf(admin.member),
    );
  }
}

// Admin portal: ticketed events whose door is open now, for ushers who only have "Check in tickets".
@UseGuards(AdminGuard)
@Controller('tickets/doors')
export class TicketDoorsAdminController {
  constructor(private readonly checkin: TicketCheckinService) {}

  @RequiresPermission(AdminPermission.TICKETS_CHECK_IN)
  @Get()
  openDoors() {
    return this.checkin.openDoors();
  }
}

// Member app door check-in: workers in a department with "Event door check-in".
@UseGuards(JwtAuthGuard)
@Controller('door')
export class TicketDoorMemberController {
  constructor(private readonly checkin: TicketCheckinService) {}

  @Get('events')
  async events(@Request() req: { user: { id: string } }) {
    await this.checkin.assertUsher(req.user.id);
    return this.checkin.openDoors();
  }

  @Get('events/:eventId')
  async door(
    @Request() req: { user: { id: string } },
    @Param('eventId', ParseUUIDPipe) eventId: string,
  ) {
    await this.checkin.assertUsher(req.user.id);
    return this.checkin.door(eventId);
  }

  @Get('events/:eventId/lookup')
  async lookup(
    @Request() req: { user: { id: string } },
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: DoorLookupDto,
  ) {
    await this.checkin.assertUsher(req.user.id);
    return this.checkin.lookup(eventId, query.q);
  }

  @HttpCode(HttpStatus.OK)
  @Post('events/:eventId/orders/:orderId/check-in')
  async checkIn(
    @Request()
    req: { user: { id: string; firstname?: string; lastname?: string } },
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
    @Body() dto: DoorCheckInDto,
  ) {
    await this.checkin.assertUsher(req.user.id);
    return this.checkin.checkIn(
      eventId,
      orderId,
      dto.count,
      await this.checkin.usherName(req.user.id),
    );
  }
}
