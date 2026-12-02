import { MigrationInterface, QueryRunner } from 'typeorm';

// Cancelled events stay on record; ticket holders get one cancellation notice and one "refund sent" notice each.
export class AddEventCancellation1807516800000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE events
         ADD COLUMN IF NOT EXISTS cancelled_at timestamptz,
         ADD COLUMN IF NOT EXISTS cancel_reason varchar(500),
         ADD COLUMN IF NOT EXISTS cancelled_by uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE ticket_orders
         ADD COLUMN IF NOT EXISTS cancel_notice_sent_at timestamptz,
         ADD COLUMN IF NOT EXISTS refund_notice_sent_at timestamptz`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_events_cancelled ON events (cancelled_at) WHERE cancelled_at IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_events_cancelled`);
    await queryRunner.query(
      `ALTER TABLE ticket_orders DROP COLUMN IF EXISTS refund_notice_sent_at, DROP COLUMN IF EXISTS cancel_notice_sent_at`,
    );
    await queryRunner.query(
      `ALTER TABLE events DROP COLUMN IF EXISTS cancelled_by, DROP COLUMN IF EXISTS cancel_reason, DROP COLUMN IF EXISTS cancelled_at`,
    );
  }
}
