import { query } from "../database/connection";
import { assertActorUserId, resolveActorLabel } from "./actor-reference";
import {
  decryptIntegrationConfig,
  encryptIntegrationConfig,
  integrationConfigEncryptionKey,
  type EncryptedConfiguration
} from "./integration-config-crypto";

export const COMPANIES_HOUSE_KEY_MAX_LENGTH = 200;

export type CompaniesHouseSettings = {
  hasApiKey: boolean;
  updatedAt: string | null;
  updatedByLabel: string | null;
};

export async function getCompaniesHouseSettings(): Promise<CompaniesHouseSettings> {
  const result = await query<{ api_key_config: EncryptedConfiguration | null; updated_at: Date | string | null; updated_by_user_id: string | null; updated_by_email: string | null }>(
    "SELECT api_key_config, updated_at, updated_by_user_id, updated_by_email FROM companies_house_settings WHERE id = 1"
  );
  const row = result.rows[0];
  return {
    hasApiKey: Boolean(row?.api_key_config),
    updatedAt: row?.updated_at ? new Date(row.updated_at).toISOString() : null,
    updatedByLabel: row && (row.updated_by_user_id || row.updated_by_email)
      ? await resolveActorLabel({ userId: row.updated_by_user_id, legacyEmail: row.updated_by_email })
      : null
  };
}

/** Stores the REST API key encrypted. A blank value keeps the saved key. The key is never returned to the browser. */
export async function saveCompaniesHouseApiKey(input: { apiKey: string; actorId: string; actorUserId: string }): Promise<void> {
  const newKey = input.apiKey.trim();
  if (newKey.length > COMPANIES_HOUSE_KEY_MAX_LENGTH || /\s/.test(newKey)) {
    throw new TypeError("The Companies House API key must be one line without spaces.");
  }
  if (!newKey) {
    await query(
      `UPDATE companies_house_settings SET updated_at = CURRENT_TIMESTAMP, updated_by_account_id = $1, updated_by_user_id = $2 WHERE id = 1`,
      [input.actorId, assertActorUserId(input.actorUserId)]
    );
    return;
  }
  const config = encryptIntegrationConfig(newKey, integrationConfigEncryptionKey());
  await query(
    `UPDATE companies_house_settings
        SET api_key_config = $1::jsonb, updated_at = CURRENT_TIMESTAMP, updated_by_account_id = $2, updated_by_user_id = $3
      WHERE id = 1`,
    [JSON.stringify(config), input.actorId, assertActorUserId(input.actorUserId)]
  );
}

/** Server-side only: the key is used for Companies House requests and is never rendered. */
export async function getCompaniesHouseApiKey(): Promise<string | null> {
  const result = await query<{ api_key_config: EncryptedConfiguration | null }>(
    "SELECT api_key_config FROM companies_house_settings WHERE id = 1"
  );
  const config = result.rows[0]?.api_key_config;
  return config ? decryptIntegrationConfig(config, integrationConfigEncryptionKey()) : null;
}
