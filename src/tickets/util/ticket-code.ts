import { createHash, createHmac, randomInt } from 'crypto';

const ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';

// TKT- plus the event's initials and four characters that can't be misread (no 0/O, 1/I/L).
export function ticketReference(eventTitle: string): string {
  const initials =
    eventTitle
      .toUpperCase()
      .replace(/[^A-Z ]/g, '')
      .split(/\s+/)
      .filter((w) => w && !['OF', 'THE', 'AND', 'A', 'AN', 'FOR'].includes(w))
      .map((w) => w[0])
      .join('')
      .slice(0, 2) || 'EV';
  const tail = Array.from(
    { length: 4 },
    () => ALPHABET[randomInt(ALPHABET.length)],
  ).join('');
  return `TKT-${initials.padEnd(2, 'X')}-${tail}`;
}

// Derived from the order, so the same link can be rebuilt for a resent email without breaking the first one.
export function ticketLinkToken(
  subdomain: string,
  orderId: string,
  secret: string,
): string {
  const mac = createHmac('sha256', secret)
    .update(`ticket-link:${orderId}`)
    .digest('base64url')
    .slice(0, 32);
  return `${subdomain}.${mac}`;
}

export const hashToken = (token: string) =>
  createHash('sha256').update(token).digest('hex');

export function formatMoney(minor: number | string, currency: string): string {
  const amount = Number(minor) / 100;
  try {
    return new Intl.NumberFormat('en-NG', {
      style: 'currency',
      currency,
      maximumFractionDigits: amount % 1 ? 2 : 0,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString('en-GB')}`;
  }
}
