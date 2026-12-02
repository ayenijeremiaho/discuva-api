import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { Public } from '../../auth/decorator/public.decorator';
import {
  DiscoverEventsDto,
  DiscoverFeaturedDto,
  DiscoverSeenDto,
  DiscoverMapDto,
  DiscoverSearchDto,
} from '../dto/discover-query.dto';
import { DiscoverPublicService } from '../service/discover-public.service';
import { DiscoverVisitService } from '../service/discover-visit.service';
import { PlanVisitDto } from '../dto/plan-visit.dto';
import { AdvertPublicService } from '../../adverts/service/advert-public.service';
import { DiscoverInsightsService } from '../service/discover-insights.service';

// Served to discuva-web with no sign-in; every answer is cached for five minutes.
@Public()
@Throttle({ default: { limit: 120, ttl: 60_000 } })
@Controller('discover')
export class DiscoverPublicController {
  constructor(
    private readonly discover: DiscoverPublicService,
    private readonly visits: DiscoverVisitService,
    private readonly adverts: AdvertPublicService,
    private readonly insights: DiscoverInsightsService,
  ) {}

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

  @Get('events')
  events(@Query() q: DiscoverEventsDto) {
    if ((q.lat === undefined) !== (q.lng === undefined)) {
      q.lat = undefined;
      q.lng = undefined;
    }
    return this.discover.events(q);
  }

  @Get('events/:eventId')
  event(@Param('eventId', ParseUUIDPipe) eventId: string) {
    return this.discover.event(eventId);
  }

  @Get('map')
  map(@Query() box: DiscoverMapDto) {
    return this.discover.map(box);
  }

  // Featured adverts running today near a point, by place; always labelled Featured by the web.
  @Get('featured')
  async featured(@Query() q: DiscoverFeaturedDto) {
    const shown = await this.discover.shownTenants();
    return this.adverts.featured(q.lat, q.lng, q.exclude, shown);
  }

  // Counted in Redis only; nothing about the visitor is stored.
  @Throttle({ default: { limit: 60, ttl: 60_000 } })
  @HttpCode(HttpStatus.NO_CONTENT)
  @Post('seen')
  async seen(@Body() dto: DiscoverSeenDto): Promise<void> {
    await this.insights.seen(dto);
  }

  @Get('sitemap')
  sitemap() {
    return this.discover.sitemap();
  }

  // The visitor's own link from their emails: see the visit, or cancel it.
  @Get('visits/:token')
  visit(@Param('token') token: string) {
    return this.visits.view(token.slice(0, 200));
  }

  @Throttle({ default: { limit: 10, ttl: 3_600_000 } })
  @HttpCode(HttpStatus.OK)
  @Delete('visits/:token')
  cancel(@Param('token') token: string) {
    return this.visits.cancel(token.slice(0, 200));
  }

  @Throttle({ default: { limit: 5, ttl: 3_600_000 } })
  @Post(':address/visits')
  plan(@Param('address') address: string, @Body() dto: PlanVisitDto) {
    return this.visits.plan(address.slice(0, 80), dto);
  }

  @Get(':address')
  listing(@Param('address') address: string) {
    return this.discover.listing(address.slice(0, 80));
  }
}
