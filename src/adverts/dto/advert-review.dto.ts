import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUrl,
  Length,
  Matches,
  Max,
  MaxLength,
  Min,
  ValidateIf,
  ValidateNested,
} from 'class-validator';

export class ReviewNoteDto {
  @IsString()
  @Length(10, 500)
  note: string;
}

export class UpdateAdPlaceDto {
  @IsOptional()
  @IsString()
  @Length(2, 80)
  name?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  slotsPerAreaDay?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(100_000)
  creditsPerDay?: number;

  @IsOptional()
  @IsInt()
  @Min(0)
  @Max(300)
  weekendPremiumPct?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class PackageItemDto {
  @IsString()
  @Matches(/^[A-Z][0-9]$/)
  place: string;

  @IsInt()
  @Min(1)
  @Max(14)
  days: number;

  @IsOptional()
  @IsIn(['event_weekend'])
  from?: 'event_weekend';
}

export class UpdateAdPackageDto {
  @IsOptional()
  @IsString()
  @Length(2, 40)
  name?: string;

  @IsOptional()
  @IsString()
  @Length(2, 160)
  line?: string;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(6)
  @ValidateNested({ each: true })
  @Type(() => PackageItemDto)
  items?: PackageItemDto[];

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(500)
  radiusKm?: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(30)
  badge?: string | null;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class PublishTermsDto {
  @IsUrl({ protocols: ['https'], require_protocol: true })
  @MaxLength(300)
  url: string;
}
