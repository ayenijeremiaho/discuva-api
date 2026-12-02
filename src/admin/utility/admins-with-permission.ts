import { Repository } from 'typeorm';
import { Admin } from '../entity/admin.entity';
import { AdminPermission } from '../enum/admin-permission.enum';
import { AdminAccessService } from '../service/admin-access.service';

// Active admins who hold a permission through their role, or (when individual permissions are on) on their own.
export async function adminsWithPermission(
  adminRepo: Repository<Admin>,
  access: AdminAccessService,
  perm: AdminPermission,
): Promise<Admin[]> {
  return adminRepo
    .createQueryBuilder('a')
    .innerJoinAndSelect('a.member', 'm')
    .innerJoinAndSelect('a.adminRole', 'r')
    .where('a.isActive = true')
    .andWhere(
      (await access.isOn())
        ? '(:perm = ANY(r.permissions) OR :perm = ANY(a.additional_permissions))'
        : ':perm = ANY(r.permissions)',
      { perm },
    )
    .getMany();
}
