import { randomUUID } from "node:crypto";
import type pg from "pg";

/**
 * Queues the one-time welcome email for a customer. The outbox is booking-scoped, so the email is attached to
 * the booking that is being created. Claiming `welcome_email_queued_at` in the same transaction guarantees the
 * email is queued at most once per customer, and only once the customer has an email address.
 */
export async function enqueueCustomerWelcomeEmail(
  client: pg.PoolClient,
  input: { customerId: string; bookingId: string; reference: string; actorAccountId: string | null; actorUserId: string | null }
): Promise<boolean> {
  const claimed = await client.query<{ given_name: string | null; surname: string | null; email: string }>(
    `UPDATE customers
        SET welcome_email_queued_at = CURRENT_TIMESTAMP
      WHERE id = $1
        AND welcome_email_queued_at IS NULL
        AND email IS NOT NULL AND btrim(email) <> ''
        AND deleted_at IS NULL AND anonymized_at IS NULL AND erasure_requested_at IS NULL
      RETURNING given_name, surname, email`,
    [input.customerId]
  );
  const customer = claimed.rows[0];
  if (!customer) return false;
        const customerName = [customer.given_name, customer.surname].map((part) => part?.trim()).filter(Boolean).join(" ");
  await client.query(
    `INSERT INTO booking_delivery_outbox (
       id, booking_id, event_type, event_key, recipient_type, channel,
       recipient_name, recipient_contact, payload, created_by_account_id, created_by_user_id
     ) VALUES ($1,$2,'customer_welcome','','lead_passenger','email',$3,$4,$5::jsonb,$6,$7)
     ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
    [
      randomUUID(), input.bookingId,       customerName, customer.email.trim(),
            JSON.stringify({ customerName, reference: input.reference }),
      input.actorAccountId, input.actorUserId
    ]
  );
  return true;
}
