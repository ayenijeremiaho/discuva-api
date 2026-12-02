// Mirrors src/admin/enum/admin-permission.enum.ts's shape and role
// (AdminPermission's control-plane counterpart) but is its own, disjoint
// enum — platform admins and tenant admins are separate identity/JWT
// systems (PlatformAdminGuard vs AdminGuard) that must never be able to
// satisfy each other's permission checks even where a string value happens
// to look similar.
export enum PlatformAdminPermission {
  TENANTS_READ = 'tenants:read',
  TENANTS_WRITE = 'tenants:write',
  // Separate from TENANTS_WRITE — issuing a live support-access token for a
  // tenant's admin is a materially bigger capability than renaming a tenant
  // or changing its plan, and should be grantable independently.
  TENANTS_IMPERSONATE = 'tenants:impersonate',
  // Permanently removes a tenant row and, if one was created, its Postgres
  // schema — separate from TENANTS_WRITE for the same "bigger blast radius
  // than it looks" reasoning as TENANTS_IMPERSONATE, but materially more
  // dangerous still: this is the one tenant action that isn't reversible.
  // deleteTenant() itself only allows this for PENDING/FAILED signups, never
  // an ACTIVE tenant, but the permission is scoped independently of that
  // service-side guard so it can also be revoked from a role entirely.
  TENANTS_DELETE = 'tenants:delete',
  PLANS_READ = 'plans:read',
  PLANS_WRITE = 'plans:write',
  COMMUNICATION_PROVIDERS_READ = 'communication_providers:read',
  COMMUNICATION_PROVIDERS_WRITE = 'communication_providers:write',
  // Governs the platform-owned OAuth app credentials (Meta/Google/X) that
  // every tenant's social-media connection is built on — separate from
  // tenant-side SOCIAL_MEDIA_READ/WRITE (a different, disjoint AdminPermission
  // enum entirely), since a tenant admin can compose/publish posts without
  // ever needing to see or touch Discuva's own app secrets.
  SOCIAL_MEDIA_APPS_READ = 'social_media_apps:read',
  SOCIAL_MEDIA_APPS_WRITE = 'social_media_apps:write',
  // The Pages module's own platform-wide rollout control (getPagesRollout/
  // setPagesRollout) — previously reused TENANTS_READ/WRITE instead of
  // having its own value, which left it with no distinct checkbox on the
  // Admin Roles screen and no way to grant it without also granting full
  // Tenants access. Split out to match SOCIAL_MEDIA_APPS_READ/WRITE's own
  // precedent exactly.
  PAGES_READ = 'pages:read',
  PAGES_WRITE = 'pages:write',
  BILLING_READ = 'billing:read',
  BILLING_WRITE = 'billing:write',
  ANALYTICS_READ = 'analytics:read',
  // Governs both platform admin *users* and the roles assigned to them —
  // a deliberately small, separate blast radius from everything else here,
  // since granting this is effectively granting "can grant any other
  // permission to anyone".
  PLATFORM_ADMINS_READ = 'platform_admins:read',
  PLATFORM_ADMINS_WRITE = 'platform_admins:write',
  // Sends one email to every active tenant's admin — deliberately its own
  // permission, not folded into an existing one, since misuse here reaches
  // every church on the platform at once (same "independently grantable,
  // bigger blast radius than it looks" reasoning as TENANTS_IMPERSONATE).
  BROADCAST_WRITE = 'broadcast:write',
  CREDITS_ADJUST = 'credits:adjust',
  ADS_REVIEW = 'ads:review',
  ADS_MANAGE = 'ads:manage',
}

export const PLATFORM_ADMIN_PERMISSION_LABELS: Record<
  PlatformAdminPermission,
  string
