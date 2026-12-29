import { query, withTransaction } from "../database/connection";
import { optionalActorUserId } from "./actor-reference";
import { BOOKING_PAYMENT_METHODS, type BookingPaymentMethod } from "./new-bookings";
import { getEnabledBookingPaymentMethods } from "./booking-payment-method-settings";
import { releaseBookingPaymentLink } from "./payment-provider";

export type PaymentMethodChangeResult =
  | { status: "changed"; from: string | null; to: BookingPaymentMethod }
  | { status: "unchanged" | "not-found" | "not-amendable" | "method-disabled" | "conflict" };

const NON_CHANGEABLE_STATUSES = new Set(["Completed", "Cancelled", "No Show"]);
const NON_CHANGEABLE_PAYMENT_STATUSES = new Set(["paid", "refunded"]);

type BookingPaymentRow = {
  status: string;
  archived_at: string | null;
  payment_method: string | null;
  payment_status: string;
  stripe_checkout_session_id: string | null;
  gocardless_billing_request_id: string | null;
};

/**
 * Changes how an unpaid booking is paid. An open Stripe Checkout session is expired first; the payment-link
 * revision is bumped so the old link cannot be resent. The checks mirror the fare amendment rules.
 */
export async function changeBookingPaymentMethod(input: {
  bookingId: string;
  paymentMethod: string;
  actorAccountId: string | null;
}): Promise<PaymentMethodChangeResult> {
  const target = BOOKING_PAYMENT_METHODS.find((method) => method.value === input.paymentMethod)?.value;
  if (!target) return { status: "method-disabled" };
  if (!(await getEnabledBookingPaymentMethods()).includes(target)) return { status: "method-disabled" };

  const found = await query<BookingPaymentRow>(
    `SELECT status, archived_at, payment_method, payment_status, stripe_checkout_session_id, gocardless_billing_request_id
       FROM customer_bookings WHERE id = $1`,
    [input.bookingId]
  );
  const booking = found.rows[0];
  if (!booking) return { status: "not-found" };
  if (booking.archived_at || NON_CHANGEABLE_STATUSES.has(booking.status) ||
      NON_CHANGEABLE_PAYMENT_STATUSES.has(booking.payment_status)) {
    return { status: "not-amendable" };
  }
  if (booking.payment_method === target) return { status: "unchanged" };

  const hasLink = Boolean(booking.stripe_checkout_session_id || booking.gocardless_billing_request_id);
  if (hasLink && !await releaseBookingPaymentLink({
    stripeSessionId: booking.stripe_checkout_session_id,
    gocardlessBillingRequestId: booking.gocardless_billing_request_id
  })) {
    return { status: "not-amendable" };
  }

  const committed = await withTransaction(async (client) => {
    const locked = await client.query<BookingPaymentRow>(
      `SELECT status, archived_at, payment_method, payment_status, stripe_checkout_session_id, gocardless_billing_request_id
         FROM customer_bookings WHERE id = $1 FOR UPDATE`,
      [input.bookingId]
    );
    const current = locked.rows[0];
    if (!current || current.stripe_checkout_session_id !== booking.stripe_checkout_session_id ||
        current.gocardless_billing_request_id !== booking.gocardless_billing_request_id ||
        current.payment_method !== booking.payment_method ||
        NON_CHANGEABLE_PAYMENT_STATUSES.has(current.payment_status)) {
      return false;
    }
    await client.query(
      `UPDATE customer_bookings
          SET payment_method = $2, payment_checkout_revision = payment_checkout_revision + 1,
              stripe_checkout_session_id = NULL, stripe_checkout_url = NULL,
              gocardless_billing_request_id = NULL, gocardless_flow_url = NULL,
              payment_status = CASE WHEN $2 = 'payment-link' THEN payment_status ELSE 'scheduled' END
        WHERE id = $1`,
      [input.bookingId, target]
    );
    await client.query(
      `INSERT INTO booking_payment_method_changes (booking_id, previous_method, new_method,       actor_account_id, actor_user_id)
       VALUES ($1,$2,$3,$4,$5)`,
            [input.bookingId, booking.payment_method, target, input.actorAccountId, optionalActorUserId(input.actorAccountId)]
    );
    return true;
  });
  if (!committed) return { status: "conflict" };
  return { status: "changed", from: booking.payment_method, to: target };
}
