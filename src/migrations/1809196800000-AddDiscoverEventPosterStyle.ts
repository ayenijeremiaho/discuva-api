import { MigrationInterface, QueryRunner } from 'typeorm';

// Copied from the church's Discover settings at each rebuild, so public reads need no join.
export class AddDiscoverEventPosterStyle1809196800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE discover_events ADD COLUMN IF NOT EXISTS poster_style varchar(12)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE discover_events DROP COLUMN IF EXISTS poster_style`,
    );
  }
}
