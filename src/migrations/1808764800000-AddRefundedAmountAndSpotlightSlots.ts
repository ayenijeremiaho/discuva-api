import { MigrationInterface, QueryRunner } from 'typeorm';

// Refunded amount makes "money received" net of refunds; "Featured this weekend" sells the 2 cards the home page shows.
export class AddRefundedAmountAndSpotlightSlots1808764800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions ADD COLUMN IF NOT EXISTS refunded_amount_cents int`,
    );
    await queryRunner.query(
      `UPDATE billing_checkout_sessions SET refunded_amount_cents = amount_cents
        WHERE status = 'refunded' AND refunded_amount_cents IS NULL`,
    );
    await queryRunner.query(
      `UPDATE ad_places SET slots_per_area_day = 2 WHERE code = 'H2' AND slots_per_area_day = 3`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE ad_places SET slots_per_area_day = 3 WHERE code = 'H2' AND slots_per_area_day = 2`,
    );
    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions DROP COLUMN IF EXISTS refunded_amount_cents`,
    );
  }
}
