import { query, withTransaction } from "../database/connection";
import { recordBookingIntegrationAlert } from "./booking-delivery";
import {
  expireBookingCheckoutSession,
  retrieveBookingCheckoutSession,
  sendBookingPaymentLink
} from "./stripe-bookings";

export type FareAmendmentResult =
  | { status: "amended"; previousTotal: string; newTotal: string; paymentLinkResent: boolean }
  | { status: "not-found" | "invalid-total" | "unchanged" | "not-amendable" | "conflict" };

type AmendableBooking = {
  status: string;
  archived_at: string | null;
  payment_method: string | null;
  payment_status: string;
  payment_due_at: string | null;
  price_status: string;
  total_fare_amount: string | number | null;
  stripe_checkout_session_id: string | null;
};

const NON_AMENDABLE_STATUSES = new Set(["Completed", "Cancelled", "No Show"]);
const NON_AMENDABLE_PAYMENT_STATUSES = new Set(["paid", "refunded"]);

/**
 * Accepts a GBP total in £0.10 steps, matching the downward-rounded tenths produced by fare pricing. Returns the
 * normalised two-decimal amount, or null when the input is not a payable amount.
 */
export function parseFareTotal(input: string): string | null {
  const text = input.trim();
  if (!/^\d{1,5}(\.\d{1,2})?$/.test(text)) return null;
  const pence = Math.round(Number(text) * 100);
  if (pence <= 0 || pence % 10 !== 0) return null;
  return (pence / 100).toFixed(2);
}

function formatTotal(value: string | number | null): string | null {
  return value === null ? null : Number(value).toFixed(2);
}

/**
 * Replaces the payable total of a saved booking. The price snapshot stays immutable; the difference is recorded as
 * a fare adjustment. If an unpaid Stripe Checkout session exists it is expired first, and once the payment window
 * has opened a new session for the amended total is created and its link is sent.
 */
export async function amendBookingFare(input: {
  bookingId: string;
  newTotal: string;
  reason: string;
  actorAccountId: string | null;
  actorEmail: string;
  now?: Date;
}): Promise<FareAmendmentResult> {
  const newTotal = parseFareTotal(input.newTotal);
  if (!newTotal) return { status: "invalid-total" };

  const found = await query<AmendableBooking>(
    `SELECT status, archived_at, payment_method, payment_status, payment_due_at, price_status,
            total_fare_amount, stripe_checkout_session_id
       FROM customer_bookings WHERE id = $1`,
    [input.bookingId]
  );
  const booking = found.rows[0];
  if (!booking) return { status: "not-found" };
  const previousTotal = formatTotal(booking.total_fare_amount);
  if (booking.archived_at || NON_AMENDABLE_STATUSES.has(booking.status) ||
      NON_AMENDABLE_PAYMENT_STATUSES.has(booking.payment_status) || booking.price_status !== "complete" ||
      previousTotal === null) {
    return { status: "not-amendable" };
  }
  if (previousTotal === newTotal) return { status: "unchanged" };

  const sessionId = booking.stripe_checkout_session_id;
  if (sessionId) {
    const session = await retrieveBookingCheckoutSession(sessionId);
    if (session.status === "complete" || session.payment_status === "paid") return { status: "not-amendable" };
    if (session.status === "open") await expireBookingCheckoutSession(sessionId);
  }

  const reason = input.reason.trim();
  const committed = await withTransaction(async (client) => {
    const locked = await client.query<AmendableBooking>(
      `SELECT status, archived_at, payment_method, payment_status, payment_due_at, price_status,
              total_fare_amount, stripe_checkout_session_id
         FROM customer_bookings WHERE id = $1 FOR UPDATE`,
      [input.bookingId]
    );
    const current = locked.rows[0];
    if (!current || current.stripe_checkout_session_id !== sessionId ||
        NON_AMENDABLE_PAYMENT_STATUSES.has(current.payment_status) || formatTotal(current.total_fare_amount) !== previousTotal) {
      return false;
    }
    await client.query(
      `INSERT INTO booking_fare_adjustments (booking_id, previous_total, new_total, reason, actor_account_id, actor_email)
       VALUES ($1,$2,$3,$4,$5,$6)`,
      [input.bookingId, previousTotal, newTotal, reason, input.actorAccountId, input.actorEmail]
    );
    await client.query(
      `UPDATE customer_bookings
          SET total_fare_amount = $2, payment_checkout_revision = payment_checkout_revision + 1,
              stripe_checkout_session_id = NULL, stripe_checkout_url = NULL
        WHERE id = $1`,
      [input.bookingId, newTotal]
    );
    return true;
  });
  if (!committed) return { status: "conflict" };

  const now = input.now ?? new Date();
  let paymentLinkResent = false;
  if (booking.payment_method === "payment-link" && booking.payment_due_at && new Date(booking.payment_due_at) <= now) {
    try {
      paymentLinkResent = (await sendBookingPaymentLink({ bookingId: input.bookingId, now })) === "sent";
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown Stripe checkout failure.";
      await recordBookingIntegrationAlert({
        bookingId: input.bookingId,
        alertType: "payment-link-failed",
        details: { message }
      });
    }
  }
  return { status: "amended", previousTotal, newTotal, paymentLinkResent };
}
