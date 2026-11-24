import { MigrationInterface, QueryRunner } from 'typeorm';

// Staff say which kind of credits an adjustment is for; applied_amount records what a take-back really removed.
export class AddCreditAdjustmentKind1808678400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE credit_adjustments
         ADD COLUMN IF NOT EXISTS kind varchar(10) NOT NULL DEFAULT 'paid' CHECK (kind IN ('paid', 'promo')),
         ADD COLUMN IF NOT EXISTS applied_amount int`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE credit_adjustments DROP COLUMN IF EXISTS applied_amount, DROP COLUMN IF EXISTS kind`,
    );
  }
}
