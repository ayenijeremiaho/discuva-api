import {
  IsInt,
  IsLatitude,
  IsLongitude,
  IsNumber,
  IsOptional,
  IsString,
  Length,
  Max,
  Min,
} from 'class-validator';

export class DoorLookupDto {
  @IsString()
  @Length(1, 80)
  q: string;
}

export class DoorCheckInDto {
  // Left out: everyone still to come on this ticket.
  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  count?: number;
}

export class SelfCheckInDto {
  @IsOptional()
  @IsLatitude()
  latitude?: number;

  @IsOptional()
  @IsLongitude()
  longitude?: number;

  @IsOptional()
  @IsNumber()
  @Min(0)
  @Max(10_000)
  accuracy?: number;

  @IsOptional()
  @IsString()
  @Length(4, 6)
  venueCode?: string;
}
