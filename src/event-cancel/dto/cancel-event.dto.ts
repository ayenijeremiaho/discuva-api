import { IsBoolean, IsIn, IsOptional, IsString, Length } from 'class-validator';
import { Transform } from 'class-transformer';

export type CancelScope = 'date' | 'following';

export class CancelPreviewQueryDto {
  @IsOptional()
  @IsIn(['date', 'following'])
  scope?: CancelScope;
}

export class CancelEventDto {
  @Transform(({ value }) => (typeof value === 'string' ? value.trim() : value))
  @IsString()
  @Length(5, 500)
  reason: string;

  @IsOptional()
  @IsIn(['date', 'following'])
  scope?: CancelScope;

  @IsOptional()
  @IsBoolean()
  emailMembers?: boolean;
}
