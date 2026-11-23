import { Transform } from 'class-transformer';
import {
  IsEmail,
  IsISO8601,
  IsOptional,
  IsString,
  IsUUID,
  Matches,
  MaxLength,
  MinLength,
  ValidateIf,
} from 'class-validator';
import { NormalizePhone } from '../../utility/decorators/normalize-phone.decorator';

const trim = ({ value }: { value: unknown }) =>
  typeof value === 'string' ? value.trim() || undefined : value;

export class PlanVisitDto {
  @Transform(trim)
  @IsString()
  @MinLength(2)
  @MaxLength(120)
  name: string;

  @Transform(trim)
  @IsEmail()
  @MaxLength(160)
  email: string;

  @IsOptional()
  @Transform(trim)
  @NormalizePhone()
  @IsString()
  @MaxLength(32)
  phone?: string;

  @ValidateIf((o: PlanVisitDto) => !o.eventId)
  @IsISO8601({ strict: true })
  @Matches(/^\d{4}-\d{2}-\d{2}$/)
  date: string;

  @IsOptional()
  @IsUUID()
  seriesId?: string;

  // "HH:mm" of the chosen service within that series.
  @IsOptional()
  @Matches(/^\d{2}:\d{2}$/)
  time?: string;

  // Plan to attend an event shown on Discover; the date comes from the event.
  @IsOptional()
  @IsUUID()
  eventId?: string;

  // Groups only: a short note to the leaders.
  @IsOptional()
  @Transform(trim)
  @IsString()
  @MaxLength(500)
  note?: string;

  // The advert tapped last on Discover, if the web still remembers it; checked on the server.
  @IsOptional()
  @IsUUID()
  advertId?: string;

  // Left empty by people; bots fill it in.
  @IsOptional()
  @IsString()
  website?: string;
}
