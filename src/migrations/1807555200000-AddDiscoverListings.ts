import { MigrationInterface, QueryRunner } from 'typeorm';

// Discover's shared table: one row per listed church or group, searched by name or town and by map area.
export class AddDiscoverListings1807555200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS discover_listings (
        tenant_id uuid PRIMARY KEY REFERENCES tenants(id) ON DELETE CASCADE,
        address varchar NOT NULL,
        name varchar NOT NULL,
        org_type varchar NOT NULL,
        logo_url varchar,
        tagline varchar,
        street_address varchar,
        town varchar,
        region varchar,
        country_code varchar(2),
        latitude double precision,
        longitude double precision,
        approximate boolean NOT NULL DEFAULT false,
        venue_name varchar(200),
        meeting_times jsonb NOT NULL DEFAULT '[]',
        support_email varchar,
        page_slug varchar,
        hidden_at timestamptz,
        hidden_reason varchar(300),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      `CREATE UNIQUE INDEX IF NOT EXISTS uq_discover_listings_address ON discover_listings (address)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_discover_listings_name_trgm ON discover_listings USING gin (name gin_trgm_ops) WHERE hidden_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_discover_listings_town_trgm ON discover_listings USING gin (town gin_trgm_ops) WHERE hidden_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_discover_listings_lat_lng ON discover_listings (latitude, longitude) WHERE hidden_at IS NULL AND latitude IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_discover_listings_country_name ON discover_listings (country_code, name) WHERE hidden_at IS NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS discover_listings`);
  }
}
