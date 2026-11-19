import { MigrationInterface, QueryRunner } from 'typeorm';

// One row per service a church connects (payments, email, SMS, social, YouTube), written when it's really used.
export class AddConnectionHealth1807900800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS connection_health (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        kind varchar(30) NOT NULL,
        ref varchar(64) NOT NULL DEFAULT '',
        provider varchar(40),
        label varchar(200),
        status varchar(20) NOT NULL DEFAULT 'working',
        problem varchar(300),
        last_success_at timestamptz,
        last_failure_at timestamptz,
        failing_since timestamptz,
        expires_at timestamptz,
        provider_down boolean NOT NULL DEFAULT false,
        reminders_sent int NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_connection_health_tenant_kind_ref ON connection_health (tenant_id, kind, ref)`,
    );
    // The console lists only problems, newest first; working rows stay out of the index.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_connection_health_problems ON connection_health (status, last_failure_at DESC) WHERE status <> 'working'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS connection_health`);
  }
}
