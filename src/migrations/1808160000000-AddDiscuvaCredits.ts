import { MigrationInterface, QueryRunner } from 'typeorm';

// Discuva credits: an append-only ledger (the balance is its sum), credit packs, staff adjustments, and pack checkouts.
export class AddDiscuvaCredits1808160000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS credit_packs (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        credits int NOT NULL CHECK (credits > 0),
        price_minor bigint NOT NULL CHECK (price_minor > 0),
        currency varchar(3) NOT NULL DEFAULT 'NGN',
        note varchar(60),
        position int NOT NULL DEFAULT 0,
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);

    // kind: paid (bought) or promo (welcome, spent first). source: what proves the entry.
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS credit_ledger (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
        kind varchar(10) NOT NULL CHECK (kind IN ('paid', 'promo')),
        amount int NOT NULL CHECK (amount <> 0),
        reason varchar(30) NOT NULL,
        source_type varchar(20) NOT NULL,
        source_id varchar(100) NOT NULL,
        note varchar(300),
        platform_admin_id uuid,
        created_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT uq_credit_ledger_source UNIQUE (source_type, source_id, reason, kind)
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_credit_ledger_tenant ON credit_ledger (tenant_id, created_at DESC)`,
    );
    // Entries are history: corrections are new, opposite entries, never edits.
    await queryRunner.query(`
      CREATE OR REPLACE FUNCTION credit_ledger_append_only() RETURNS trigger AS $$
      BEGIN
        RAISE EXCEPTION 'credit_ledger is append-only';
      END;
      $$ LANGUAGE plpgsql`);
    await queryRunner.query(`
      DROP TRIGGER IF EXISTS trg_credit_ledger_append_only ON credit_ledger;
      CREATE TRIGGER trg_credit_ledger_append_only
        BEFORE UPDATE OR DELETE ON credit_ledger
        FOR EACH ROW EXECUTE FUNCTION credit_ledger_append_only()`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS credit_adjustments (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        tenant_id uuid NOT NULL REFERENCES tenants(id) ON DELETE RESTRICT,
        amount int NOT NULL CHECK (amount <> 0),
        reason varchar(300) NOT NULL,
        status varchar(10) NOT NULL DEFAULT 'pending',
        requested_by uuid NOT NULL,
        decided_by uuid,
        decided_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_credit_adjustments_pending ON credit_adjustments (created_at DESC) WHERE status = 'pending'`,
    );

    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions ADD COLUMN IF NOT EXISTS credit_pack_id uuid`,
    );
    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions ADD COLUMN IF NOT EXISTS credits int`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions DROP COLUMN IF EXISTS credits`,
    );
    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions DROP COLUMN IF EXISTS credit_pack_id`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS credit_adjustments`);
    await queryRunner.query(`DROP TABLE IF EXISTS credit_ledger`);
    await queryRunner.query(`DROP FUNCTION IF EXISTS credit_ledger_append_only`);
    await queryRunner.query(`DROP TABLE IF EXISTS credit_packs`);
  }
}
