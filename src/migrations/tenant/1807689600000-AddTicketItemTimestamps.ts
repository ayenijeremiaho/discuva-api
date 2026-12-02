import { MigrationInterface, QueryRunner } from 'typeorm';

// Brings ticket order items and public giving settings in line with BaseEntity (created_at + updated_at).
export class AddTicketItemTimestamps1807689600000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE ticket_order_items
         ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now(),
         ADD COLUMN IF NOT EXISTS updated_at timestamptz NOT NULL DEFAULT now()`,
    );
    await queryRunner.query(
      `ALTER TABLE public_giving_settings ADD COLUMN IF NOT EXISTS created_at timestamptz NOT NULL DEFAULT now()`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE public_giving_settings DROP COLUMN IF EXISTS created_at`,
    );
    await queryRunner.query(
      `ALTER TABLE ticket_order_items DROP COLUMN IF EXISTS updated_at, DROP COLUMN IF EXISTS created_at`,
    );
  }
}
