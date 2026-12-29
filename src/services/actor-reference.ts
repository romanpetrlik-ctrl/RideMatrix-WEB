import { query } from "../database/connection";

/**
 * Shared "actor reference" helper for audit/history data (GDPR data minimisation).
 *
 * Write side: audit rows store only the staff user's ID (`actor_user_id`, `created_by_user_id`,
 * `updated_by_user_id`, ...), never the e-mail address. Use `actorUserId()` to turn the session user
 * into that value.
 *
 * Read side: pass the stored ID (and, for legacy rows, the old e-mail column) to
 * `resolveActorLabels()` and render the returned label. Legacy e-mails are only ever used as a lookup
 * key and are never returned or displayed. See docs/audit-actor-policy.md.
 */

export const FORMER_USER_LABEL = "Former user";
export const UNKNOWN_USER_LABEL = "Unknown user";
export const SYSTEM_ACTOR_LABEL = "System";

export type ActorRef = {
  /** Stored `*_user_id` value. */
  userId?: string | null;
  /** Legacy `*_email` column of rows written before the policy change. Lookup key only. */
  legacyEmail?: string | null;
};

export type ActorLabelResolver = (ref: ActorRef) => string;

type Db = { query: (text: string, params?: unknown[]) => Promise<{ rows: any[] }> };

const ACTOR_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

/** Returns the value to persist for an acting user. Throws if it could be (or contain) an e-mail. */
export function actorUserId(user: { id?: unknown } | null | undefined): string | null {
  if (!user || user.id === undefined || user.id === null || user.id === "") return null;
  return assertActorUserId(String(user.id));
}

/** Guard for values written to `*_user_id` audit columns; e-mails are rejected. */
export function assertActorUserId(value: string): string {
  if (!ACTOR_ID_PATTERN.test(value)) {
    throw new Error("Audit actor must be a user ID, never an e-mail address.");
  }
  return value;
}

/** Same as `assertActorUserId` but tolerates null/undefined (system actions). */
export function optionalActorUserId(value: string | null | undefined): string | null {
  return value === null || value === undefined || value === "" ? null : assertActorUserId(value);
}

/**
 * Short name such as "Roman P" derived from an e-mail local part. Only used at read time as the last
 * fallback when the user has no driver short name and no staff display name.
 */
export function deriveShortName(email: string): string {
  const local = email.split("@")[0] ?? "";
  const parts = local.split(/[._+\-\s]+/).filter((part) => /[\p{L}]/u.test(part));
  if (parts.length === 0) return UNKNOWN_USER_LABEL;
  const capitalise = (word: string) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  if (parts.length === 1) return capitalise(parts[0]);
  return `${capitalise(parts[0])} ${parts[parts.length - 1].charAt(0).toUpperCase()}`;
}

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, { label: string; expires: number }>();

export function clearActorLabelCache(): void {
  cache.clear();
}

const idKey = (id: string) => `id:${id}`;
const emailKey = (email: string) => `email:${email.trim().toLowerCase()}`;

function refKey(ref: ActorRef): string | null {
  if (ref.userId) return idKey(ref.userId);
  if (ref.legacyEmail && ref.legacyEmail.trim()) return emailKey(ref.legacyEmail);
  return null;
}

function usableShortName(value: string | null | undefined): string | null {
  const name = value?.trim() ?? "";
  return name && !/^driver\s*#/i.test(name) ? name : null;
}

/**
 * Resolves labels for many actors with one batched query (no N+1). Precedence: driver short name,
 * staff display name, then a short name derived from the e-mail. Unmatched IDs render as
 * "Former user", unmatched legacy e-mails as "Unknown user", no reference at all as "System".
 */
export async function resolveActorLabels(refs: ActorRef[], db?: Db): Promise<ActorLabelResolver> {
  const now = Date.now();
  const ids = new Set<string>();
  const emails = new Set<string>();
  const resolved = new Map<string, string>();

  for (const ref of refs) {
    const key = refKey(ref);
    if (!key || resolved.has(key)) continue;
    const hit = cache.get(key);
    if (hit && hit.expires > now) {
      resolved.set(key, hit.label);
    } else if (ref.userId) {
      ids.add(ref.userId);
    } else if (ref.legacyEmail && ref.legacyEmail.trim().toLowerCase() !== "system") {
      emails.add(ref.legacyEmail.trim().toLowerCase());
    }
  }

  if (ids.size > 0 || emails.size > 0) {
    const labelById = new Map<string, string>();
    const labelByEmail = new Map<string, string>();
    try {
      const runner: Db = db ?? { query: (text, params) => query(text, params) };
      const result = await runner.query(
        `SELECT u.id::text AS id, lower(btrim(u.email)) AS email, p.display_name, dp.short_name
           FROM users u
           LEFT JOIN staff_profiles p ON p.account_id = u.id::text
           LEFT JOIN driver_profiles dp ON dp.driver_id = u.id::text
          WHERE u.id::text = ANY($1::text[]) OR lower(btrim(u.email)) = ANY($2::text[])
          ORDER BY u.id::text`,
        [[...ids], [...emails]]
      );
      for (const row of result.rows as Array<{ id: string; email: string | null; display_name: string | null; short_name: string | null }>) {
        const label =
          usableShortName(row.short_name) ??
          usableShortName(row.display_name) ??
          (row.email ? deriveShortName(row.email) : FORMER_USER_LABEL);
        if (!labelById.has(row.id)) labelById.set(row.id, label);
        if (row.email && !labelByEmail.has(row.email)) labelByEmail.set(row.email, label);
      }
    } catch (error) {
      console.error("[actor-reference] Failed to resolve actor names:", error);
    }
    for (const id of ids) {
      const label = labelById.get(id) ?? FORMER_USER_LABEL;
      resolved.set(idKey(id), label);
      cache.set(idKey(id), { label, expires: now + CACHE_TTL_MS });
    }
    for (const email of emails) {
      const label = labelByEmail.get(email) ?? UNKNOWN_USER_LABEL;
      resolved.set(emailKey(email), label);
      cache.set(emailKey(email), { label, expires: now + CACHE_TTL_MS });
    }
  }

  return (ref) => {
    const key = refKey(ref);
    if (!key) return SYSTEM_ACTOR_LABEL;
    if (!ref.userId && ref.legacyEmail && ref.legacyEmail.trim().toLowerCase() === "system") return SYSTEM_ACTOR_LABEL;
    return resolved.get(key) ?? UNKNOWN_USER_LABEL;
  };
}

/** Convenience for row lists: resolves every row's actor in one batch and returns the labels in order. */
export async function actorLabelsForRows<T>(rows: T[], pick: (row: T) => ActorRef, db?: Db): Promise<string[]> {
  const refs = rows.map(pick);
  const label = await resolveActorLabels(refs, db);
  return refs.map(label);
}

/** Resolves a single actor. Prefer `resolveActorLabels` when rendering lists. */
export async function resolveActorLabel(ref: ActorRef, db?: Db): Promise<string> {
  return (await resolveActorLabels([ref], db))(ref);
}
