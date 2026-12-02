import { MigrationInterface, QueryRunner } from 'typeorm';

// The provider's new subscription can be announced before its first payment; it waits on the checkout until then.
export class AddCheckoutSubscriptionCode1809024000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions ADD COLUMN IF NOT EXISTS provider_subscription_id varchar(100)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE billing_checkout_sessions DROP COLUMN IF EXISTS provider_subscription_id`,
    );
  }
}
