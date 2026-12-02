import { MigrationInterface, QueryRunner } from 'typeorm';

// Paid event tickets are a plan feature; Pro gets it. Idempotent.
export class AddEventTicketsToProPlan1808073600000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE plans SET features = array_append(features, 'event_tickets')
       WHERE id = 'pro' AND NOT ('event_tickets' = ANY(features))`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `UPDATE plans SET features = array_remove(features, 'event_tickets') WHERE id = 'pro'`,
    );
  }
}
