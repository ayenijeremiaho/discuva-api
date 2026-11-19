import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { NormalizePhone } from '../../utility/decorators/normalize-phone.decorator';

export const EXPECTED_VIEWS = [
  'open',
  'requests',
  'came',
  'expired',
  'cancelled',
] as const;
export type ExpectedView = (typeof EXPECTED_VIEWS)[number];

export class ExpectedVisitorsQueryDto {
  @IsOptional()
  @IsIn(EXPECTED_VIEWS)
  view?: ExpectedView;

  @IsOptional()
  @IsUUID()
  eventId?: string;

  // Only visits within this many days from today (Expected and Join requests).
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(120)
  days?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;

  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(100)
  limit?: number;
}

export class TheyCameDto {
  // Needed only when the visitor didn't give a phone number: every first-timer has one.
  @IsOptional()
  @NormalizePhone()
  @IsString()
  @MaxLength(32)
  phone?: string;
}

export class JoinDecisionDto {
  @IsBoolean()
  accept: boolean;
}
