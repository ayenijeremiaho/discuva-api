import { Transform } from 'class-transformer';
import { IsBoolean, IsOptional, IsString, MaxLength } from 'class-validator';

export class ChangeTenantAddressDto {
  @Transform(({ value }: { value: unknown }) =>
    typeof value === 'string' ? value.trim().toLowerCase() : value,
  )
  @IsString()
  @MaxLength(63)
  subdomain: string;

  // Email the requester; on unless turned off.
  @IsOptional()
  @IsBoolean()
  notify?: boolean;
}
