import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  HttpStatus,
  Post,
  UseGuards,
} from '@nestjs/common';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { CurrentAdmin } from '../../admin/decorator/current-admin.decorator';
import { Admin } from '../../admin/entity/admin.entity';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { AdminAccessService } from '../../admin/service/admin-access.service';
import { AcceptDiscoverTermsDto } from '../dto/accept-discover-terms.dto';
import {
  adminName,
  DiscoverTermsService,
  TermsVia,
} from '../service/discover-terms.service';

// Whoever may use the switch may accept for the church; the listing switch is owners only.
const MAY_ACCEPT: Record<TermsVia, AdminPermission | 'owner'> = {
  listing: 'owner',
  banner: AdminPermission.CHURCH_PROFILE_WRITE,
  tickets: AdminPermission.EVENTS_WRITE,
  giving: AdminPermission.TITHE_WRITE,
  advert: AdminPermission.BILLING_WRITE,
};

@UseGuards(AdminGuard)
@Controller('discover-terms')
export class DiscoverTermsController {
  constructor(
    private readonly terms: DiscoverTermsService,
    private readonly access: AdminAccessService,
  ) {}

  @Get()
  status() {
    return this.terms.status();
  }

  @HttpCode(HttpStatus.OK)
  @Post('accept')
  async accept(
    @Body() dto: AcceptDiscoverTermsDto,
    @CurrentAdmin() admin: Admin,
  ) {
    const needs = MAY_ACCEPT[dto.via];
    const allowed =
      admin.isOwner ||
      (needs !== 'owner' && (await this.access.has(admin, needs)));
    if (!allowed)
      throw new ForbiddenException(
        'Ask an account owner to accept the Discover terms.',
      );
    return this.terms.accept(dto.version, adminName(admin), dto.via);
  }
}
