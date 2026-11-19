import { MigrationInterface, QueryRunner } from 'typeorm';

// The start time ticket holders were last told about, so a moved event sends one notice.
export class AddTicketNoticeStart1807171200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE event_ticket_settings ADD COLUMN IF NOT EXISTS notified_start_time timestamptz`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE event_ticket_settings DROP COLUMN IF EXISTS notified_start_time`,
    );
  }
}
