import { MigrationInterface, QueryRunner } from 'typeorm';

// One row per church per Discover terms version; the primary key serves the lookups (latest version for a church).
export class AddDiscoverTermsAcceptances1809283200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS discover_terms_acceptances (
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        version int NOT NULL REFERENCES discover_terms(version) ON DELETE RESTRICT,
        accepted_by uuid,
        accepted_by_name varchar(160),
        accepted_at timestamptz NOT NULL,
        via varchar(20) NOT NULL,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (tenant_id, version)
      )`);
    // Churches that already accepted with an advert keep that acceptance.
    await queryRunner.query(`
      INSERT INTO discover_terms_acceptances (tenant_id, version, accepted_by, accepted_by_name, accepted_at, via)
      SELECT DISTINCT ON (tenant_id, terms_version) tenant_id, terms_version, submitted_by, submitted_by_name, terms_accepted_at, 'advert'
      FROM adverts
      ORDER BY tenant_id, terms_version, terms_accepted_at
      ON CONFLICT DO NOTHING`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_discover_terms_acceptances_version ON discover_terms_acceptances (version)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS discover_terms_acceptances`);
  }
}
