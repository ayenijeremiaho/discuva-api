import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  Equals,
  IsArray,
  IsDateString,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Matches,
  MaxLength,
  Min,
  ValidateNested,
} from 'class-validator';
import { HEADLINE_MAX } from '../adverts.constants';

export class AdvertItemDto {
  @IsString()
  @Matches(/^[A-Z][0-9]$/)
  place: string;

  @IsArray()
  @ArrayMinSize(1)
  @ArrayMaxSize(31)
  @IsDateString({}, { each: true })
  days: string[];
}

export class AdvertQuoteDto {
  @IsUUID()
  eventId: string;

  // A package, or chosen places and days ("Customise").
  @IsOptional()
  @IsString()
  @MaxLength(20)
  packageKey?: string;

  @IsOptional()
  @ValidateNested({ each: true })
  @Type(() => AdvertItemDto)
  @ArrayMaxSize(7)
  items?: AdvertItemDto[];

  @IsOptional()
  @IsString()
  @MaxLength(HEADLINE_MAX)
  headline?: string;
}

export class SubmitAdvertDto extends AdvertQuoteDto {
  @IsString()
  @Length(3, HEADLINE_MAX)
  declare headline: string;

  // Only images this API uploaded, so a reviewer's browser never loads an outside site.
  @IsOptional()
  @Matches(/^https:\/\/res\.cloudinary\.com\//)
  @MaxLength(500)
  imageUrl?: string;

  // Needed only when the church hasn't accepted the current Discover terms yet.
  @IsOptional()
  @IsInt()
  @Min(1)
  termsVersion?: number;

  @IsOptional()
  @Equals(true)
  acceptTerms?: boolean;
}

export class ResubmitAdvertDto {
  @IsString()
  @Length(3, HEADLINE_MAX)
  headline: string;

  // Only images this API uploaded, so a reviewer's browser never loads an outside site.
  @IsOptional()
  @Matches(/^https:\/\/res\.cloudinary\.com\//)
  @MaxLength(500)
  imageUrl?: string;
}
