import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../auth/decorator/public.decorator';
import { PublicGivingService } from '../service/public-giving.service';
import { GiveDto } from '../dto/public-giving.dto';

// The public giving page: no sign-in, the church comes from its address.
@Public()
@Throttle({ default: { limit: 120, ttl: 60_000 } })
@Controller('discover/give')
export class PublicGivingController {
  constructor(private readonly giving: PublicGivingService) {}

  @Get('gifts/:token')
  status(@Param('token') token: string) {
    return this.giving.status(token.slice(0, 200));
  }

  @Get(':address')
  view(@Param('address') address: string) {
    return this.giving.view(address.slice(0, 63));
  }

  // Five tries an hour per visitor: tiny repeated payments are how stolen cards get tested.
  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  @Post(':address')
  give(@Param('address') address: string, @Body() dto: GiveDto) {
    return this.giving.give(address.slice(0, 63), dto);
  }
}
