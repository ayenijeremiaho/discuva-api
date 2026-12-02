import { Transform } from 'class-transformer';
import {
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import {
  MAX_GIFT_MINOR,
  MIN_GIFT_FLOOR_MINOR,
} from '../public-giving.constants';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() : value;

export class GiveDto {
  @IsUUID()
  givingOptionId: string;

  @IsInt()
  @Min(1)
  @Max(MAX_GIFT_MINOR)
  amountMinor: number;

  @Transform(trim)
  @IsString()
  @Length(2, 120)
  name: string;

  @Transform(trim)
  @IsEmail()
  @MaxLength(200)
  email: string;

  @IsOptional()
  @IsBoolean()
  keepInTouch?: boolean;

  // Left empty by people; bots that fill every field are turned away quietly.
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;
}

export class PublicGivingSettingsDto {
  @IsOptional()
  @IsBoolean()
  isOn?: boolean;

  @IsOptional()
  @IsInt()
  @Min(MIN_GIFT_FLOOR_MINOR)
  @Max(MAX_GIFT_MINOR)
  minMinor?: number;
}

export class PublicGiftsQueryDto {
  @IsOptional()
  @Transform(trim)
  @IsString()
  @Length(7, 7)
  month?: string;

  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Transform(({ value }) => Number(value))
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class LinkGiftDto {
  @IsUUID()
  memberId: string;
}

export class ShowOptionDto {
  @IsBoolean()
  showPublic: boolean;
}
