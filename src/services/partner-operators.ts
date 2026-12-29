import { query, withTransaction } from "../database/connection";
import { actorUserId } from "./actor-reference";
import { createOrReuseAuthUserByEmail } from "./auth-user-provisioning";
import { isValidUserEmail, normalizeUserEmail } from "./staff-users";

export type PartnerOperator = {
  id: string;
  name: string;
  licenceNumber: string;
  contactPhone: string | null;
  contactEmail: string;
  active: boolean;
  userCount: number;
  updatedAt: string;
};

export type PartnerOperatorInput = {
  name: string;
  licenceNumber: string;
  contactPhone: string;
  contactEmail: string;
};

export type PartnerActor = { accountId: string };

export type PartnerOperatorErrorCode =
  | "invalid-name"
  | "invalid-licence"
  | "invalid-phone"
  | "invalid-email"
  | "not-found"
  | "inactive"
  | "user-already-linked"
  | "user-has-internal-role";

export class PartnerOperatorError extends Error {
  constructor(public readonly code: PartnerOperatorErrorCode) {
    super(code);
  }
}

type PartnerRow = {
  id: string;
  name: string;
  licence_number: string;
  contact_phone: string | null;
  contact_email: string;
  active: boolean;
  user_count: string;
  updated_at: Date | string;
};

const PARTNER_SELECT = `
  SELECT p.id, p.name, p.licence_number, p.contact_phone, p.contact_email, p.active,
         p.updated_at,
         (SELECT COUNT(*) FROM partner_user_links l WHERE l.partner_id = p.id AND l.revoked_at IS NULL) AS user_count
    FROM partner_operators p`;

function toPartner(row: PartnerRow): PartnerOperator {
  return {
    id: row.id,
    name: row.name,
    licenceNumber: row.licence_number,
    contactPhone: row.contact_phone,
    contactEmail: row.contact_email,
    active: row.active,
    userCount: Number(row.user_count),
    updatedAt: new Date(row.updated_at).toISOString()
  };
}

/** Validates and normalises partner input. Throws PartnerOperatorError with the first failing field. */
export type NormalisedPartnerInput = Omit<PartnerOperatorInput, "contactPhone"> & { contactPhone: string | null };

export function normalisePartnerInput(input: PartnerOperatorInput): NormalisedPartnerInput {
  const name = input.name.trim();
  if (!name || name.length > 200) throw new PartnerOperatorError("invalid-name");
  const licenceNumber = input.licenceNumber.trim();
  if (!licenceNumber || licenceNumber.length > 100) throw new PartnerOperatorError("invalid-licence");
  const phone = input.contactPhone.trim();
  if (phone.length > 50) throw new PartnerOperatorError("invalid-phone");
  const contactEmail = normalizeUserEmail(input.contactEmail);
  if (!isValidUserEmail(contactEmail)) throw new PartnerOperatorError("invalid-email");
  return { name, licenceNumber, contactPhone: phone || null, contactEmail };
}

export async function listPartnerOperators(): Promise<PartnerOperator[]> {
  const result = await query<PartnerRow>(`${PARTNER_SELECT} ORDER BY p.active DESC, p.name, p.id`);
  return result.rows.map(toPartner);
}

export async function createPartnerOperator(input: PartnerOperatorInput, actor: PartnerActor): Promise<PartnerOperator> {
  const clean = normalisePartnerInput(input);
  return withTransaction(async (client) => {
    const inserted = await query<{ id: string }>(
      `INSERT INTO partner_operators (name, licence_number, contact_phone, contact_email)
       VALUES ($1, $2, $3, $4) RETURNING id`,
      [clean.name, clean.licenceNumber, clean.contactPhone, clean.contactEmail],
      client
    );
    await query(
      `INSERT INTO partner_operator_events (partner_id, action, actor_account_id, actor_user_id, details)
       VALUES ($1, 'created', $2, $3, $4::jsonb)`,
      [inserted.rows[0].id, actor.accountId, actorUserId({ id: actor.accountId }), JSON.stringify({ name: clean.name })],
      client
    );
    const created = await query<PartnerRow>(`${PARTNER_SELECT} WHERE p.id = $1`, [inserted.rows[0].id], client);
    return toPartner(created.rows[0]);
  });
}

