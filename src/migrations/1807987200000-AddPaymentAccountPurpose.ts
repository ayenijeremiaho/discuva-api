import { MigrationInterface, QueryRunner } from 'typeorm';

// A church can keep a separate payment account for event tickets: one active account per purpose.
export class AddPaymentAccountPurpose1807987200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE tenant_giving_provider_configs ADD COLUMN IF NOT EXISTS purpose varchar(10) NOT NULL DEFAULT 'giving'`,
    );
    await queryRunner.query(
      `ALTER TABLE tenant_giving_provider_configs DROP CONSTRAINT IF EXISTS tenant_giving_provider_configs_tenant_id_provider_id_key`,
    );
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_tenant_giving_configs_tenant_purpose_provider ON tenant_giving_provider_configs (tenant_id, purpose, provider_id)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM tenant_giving_provider_configs WHERE purpose <> 'giving'`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS uq_tenant_giving_configs_tenant_purpose_provider`,
    );
    await queryRunner.query(
      `ALTER TABLE tenant_giving_provider_configs ADD CONSTRAINT tenant_giving_provider_configs_tenant_id_provider_id_key UNIQUE (tenant_id, provider_id)`,
    );
    await queryRunner.query(
      `ALTER TABLE tenant_giving_provider_configs DROP COLUMN IF EXISTS purpose`,
    );
  }
}
