import { EntityManager } from 'typeorm';
import { CreditKind, CreditReason, CreditSource } from '../credits.constants';

// Takes back up to `credits` of one kind; what's already spent can't be taken, so it may take less. Once per source and reason.
// A plain function so billing refunds can use it without importing the credits module.
export async function takeBackCredits(
  manager: EntityManager,
  tenantId: string,
  kind: CreditKind,
  credits: number,
  source: { type: CreditSource; id: string },
  reason: CreditReason,
  note: string | null = null,
  platformAdminId: string | null = null,
): Promise<number> {
  if (credits <= 0) return 0;
  await manager.query(
    `SELECT pg_advisory_xact_lock(hashtext('credits:' || $1))`,
    [tenantId],
  );
  const [row]: { left: string }[] = await manager.query(
    `SELECT COALESCE(sum(amount), 0)::bigint AS left FROM credit_ledger WHERE tenant_id = $1 AND kind = $2`,
    [tenantId, kind],
  );
  const taken = Math.min(credits, Math.max(Number(row?.left ?? 0), 0));
  if (taken <= 0) return 0;
  const res = await manager.query(
    `INSERT INTO credit_ledger (tenant_id, kind, amount, reason, source_type, source_id, note, platform_admin_id)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     ON CONFLICT ON CONSTRAINT uq_credit_ledger_source DO NOTHING RETURNING id`,
    [
      tenantId,
      kind,
      -taken,
      reason,
      source.type,
      source.id,
      note,
      platformAdminId,
    ],
  );
  return res.length ? taken : 0;
}
