import { MigrationInterface, QueryRunner } from 'typeorm';

// Adverts on Discover: places and packages (console settings), terms versions, bookings and their days.
export class AddAdverts1808246400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS ad_places (
        code varchar(4) PRIMARY KEY,
        name varchar(80) NOT NULL,
        page varchar(80) NOT NULL,
        slots_per_area_day int NOT NULL CHECK (slots_per_area_day > 0),
        credits_per_day int NOT NULL CHECK (credits_per_day > 0),
        weekend_premium_pct int NOT NULL DEFAULT 0 CHECK (weekend_premium_pct >= 0),
        position int NOT NULL DEFAULT 0,
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    // Starting prices are placeholders the console sets before launch.
    await queryRunner.query(`
      INSERT INTO ad_places (code, name, page, slots_per_area_day, credits_per_day, weekend_premium_pct, position, is_active) VALUES
        ('V1', 'Featured at the top of search', 'Church and event search', 2, 20, 25, 0, true),
        ('S3', 'Highlighted map pin', 'Search map', 6, 5, 0, 1, true),
        ('H1', 'Spotlight banner', 'Discover home', 1, 60, 25, 2, true),
        ('H2', 'Featured this weekend', 'Discover home', 3, 25, 25, 3, true),
        ('P1', 'More events near you', 'Under an event', 3, 10, 0, 4, true),
        ('P2', 'Sponsor strip · businesses', 'Event page', 1, 15, 0, 5, false),
        ('H3', 'Ministers on tour', 'Discover home', 2, 20, 0, 6, false)
      ON CONFLICT (code) DO NOTHING`);

    // items: [{ place, days, from? }]: days per place; "from": 'event_weekend' lays Friday to Sunday before the event.
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS ad_packages (
        key varchar(20) PRIMARY KEY,
        name varchar(40) NOT NULL,
        line varchar(160) NOT NULL,
        items jsonb NOT NULL,
        radius_km int NOT NULL DEFAULT 10,
        badge varchar(30),
        position int NOT NULL DEFAULT 0,
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(`
      INSERT INTO ad_packages (key, name, line, items, radius_km, badge, position) VALUES
        ('basic', 'Basic', 'A gentle nudge to people already browsing events.',
          '[{"place":"P1","days":3}]', 10, NULL, 0),
        ('standard', 'Standard', 'Top of event search for the weekend, where people decide.',
          '[{"place":"V1","days":3,"from":"event_weekend"},{"place":"S3","days":3,"from":"event_weekend"}]', 10, 'Most chosen', 1),
        ('max', 'Max', 'Everything in Standard, plus the big banner for a day.',
          '[{"place":"V1","days":3,"from":"event_weekend"},{"place":"S3","days":3,"from":"event_weekend"},{"place":"H1","days":1},{"place":"H2","days":3,"from":"event_weekend"}]', 25, NULL, 2)
      ON CONFLICT (key) DO NOTHING`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS discover_terms (
        version int PRIMARY KEY,
        url varchar(300) NOT NULL,
        published_at timestamptz NOT NULL DEFAULT now(),
        published_by uuid
      )`);
    await queryRunner.query(`
      INSERT INTO discover_terms (version, url) VALUES (1, 'https://discuva.org/discover/terms')
      ON CONFLICT (version) DO NOTHING`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS adverts (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        reference varchar(12) NOT NULL UNIQUE,
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
        event_id uuid NOT NULL,
        package_key varchar(20),
        headline varchar(60) NOT NULL,
        image_url varchar(500),
        area varchar(120) NOT NULL,
        latitude double precision,
        longitude double precision,
        radius_km int NOT NULL,
        status varchar(20) NOT NULL,
        credits int NOT NULL CHECK (credits > 0),
        first_day date NOT NULL,
        last_day date NOT NULL,
        terms_version int NOT NULL REFERENCES discover_terms(version),
        terms_accepted_at timestamptz NOT NULL,
        submitted_by uuid NOT NULL,
        submitted_by_name varchar(120),
        flags text[] NOT NULL DEFAULT '{}',
        review_note varchar(500),
        fix_by timestamptz,
        reviewed_by uuid,
        reviewed_at timestamptz,
        stopped_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    // The review queue reads open adverts oldest first; a church reads its own newest first.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_adverts_review ON adverts (created_at) WHERE status = 'submitted'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_adverts_tenant ON adverts (tenant_id, created_at DESC)`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS advert_days (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        advert_id uuid NOT NULL REFERENCES adverts(id) ON DELETE CASCADE,
        place_code varchar(4) NOT NULL REFERENCES ad_places(code),
        area varchar(120) NOT NULL,
        day date NOT NULL,
        credits int NOT NULL CHECK (credits > 0),
        active boolean NOT NULL DEFAULT true
      )`);
    // Capacity per place, area and day, and what shows today: only days still held count.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_advert_days_capacity ON advert_days (place_code, area, day) WHERE active`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_advert_days_live ON advert_days (day, place_code) WHERE active`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_advert_days_advert ON advert_days (advert_id)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS advert_days`);
    await queryRunner.query(`DROP TABLE IF EXISTS adverts`);
    await queryRunner.query(`DROP TABLE IF EXISTS discover_terms`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_packages`);
    await queryRunner.query(`DROP TABLE IF EXISTS ad_places`);
  }
}
