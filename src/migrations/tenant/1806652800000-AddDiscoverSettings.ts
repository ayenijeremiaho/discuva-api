import { MigrationInterface, QueryRunner } from 'typeorm';

// A church's Discover listing choices, one row.
export class AddDiscoverSettings1806652800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS discover_settings (
        id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
        listed boolean,
        hidden_series uuid[] NOT NULL DEFAULT '{}',
        series_notes jsonb NOT NULL DEFAULT '{}',
        page_id uuid,
        town varchar(80),
        region varchar(80),
        visit_expiry_days int NOT NULL DEFAULT 7,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS discover_settings`);
  }
}
