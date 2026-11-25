import { MigrationInterface, QueryRunner } from 'typeorm';

// The public giving page: gifts from people without an account, its settings, and which options it shows.
// Paid gifts not linked to a member count in giving_total; a linked one is counted through its tithe record instead.
export class AddPublicGiving1807603200000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS public_giving_settings (
         id smallint PRIMARY KEY DEFAULT 1 CHECK (id = 1),
         is_on boolean NOT NULL DEFAULT false,
         min_minor bigint NOT NULL DEFAULT 50000 CHECK (min_minor >= 10000),
         updated_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    await queryRunner.query(
      `ALTER TABLE finance_giving_options ADD COLUMN IF NOT EXISTS show_public boolean NOT NULL DEFAULT false`,
    );
    await queryRunner.query(
      `CREATE TABLE IF NOT EXISTS public_gifts (
         id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
         reference varchar(20) NOT NULL UNIQUE,
         access_hash varchar(64) NOT NULL UNIQUE,
         giver_name varchar(120) NOT NULL,
         giver_email varchar(200) NOT NULL,
         keep_in_touch boolean NOT NULL DEFAULT false,
         giving_option_id uuid REFERENCES finance_giving_options(id) ON DELETE SET NULL,
         amount numeric(12,2) NOT NULL,
         amount_minor bigint NOT NULL,
         currency varchar(3) NOT NULL,
         status varchar(20) NOT NULL DEFAULT 'pending',
         provider varchar(30) NOT NULL,
         payment_channel varchar(40),
         provider_transaction_id varchar(120),
         fee_minor bigint,
         paid_at timestamptz,
         receipt_sent_at timestamptz,
         linked_member_id uuid REFERENCES members(id) ON DELETE SET NULL,
         linked_record_id uuid REFERENCES tithe_records(id) ON DELETE SET NULL,
         linked_by uuid,
         linked_at timestamptz,
         created_at timestamptz NOT NULL DEFAULT now(),
         updated_at timestamptz NOT NULL DEFAULT now()
       )`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_public_gifts_paid ON public_gifts (paid_at DESC) WHERE status = 'paid'`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_public_gifts_receipt_due ON public_gifts (paid_at) WHERE status = 'paid' AND receipt_sent_at IS NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_public_gifts_option ON public_gifts (giving_option_id) WHERE giving_option_id IS NOT NULL`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_public_gifts_linked_member ON public_gifts (linked_member_id) WHERE linked_member_id IS NOT NULL`,
    );
    await queryRunner.query(
      `INSERT INTO giving_total (id, amount) VALUES (1, 0) ON CONFLICT (id) DO NOTHING`,
    );
    await queryRunner.query(
      `CREATE OR REPLACE FUNCTION public_gift_total_apply() RETURNS trigger LANGUAGE plpgsql AS $$
       DECLARE
         delta numeric := 0;
       BEGIN
         IF TG_OP IN ('INSERT', 'UPDATE') THEN
           SELECT delta + COALESCE(sum(amount), 0) INTO delta FROM new_rows
            WHERE status = 'paid' AND linked_record_id IS NULL;
         END IF;
         IF TG_OP IN ('DELETE', 'UPDATE') THEN
           SELECT delta - COALESCE(sum(amount), 0) INTO delta FROM old_rows
            WHERE status = 'paid' AND linked_record_id IS NULL;
         END IF;
         IF delta <> 0 THEN
           EXECUTE format('UPDATE %I.giving_total SET amount = amount + $1, updated_at = now() WHERE id = 1', TG_TABLE_SCHEMA) USING delta;
         END IF;
         RETURN NULL;
       END $$`,
    );
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS public_gift_total_ins ON public_gifts;
       DROP TRIGGER IF EXISTS public_gift_total_upd ON public_gifts;
       DROP TRIGGER IF EXISTS public_gift_total_del ON public_gifts`,
    );
    await queryRunner.query(
      `CREATE TRIGGER public_gift_total_ins AFTER INSERT ON public_gifts
         REFERENCING NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public_gift_total_apply()`,
    );
    await queryRunner.query(
      `CREATE TRIGGER public_gift_total_upd AFTER UPDATE ON public_gifts
         REFERENCING OLD TABLE AS old_rows NEW TABLE AS new_rows FOR EACH STATEMENT EXECUTE FUNCTION public_gift_total_apply()`,
    );
    await queryRunner.query(
      `CREATE TRIGGER public_gift_total_del AFTER DELETE ON public_gifts
         REFERENCING OLD TABLE AS old_rows FOR EACH STATEMENT EXECUTE FUNCTION public_gift_total_apply()`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS public_gift_total_del ON public_gifts;
       DROP TRIGGER IF EXISTS public_gift_total_upd ON public_gifts;
       DROP TRIGGER IF EXISTS public_gift_total_ins ON public_gifts`,
    );
    await queryRunner.query(`DROP FUNCTION IF EXISTS public_gift_total_apply()`);
    await queryRunner.query(`DROP TABLE IF EXISTS public_gifts`);
    await queryRunner.query(
      `ALTER TABLE finance_giving_options DROP COLUMN IF EXISTS show_public`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS public_giving_settings`);
  }
}
