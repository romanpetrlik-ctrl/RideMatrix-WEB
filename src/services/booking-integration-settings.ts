import type { PoolClient } from "pg";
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
  updatedByEmail: string | null;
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

export async function getBookingIntegrationSettings(): Promise<BookingIntegrationSettings> {
  const result = await query<{
    minimum_online_notice_hours: number;
    online_request_alert_email: string | null;
    google_review_url: string | null;
    updated_at: string;
    updated_by_email: string | null;
  }>(
    `SELECT minimum_online_notice_hours, online_request_alert_email, google_review_url, updated_at, updated_by_email
       FROM booking_integration_settings WHERE id = 1`
  );
  const row = result.rows[0];
  if (!row) throw new Error("Booking integration settings have not been initialized.");
  if (!ONLINE_BOOKING_NOTICE_HOURS.includes(row.minimum_online_notice_hours as OnlineBookingNoticeHours)) {
    throw new Error("Stored minimum online booking notice is invalid.");
  }
  return {
    minimumOnlineNoticeHours: row.minimum_online_notice_hours as OnlineBookingNoticeHours,
    onlineRequestAlertEmail: row.online_request_alert_email,
    googleReviewUrl: row.google_review_url,
    updatedAt: row.updated_at,
    updatedByEmail: row.updated_by_email
  };
}

export async function saveGoogleReviewUrl(input: { url: string; actorId: string; actorEmail: string }): Promise<string | null> {
  const url = normaliseGoogleReviewUrl(input.url);
  await query(
    `UPDATE booking_integration_settings
        SET google_review_url = $1, updated_by_account_id = $2,
            updated_by_email = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = 1`,
    [url, input.actorId, input.actorEmail]
  );
  return url;
}

export async function saveOnlineRequestAlertEmail(input: {
  email: string;
  actorId: string;
  actorEmail: string;
}): Promise<string | null> {
  const email = normaliseAlertEmail(input.email);
  await query(
    `UPDATE booking_integration_settings
        SET online_request_alert_email = $1, updated_by_account_id = $2,
            updated_by_email = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = 1`,
    [email, input.actorId, input.actorEmail]
  );
  return email;
}

export async function saveMinimumOnlineNotice(input: {
  hours: number;
  actorId: string;
  actorEmail: string;
}): Promise<BookingIntegrationSettings> {
  if (!ONLINE_BOOKING_NOTICE_HOURS.includes(input.hours as OnlineBookingNoticeHours)) {
    throw new TypeError("Select a minimum online booking notice of 6, 12 or 24 hours.");
  }
  const result = await query<{
    minimum_online_notice_hours: number;
    online_request_alert_email: string | null;
    google_review_url: string | null;
    updated_at: string;
    updated_by_email: string | null;
  }>(
    `UPDATE booking_integration_settings
        SET minimum_online_notice_hours = $1, updated_by_account_id = $2,
            updated_by_email = $3, updated_at = CURRENT_TIMESTAMP
      WHERE id = 1
      RETURNING minimum_online_notice_hours, online_request_alert_email, google_review_url, updated_at, updated_by_email`,
    [input.hours, input.actorId, input.actorEmail]
  );
  const row = result.rows[0];
  if (!row) throw new Error("Booking integration settings have not been initialized.");
  return {
    minimumOnlineNoticeHours: row.minimum_online_notice_hours as OnlineBookingNoticeHours,
    onlineRequestAlertEmail: row.online_request_alert_email,
    googleReviewUrl: row.google_review_url,
    updatedAt: row.updated_at,
    updatedByEmail: row.updated_by_email
  };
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
