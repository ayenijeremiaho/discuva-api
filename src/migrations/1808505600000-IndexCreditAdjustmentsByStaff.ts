import { MigrationInterface, QueryRunner } from 'typeorm';

// One staff member's adjustments in the last day, for the second-approval limit.
export class IndexCreditAdjustmentsByStaff1808505600000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_credit_adjustments_requested_by ON credit_adjustments (requested_by, created_at DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_credit_adjustments_requested_by`,
    );
  }
}
