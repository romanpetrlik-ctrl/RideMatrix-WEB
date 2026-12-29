import { query } from "../database/connection";
import { assertActorUserId, resolveActorLabel } from "./actor-reference";
import {
  decryptIntegrationConfig,
  encryptIntegrationConfig,
  integrationConfigEncryptionKey
} from "./integration-config-crypto";

export type DriverGoogleCalendarSettings = {
  clientId: string;
  clientSecretSaved: boolean;
  configured: boolean;
  enabled: boolean;
  encryptionAvailable: boolean;
  updatedAt: string | null;
  updatedByLabel: string | null;
};

type SettingsRow = {
  client_id: string;
  encrypted_client_secret: string | null;
  encryption_iv: string | null;
  encryption_auth_tag: string | null;
  enabled: boolean;
  updated_at: string | null;
  updated_by_user_id: string | null;
  updated_by_email: string | null;
};

function encryptionAvailable(): boolean {
  try {
    integrationConfigEncryptionKey();
    return true;
  } catch {
    return false;
  }
}

async function loadRow(): Promise<SettingsRow | null> {
  const result = await query<SettingsRow>(
    `SELECT client_id, encrypted_client_secret, encryption_iv, encryption_auth_tag,
            enabled, updated_at, updated_by_user_id, updated_by_email
       FROM driver_google_calendar_settings WHERE id = 1`
  );
  return result.rows[0] ?? null;
}

function storedSecret(row: SettingsRow): string | null {
  if (!row.encrypted_client_secret || !row.encryption_iv || !row.encryption_auth_tag) return null;
  return decryptIntegrationConfig({
    ciphertext: row.encrypted_client_secret,
    iv: row.encryption_iv,
    authTag: row.encryption_auth_tag
  }, integrationConfigEncryptionKey());
}

export async function getDriverGoogleCalendarSettings(): Promise<DriverGoogleCalendarSettings> {
  const row = await loadRow();
  const clientSecretSaved = Boolean(row?.encrypted_client_secret);
  const configured = Boolean(row?.client_id && clientSecretSaved);
  return {
    clientId: row?.client_id ?? "",
    clientSecretSaved,
    configured,
    enabled: Boolean(row?.enabled && configured),
    encryptionAvailable: encryptionAvailable(),
    updatedAt: row?.updated_at ?? null,
    updatedByLabel: row && (row.updated_by_user_id || row.updated_by_email)
      ? await resolveActorLabel({ userId: row.updated_by_user_id, legacyEmail: row.updated_by_email })
      : null
  };
}

/** Returns the OAuth client only when an administrator has saved and enabled it. */
export async function getEnabledDriverGoogleCalendarClient(): Promise<{ clientId: string; clientSecret: string } | null> {
  const row = await loadRow();
  if (!row?.enabled || !row.client_id) return null;
  const clientSecret = storedSecret(row);
  return clientSecret ? { clientId: row.client_id, clientSecret } : null;
}

export async function saveDriverGoogleCalendarCredentials(input: {
  clientId: string;
  clientSecret: string;
  actorId: string;
  actorUserId: string;
}): Promise<void> {
  const clientId = input.clientId.trim();
  const newSecret = input.clientSecret.trim();
  if (!clientId || clientId.length > 255 || /\s/.test(clientId)) {
    throw new TypeError("Enter the Google OAuth client ID.");
  }
  if (newSecret.length > 4096 || /[\u0000-\u001f\u007f]/.test(newSecret)) {
    throw new TypeError("Google client secret is invalid.");
  }
  const existing = await loadRow();
  const secret = newSecret || (existing ? storedSecret(existing) : null);
  if (!secret) throw new TypeError("Enter the Google client secret.");

  const encrypted = encryptIntegrationConfig(secret, integrationConfigEncryptionKey());
  await query(
    `INSERT INTO driver_google_calendar_settings (
       id, client_id, encrypted_client_secret, encryption_iv, encryption_auth_tag,
       enabled, updated_at, updated_by_account_id, updated_by_user_id
     ) VALUES (1,$1,$2,$3,$4,FALSE,CURRENT_TIMESTAMP,$5,$6)
     ON CONFLICT (id) DO UPDATE SET
       client_id = EXCLUDED.client_id,
       encrypted_client_secret = EXCLUDED.encrypted_client_secret,
       encryption_iv = EXCLUDED.encryption_iv,
       encryption_auth_tag = EXCLUDED.encryption_auth_tag,
       enabled = FALSE,
       updated_at = CURRENT_TIMESTAMP,
       updated_by_account_id = EXCLUDED.updated_by_account_id,
       updated_by_user_id = EXCLUDED.updated_by_user_id`,
    [clientId, encrypted.ciphertext, encrypted.iv, encrypted.authTag, input.actorId, assertActorUserId(input.actorUserId)]
  );
}

export async function setDriverGoogleCalendarEnabled(input: {
  enabled: boolean;
  actorId: string;
  actorUserId: string;
}): Promise<void> {
  if (input.enabled) {
    const settings = await getDriverGoogleCalendarSettings();
    if (!settings.configured || !settings.encryptionAvailable) {
      throw new TypeError("Save the Google client credentials before enabling driver calendar sync.");
    }
  }
  await query(
    `UPDATE driver_google_calendar_settings
        SET enabled = $1, updated_at = CURRENT_TIMESTAMP,
            updated_by_account_id = $2, updated_by_user_id = $3
      WHERE id = 1`,
    [input.enabled, input.actorId, assertActorUserId(input.actorUserId)]
  );
}
