import { MigrationInterface, QueryRunner } from 'typeorm';

// The console's live adverts list: approved and not yet ended, soonest first.
export class IndexLiveAdverts1808332800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_adverts_live ON adverts (first_day) WHERE status = 'approved'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_adverts_live`);
  }
}
