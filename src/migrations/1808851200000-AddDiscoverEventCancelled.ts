import { MigrationInterface, QueryRunner } from 'typeorm';

// A cancelled event keeps its Discover page (marked cancelled) but leaves search, the map and adverts.
export class AddDiscoverEventCancelled1808851200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE discover_events
         ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
         ADD COLUMN IF NOT EXISTS cancel_reason varchar(500)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE discover_events DROP COLUMN IF EXISTS cancel_reason, DROP COLUMN IF EXISTS cancelled_at`,
    );
  }
}
