import { MigrationInterface, QueryRunner } from 'typeorm';

// Events a church shows on Discover: the switch, a poster, and the guest ministers it types in.
export class AddEventDiscoverFields1806825600000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TABLE events ADD COLUMN IF NOT EXISTS show_on_discover boolean NOT NULL DEFAULT false`);
    await queryRunner.query(`ALTER TABLE events ADD COLUMN IF NOT EXISTS poster_url varchar`);
    await queryRunner.query(`ALTER TABLE events ADD COLUMN IF NOT EXISTS poster_public_id varchar`);
    // The rebuild reads only upcoming events that are switched on.
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_events_on_discover_end ON events (end_time) WHERE show_on_discover = true`);
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS event_ministers (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        name varchar(120) NOT NULL,
        role varchar(40) NOT NULL DEFAULT 'SPEAKER',
        photo_url varchar,
        photo_public_id varchar,
        link varchar(300),
        sort_order int NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_event_ministers_event ON event_ministers (event_id, sort_order)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS event_ministers`);
    await queryRunner.query(`DROP INDEX IF EXISTS idx_events_on_discover_end`);
    await queryRunner.query(`ALTER TABLE events DROP COLUMN IF EXISTS poster_public_id`);
    await queryRunner.query(`ALTER TABLE events DROP COLUMN IF EXISTS poster_url`);
    await queryRunner.query(`ALTER TABLE events DROP COLUMN IF EXISTS show_on_discover`);
  }
}
