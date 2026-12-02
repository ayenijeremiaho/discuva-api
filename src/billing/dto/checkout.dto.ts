import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';
import { IsOwnUrl } from '../../utility/decorators/is-own-url.decorator';
import {
  FLUTTERWAVE_PROVIDER_NAME,
  KORA_PROVIDER_NAME,
  MONNIFY_PROVIDER_NAME,
  PAYSTACK_PROVIDER_NAME,
} from '../interface/payment-provider.interface';

export class InitiateSubscriptionCheckoutDto {
  @IsString()
  @IsNotEmpty()
  planId: string;

  @IsOptional()
  @IsIn([
    PAYSTACK_PROVIDER_NAME,
    FLUTTERWAVE_PROVIDER_NAME,
    KORA_PROVIDER_NAME,
    MONNIFY_PROVIDER_NAME,
  ])
  provider?: string;

  @IsOwnUrl()
  successUrl: string;

  @IsOwnUrl()
  cancelUrl: string;
}
