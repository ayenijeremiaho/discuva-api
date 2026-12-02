import {
  BadRequestException,
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Put,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { AdminGuard } from '../../admin/guard/admin.guard';
import { RequiresPermission } from '../../admin/decorator/requires-permission.decorator';
import { AdminPermission } from '../../admin/enum/admin-permission.enum';
import { DynamicLimitedFileInterceptor } from '../../utility/interceptors/dynamic-limited-file.interceptor';
import { PlatformSettingKey } from '../../platform-admin/enum/platform-setting-key.enum';
import { UPLOAD_HARD_CEILING_BYTES } from '../../platform-admin/constant/known-platform-settings.constant';
import { imageOnlyFilter } from '../../utility/upload/image-only.filter';
import { UpdateEventDiscoverDto } from '../dto/event-discover.dto';
import { EventDiscoverService } from '../service/event-discover.service';

const imageUpload = (field: string) =>
  DynamicLimitedFileInterceptor(
    field,
    PlatformSettingKey.MAX_PAGE_IMAGE_UPLOAD_MB,
    UPLOAD_HARD_CEILING_BYTES[PlatformSettingKey.MAX_PAGE_IMAGE_UPLOAD_MB],
    { fileFilter: imageOnlyFilter },
  );

@UseGuards(AdminGuard)
@Controller('events/:id/discover')
export class EventDiscoverController {
  constructor(private readonly events: EventDiscoverService) {}

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Get()
  get(@Param('id', ParseUUIDPipe) id: string) {
    return this.events.get(id);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Put()
  update(
    @Param('id', ParseUUIDPipe) id: string,
    @Body() dto: UpdateEventDiscoverDto,
  ) {
    return this.events.update(id, dto);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Post('poster')
  @UseInterceptors(imageUpload('poster'))
  poster(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() poster?: Express.Multer.File,
  ) {
    if (!poster) throw new BadRequestException('No poster file provided');
    return this.events.setPoster(id, poster);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Delete('poster')
  removePoster(@Param('id', ParseUUIDPipe) id: string) {
    return this.events.removePoster(id);
  }

  @RequiresPermission(AdminPermission.EVENTS_WRITE)
  @Post('minister-photo')
  @UseInterceptors(imageUpload('photo'))
  ministerPhoto(
    @Param('id', ParseUUIDPipe) id: string,
    @UploadedFile() photo?: Express.Multer.File,
  ) {
    if (!photo) throw new BadRequestException('No photo provided');
    return this.events.uploadMinisterPhoto(id, photo);
  }
}
