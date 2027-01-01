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
  const claimed = await client.query<{ full_name: string | null; email: string }>(
    `UPDATE customers
        SET welcome_email_queued_at = CURRENT_TIMESTAMP
      WHERE id = $1
        AND welcome_email_queued_at IS NULL
        AND email IS NOT NULL AND btrim(email) <> ''
        AND deleted_at IS NULL AND anonymized_at IS NULL AND erasure_requested_at IS NULL
      RETURNING full_name, email`,
    [input.customerId]
  );
  const customer = claimed.rows[0];
  if (!customer) return false;
  await client.query(
    `INSERT INTO booking_delivery_outbox (
       id, booking_id, event_type, event_key, recipient_type, channel,
       recipient_name, recipient_contact, payload, created_by_account_id, created_by_user_id
     ) VALUES ($1,$2,'customer_welcome','','lead_passenger','email',$3,$4,$5::jsonb,$6,$7)
     ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
    [
      randomUUID(), input.bookingId, customer.full_name ?? "", customer.email.trim(),
      JSON.stringify({ customerName: customer.full_name ?? "", reference: input.reference }),
      input.actorAccountId, input.actorUserId
    ]
  );
  return true;
}
