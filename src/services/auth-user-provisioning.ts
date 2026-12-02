import type { Pool, PoolClient } from "pg";
import { query } from "../database/connection";
import {
  describeUserStatusColumn,
  normalizeUserEmail,
  resolveInvitedUserStatus
} from "./staff-users";

type Queryable = Pool | PoolClient;

export async function createOrReuseAuthUserByEmail(
  email: string,
  runner: Queryable
): Promise<{ id: string; email: string }> {
  const normalized = normalizeUserEmail(email);
  const existing = await query<{ id: string; email: string }>(
    `SELECT id, email FROM users WHERE lower(email) = $1 LIMIT 1`,
    [normalized],
    runner
  );
  if (existing.rows[0]) {
    return existing.rows[0];
  }

  const statusColumn = await describeUserStatusColumn((sql, params) =>
    query(sql, params as unknown[], runner)
  );
  const invitedStatus = resolveInvitedUserStatus(statusColumn);
  const inserted = await query<{ id: string; email: string }>(
    invitedStatus === null
      ? `INSERT INTO users (email) VALUES ($1) RETURNING id, email`
      : `INSERT INTO users (email, status) VALUES ($1, $2) RETURNING id, email`,
    invitedStatus === null ? [normalized] : [normalized, invitedStatus],
    runner
  );
  return inserted.rows[0];
}
