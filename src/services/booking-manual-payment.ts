import { withTransaction } from "../database/connection";
import { optionalActorUserId } from "./actor-reference";

export type ManualPaymentResult = "marked-paid" | "not-found" | "not-payable";

const MANUALLY_SETTLED_METHODS = new Set(["invoice", "card-in-vehicle"]);
const CLOSED_STATUSES = new Set(["Cancelled", "No Show"]);

/**
 * Records payment taken outside the online providers (invoice, card in vehicle). Payment-link bookings are settled
 * only by the provider webhook or Stripe reconciliation, so they are never marked here.
 */
export async function markBookingPaidManually(input: {
  bookingId: string;
  actorAccountId: string | null;
}, runTransaction: typeof withTransaction = withTransaction): Promise<ManualPaymentResult> {
  return runTransaction(async (client) => {
    const found = await client.query<{
      status: string;
      archived_at: string | null;
      payment_method: string | null;
      payment_status: string;
      total_fare_amount: string | number | null;
    }>(
      `SELECT status, archived_at, payment_method, payment_status, total_fare_amount
         FROM customer_bookings WHERE id = $1 FOR UPDATE`,
      [input.bookingId]
    );
    const booking = found.rows[0];
    if (!booking) return "not-found";
    if (booking.archived_at || CLOSED_STATUSES.has(booking.status) ||
        !MANUALLY_SETTLED_METHODS.has(booking.payment_method ?? "") ||
        booking.payment_status === "paid" || booking.payment_status === "refunded") {
      return "not-payable";
    }
    await client.query(
      `UPDATE customer_bookings
          SET payment_status = 'paid', payment_paid_at = CURRENT_TIMESTAMP
        WHERE id = $1`,
      [input.bookingId]
    );
    await client.query(
      `INSERT INTO booking_manual_payments (booking_id, payment_method, amount,       actor_account_id, actor_user_id)
       VALUES ($1,$2,$3,$4,$5)`,
      [input.bookingId, booking.payment_method, Number(booking.total_fare_amount ?? 0).toFixed(2),
              input.actorAccountId, optionalActorUserId(input.actorAccountId)]
    );
    return "marked-paid";
  });
}
