import { MigrationInterface, QueryRunner } from 'typeorm';

// A running all-time giving total kept by statement triggers, so the nightly rollup reads one row instead of summing every gift.
export class AddGivingTotal1807430400000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    // Writes wait while the total is seeded, so none is missed or counted twice.
    await queryRunner.query(
      `LOCK TABLE tithe_records IN SHARE ROW EXCLUSIVE MODE`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS giving_total (
         id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
         amount numeric(16,2) NOT NULL DEFAULT 0,
         updated_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    await queryRunner.query(
      `CREATE OR REPLACE FUNCTION giving_total_apply() RETURNS trigger LANGUAGE plpgsql AS $$
       DECLARE
         delta numeric := 0;
       BEGIN
         IF TG_OP = 'TRUNCATE' THEN
           EXECUTE format('UPDATE %I.giving_total SET amount = 0, updated_at = now() WHERE id = 1', TG_TABLE_SCHEMA);
           RETURN NULL;
         END IF;
         IF TG_OP IN ('INSERT', 'UPDATE') THEN
           SELECT delta + COALESCE(sum(amount), 0) INTO delta FROM new_rows;
         END IF;
         IF TG_OP IN ('DELETE', 'UPDATE') THEN
           SELECT delta - COALESCE(sum(amount), 0) INTO delta FROM old_rows;
         END IF;
         IF delta <> 0 THEN
           EXECUTE format('UPDATE %I.giving_total SET amount = amount + $1, updated_at = now() WHERE id = 1', TG_TABLE_SCHEMA) USING delta;
         END IF;
         RETURN NULL;
       END $$`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS giving_total_ins ON tithe_records;
       DROP TRIGGER IF EXISTS giving_total_upd ON tithe_records;
       DROP TRIGGER IF EXISTS giving_total_del ON tithe_records;
       DROP TRIGGER IF EXISTS giving_total_trunc ON tithe_records`,
    );
    await queryRunner.query(
      `CREATE TRIGGER giving_total_ins AFTER INSERT ON tithe_records
         REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION giving_total_apply()`,
    );
    await queryRunner.query(
      `CREATE TRIGGER giving_total_upd AFTER UPDATE ON tithe_records
         REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION giving_total_apply()`,
    );
    await queryRunner.query(
      `CREATE TRIGGER giving_total_del AFTER DELETE ON tithe_records
         REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION giving_total_apply()`,
    );
    await queryRunner.query(
      `CREATE TRIGGER giving_total_trunc AFTER TRUNCATE ON tithe_records
         FOR EACH STATEMENT EXECUTE FUNCTION giving_total_apply()`,
    );
    await queryRunner.query(
      `INSERT INTO giving_total (id, amount)
       SELECT 1, COALESCE(sum(amount), 0) FROM tithe_records
       ON CONFLICT (id) DO UPDATE SET amount = EXCLUDED.amount, updated_at = now()`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS giving_total_trunc ON tithe_records;
       DROP TRIGGER IF EXISTS giving_total_del ON tithe_records;
       DROP TRIGGER IF EXISTS giving_total_upd ON tithe_records;
       DROP TRIGGER IF EXISTS giving_total_ins ON tithe_records`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS giving_total_apply()`);
    await queryRunner.query(`DROP TABLE IF EXISTS giving_total`);
  }
}
