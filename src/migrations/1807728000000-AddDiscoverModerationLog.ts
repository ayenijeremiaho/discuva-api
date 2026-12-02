import { MigrationInterface, QueryRunner } from 'typeorm';

// Every Discover hide and restore by Discuva staff: who, what, why, when.
export class AddDiscoverModerationLog1807728000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS discover_moderation_log (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        event_id uuid,
        action varchar(20) NOT NULL,
        reason varchar(300),
        platform_admin_id uuid,
        created_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_discover_moderation_tenant ON discover_moderation_log (tenant_id, created_at DESC)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS discover_moderation_log`);
  }
}
