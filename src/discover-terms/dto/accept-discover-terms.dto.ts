import { IsIn, IsInt, Min } from 'class-validator';
import type { TermsVia } from '../service/discover-terms.service';

export const TERMS_VIAS: TermsVia[] = [
  'listing',
  'tickets',
  'giving',
  'advert',
  'banner',
];

export class AcceptDiscoverTermsDto {
  @IsInt()
  @Min(1)
  version: number;

  @IsIn(TERMS_VIAS)
  via: TermsVia;
}
