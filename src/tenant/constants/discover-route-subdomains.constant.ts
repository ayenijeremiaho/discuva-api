// A church's Discover address is its subdomain (discuva.org/discover/<address>), so these words, which Discover
// uses for its own pages and API routes, can never be an address. Blocked for everyone at sign-up, staff included.
export const DISCOVER_ROUTE_SUBDOMAINS = new Set([
  'events',
  'map',
  'available',
  'sitemap',
  'featured',
  'seen',
  'visits',
]);
