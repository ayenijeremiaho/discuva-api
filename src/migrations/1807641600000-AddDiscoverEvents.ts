import { MigrationInterface, QueryRunner } from 'typeorm';

// Discover's shared copy of public, upcoming events; a church's rows are replaced on each rebuild.
export class AddDiscoverEvents1807641600000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS discover_events (
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
        event_id uuid NOT NULL,
        title varchar NOT NULL,
        description varchar(2000),
        starts_at timestamptz NOT NULL,
        ends_at timestamptz NOT NULL,
        latitude double precision,
        longitude double precision,
        approximate boolean NOT NULL DEFAULT false,
        venue_name varchar(200),
        street_address varchar,
        town varchar,
        poster_url varchar,
        ministers jsonb NOT NULL DEFAULT '[]',
        search_text varchar NOT NULL,
        hidden_at timestamptz,
        hidden_reason varchar(300),
        updated_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (tenant_id, event_id)
      )`);
    await queryRunner.query(`CREATE UNIQUE INDEX IF NOT EXISTS uq_discover_events_event ON discover_events (event_id)`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_discover_events_search_trgm ON discover_events USING gin (search_text gin_trgm_ops) WHERE hidden_at IS NULL`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_discover_events_starts ON discover_events (starts_at) WHERE hidden_at IS NULL`);
    await queryRunner.query(`CREATE INDEX IF NOT EXISTS idx_discover_events_place_starts ON discover_events (latitude, longitude, starts_at) WHERE hidden_at IS NULL AND latitude IS NOT NULL`);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS discover_events`);
  }
}