export async function updatePartnerOperator(
  partnerId: string,
  input: PartnerOperatorInput,
  actor: PartnerActor
): Promise<PartnerOperator> {
  const clean = normalisePartnerInput(input);
  return withTransaction(async (client) => {
    const current = await query<{ id: string }>(
      `SELECT id FROM partner_operators WHERE id = $1 FOR UPDATE`,
      [partnerId],
      client
    );
    if (!current.rows[0]) throw new PartnerOperatorError("not-found");
    await query(
      `UPDATE partner_operators
          SET name = $2, licence_number = $3, contact_phone = $4, contact_email = $5, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [partnerId, clean.name, clean.licenceNumber, clean.contactPhone, clean.contactEmail],
      client
    );
    await query(
      `INSERT INTO partner_operator_events (partner_id, action, actor_account_id, actor_user_id, details)
       VALUES ($1, 'updated', $2, $3, $4::jsonb)`,
      [partnerId, actor.accountId, actorUserId({ id: actor.accountId }), JSON.stringify({ name: clean.name, licenceNumber: clean.licenceNumber })],
      client
    );
    const updated = await query<PartnerRow>(`${PARTNER_SELECT} WHERE p.id = $1`, [partnerId], client);
    return toPartner(updated.rows[0]);
  });
}

/**
 * Deactivating a partner revokes all of its user links, so its users lose partner access.
 * Reactivating does not restore links; users must be invited again.
 */
export async function setPartnerOperatorActive(partnerId: string, active: boolean, actor: PartnerActor): Promise<void> {
  await withTransaction(async (client) => {
    const updated = await query<{ id: string }>(
      `UPDATE partner_operators
          SET active = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1 AND active <> $2
        RETURNING id`,
      [partnerId, active],
      client
    );
    if (!updated.rows[0]) {
      const exists = await query(`SELECT 1 FROM partner_operators WHERE id = $1`, [partnerId], client);
      if (!exists.rowCount) throw new PartnerOperatorError("not-found");
      return;
    }
    if (!active) {
      await query(
        `UPDATE partner_user_links SET revoked_at = CURRENT_TIMESTAMP
          WHERE partner_id = $1 AND revoked_at IS NULL`,
        [partnerId],
        client
      );
    }
    await query(
      `INSERT INTO partner_operator_events (partner_id, action, actor_account_id, actor_user_id, details)
       VALUES ($1, $2, $3, $4, '{}'::jsonb)`,
      [partnerId, active ? "activated" : "deactivated", actor.accountId, actorUserId({ id: actor.accountId })],
      client
    );
  });
}

/**
 * Gives an existing or new user the partner role for one partner operator. The user must not hold internal staff
 * or customer roles, and may belong to only one partner operator at a time.
 */
export async function invitePartnerUser(partnerId: string, emailInput: string, actor: PartnerActor): Promise<void> {
  const email = normalizeUserEmail(emailInput);
  if (!isValidUserEmail(email)) throw new PartnerOperatorError("invalid-email");

  await withTransaction(async (client) => {
    const partner = await query<{ id: string; active: boolean }>(
      `SELECT id, active FROM partner_operators WHERE id = $1 FOR UPDATE`,
      [partnerId],
      client
    );
    if (!partner.rows[0]) throw new PartnerOperatorError("not-found");
    if (!partner.rows[0].active) throw new PartnerOperatorError("inactive");

    const role = await query<{ id: number }>(`SELECT id FROM roles WHERE key = 'partner' LIMIT 1`, [], client);
    if (!role.rows[0]) throw new Error("The partner role is missing from the authentication schema.");

    const user = await createOrReuseAuthUserByEmail(email, client);

    const otherRoles = await query<{ key: string }>(
      `SELECT r.key
         FROM user_roles ur
         JOIN roles r ON r.id = ur.role_id
        WHERE ur.user_id = $1 AND r.key NOT IN ('partner', 'customer')`,
      [user.id],
      client
    );
    if (otherRoles.rows.length > 0) throw new PartnerOperatorError("user-has-internal-role");

    const existing = await query<{ partner_id: string }>(
      `SELECT partner_id FROM partner_user_links WHERE user_id = $1 AND revoked_at IS NULL FOR UPDATE`,
      [user.id],
      client
    );
    if (existing.rows[0] && existing.rows[0].partner_id !== partnerId) {
      throw new PartnerOperatorError("user-already-linked");
    }
    if (existing.rows[0]) return;

    await query(
      `INSERT INTO user_roles (user_id, role_id) VALUES ($1, $2) ON CONFLICT DO NOTHING`,
      [user.id, role.rows[0].id],
      client
    );
    await query(
      `INSERT INTO partner_user_links (partner_id, user_id, granted_by_user_id) VALUES ($1, $2, $3)`,
      [partnerId, user.id, actorUserId({ id: actor.accountId })],
      client
    );
    await query(
      `INSERT INTO partner_operator_events (partner_id, action, actor_account_id, actor_user_id, details)
       VALUES ($1, 'user-invited', $2, $3, $4::jsonb)`,
      [partnerId, actor.accountId, actorUserId({ id: actor.accountId }), JSON.stringify({ userEmail: user.email })],
      client
    );
  });
}
