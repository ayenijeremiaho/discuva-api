import { MigrationInterface, QueryRunner } from 'typeorm';

// The payment provider's customer behind a subscription checkout, so Discuva can always find and stop
// the provider's own recurring billing, and recognise its renewal charges.
export class AddCheckoutCustomerId1808937600000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions ADD COLUMN IF NOT EXISTS provider_customer_id varchar(100)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_subscriptions_provider_customer ON subscriptions (billing_provider_customer_id) WHERE billing_provider_customer_id IS NOT NULL`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DROP INDEX IF EXISTS idx_subscriptions_provider_customer`,
    );
    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions DROP COLUMN IF EXISTS provider_customer_id`,
    );
  }
}
