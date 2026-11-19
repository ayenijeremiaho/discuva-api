import { MigrationInterface, QueryRunner } from 'typeorm';

// Messages an admin sent to ticket holders: who, how, when and how many went.
export class AddTicketMessages1806998400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS ticket_messages (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        kind varchar(20) NOT NULL,
        subject varchar(120) NOT NULL,
        body varchar(2000) NOT NULL,
        audience jsonb NOT NULL,
        channels text[] NOT NULL,
        recipients int NOT NULL DEFAULT 0,
        email_sent int NOT NULL DEFAULT 0,
        sms_sent int NOT NULL DEFAULT 0,
        push_sent int NOT NULL DEFAULT 0,
        sent_by varchar(120),
        sent_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_messages_event ON ticket_messages (event_id, created_at DESC)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ticket_messages`);
  }
}
