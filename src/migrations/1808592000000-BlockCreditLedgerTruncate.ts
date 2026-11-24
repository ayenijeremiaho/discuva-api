import { MigrationInterface, QueryRunner } from 'typeorm';

// Row triggers don't fire on TRUNCATE, so the ledger also refuses being emptied in one statement.
export class BlockCreditLedgerTruncate1808592000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_credit_ledger_no_truncate ON credit_ledger`,
    );
    await queryRunner.query(
      `CREATE TRIGGER trg_credit_ledger_no_truncate BEFORE TRUNCATE ON credit_ledger
       FOR EACH STATEMENT EXECUTE FUNCTION credit_ledger_append_only()`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP TRIGGER IF EXISTS trg_credit_ledger_no_truncate ON credit_ledger`,
    );
  }
}
