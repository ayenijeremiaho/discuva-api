import { IsBoolean, IsOptional } from 'class-validator';

export class StartSessionDto {
  // Set once the person confirmed starting more than 30 minutes before the service time.
  @IsOptional()
  @IsBoolean()
  early?: boolean;
}
