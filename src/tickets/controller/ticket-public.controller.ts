import {
  Body,
  Controller,
  Get,
  Headers,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Request } from 'express';
import { Public } from '../../auth/decorator/public.decorator';
import { BuyTicketsDto } from '../dto/buy-tickets.dto';
import { SelfCheckInDto } from '../dto/checkin.dto';
import { TicketSaleService } from '../service/ticket-sale.service';

// Discover's public ticket pages: no sign-in, the church comes from the event.
@Public()
@Throttle({ default: { limit: 120, ttl: 60_000 } })
@Controller('discover')
export class TicketPublicController {
  constructor(private readonly sales: TicketSaleService) {}

  @Get('events/:eventId/tickets')
  tickets(@Param('eventId', ParseUUIDPipe) eventId: string) {
    return this.sales.publicView(eventId);
  }

  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @Post('events/:eventId/tickets')
  buy(
    @Param('eventId', ParseUUIDPipe) eventId: string,
    @Body() dto: BuyTicketsDto,
  ) {
    return this.sales.buy(eventId, dto);
  }

  @Get('tickets/:token')
  view(@Param('token') token: string) {
    return this.sales.view(token.slice(0, 200));
  }

  @Throttle({ default: { limit: 20, ttl: 3_600_000 } })
  @HttpCode(HttpStatus.OK)
  @Post('tickets/:token/check-in')
  selfCheckIn(@Param('token') token: string, @Body() dto: SelfCheckInDto) {
    return this.sales.selfCheckIn(token.slice(0, 200), dto);
  }

  @HttpCode(HttpStatus.OK)
  @Post('tickets/:token/stop-promotions')
  stopPromotions(@Param('token') token: string) {
    return this.sales.stopPromotions(token.slice(0, 200));
  }
}

// Called by the church's own gateway; :tenantId is the only way to know which church.
@Controller('webhooks/tickets')
export class TicketWebhookController {
  constructor(private readonly sales: TicketSaleService) {}

  @Public()
  @Post(':tenantId/:provider')
  @HttpCode(HttpStatus.OK)
  async handle(
    @Param('tenantId', ParseUUIDPipe) tenantId: string,
    @Param('provider') provider: string,
    @Req() req: RawBodyRequest<Request>,
    @Headers('x-paystack-signature') paystackSig?: string,
    @Headers('verif-hash') flutterwaveSig?: string,
    @Headers('x-korapay-signature') koraSig?: string,
    @Headers('stripe-signature') stripeSig?: string,
    @Headers('monnify-signature') monnifySig?: string,
  ): Promise<void> {
    const signature =
      paystackSig ?? flutterwaveSig ?? koraSig ?? stripeSig ?? monnifySig ?? '';
    await this.sales.handleWebhook(tenantId, provider, req.rawBody!, signature);
  }
}
