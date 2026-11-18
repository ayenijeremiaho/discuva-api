import { Controller, Get, Param, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../auth/decorator/public.decorator';
import { DiscoverMapDto, DiscoverSearchDto } from '../dto/discover-query.dto';
import { DiscoverPublicService } from '../service/discover-public.service';

// Served to discuva-web with no sign-in; every answer is cached for five minutes.
@Public()
@Throttle({ default: { limit: 120, ttl: 60_000 } })
@Controller('discover')
export class DiscoverPublicController {
  constructor(private readonly discover: DiscoverPublicService) {}

  @Get()
  search(@Query() q: DiscoverSearchDto) {
    if ((q.lat === undefined) !== (q.lng === undefined)) {
      q.lat = undefined;
      q.lng = undefined;
    }
    return this.discover.search(q);
  }

  @Get('available')
  available() {
    return this.discover.available();
  }

  @Get('map')
  map(@Query() box: DiscoverMapDto) {
    return this.discover.map(box);
  }

  @Get('sitemap')
  sitemap() {
    return this.discover.sitemap();
  }

  @Get(':address')
  listing(@Param('address') address: string) {
    return this.discover.listing(address.slice(0, 80));
  }
}
