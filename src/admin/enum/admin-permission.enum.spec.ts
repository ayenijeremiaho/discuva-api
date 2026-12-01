import {
  AdminPermission,
  AdminPermissionGroups,
} from './admin-permission.enum';

describe('AdminPermissionGroups', () => {
  const grouped = AdminPermissionGroups.flatMap((g) =>
    g.permissions.map((p) => p.value),
  );

  // A permission left out of every group can't be seen or changed on the role editor.
  it('puts every permission in exactly one group', () => {
    expect([...grouped].sort()).toEqual(
      [...Object.values(AdminPermission)].sort(),
    );
  });
});
