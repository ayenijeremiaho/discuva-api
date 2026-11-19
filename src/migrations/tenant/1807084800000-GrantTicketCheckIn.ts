import { MigrationInterface, QueryRunner } from 'typeorm';

// Existing roles don't get new permissions on their own: SuperAdmin and anyone who manages events can check tickets in.
export class GrantTicketCheckIn1807084800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE admin_roles
       SET permissions = array_append(permissions, 'tickets:check_in')
       WHERE (name = 'SuperAdmin' OR 'events:write' = ANY(permissions))
         AND NOT ('tickets:check_in' = ANY(permissions))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE admin_roles SET permissions = array_remove(permissions, 'tickets:check_in')`,
    );
  }
}
