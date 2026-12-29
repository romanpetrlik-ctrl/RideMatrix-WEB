import { randomUUID } from "node:crypto";
import type { PoolClient } from "pg";
import { query, withTransaction } from "../database/connection";
import { actorLabelsForRows, optionalActorUserId } from "./actor-reference";

export const AUDIT_CATEGORIES = ["booking", "driver_ride", "customer", "account", "system"] as const;
export type AuditCategory = (typeof AUDIT_CATEGORIES)[number];

export const AUDIT_CATEGORY_LABELS: Record<AuditCategory, string> = {
  booking: "Booking audits",
  driver_ride: "Driver ride audits",
  customer: "Customer audits",
  account: "Account audits",
  system: "System changes audit"
};

/** Booking, customer, account and ride records are kept 24 months; less significant system logs 90 days. */
export const AUDIT_RETENTION_INTERVAL: Record<AuditCategory, string> = {
  booking: "24 months",
  driver_ride: "24 months",
  customer: "24 months",
  account: "24 months",
  system: "90 days"
};

export type AuditEvent = {
  category: AuditCategory;
  eventType: string;
  summary: string;
  actorUserId?: string | null;
  bookingId?: string | null;
  details?: Record<string, unknown>;
  occurredAt?: Date;
};

type Db = Pick<PoolClient, "query">;

/** Appends one audit entry. Call it inside the same transaction as the change it records. */
export async function recordAuditEvent(client: Db, event: AuditEvent): Promise<void> {
  await client.query(
    `INSERT INTO audit_log (id, occurred_at, category, event_type, booking_id, actor_user_id, summary, details)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      randomUUID(),
      (event.occurredAt ?? new Date()).toISOString(),
      event.category,
      event.eventType,
      event.bookingId ?? null,
      optionalActorUserId(event.actorUserId),
      event.summary.slice(0, 1000),
      JSON.stringify(event.details ?? {})
    ]
  );
}

export type AuditEntry = {
  id: string;
  occurredAt: string;
  category: AuditCategory;
  eventType: string;
  bookingId: string | null;
  bookingReference: string | null;
  actorLabel: string;
  summary: string;
  details: Record<string, unknown>;
};

export type AuditFilter = {
  category?: AuditCategory | null;
  bookingId?: string | null;
  from?: Date | null;
  to?: Date | null;
  limit?: number;
};

export async function listAuditEntries(filter: AuditFilter = {}): Promise<AuditEntry[]> {
  const conditions: string[] = [];
  const params: unknown[] = [];
  const add = (sql: string, value: unknown) => {
    params.push(value);
    conditions.push(sql.replace("?", `$${params.length}`));
  };
  if (filter.category) add("a.category = ?", filter.category);
  if (filter.bookingId) add("a.booking_id = ?", filter.bookingId);
  if (filter.from) add("a.occurred_at >= ?", filter.from.toISOString());
  if (filter.to) add("a.occurred_at < ?", filter.to.toISOString());
  const limit = Math.min(Math.max(filter.limit ?? 500, 1), 5000);
  params.push(limit);
  const result = await query<{
    id: string;
    occurred_at: Date | string;
    category: AuditCategory;
    event_type: string;
    booking_id: string | null;
    booking_reference: string | null;
    actor_user_id: string | null;
    actor_email: string | null;
    summary: string;
    details: Record<string, unknown>;
  }>(
    `SELECT a.id, a.occurred_at, a.category, a.event_type, a.booking_id, b.reference AS booking_reference,
            a.actor_user_id, a.actor_email, a.summary, a.details
       FROM audit_log a
       LEFT JOIN customer_bookings b ON b.id = a.booking_id
      ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
      ORDER BY a.occurred_at DESC, a.id DESC
      LIMIT $${params.length}`,
    params
  );
  const labels = await actorLabelsForRows(result.rows, (row) => ({ userId: row.actor_user_id, legacyEmail: row.actor_email }));
  return result.rows.map((row, index) => ({
    id: row.id,
    occurredAt: new Date(row.occurred_at).toISOString(),
    category: row.category,
    eventType: row.event_type,
    bookingId: row.booking_id,
    bookingReference: row.booking_reference,
    actorLabel: labels[index],
    summary: row.summary,
    details: row.details ?? {}
  }));
}

/** Plain-text export: one block per entry, oldest first, so it reads like a log file. */
export function auditEntriesToText(entries: AuditEntry[]): string {
  const lines = [...entries].reverse().map((entry) => {
    const booking = entry.bookingReference ? ` booking=${entry.bookingReference}` : "";
    const head = `[${entry.occurredAt}] [${entry.category}] ${entry.eventType}${booking} actor=${entry.actorLabel}: ${entry.summary}`;
    return Object.keys(entry.details).length ? `${head}\n    details: ${JSON.stringify(entry.details)}` : head;
  });
  return `${lines.join("\n")}${lines.length ? "\n" : ""}`;
}

/**
 * Deletes entries older than their category's retention period. Runs in one transaction with the
 * retention flag set, which is the only way the append-only trigger allows a delete.
 */
export async function purgeExpiredAuditEntries(now: Date = new Date()): Promise<number> {
  return withTransaction(async (client) => {
    await client.query("SELECT set_config('ridematrix.audit_retention', 'on', true)");
    let deleted = 0;
    for (const category of AUDIT_CATEGORIES) {
      const result = await client.query(
        `DELETE FROM audit_log
          WHERE category = $1 AND occurred_at < ($2::timestamptz - $3::interval)`,
        [category, now.toISOString(), AUDIT_RETENTION_INTERVAL[category]]
      );
      deleted += result.rowCount ?? 0;
    }
    return deleted;
  });
}
