import { Transform, Type } from 'class-transformer';
import {
  IsBoolean,
  IsDate,
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  IsUUID,
  IsArray,
  ArrayMaxSize,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  NEAR_KM_CHOICES,
  type DiscoverType,
} from '../service/discover-public.service';

const TYPES: DiscoverType[] = ['church', 'group'];

export class DiscoverSearchDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @IsOptional()
  @IsIn(TYPES)
  type?: DiscoverType;

  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  lat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  lng?: number;

  @IsOptional()
  @Type(() => Number)
  @IsIn([...NEAR_KM_CHOICES])
  km?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  page?: number;
}

export class DiscoverMapDto {
  @Type(() => Number)
  @IsLatitude()
  south: number;

  @Type(() => Number)
  @IsLongitude()
  west: number;

  @Type(() => Number)
  @IsLatitude()
  north: number;

  @Type(() => Number)
  @IsLongitude()
  east: number;

  @IsOptional()
  @IsIn(TYPES)
  type?: DiscoverType;
}

export class DiscoverEventsDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  q?: string;

  @IsOptional()
  @Type(() => Number)
  @IsLatitude()
  lat?: number;

  @IsOptional()
  @Type(() => Number)
  @IsLongitude()
  lng?: number;

  @IsOptional()
  @Type(() => Number)
  @IsIn([...NEAR_KM_CHOICES])
  km?: number;

  // The visitor's own window (Today, This weekend…), worked out in their time zone.
  @IsOptional()
  @Type(() => Date)
  @IsDate()
  from?: Date;

  @IsOptional()
  @Type(() => Date)
  @IsDate()
  to?: Date;

  @IsOptional()
  @Transform(({ value }) => value === true || value === 'true' || value === '1')
  @IsBoolean()
  includeServices?: boolean;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(50)
  page?: number;

  @IsOptional()
  @IsString()
  @MaxLength(63)
  @Matches(/^[a-z0-9-]+$/)
  church?: string;
}

export class DiscoverFeaturedDto {
  @Type(() => Number)
  @IsLatitude()
  lat: number;

  @Type(() => Number)
  @IsLongitude()
  lng: number;

  // The event being viewed, so it isn't featured on its own page.
  @IsOptional()
  @IsUUID()
  exclude?: string;
}

// A page view from the web: a listing or an event, adverts shown on it, and the one tapped.
export class DiscoverSeenDto {
  @IsOptional()
  @IsString()
  @MaxLength(80)
  listing?: string;

  @IsOptional()
  @IsUUID()
  event?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(12)
  @IsUUID('4', { each: true })
  shown?: string[];

  @IsOptional()
  @IsUUID()
  tapped?: string;
}

export class DiscoverInsightsQueryDto {
  @IsOptional()
  @Matches(/^\d{4}-(0[1-9]|1[0-2])$/)
  month?: string;
}
