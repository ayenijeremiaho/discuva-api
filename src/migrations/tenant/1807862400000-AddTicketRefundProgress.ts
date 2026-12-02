import { MigrationInterface, QueryRunner } from 'typeorm';

// A refund the payment provider reports as started, failed or part-done; the index matches refund notices that carry only the provider's id.
export class AddTicketRefundProgress1807862400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE ticket_orders
         ADD COLUMN IF NOT EXISTS refund_started_at timestamptz,
         ADD COLUMN IF NOT EXISTS refund_failed_at timestamptz,
         ADD COLUMN IF NOT EXISTS refunded_minor bigint`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_orders_provider_tx ON ticket_orders (provider_transaction_id) WHERE provider_transaction_id IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_ticket_orders_provider_tx`);
    await queryRunner.query(
      `ALTER TABLE ticket_orders DROP COLUMN IF EXISTS refunded_minor, DROP COLUMN IF EXISTS refund_failed_at, DROP COLUMN IF EXISTS refund_started_at`,
    );
  }
}
