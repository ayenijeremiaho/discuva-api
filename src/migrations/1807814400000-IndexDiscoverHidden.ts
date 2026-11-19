import { MigrationInterface, QueryRunner } from 'typeorm';

// The console's Hidden on Discover list (only hidden rows, newest first), and the directory's default A–Z page.
export class IndexDiscoverHidden1807814400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_discover_listings_hidden ON discover_listings (hidden_at DESC) WHERE hidden_at IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_discover_events_hidden ON discover_events (hidden_at DESC) WHERE hidden_at IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_discover_listings_name_order ON discover_listings (name, tenant_id) WHERE hidden_at IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_discover_listings_name_order`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_discover_events_hidden`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_discover_listings_hidden`);
  }
}
