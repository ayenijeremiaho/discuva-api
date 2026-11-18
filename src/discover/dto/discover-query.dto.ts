import { Type } from 'class-transformer';
import {
  IsIn,
  IsInt,
  IsLatitude,
  IsLongitude,
  IsOptional,
  IsString,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import type { DiscoverType } from '../service/discover-public.service';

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
