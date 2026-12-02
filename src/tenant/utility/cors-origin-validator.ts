// Wildcard-subdomain tenancy means valid origins are unbounded, so this
// checks the APP_BASE_DOMAIN suffix dynamically instead of a static list —
// see docs/TECH_DOC.md's "CORS origin validation" for the full rationale.
export type CorsOriginValidator = (
  origin: string | undefined,
  callback: (err: Error | null, allow?: boolean) => void,
) => void;

// Our own apps: the base domain, any subdomain of it, or an origin listed in CORS_ORIGINS. Read per call so tests can change env.
export function isOwnOrigin(origin: string): boolean {
  const base = (process.env.APP_BASE_DOMAIN ?? 'localhost').toLowerCase();
  const explicit = (process.env.CORS_ORIGINS ?? '')
    .split(',')
    .map((o) => o.trim());
  if (explicit.includes(origin)) return true;
  let hostname: string;
  try {
    hostname = new URL(origin).hostname.toLowerCase();
  } catch {
    return false;
  }
  return hostname === base || hostname.endsWith(`.${base}`);
}

// A full URL (e.g. a payment return link) that leads back to one of our own apps.
export function isOwnUrl(value: unknown): boolean {
  if (typeof value !== 'string' || value.length > 500) return false;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  return isOwnOrigin(url.origin);
}

export function createCorsOriginValidator(): CorsOriginValidator {
  return (origin, callback) => {
    if (!origin) return callback(null, true); // non-browser callers (curl, server-to-server) send no Origin
    callback(null, isOwnOrigin(origin));
  };
}
