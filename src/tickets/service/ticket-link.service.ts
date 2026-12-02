import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ticketLinkToken } from '../util/ticket-code';

// The buyer's ticket page link, rebuilt from the order whenever an email needs it.
@Injectable()
export class TicketLinkService {
  constructor(private readonly config: ConfigService) {}

  token(subdomain: string, orderId: string): string {
    return ticketLinkToken(
      subdomain,
      orderId,
      this.config.getOrThrow<string>('JWT_SECRET'),
    );
  }

  pageUrl(subdomain: string, orderId: string): string {
    return this.urlFor(this.token(subdomain, orderId));
  }

  urlFor(token: string): string {
    const base = (
      this.config.get<string>('WEB_APP_URL') ?? 'https://discuva.org'
    ).replace(/\/$/, '');
    return `${base}/tickets/${token}`;
  }
}
