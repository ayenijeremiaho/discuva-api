import { MigrationInterface, QueryRunner } from 'typeorm';

// The Ticket income report reads paid orders across every event by payment date.
export class IndexTicketOrdersPaidAt1807257600000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_orders_paid_at ON ticket_orders (paid_at) WHERE paid_at IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_ticket_orders_paid_at`);
  }
}
