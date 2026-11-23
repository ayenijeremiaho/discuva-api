import { MigrationInterface, QueryRunner } from 'typeorm';

// The advert (public.adverts) that led to a planned visit or ticket order, for its results line,
// and free registrations by date for the monthly insights total.
export class AddAdvertCredit1807344000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE planned_visits ADD COLUMN IF NOT EXISTS advert_id uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE ticket_orders ADD COLUMN IF NOT EXISTS advert_id uuid`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_planned_visits_advert ON planned_visits (advert_id) WHERE advert_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_orders_advert ON ticket_orders (advert_id) WHERE advert_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_orders_free_created ON ticket_orders (created_at) WHERE status = 'free'`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP INDEX IF EXISTS idx_ticket_orders_free_created`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_ticket_orders_advert`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_planned_visits_advert`);
    await queryRunner.query(
      `ALTER TABLE ticket_orders DROP COLUMN IF EXISTS advert_id`,
    );
    await queryRunner.query(
      `ALTER TABLE planned_visits DROP COLUMN IF EXISTS advert_id`,
    );
  }
}
