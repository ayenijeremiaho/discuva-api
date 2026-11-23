import { MigrationInterface, QueryRunner } from 'typeorm';

// Discover insights: one row per church per closed month (views are counted in Redis until then),
// advert view and tap totals written when an advert ends, and the plan feature on every Pro plan.
// Also puts event_tickets on every Pro variant; the first migration only added it to 'pro'.
export class AddDiscoverInsights1808419200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS discover_insights_monthly (
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        month date NOT NULL,
        listing_views int NOT NULL DEFAULT 0,
        event_views int NOT NULL DEFAULT 0,
        weeks int[] NOT NULL DEFAULT '{0,0,0,0,0}',
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (tenant_id, month)
      )`);
    await queryRunner.query(
      `ALTER TABLE adverts ADD COLUMN IF NOT EXISTS views int NOT NULL DEFAULT 0, ADD COLUMN IF NOT EXISTS taps int NOT NULL DEFAULT 0`,
    );
    for (const feature of ['event_tickets', 'discover_insights'])
      await queryRunner.query(
        `UPDATE plans SET features = array_append(features, $1)
         WHERE tier_key = 'pro' AND NOT ($1 = ANY(features))`,
        [feature],
      );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE plans SET features = array_remove(features, 'discover_insights')`,
    );
    await queryRunner.query(
      `ALTER TABLE adverts DROP COLUMN IF EXISTS views, DROP COLUMN IF EXISTS taps`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS discover_insights_monthly`);
  }
}
