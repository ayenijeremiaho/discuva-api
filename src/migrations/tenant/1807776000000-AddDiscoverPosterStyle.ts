import { MigrationInterface, QueryRunner } from 'typeorm';

// The church's colour for events on Discover without a poster; null means Mixed.
export class AddDiscoverPosterStyle1807776000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE discover_settings ADD COLUMN IF NOT EXISTS poster_style varchar(12)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE discover_settings DROP COLUMN IF EXISTS poster_style`,
    );
  }
}
