import type { PoolClient } from "pg";
import { query, withTransaction } from "../database/connection";
import {
  appendOperatorConfigurationHistory,
  INITIAL_SETUP_KEY,
  SetupValidationError,
  type SetupActor
} from "./system-setup";

export type BookingReferenceSettings = {
  mode: "ridematrix" | "custom";
  prefix: string;
  padding: number;
};

export type BookingReferenceSettingsInput = {
  mode: string;
  prefix: string;
  padding: string | number;
};

export const DEFAULT_BOOKING_REFERENCE_SETTINGS: BookingReferenceSettings = {
  mode: "ridematrix",
  prefix: "RMB",
  padding: 6
};

export function validateBookingReferenceSettings(input: BookingReferenceSettingsInput): BookingReferenceSettings {
  if (input.mode === "ridematrix") return { ...DEFAULT_BOOKING_REFERENCE_SETTINGS };
  if (input.mode !== "custom") {
    throw new SetupValidationError("Choose RideMatrix or custom booking references.");
  }

  const prefix = input.prefix.trim();
  const padding = Number(input.padding);
  if (!/^[A-Za-z0-9](?:[A-Za-z0-9-]{0,10}[A-Za-z0-9])?$/.test(prefix)) {
    throw new SetupValidationError("Use a 1-12 character prefix containing letters, numbers, and internal hyphens only.");
  }
  if (!Number.isInteger(padding) || padding < 1 || padding > 12) {
    throw new SetupValidationError("Choose a booking number width from 1 to 12 digits.");
  }
  return { mode: "custom", prefix, padding };
}

export function buildBookingReference(sequence: number | string, settings: BookingReferenceSettings): string {
  const number = String(sequence).padStart(settings.padding, "0");
  return `${settings.prefix}-${number}`;
}

export async function getBookingReferenceSettings(client?: PoolClient): Promise<BookingReferenceSettings> {
  const result = await query<{ mode: string; prefix: string | null; padding: number | string | null }>(
    `SELECT b.booking_reference_mode AS mode,
            b.booking_reference_prefix AS prefix,
            b.booking_reference_padding AS padding
       FROM system_setup_state s
       JOIN operator_branding_settings b ON b.operator_id = s.operator_id
      WHERE s.setup_key = $1
      LIMIT 1`,
    [INITIAL_SETUP_KEY],
    client
  );
  const row = result.rows[0];
  if (!row) return { ...DEFAULT_BOOKING_REFERENCE_SETTINGS };
  return validateBookingReferenceSettings({
    mode: row.mode,
    prefix: row.prefix ?? "",
    padding: row.padding ?? DEFAULT_BOOKING_REFERENCE_SETTINGS.padding
  });
}

export async function saveBookingReferenceSettings(
  actor: SetupActor,
  input: BookingReferenceSettingsInput
): Promise<void> {
  const settings = validateBookingReferenceSettings(input);
  await withTransaction(async (client) => {
    const state = await query<{ operator_id: string | null }>(
      `SELECT operator_id FROM system_setup_state WHERE setup_key = $1 LIMIT 1`,
      [INITIAL_SETUP_KEY],
      client
    );
    const operatorId = state.rows[0]?.operator_id;
    if (!operatorId) throw new SetupValidationError("Complete operator setup before saving booking reference settings.");
    const now = new Date().toISOString();
    await client.query(
      `INSERT INTO operator_branding_settings (
         operator_id, booking_reference_mode, booking_reference_prefix, booking_reference_padding,
         updated_by_user_id, updated_by_email, updated_at
       ) VALUES ($1,$2,$3,$4,$5,$6,$7)
       ON CONFLICT (operator_id) DO UPDATE SET
         booking_reference_mode = EXCLUDED.booking_reference_mode,
         booking_reference_prefix = EXCLUDED.booking_reference_prefix,
         booking_reference_padding = EXCLUDED.booking_reference_padding,
         updated_by_user_id = EXCLUDED.updated_by_user_id,
         updated_by_email = EXCLUDED.updated_by_email,
         updated_at = EXCLUDED.updated_at`,
      [
        operatorId,
        settings.mode,
        settings.prefix,
        settings.padding,
        actor.userId || null,
        actor.email.trim().toLowerCase() || null,
        now
      ]
    );
    await appendOperatorConfigurationHistory(operatorId, "booking_reference_settings_saved", actor, client);
  });
}
