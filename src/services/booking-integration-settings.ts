import type { PoolClient } from "pg";
import { assertActorUserId, resolveActorLabel } from "./actor-reference";
import { query, withTransaction } from "../database/connection";
import { serviceLocalToUtc } from "./new-bookings";
import { normaliseGoogleReviewUrl } from "./google-review-request";

export const ONLINE_BOOKING_NOTICE_HOURS = [6, 12, 24] as const;
export type OnlineBookingNoticeHours = (typeof ONLINE_BOOKING_NOTICE_HOURS)[number];

export type BookingIntegrationSettings = {
  minimumOnlineNoticeHours: OnlineBookingNoticeHours;
  onlineRequestAlertEmail: string | null;
  googleReviewUrl: string | null;
  updatedAt: string;
  updatedByLabel: string | null;
};

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

/** Returns the trimmed address, or null when empty. Throws TypeError for an invalid address. */
export function normaliseAlertEmail(value: string): string | null {
  const email = value.trim();
  if (!email) return null;
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) {
    throw new TypeError("Enter a valid email address for online booking alerts.");
  }
  return email;
}

type SettingsRow = {
  minimum_online_notice_hours: number;
  online_request_alert_email: string | null;
  google_review_url: string | null;
  updated_at: string;
  updated_by_user_id: string | null;
  updated_by_email: string | null;
};

const SETTINGS_COLUMNS = `minimum_online_notice_hours, online_request_alert_email, google_review_url, updated_at,
  updated_by_user_id, updated_by_email`;

async function toSettings(row: SettingsRow): Promise<BookingIntegrationSettings> {
  if (!ONLINE_BOOKING_NOTICE_HOURS.includes(row.minimum_online_notice_hours as OnlineBookingNoticeHours)) {
    throw new Error("Stored minimum online booking notice is invalid.");
  }
  return {
    minimumOnlineNoticeHours: row.minimum_online_notice_hours as OnlineBookingNoticeHours,
    onlineRequestAlertEmail: row.online_request_alert_email,
    googleReviewUrl: row.google_review_url,
    updatedAt: row.updated_at,
    updatedByLabel: row.updated_by_user_id || row.updated_by_email
      ? await resolveActorLabel({ userId: row.updated_by_user_id, legacyEmail: row.updated_by_email })
      : null
  };
}

export async function getBookingIntegrationSettings(): Promise<BookingIntegrationSettings> {
  const result = await query<SettingsRow>(
    `SELECT ${SETTINGS_COLUMNS} FROM booking_integration_settings WHERE id = 1`
  );
  const row = result.rows[0];
  if (!row) throw new Error("Booking integration settings have not been initialized.");
  return toSettings(row);
}

export async function saveGoogleReviewUrl(input: { url: string; actorId: string; actorUserId: string }): Promise<string | null> {
  const url = normaliseGoogleReviewUrl(input.url);
  await query(
    `UPDATE booking_integration_settings
        SET google_review_url = $1, updated_by_account_id = $2,
            updated_by_user_id = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = 1`,
    [url, input.actorId, assertActorUserId(input.actorUserId)]
  );
  return url;
}

export async function saveOnlineRequestAlertEmail(input: {
  email: string;
  actorId: string;
  actorUserId: string;
}): Promise<string | null> {
  const email = normaliseAlertEmail(input.email);
  await query(
    `UPDATE booking_integration_settings
        SET online_request_alert_email = $1, updated_by_account_id = $2,
            updated_by_user_id = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = 1`,
    [email, input.actorId, assertActorUserId(input.actorUserId)]
  );
  return email;
}

export async function saveMinimumOnlineNotice(input: {
  hours: number;
  actorId: string;
  actorUserId: string;
}): Promise<BookingIntegrationSettings> {
  if (!ONLINE_BOOKING_NOTICE_HOURS.includes(input.hours as OnlineBookingNoticeHours)) {
    throw new TypeError("Select a minimum online booking notice of 6, 12 or 24 hours.");
  }
  const result = await query<SettingsRow>(
    `UPDATE booking_integration_settings
        SET minimum_online_notice_hours = $1, updated_by_account_id = $2,
            updated_by_user_id = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
      RETURNING ${SETTINGS_COLUMNS}`,
    [input.hours, input.actorId, assertActorUserId(input.actorUserId)]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Booking integration settings have not been initialized.");
  return toSettings(row);
}

export async function isOnlineBookingAllowed(input: {
  serviceDate: string;
  serviceTime: string;
  now?: Date;
}): Promise<boolean> {
  const settings = await getBookingIntegrationSettings();
  const pickupAt = serviceLocalToUtc(input.serviceDate, input.serviceTime);
  return pickupAt.getTime() >= (input.now ?? new Date()).getTime() + settings.minimumOnlineNoticeHours * 60 * 60_000;
}

export async function withBookingIntegrationLock<T>(work: (client: PoolClient) => Promise<T>): Promise<T | null> {
  return withTransaction(async (client) => {
    const lock = await client.query<{ locked: boolean }>(
      "SELECT pg_try_advisory_xact_lock(hashtext('ridematrix-booking-integrations')) AS locked"
    );
    if (!lock.rows[0]?.locked) return null;
    return work(client);
  });
}
