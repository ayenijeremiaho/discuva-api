import {
  IsBoolean,
  IsEmail,
  IsEnum,
  IsInt,
  IsNotEmpty,
  IsOptional,
  IsString,
  Matches,
  Max,
  MaxLength,
  Min,
} from 'class-validator';
import { OrganisationTypeEnum } from '../enum/organisation-type.enum';
import { NormalizeEmail } from '../../utility/decorators/normalize-email.decorator';
import { SIGNUP_ADDRESS } from '../utility/address-prefix';

// No password field, deliberately — the first admin never types a password
// at signup. TenantProvisioningService generates one internally and emails
// a set-password link once provisioning completes (the same mechanism
// PlatformTenantService.createTenant already used), which doubles as email
// verification: nobody can ever log in without proving control of the
// inbox behind adminEmail. A password field here would let anyone submit
// an email they don't own.
export class SignupDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  churchName: string;

  // Same format TenantMiddleware/extractSubdomain expects — reserved words
  // (www/api/admin/platform/app) are rejected in the service, not here,
  // since that list lives with the resolution logic it protects.
  @IsString()
  @Matches(SIGNUP_ADDRESS, {
    message:
      'Use lowercase letters and numbers only. Hyphens are kept for branch addresses.',
  })
  subdomain: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  adminFirstname: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(50)
  adminLastname: string;

  @NormalizeEmail()
  @IsEmail({}, { message: 'Invalid email format' })
  adminEmail: string;

  @IsOptional()
  @IsEnum(OrganisationTypeEnum)
  orgType?: OrganisationTypeEnum;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  city?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  country?: string;

  @IsOptional()
  @IsString()
  @Matches(/^[A-Z]{2}$/, { message: 'countryCode must be a two-letter code' })
  countryCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  state?: string;

  @IsOptional()
  @IsString()
  @MaxLength(20)
  stateCode?: string;

  @IsOptional()
  @IsString()
  @MaxLength(30)
  size?: string;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1000)
  locationCount?: number;

  // Churches and NGOs give these at sign-up, because they're reviewed before the account exists.
  @IsOptional()
  @IsString()
  @MaxLength(200)
  website?: string;

  @IsOptional()
  @IsEmail()
  contactEmail?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  seniorLeader?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  requesterRole?: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  registrationNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class ConfirmSignupDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(2000)
  token: string;
}

export class VerificationRequestDto {
  @IsString()
  @IsNotEmpty()
  @MaxLength(200)
  website: string;

  @NormalizeEmail()
  @IsEmail({}, { message: 'Invalid contact email format' })
  contactEmail: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  seniorLeader: string;

  @IsString()
  @IsNotEmpty()
  @MaxLength(100)
  requesterRole: string;

  @IsOptional()
  @IsString()
  @MaxLength(100)
  registrationNumber?: string;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}

export class VerificationDecisionDto {
  @IsBoolean()
  approved: boolean;

  @IsOptional()
  @IsString()
  @MaxLength(500)
  note?: string;
}
