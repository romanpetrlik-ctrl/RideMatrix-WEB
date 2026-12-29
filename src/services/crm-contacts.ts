import { randomBytes, randomUUID } from "node:crypto";
import { query, withTransaction } from "../database/connection";
import { createSmtpTransport } from "./booking-delivery";
import { getStoredEmailDeliveryConfig, type EmailDeliveryMode } from "./email-templates";
import { optionalActorUserId } from "./actor-reference";
import { createCustomer, normalizeCustomerEmail } from "./customers";
import { normalizePhoneToE164 } from "./phone-numbers";

export const CRM_CONTACT_STATUSES = ["active", "unsubscribed", "transferred"] as const;
export type CrmContactStatus = (typeof CRM_CONTACT_STATUSES)[number];
export const MAX_CAMPAIGN_RECIPIENTS = 500;

export type CrmContact = {
  id: string;
  givenName: string;
  surname: string;
  email: string;
  phone: string | null;
  status: CrmContactStatus;
  transferredCustomerId: string | null;
  createdAt: string;
};

export type ContactCsvRow = { givenName: string; surname: string; email: string; phone: string | null };

export type ContactImportSummary = {
  imported: number;
  duplicates: number;
  invalid: number;
  problems: string[];
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Parses RFC 4180 CSV (quoted fields, doubled quotes, CRLF or LF). Blank lines are skipped. */
export function parseCsvRows(content: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let quoted = false;
  for (let index = 0; index < content.length; index += 1) {
    const char = content[index];
    if (quoted) {
      if (char === '"' && content[index + 1] === '"') {
        field += '"';
        index += 1;
      } else if (char === '"') {
        quoted = false;
      } else {
        field += char;
      }
    } else if (char === '"') {
      quoted = true;
    } else if (char === ",") {
      row.push(field.trim());
      field = "";
    } else if (char === "\n" || char === "\r") {
      if (char === "\r" && content[index + 1] === "\n") index += 1;
      row.push(field.trim());
      if (row.some((value) => value !== "")) rows.push(row);
      row = [];
      field = "";
    } else {
      field += char;
    }
  }
  row.push(field.trim());
  if (row.some((value) => value !== "")) rows.push(row);
  return rows;
}

function headerKey(value: string): string {
  return value.toLowerCase().replace(/[^a-z]/g, "");
}

/**
 * Reads contacts from a CSV with an e-mail column and a name (either "Name", or "First name" with "Surname").
 * A phone column is optional. Phone numbers are stored in E.164 form; an unreadable number is dropped with a
 * problem note, and the row still imports when its e-mail is valid.
 */
/** Spreadsheet exports wrap text as ="value" to protect it from formulas; the wrapper is removed. */
export function cleanCell(value: string | undefined): string {
  const trimmed = (value ?? "").trim();
  const unwrapped = /^="(.*)"$/s.exec(trimmed);
  return (unwrapped ? unwrapped[1] : trimmed.replace(/^="?|"?$/g, "")).trim();
}

export function parseContactsCsv(content: string): { rows: ContactCsvRow[]; problems: string[]; missingColumns: string[] } {
  const [header = [], ...body] = parseCsvRows(content.replace(/^\uFEFF/, ""));
  const keys = header.map(headerKey);
  const find = (...names: string[]) => keys.findIndex((key) => names.includes(key));
  const emailIndex = find("email", "emailaddress");
  const nameIndex = find("name", "fullname");
  const givenIndex = find("firstname", "givenname", "forename");
  const surnameIndex = find("surname", "lastname", "familyname");
  const phoneIndex = find("phone", "mobile", "telephone", "phonenumber", "mobilenumber", "contact");
  const missingColumns: string[] = [];
  if (emailIndex < 0) missingColumns.push("Email");
  if (nameIndex < 0 && givenIndex < 0) missingColumns.push("Name");
  if (missingColumns.length) return { rows: [], problems: [], missingColumns };

  const rows: ContactCsvRow[] = [];
  const problems: string[] = [];
  body.forEach((cells, index) => {
    const line = index + 2;
    const email = cleanCell(cells[emailIndex]).toLowerCase();
    if (!EMAIL_PATTERN.test(email) || email.length > 254) {
      problems.push(`Line ${line}: invalid e-mail "${email}".`);
      return;
    }
    let givenName = "";
    let surname = "";
    if (givenIndex >= 0) {
      givenName = cleanCell(cells[givenIndex]);
      surname = surnameIndex >= 0 ? cleanCell(cells[surnameIndex]) : "";
    } else {
      const parts = cleanCell(cells[nameIndex]).split(/\s+/);
      givenName = parts.shift() ?? "";
      surname = parts.join(" ");
    }
    if (!givenName) {
      problems.push(`Line ${line}: missing name for "${email}".`);
      return;
    }
    let phone: string | null = null;
    const rawPhone = phoneIndex >= 0 ? cleanCell(cells[phoneIndex]) : "";
    if (rawPhone) {
      phone = normalizePhoneToE164(rawPhone);
      if (!phone) problems.push(`Line ${line}: phone "${rawPhone}" is not a valid number and was not stored.`);
    }
    rows.push({ givenName: givenName.slice(0, 100), surname: surname.slice(0, 100), email, phone });
  });
  return { rows, problems, missingColumns };
}

/** Imports contacts. Existing e-mails (including transferred or unsubscribed contacts) are never overwritten. */
export async function importCrmContacts(input: {
  csvContent: string;
  filename: string;
  actorUserId: string | null;
}): Promise<ContactImportSummary & { missingColumns: string[] }> {
  const parsed = parseContactsCsv(input.csvContent);
  if (parsed.missingColumns.length) {
    return { imported: 0, duplicates: 0, invalid: 0, problems: [], missingColumns: parsed.missingColumns };
  }
  const seen = new Set<string>();
  let imported = 0;
  let duplicates = 0;
  const problems = [...parsed.problems];
  await withTransaction(async (client) => {
    for (const row of parsed.rows) {
      if (seen.has(row.email)) {
        duplicates += 1;
        continue;
      }
      seen.add(row.email);
      const result = await client.query(
        `INSERT INTO crm_contacts (given_name, surname, email, phone, unsubscribe_token, import_filename, created_by_user_id)
         VALUES ($1,$2,$3,$4,$5,$6,$7)
         ON CONFLICT (email) DO NOTHING`,
        [row.givenName, row.surname, row.email, row.phone, randomBytes(24).toString("hex"),
          input.filename.slice(0, 200), optionalActorUserId(input.actorUserId)]
      );
      if (result.rowCount) imported += 1;
      else duplicates += 1;
    }
  });
  return { imported, duplicates, invalid: parsed.problems.length, problems, missingColumns: [] };
}

function mapContact(row: {
  id: string; given_name: string; surname: string; email: string; phone: string | null; status: CrmContactStatus;
  transferred_customer_id: string | null; created_at: Date | string;
}): CrmContact {
  return {
    id: row.id,
    givenName: row.given_name,
    surname: row.surname,
    email: row.email,
    phone: row.phone,
    status: row.status,
    transferredCustomerId: row.transferred_customer_id,
    createdAt: new Date(row.created_at).toISOString()
  };
}

export async function listCrmContacts(search = ""): Promise<CrmContact[]> {
  const term = search.trim().slice(0, 100);
  const result = await query<Parameters<typeof mapContact>[0]>(
    `SELECT id, given_name, surname, email, phone, status, transferred_customer_id, created_at
       FROM crm_contacts
      WHERE $1 = '' OR email ILIKE '%' || $1 || '%' OR (given_name || ' ' || surname) ILIKE '%' || $1 || '%'
      ORDER BY given_name, surname, email
      LIMIT 500`,
    [term]
  );
  return result.rows.map(mapContact);
}

export type TransferResult =
  | { status: "transferred"; customerId: string; reusedExisting: boolean }
  | { status: "not-found" | "already-transferred" | "unsubscribed" };

/**
 * Converts a contact into a registered customer. When an active customer already has the contact's e-mail, that
 * customer is linked instead of creating a duplicate.
 */
export async function transferCrmContact(input: { contactId: string; actorUserId: string | null }): Promise<TransferResult> {
  return withTransaction(async (client) => {
    const found = await client.query<Parameters<typeof mapContact>[0]>(
      `SELECT id, given_name, surname, email, phone, status, transferred_customer_id, created_at
         FROM crm_contacts WHERE id = $1 FOR UPDATE`,
      [input.contactId]
    );
    const contact = found.rows[0];
    if (!contact) return { status: "not-found" };
    if (contact.status === "transferred") return { status: "already-transferred" };
    if (contact.status === "unsubscribed") return { status: "unsubscribed" };

    const existing = await client.query<{ id: string }>(
      "SELECT id FROM customers WHERE lower(email) = $1 AND status = 'Active' LIMIT 1",
      [normalizeCustomerEmail(contact.email)]
    );
    const reusedExisting = Boolean(existing.rows[0]);
    const customerId = existing.rows[0]?.id ?? (await createCustomer({
      givenName: contact.given_name,
      surname: contact.surname,
      email: contact.email,
      phone: contact.phone,
      notes: "Transferred from the CRM contact list."
    }, client)).id;

    await client.query(
      `UPDATE crm_contacts SET status = 'transferred', transferred_customer_id = $2, updated_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [input.contactId, customerId]
    );
    return { status: "transferred", customerId, reusedExisting };
  });
}

/** Records an unsubscribe. Returns false for unknown tokens; repeated clicks are harmless. */
export async function unsubscribeCrmContact(token: string): Promise<boolean> {
  if (!/^[0-9a-f]{48}$/.test(token)) return false;
  const result = await query(
    `UPDATE crm_contacts SET status = 'unsubscribed', updated_at = CURRENT_TIMESTAMP
      WHERE unsubscribe_token = $1 AND status = 'active'`,
    [token]
  );
  if (result.rowCount) return true;
  const exists = await query("SELECT 1 FROM crm_contacts WHERE unsubscribe_token = $1", [token]);
  return exists.rows.length > 0;
}

export type CampaignResult =
  | { status: "sent"; campaignId: string; sent: number; failed: number; skipped: number }
  | { status: "invalid-message" | "too-many-recipients" | "no-recipients" | "mail-not-configured" | "base-url-missing" };

/**
 * Sends one e-mail per selected active contact. Each message carries a personal unsubscribe link. Unsubscribed or
 * transferred contacts are skipped and reported. Results are stored per recipient.
 */
export async function sendCrmCampaign(input: {
  subject: string;
  body: string;
  contactIds: string[];
  actorUserId: string | null;
}): Promise<CampaignResult> {
  const subject = input.subject.trim().replace(/[\r\n]+/g, " ");
  const body = input.body.trim();
  if (!subject || subject.length > 180 || !body || body.length > 10000) return { status: "invalid-message" };
  const ids = [...new Set(input.contactIds.filter((id) => /^[0-9a-f-]{36}$/i.test(id)))];
  if (!ids.length) return { status: "no-recipients" };
  if (ids.length > MAX_CAMPAIGN_RECIPIENTS) return { status: "too-many-recipients" };

  const baseUrl = String(process.env.APP_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!baseUrl) return { status: "base-url-missing" };

  const modeRow = await query<{ delivery_mode: EmailDeliveryMode }>(
    "SELECT delivery_mode FROM email_messaging_settings WHERE id = 1"
  );
  const mode = modeRow.rows[0]?.delivery_mode ?? "ses";
  const config = await getStoredEmailDeliveryConfig(mode);
  if (!config) return { status: "mail-not-configured" };

  const contacts = await query<{ id: string; given_name: string; email: string; unsubscribe_token: string; status: CrmContactStatus }>(
    "SELECT id, given_name, email, unsubscribe_token, status FROM crm_contacts WHERE id = ANY($1::uuid[])",
    [ids]
  );
  const active = contacts.rows.filter((contact) => contact.status === "active");
  const skipped = contacts.rows.length - active.length;
  if (!active.length) return { status: "no-recipients" };

  const campaignId = randomUUID();
  await query(
    `INSERT INTO crm_campaigns (id, subject, body, created_by_user_id) VALUES ($1,$2,$3,$4)`,
    [campaignId, subject, body, optionalActorUserId(input.actorUserId)]
  );

  const transporter = createSmtpTransport(config);
  let sent = 0;
  let failed = 0;
  try {
    for (const contact of active) {
      const unsubscribeUrl = `${baseUrl}/crm/unsubscribe/${contact.unsubscribe_token}`;
      const text = `Hello ${contact.given_name},\n\n${body}\n\n---\nTo stop receiving these messages: ${unsubscribeUrl}`;
      let status: "sent" | "failed" = "sent";
      let error: string | null = null;
      try {
        await transporter.sendMail({ from: config.from, to: contact.email, subject, text });
        sent += 1;
      } catch (sendError) {
        status = "failed";
        error = (sendError instanceof Error ? sendError.message : "Unknown mail error.").slice(0, 500);
        failed += 1;
      }
      await query(
        `INSERT INTO crm_campaign_recipients (campaign_id, contact_id, status, error) VALUES ($1,$2,$3,$4)`,
        [campaignId, contact.id, status, error]
      );
    }
  } finally {
    transporter.close();
  }
  await query("UPDATE crm_campaigns SET sent_count = $2, failed_count = $3 WHERE id = $1", [campaignId, sent, failed]);
  return { status: "sent", campaignId, sent, failed, skipped };
}

