import { MigrationInterface, QueryRunner } from 'typeorm';

// Visits planned from Discover, and groups' join requests.
export class AddPlannedVisits1806739200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS planned_visits (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        kind varchar NOT NULL DEFAULT 'VISIT',
        name varchar(120) NOT NULL,
        email varchar(160) NOT NULL,
        phone varchar(32),
        visit_date date NOT NULL,
        series_id uuid REFERENCES event_series(id) ON DELETE SET NULL,
        service_label varchar(160),
        event_id uuid REFERENCES events(id) ON DELETE SET NULL,
        note varchar(500),
        status varchar NOT NULL DEFAULT 'EXPECTED',
        source varchar NOT NULL DEFAULT 'DISCUVA_LISTING',
        first_timer_id uuid REFERENCES first_timers(id) ON DELETE SET NULL,
        cancel_token_hash varchar(64) NOT NULL,
        reminded_at timestamptz,
        missed_email_sent_at timestamptz,
        decided_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    // The list (by status and date), matching a first-timer by email or phone, the cancel link, and the per-person limit.
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_planned_visits_status_date ON planned_visits (status, visit_date)`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_planned_visits_open_email ON planned_visits (lower(email)) WHERE status IN ('EXPECTED', 'REQUESTED')`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_planned_visits_open_phone ON planned_visits (phone) WHERE status IN ('EXPECTED', 'REQUESTED') AND phone IS NOT NULL`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_planned_visits_cancel_token ON planned_visits (cancel_token_hash)`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_planned_visits_event_id ON planned_visits (event_id) WHERE event_id IS NOT NULL`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_planned_visits_series_id ON planned_visits (series_id) WHERE series_id IS NOT NULL`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_planned_visits_first_timer_id ON planned_visits (first_timer_id) WHERE first_timer_id IS NOT NULL`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_planned_visits_created_at ON planned_visits (created_at)`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS planned_visits`);
  }
}
