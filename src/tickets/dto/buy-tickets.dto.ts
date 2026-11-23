import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayMinSize,
  IsBoolean,
  IsEmail,
  IsInt,
  IsOptional,
  IsString,
  IsUUID,
  Length,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

export class BuyTicketItemDto {
  @IsUUID()
  ticketTypeId: string;

  @IsInt()
  @Min(1)
  @Max(50)
  quantity: number;
}

export class BuyTicketsDto {
  @IsString()
  @Length(2, 120)
  name: string;

  @IsEmail()
  email: string;

  @IsString()
  @Length(7, 30)
  phone: string;

  @ValidateNested({ each: true })
  @Type(() => BuyTicketItemDto)
  @ArrayMinSize(1)
  @ArrayMaxSize(20)
  items: BuyTicketItemDto[];

  @IsOptional()
  @IsBoolean()
  keepInTouch?: boolean;

  // The advert tapped last on Discover, if the web still remembers it; checked on the server.
  @IsOptional()
  @IsUUID()
  advertId?: string;

  // Honeypot: real people never fill this in.
  @IsOptional()
  @IsString()
  website?: string;
}
