import type { PoolClient } from "pg";
import { randomUUID } from "node:crypto";

export const GOOGLE_REVIEW_DELAY_HOURS = 24;

/** Accepts only a public HTTPS review link, for example a Google "Write a review" URL. */
export function normaliseGoogleReviewUrl(value: string): string | null {
  const text = value.trim();
  if (!text) return null;
  let parsed: URL;
  try {
    parsed = new URL(text);
  } catch {
    throw new TypeError("Enter a valid https:// Google review link.");
  }
  if (parsed.protocol !== "https:" || parsed.username || parsed.password || text.length > 500) {
    throw new TypeError("The Google review link must be a plain https:// address.");
  }
  return parsed.toString();
}

export function googleReviewEmail(reference: string, reviewUrl: string): { subject: string; text: string } {
  return {
    subject: `How was your journey? Booking ${reference}`,
    text: [
      "Hello,",
      "",
      `Thank you for travelling with us on booking ${reference}.`,
      "If you have a moment, we would be grateful for a Google review:",
      reviewUrl,
      "",
      "Thank you."
    ].join("\n")
  };
}

/**
 * Queues the review request for 24 hours after drop-off. Runs inside the driver's status transaction, so the
 * request exists only when the drop-off itself was recorded. Returns false when no URL is configured.
 */
export async function queueGoogleReviewRequest(client: PoolClient, input: {
  bookingId: string;
  reference: string;
  passengerName: string;
  passengerEmail: string;
  droppedOffAt: string;
}): Promise<boolean> {
  const settings = await client.query<{ google_review_url: string | null }>(
    `SELECT google_review_url FROM booking_integration_settings WHERE id = 1`
  );
  const reviewUrl = settings.rows[0]?.google_review_url;
  if (!reviewUrl) return false;
  const availableAt = new Date(new Date(input.droppedOffAt).getTime() + GOOGLE_REVIEW_DELAY_HOURS * 60 * 60_000);
  const inserted = await client.query(
    `INSERT INTO booking_delivery_outbox (
       id, booking_id, event_type, event_key, recipient_type, channel,
       recipient_name, recipient_contact, payload, available_at
     ) VALUES ($1,$2,'google_review_request','','lead_passenger','email',$3,$4,$5::jsonb,$6)
     ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
    [randomUUID(), input.bookingId, input.passengerName.slice(0, 200) || "Passenger",
      input.passengerEmail.trim().slice(0, 254), JSON.stringify({ reference: input.reference, reviewUrl }),
      availableAt.toISOString()]
  );
  return (inserted.rowCount ?? 0) > 0;
}
