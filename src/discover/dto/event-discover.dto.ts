import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsEnum,
  IsOptional,
  IsString,
  IsUrl,
  Matches,
  MaxLength,
  MinLength,
  ValidateNested,
} from 'class-validator';
import { EventMinisterRole } from '../../event/entity/event-minister.entity';

export class EventMinisterDto {
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @IsEnum(EventMinisterRole)
  role: EventMinisterRole;

  @IsOptional()
  @IsUrl({ protocols: ['http', 'https'], require_protocol: true })
  @MaxLength(300)
  link?: string;

  // Only photos this API uploaded (see POST /events/:id/discover/minister-photo).
  @IsOptional()
  @Matches(/^https:\/\/res\.cloudinary\.com\//)
  photoUrl?: string;

  @IsOptional()
  @IsString()
  @MaxLength(300)
  photoPublicId?: string;
}

export class UpdateEventDiscoverDto {
  @IsBoolean()
  showOnDiscover: boolean;

  @IsArray()
  @ArrayMaxSize(12)
  @ValidateNested({ each: true })
  @Type(() => EventMinisterDto)
  ministers: EventMinisterDto[];
}
