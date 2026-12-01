import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  IsArray,
  IsBoolean,
  IsDate,
  IsEnum,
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
import { SelfCheckin, TicketOrderStatus } from '../tickets.constants';
import {
  TicketChannel,
  TicketMessageKind,
} from '../entity/ticket-message.entity';

export class UpdateTicketSettingsDto {
  @IsOptional()
  @IsBoolean()
  selling?: boolean;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  eventLimit?: number | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(1000)
  refundPolicy?: string | null;

  @IsOptional()
  @IsEnum(SelfCheckin)
  selfCheckin?: SelfCheckin;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsUUID()
  fundId?: string | null;
}

export class TicketTypeDto {
  @IsString()
  @Length(1, 80)
  name: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  note?: string | null;

  // Minor units (kobo); 0 is a free registration.
  @IsInt()
  @Min(0)
  @Max(100_000_000_00)
  priceMinor: number;

  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  maxPerOrder?: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Date)
  @IsDate()
  salesCloseAt?: Date | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  lowAt?: number | null;

  @IsOptional()
  @IsBoolean()
  lowNotify?: boolean;

  @IsOptional()
  @IsBoolean()
  lowShowBuyers?: boolean;
}

export class UpdateTicketTypeDto {
  @IsOptional()
  @IsString()
  @Length(1, 80)
  name?: string;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsString()
  @MaxLength(120)
  note?: string | null;

  @IsOptional()
  @IsInt()
  @Min(0)
  priceMinor?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(1_000_000)
  quantity?: number;

  @IsOptional()
  @IsInt()
  @Min(1)
  @Max(50)
  maxPerOrder?: number;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @Type(() => Date)
  @IsDate()
  salesCloseAt?: Date | null;

  @IsOptional()
  @ValidateIf((_, v) => v !== null)
  @IsInt()
  @Min(1)
  lowAt?: number | null;

  @IsOptional()
  @IsBoolean()
  lowNotify?: boolean;

  @IsOptional()
  @IsBoolean()
  lowShowBuyers?: boolean;
}

// Not a stored status: paid orders whose refund the payment provider says has started.
export const REFUND_IN_PROGRESS = 'refund_in_progress';

export class TicketOrdersQueryDto {
  @IsOptional()
  @IsIn([
    REFUND_IN_PROGRESS,
    TicketOrderStatus.PAID,
    TicketOrderStatus.FREE,
    TicketOrderStatus.REFUNDED,
    TicketOrderStatus.FAILED,
    TicketOrderStatus.PENDING,
  ])
  status?: TicketOrderStatus | typeof REFUND_IN_PROGRESS;

  @IsOptional()
  @IsUUID()
  typeId?: string;

  @IsOptional()
  @IsString()
  @MaxLength(80)
  search?: string;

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

export class TicketAudienceDto {
  @IsIn(['all', 'types', 'in', 'not_in'])
  who: 'all' | 'types' | 'in' | 'not_in';

  @IsOptional()
  @IsArray()
  @ArrayMaxSize(20)
  @IsUUID('4', { each: true })
  typeIds?: string[];

  @IsOptional()
  @IsEnum(TicketMessageKind)
  kind?: TicketMessageKind;
}

export class SendTicketMessageDto extends TicketAudienceDto {
  @IsEnum(TicketMessageKind)
  declare kind: TicketMessageKind;

  @IsArray()
  @IsEnum(TicketChannel, { each: true })
  channels: TicketChannel[];

  @IsString()
  @Length(1, 120)
  subject: string;

  @IsString()
  @Length(1, 2000)
  body: string;
}
