import { MigrationInterface, QueryRunner } from 'typeorm';

// Records from bulk uploads were stored as MANUAL_PROOF; give them their own BULK_UPLOAD source.
export class LabelUploadedTitheRecords1807948800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE tithe_records SET source = 'BULK_UPLOAD' WHERE batch_id IS NOT NULL AND source = 'MANUAL_PROOF'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE tithe_records SET source = 'MANUAL_PROOF' WHERE source = 'BULK_UPLOAD'`,
    );
  }
}
