import {
  IsEnum,
  IsIn,
  IsNotEmpty,
  IsObject,
  IsOptional,
} from 'class-validator';
import { PaymentPurpose } from '../entity/tenant-giving-provider-config.entity';

export class UpsertGivingProviderConfigDto {
  // Flat string map — provider-specific shape, deliberately not typed
  // further here (same convention as SmsProviderCredentials): Paystack/Kora
  // `{ secretKey }`, Flutterwave `{ secretKey, secretHash }`, Stripe
  // `{ secretKey, webhookSecret }`, Monnify `{ apiKey, secretKey, contractCode }`.
  @IsObject()
  @IsNotEmpty()
  credentials: Record<string, string>;
}

export class SetGivingProviderActiveDto {
  @IsIn([true, false])
  isActive: boolean;
}

export class PaymentPurposeQueryDto {
  @IsOptional()
  @IsEnum(PaymentPurpose)
  purpose?: PaymentPurpose;
}