> = {
  [PlatformAdminPermission.TENANTS_READ]: 'View Tenants',
  [PlatformAdminPermission.TENANTS_WRITE]: 'Manage Tenants',
  [PlatformAdminPermission.TENANTS_IMPERSONATE]: 'Impersonate Tenant Admins',
  [PlatformAdminPermission.TENANTS_DELETE]: 'Delete Invalid Signups',
  [PlatformAdminPermission.PLANS_READ]: 'View Plans',
  [PlatformAdminPermission.PLANS_WRITE]: 'Manage Plans',
  [PlatformAdminPermission.COMMUNICATION_PROVIDERS_READ]:
    'View Communication Providers',
  [PlatformAdminPermission.COMMUNICATION_PROVIDERS_WRITE]:
    'Manage Communication Providers',
  [PlatformAdminPermission.SOCIAL_MEDIA_APPS_READ]: 'View Social Media Apps',
  [PlatformAdminPermission.SOCIAL_MEDIA_APPS_WRITE]: 'Manage Social Media Apps',
  [PlatformAdminPermission.PAGES_READ]: 'View Pages',
  [PlatformAdminPermission.PAGES_WRITE]: 'Manage Pages',
  [PlatformAdminPermission.BILLING_READ]: 'View Billing & Refunds',
  [PlatformAdminPermission.BILLING_WRITE]: 'Issue Refunds',
  [PlatformAdminPermission.ANALYTICS_READ]: 'View Platform Analytics',
  [PlatformAdminPermission.PLATFORM_ADMINS_READ]: 'View Platform Admins',
  [PlatformAdminPermission.PLATFORM_ADMINS_WRITE]: 'Manage Platform Admins',
  [PlatformAdminPermission.BROADCAST_WRITE]: 'Send Tenant Broadcasts',
  [PlatformAdminPermission.CREDITS_ADJUST]: 'Adjust Church Credits',
  [PlatformAdminPermission.ADS_REVIEW]: 'Review Adverts',
  [PlatformAdminPermission.ADS_MANAGE]: 'Manage Ad Places, Packages and Terms',
};

export interface PlatformAdminPermissionGroup {
  group: string;
  permissions: { value: PlatformAdminPermission; label: string }[];
}

function buildGroup(
  group: string,
  keys: PlatformAdminPermission[],
): PlatformAdminPermissionGroup {
  return {
    group,
    permissions: keys.map((value) => ({
      value,
      label: PLATFORM_ADMIN_PERMISSION_LABELS[value],
    })),
  };
}

// For a frontend permission-picker to render grouped checkboxes rather than
// one flat list of 12 — same reason AdminPermissionGroups exists tenant-side.
// Served live via GET /platform/permissions/groups
// (PlatformAdminController.getPermissionGroups) rather than hand-copied into
// discuva-platform as a second constant — a hand-copied frontend duplicate
// of this array is exactly what silently drifted out of sync on the
// tenant-admin side (AdminPermissionGroups) as permissions were added over
// time, showing a confusing "80 of 67 selected" count. Any new permission
// added here is picked up automatically once it's in a group below.
export const PlatformAdminPermissionGroups: PlatformAdminPermissionGroup[] = [
  buildGroup('Tenants', [
    PlatformAdminPermission.TENANTS_READ,
    PlatformAdminPermission.TENANTS_WRITE,
    PlatformAdminPermission.TENANTS_IMPERSONATE,
    PlatformAdminPermission.TENANTS_DELETE,
  ]),
  buildGroup('Plans', [
    PlatformAdminPermission.PLANS_READ,
    PlatformAdminPermission.PLANS_WRITE,
  ]),
  buildGroup('Communication Providers', [
    PlatformAdminPermission.COMMUNICATION_PROVIDERS_READ,
    PlatformAdminPermission.COMMUNICATION_PROVIDERS_WRITE,
  ]),
  buildGroup('Social Media Apps', [
    PlatformAdminPermission.SOCIAL_MEDIA_APPS_READ,
    PlatformAdminPermission.SOCIAL_MEDIA_APPS_WRITE,
  ]),
  buildGroup('Pages', [
    PlatformAdminPermission.PAGES_READ,
    PlatformAdminPermission.PAGES_WRITE,
  ]),
  buildGroup('Billing', [
    PlatformAdminPermission.BILLING_READ,
    PlatformAdminPermission.BILLING_WRITE,
  ]),
  buildGroup('Analytics', [PlatformAdminPermission.ANALYTICS_READ]),
  buildGroup('Platform Admins', [
    PlatformAdminPermission.PLATFORM_ADMINS_READ,
    PlatformAdminPermission.PLATFORM_ADMINS_WRITE,
  ]),
  buildGroup('Broadcasts', [PlatformAdminPermission.BROADCAST_WRITE]),
  buildGroup('Credits', [PlatformAdminPermission.CREDITS_ADJUST]),
  buildGroup('Adverts', [
    PlatformAdminPermission.ADS_REVIEW,
    PlatformAdminPermission.ADS_MANAGE,
  ]),
];
