import { IsIn, IsOptional, IsString, MaxLength } from 'class-validator';

export const HIDE_REASONS = [
  'Misleading information',
  'Not a real meeting place',
  'Breaks the listing rules',
  'Inappropriate content',
  'Misuses someone’s name',
  'Other',
] as const;

export class HideDto {
  @IsIn(HIDE_REASONS)
  reason: (typeof HIDE_REASONS)[number];

  @IsOptional()
  @IsString()
  @MaxLength(250)
  details?: string;
}
