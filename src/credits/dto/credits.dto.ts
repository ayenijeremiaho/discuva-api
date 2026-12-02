import { Type } from 'class-transformer';
import {
  IsBoolean,
  IsIn,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  MaxLength,
  Min,
  ValidateIf,
} from 'class-validator';
import { IsOwnUrl } from '../../utility/decorators/is-own-url.decorator';
import { CreditKind } from '../credits.constants';

export class CreditsPageDto {
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  page?: number;
}

export class BuyCreditsDto {
  @IsUUID()
  packId: string;

  @IsOptional()
  @IsString()
  provider?: string;

  @IsOwnUrl()
  successUrl: string;

  @IsOwnUrl()
  cancelUrl: string;
}

export class CreditPackDto {
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  credits: number;

  @IsInt()
  @Min(1)
  priceMinor: number;

  @IsOptional()
  @IsString()
  @Length(3, 3)
  currency?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(60)
  note?: string | null;

  @IsOptional()
  @IsInt()
  position?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class UpdateCreditPackDto {
  @IsOptional()
  @IsInt()
  @Min(1)
  credits?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  priceMinor?: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(60)
  note?: string | null;

  @IsOptional()
  @IsInt()
  position?: number;

  @IsOptional()
  @IsBoolean()
  isActive?: boolean;
}

export class CreditAdjustmentDto {
  @IsUUID()
  tenantId: string;

  @IsInt()
  @Min(-1_000_000)
  @Max(1_000_000)
  amount: number;

  @IsString()
  @Length(10, 300)
  reason: string;

  @IsOptional()
  @IsIn(Object.values(CreditKind))
  kind?: CreditKind;
}
