import { MigrationInterface, QueryRunner } from 'typeorm';

// Brings the Discover, advert and credit tables in line with BaseEntity (created_at + updated_at).
const COLUMNS: [string, string][] = [
  ['advert_days', 'created_at'],
  ['advert_days', 'updated_at'],
  ['discover_terms', 'created_at'],
  ['discover_terms', 'updated_at'],
  ['discover_moderation_log', 'updated_at'],
  ['discover_insights_monthly', 'updated_at'],
  ['discover_listings', 'created_at'],
  ['discover_events', 'created_at'],
  ['credit_ledger', 'updated_at'],
];

export class AddDiscoverTimestamps1809110400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column] of COLUMNS)
      await queryRunner.query(
        `ALTER TABLE ${table} ADD COLUMN IF NOT EXISTS ${column} timestamptz NOT NULL DEFAULT now()`,
      );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    for (const [table, column] of [...COLUMNS].reverse())
      await queryRunner.query(
        `ALTER TABLE ${table} DROP COLUMN IF EXISTS ${column}`,
      );
  }
}
