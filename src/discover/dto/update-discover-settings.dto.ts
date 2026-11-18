import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsInt,
  IsObject,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';

export class UpdateDiscoverSettingsDto {
  @IsOptional()
  @IsBoolean()
  listed?: boolean;

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(200)
  @IsUUID('4', { each: true })
  hiddenSeries?: string[];

  // Series id → a short note shown under that service ("Interpreted in Yoruba").
  @IsOptional()
  @IsObject()
  seriesNotes?: Record<string, string>;

  @IsOptional()
  @IsUUID()
  pageId?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  town?: string | null;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  region?: string | null;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(30)
  visitExpiryDays?: number;
}
