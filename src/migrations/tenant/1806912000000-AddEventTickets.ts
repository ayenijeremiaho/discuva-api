import { MigrationInterface, QueryRunner } from 'typeorm';

// Event tickets: per-event settings, ticket types with limits, orders paid through the church's own account, and door check-in counts.
export class AddEventTickets1806912000000 implements MigrationInterface {
  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS event_ticket_settings (
        event_id uuid PRIMARY KEY REFERENCES events(id) ON DELETE CASCADE,
        selling boolean NOT NULL DEFAULT false,
        event_limit int,
        refund_policy varchar(1000),
        self_checkin varchar(10) NOT NULL DEFAULT 'off',
        fund_id uuid REFERENCES finance_funds(id) ON DELETE SET NULL,
        venue_code varchar(6),
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS event_ticket_types (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        event_id uuid NOT NULL REFERENCES events(id) ON DELETE CASCADE,
        name varchar(80) NOT NULL,
        note varchar(120),
        price_minor bigint NOT NULL DEFAULT 0,
        quantity int NOT NULL,
        sold int NOT NULL DEFAULT 0,
        max_per_order int NOT NULL DEFAULT 10,
        sales_close_at timestamptz,
        low_at int,
        low_notify boolean NOT NULL DEFAULT true,
        low_show_buyers boolean NOT NULL DEFAULT false,
        low_notified_at timestamptz,
        position int NOT NULL DEFAULT 0,
        is_active boolean NOT NULL DEFAULT true,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT ck_ticket_types_sold CHECK (sold >= 0 AND sold <= quantity)
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_types_event ON event_ticket_types (event_id, position)`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS ticket_orders (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        event_id uuid NOT NULL REFERENCES events(id) ON DELETE RESTRICT,
        reference varchar(20) NOT NULL UNIQUE,
        access_hash varchar(64) NOT NULL UNIQUE,
        buyer_name varchar(120) NOT NULL,
        email varchar(200) NOT NULL,
        phone varchar(30),
        member_id uuid REFERENCES members(id) ON DELETE SET NULL,
        keep_in_touch boolean NOT NULL DEFAULT false,
        promo_opt_out_at timestamptz,
        status varchar(20) NOT NULL,
        amount_minor bigint NOT NULL DEFAULT 0,
        fee_minor bigint,
        currency varchar(3) NOT NULL,
        provider varchar(20),
        payment_purpose varchar(10),
        payment_channel varchar(30),
        provider_transaction_id varchar(100),
        paid_at timestamptz,
        refunded_at timestamptz,
        hold_expires_at timestamptz,
        checked_in_at timestamptz,
        checked_in_by varchar(120),
        checkin_method varchar(10),
        confirmation_sent_at timestamptz,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now()
      )`);
    // Transactions list: one event, newest first; status filter rides the same index.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_orders_event_created ON ticket_orders (event_id, created_at DESC)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_orders_event_status ON ticket_orders (event_id, status)`,
    );
    // Ticket emails waiting for the church's email to work again.
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_orders_unsent ON ticket_orders (created_at) WHERE confirmation_sent_at IS NULL AND status IN ('paid', 'free')`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_orders_member ON ticket_orders (member_id) WHERE member_id IS NOT NULL`,
    );

    await queryRunner.query(`
      CREATE TABLE IF NOT EXISTS ticket_order_items (
        id uuid PRIMARY KEY DEFAULT uuid_generate_v4(),
        order_id uuid NOT NULL REFERENCES ticket_orders(id) ON DELETE CASCADE,
        ticket_type_id uuid NOT NULL REFERENCES event_ticket_types(id) ON DELETE RESTRICT,
        quantity int NOT NULL CHECK (quantity > 0),
        unit_price_minor bigint NOT NULL,
        checked_in int NOT NULL DEFAULT 0,
        CONSTRAINT ck_ticket_items_checked_in CHECK (checked_in >= 0 AND checked_in <= quantity)
      )`);
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_items_order ON ticket_order_items (order_id)`,
    );
    await queryRunner.query(
      `CREATE INDEX IF NOT EXISTS idx_ticket_items_type ON ticket_order_items (ticket_type_id)`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`DROP TABLE IF EXISTS ticket_order_items`);
    await queryRunner.query(`DROP TABLE IF EXISTS ticket_orders`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_ticket_types`);
    await queryRunner.query(`DROP TABLE IF EXISTS event_ticket_settings`);
  }
}
