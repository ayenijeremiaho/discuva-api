// config: the church must fix something (keys, password, domain, balance).
// provider: the service itself is failing or unreachable.
// ignore: one recipient or one request was wrong; the connection is fine.
export type ConnectionErrorClass = 'config' | 'provider' | 'ignore';

const IGNORE = [
  /invalid (recipient|email address|phone)/i,
  /recipient.*(rejected|invalid|not found)/i,
  /mailbox (unavailable|not found|full)/i,
  /user unknown/i,
  /no such user/i,
  /SMS_SEND_WINDOW_CLOSED/,
  /sending is available from/i,
];

const CONFIG = [
  /\b(401|403)\b/,
  /unauthori[sz]ed/i,
  /forbidden/i,
  /invalid (api )?key/i,
  /invalid (secret|token|credentials?)/i,
  /api key/i,
  /authenticat/i,
  /EAUTH/,
  /\b535\b/,
  /username and password not accepted/i,
  /invalid login/i,
  /domain.*not verified/i,
  /not a verified/i,
  /insufficient (balance|funds|credit)/i,
  /balance (is )?(empty|low|insufficient)/i,
  /token (has )?expired/i,
  /invalid_grant/i,
  /session has expired/i,
  /permission/i,
  /sender id/i,
];

export function classifyConnectionError(err: unknown): ConnectionErrorClass {
  const text = errorText(err);
  if (IGNORE.some((r) => r.test(text))) return 'ignore';
  if (CONFIG.some((r) => r.test(text))) return 'config';
  return 'provider';
}

export function errorText(err: unknown): string {
  if (!err) return '';
  if (typeof err === 'string') return err;
  const e = err as {
    message?: unknown;
    code?: unknown;
    response?: { message?: unknown; code?: unknown };
  };
  const parts = [e.code, e.message, e.response?.code, e.response?.message]
    .filter((p) => p != null)
    .map((p) => (typeof p === 'string' ? p : JSON.stringify(p)));
  return parts.join(' ') || String(err);
}

// A short, plain reason for admins; never keys or card data.
export function plainReason(err: unknown): string {
  return errorText(err)
    .replace(/(sk|pk|re|key)_[A-Za-z0-9_]{6,}/g, '[hidden]')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 280);
}
