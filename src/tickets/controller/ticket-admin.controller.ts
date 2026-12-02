import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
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
import {
  SendTicketMessageDto,
  TicketAudienceDto,
  TicketOrdersQueryDto,
  TicketTypeDto,
  UpdateTicketSettingsDto,
  UpdateTicketTypeDto,
} from '../dto/ticket-admin.dto';
import { TicketAdminService } from '../service/ticket-admin.service';
import { TicketMessageService } from '../service/ticket-message.service';

@UseGuards(AdminGuard)
@Controller('events/:eventId/tickets')
export class TicketAdminController {
  constructor(
    private readonly tickets: TicketAdminService,
    private readonly messages: TicketMessageService,
  ) {}

  @RequiresPermission(AdminPermission.EVENTS_READ)
  @Get()
  view(@Param('eventId', ParseUUIDPipe) eventId: string) {
    return this.tickets.view(eventId);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Patch('settings')
  settings(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: UpdateTicketSettingsDto,
  ) {
    return this.tickets.updateSettings(eventId, dto);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Post('types')
  createType(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: TicketTypeDto,
  ) {
    return this.tickets.createType(eventId, dto);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Patch('types/:typeId')
  updateType(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('typeId', ParseUUIDPipe) typeId: string,
    @Body() dto: UpdateTicketTypeDto,
  ) {
    return this.tickets.updateType(eventId, typeId, dto);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Delete('types/:typeId')
  removeType(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('typeId', ParseUUIDPipe) typeId: string,
  ) {
    return this.tickets.removeType(eventId, typeId);
  }

  @RequiresPermission(AdminPermission.EVENTS_READ)
  @Get('orders')
  orders(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: TicketOrdersQueryDto,
  ) {
    return this.tickets.orders(eventId, query);
  }

  @RequiresPermission(AdminPermission.EVENTS_READ)
  @Get('orders.csv')
  async csv(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Res() res: Response,
  ) {
    const csv = await this.tickets.csv(eventId);
    res.set({
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': 'attachment; filename="ticket-transactions.csv"',
    });
    res.end(csv);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post('orders/:orderId/refunded')
  refunded(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Param('orderId', ParseUUIDPipe) orderId: string,
  ) {
    return this.tickets.markRefunded(eventId, orderId);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Get('messages')
  history(@Param('eventId', ParseUUIDPipe) eventId: string) {
    return this.messages.history(eventId);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Get('messages/audience')
  audience(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Query() query: TicketAudienceDto,
  ) {
    return this.messages.audience(eventId, query);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Post('messages')
  send(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: SendTicketMessageDto,
    @CurrentAdmin() admin: Admin,
  ) {
    return this.messages.send(eventId, dto, admin);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @HttpCode(HttpStatus.OK)
  @Post('messages/test')
  test(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: SendTicketMessageDto,
    @CurrentAdmin() admin: Admin,
  ) {
    return this.messages.test(eventId, dto, admin);
  }
}
