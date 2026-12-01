import type { PoolClient } from "pg";
import { query, withTransaction } from "../database/connection";
import {
  appendOperatorConfigurationHistory,
  INITIAL_SETUP_KEY,
  SetupValidationError,
  type SetupActor
} from "./system-setup";

const LOGO_MAX_BYTES = 2 * 1024 * 1024;
const LOGO_TYPES = new Set(["image/png", "image/jpeg", "image/webp"]);

type OperatorBrandingRow = {
  display_name: string;
  contact_email: string | null;
  contact_phone: string | null;
  website_url: string | null;
  logo_mime_type: string | null;
  logo_updated_at: string | null;
};

export type OperatorBrandingSettings = {
  operatorName: string;
  contactEmail: string;
  contactPhone: string;
  websiteUrl: string;
  logoMimeType: string | null;
  logoUpdatedAt: string | null;
};

export type OperatorLogo = { content: Buffer; mimeType: string; updatedAt: string } | null;

export type OperatorBrandingInput = {
  contactEmail: string;
  contactPhone: string;
  websiteUrl: string;
  logo?: { mimetype: string; buffer: Buffer; size: number } | null;
  removeLogo: boolean;
};

function validateBranding(input: OperatorBrandingInput): OperatorBrandingInput {
  const contactEmail = input.contactEmail.trim().toLowerCase();
  const contactPhone = input.contactPhone.trim();
  const websiteUrl = input.websiteUrl.trim();
  if (contactEmail && (contactEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(contactEmail))) {
    throw new SetupValidationError("Enter a valid business contact email address.");
  }
  if (contactPhone.length > 50 || (contactPhone && !/^[+0-9().\-\s]+$/.test(contactPhone))) {
    throw new SetupValidationError("Enter a valid business phone number.");
  }
  if (websiteUrl) {
    try {
      const url = new URL(websiteUrl);
      if (url.protocol !== "https:" || websiteUrl.length > 2048) throw new Error();
    } catch {
      throw new SetupValidationError("Enter a valid HTTPS website address.");
    }
  }
  if (input.logo && !input.removeLogo) {
    if (input.logo.size > LOGO_MAX_BYTES || input.logo.buffer.length !== input.logo.size) {
      throw new SetupValidationError("The logo must be 2 MB or smaller.");
    }
    if (!LOGO_TYPES.has(input.logo.mimetype) || !isValidLogoSignature(input.logo.mimetype, input.logo.buffer)) {
      throw new SetupValidationError("Upload a valid PNG, JPEG or WebP logo.");
    }
  }
  if (input.logo && input.removeLogo) throw new SetupValidationError("Choose either a new logo or remove the current logo.");
  return { contactEmail, contactPhone, websiteUrl, logo: input.logo ?? null, removeLogo: input.removeLogo };
}

function isValidLogoSignature(mimeType: string, content: Buffer): boolean {
  if (mimeType === "image/png") {
    return content.length >= 8 && content.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  }
  if (mimeType === "image/jpeg") {
    return content.length >= 3 && content[0] === 0xff && content[1] === 0xd8 && content[2] === 0xff;
  }
  if (mimeType === "image/webp") {
    return content.length >= 12 && content.toString("ascii", 0, 4) === "RIFF" && content.toString("ascii", 8, 12) === "WEBP";
  }
  return false;
}

async function loadBrandingRow(client?: PoolClient): Promise<OperatorBrandingRow | null> {
  const result = await query<OperatorBrandingRow>(
    `SELECT COALESCE(NULLIF(btrim(o.trading_name), ''), o.legal_name) AS display_name,
            b.contact_email, b.contact_phone, b.website_url, b.logo_mime_type,
            b.logo_updated_at::text AS logo_updated_at
       FROM system_setup_state s
       JOIN operators o ON o.id = s.operator_id
       LEFT JOIN operator_branding_settings b ON b.operator_id = o.id
      WHERE s.setup_key = $1
      LIMIT 1`,
    [INITIAL_SETUP_KEY],
    client
  );
  return result.rows[0] ?? null;
}

export async function getOperatorBrandingSettings(client?: PoolClient): Promise<OperatorBrandingSettings | null> {
  const row = await loadBrandingRow(client);
  if (!row) return null;
  return {
    operatorName: row.display_name,
    contactEmail: row.contact_email ?? "",
    contactPhone: row.contact_phone ?? "",
    websiteUrl: row.website_url ?? "",
    logoMimeType: row.logo_mime_type,
    logoUpdatedAt: row.logo_updated_at
  };
}

export async function getOperatorLogo(client?: PoolClient): Promise<OperatorLogo> {
  const result = await query<{ content: Buffer | null; mime_type: string | null; updated_at: string | null }>(
    `SELECT b.logo_data AS content, b.logo_mime_type AS mime_type, b.logo_updated_at::text AS updated_at
       FROM system_setup_state s
       JOIN operator_branding_settings b ON b.operator_id = s.operator_id
      WHERE s.setup_key = $1 AND b.logo_data IS NOT NULL
      LIMIT 1`,
    [INITIAL_SETUP_KEY],
    client
  );
  const row = result.rows[0];
  if (!row || !Buffer.isBuffer(row.content) || !row.mime_type || !row.updated_at) return null;
  if (!LOGO_TYPES.has(row.mime_type) || !isValidLogoSignature(row.mime_type, row.content)) return null;
  return { content: row.content, mimeType: row.mime_type, updatedAt: row.updated_at };
}

export async function saveOperatorBranding(
  actor: SetupActor,
  input: OperatorBrandingInput
): Promise<void> {
  const branding = validateBranding(input);
  await withTransaction(async (client) => {
    const state = await query<{ operator_id: string | null }>(
      `SELECT operator_id FROM system_setup_state WHERE setup_key = $1 LIMIT 1`,
      [INITIAL_SETUP_KEY],
      client
    );
    const operatorId = state.rows[0]?.operator_id;
    if (!operatorId) throw new SetupValidationError("Complete operator setup before saving business contact details.");

    const now = new Date().toISOString();
    await client.query(
      `INSERT INTO operator_branding_settings (
         operator_id, contact_email, contact_phone, website_url, logo_data, logo_mime_type,
         logo_updated_at, updated_by_user_id, updated_by_email, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,CASE WHEN $7 THEN $8::timestamptz ELSE NULL END,$9,$10,$8)
       ON CONFLICT (operator_id) DO UPDATE SET
         contact_email = EXCLUDED.contact_email,
         contact_phone = EXCLUDED.contact_phone,
         website_url = EXCLUDED.website_url,
         logo_data = CASE WHEN $7 THEN EXCLUDED.logo_data WHEN $11 THEN NULL ELSE operator_branding_settings.logo_data END,
         logo_mime_type = CASE WHEN $7 THEN EXCLUDED.logo_mime_type WHEN $11 THEN NULL ELSE operator_branding_settings.logo_mime_type END,
         logo_updated_at = CASE WHEN $7 THEN EXCLUDED.logo_updated_at WHEN $11 THEN NULL ELSE operator_branding_settings.logo_updated_at END,
         updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_by_email = EXCLUDED.updated_by_email,
         updated_at = EXCLUDED.updated_at`,
      [
        operatorId,
        branding.contactEmail,
        branding.contactPhone || null,
        branding.websiteUrl || null,
        branding.logo?.buffer ?? null,
        branding.logo?.mimetype ?? null,
        Boolean(branding.logo),
        now,
        actor.userId || null,
        actor.email.trim().toLowerCase() || null,
        branding.removeLogo
      ]
    );
    await appendOperatorConfigurationHistory(operatorId, "branding_saved", actor, client);
  });
}
