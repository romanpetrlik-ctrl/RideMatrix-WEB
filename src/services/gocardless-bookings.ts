import { createHmac, timingSafeEqual } from "node:crypto";
import { withTransaction } from "../database/connection";
import { formatFareTotal } from "./booking-pricing";

export type GoCardlessEvent = {
  id: string;
  resource_type: string;
  action: string;
  links?: { payment?: string };
};

export type GoCardlessPayment = {
  id: string;
  amount: number;
  currency: string;
  status: string;
  metadata?: Record<string, string>;
};

type BookingRow = {
  id: string;
  reference: string;
  payer_name: string | null;
  payer_email: string | null;
  total_fare_amount: string | number | null;
};

export function verifyGoCardlessWebhookSignature(payload: Buffer, signature: string | undefined, secret = ""): boolean {
  if (!signature || !secret || !/^[\da-f]{64}$/i.test(signature)) return false;
  const expected = createHmac("sha256", secret).update(payload).digest();
  const actual = Buffer.from(signature, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export function isGoCardlessPaymentValid(payment: GoCardlessPayment, bookingTotal: number | string | null): boolean {
  const amount = Number(bookingTotal);
  return Number.isFinite(amount) && amount > 0 &&
    payment.amount === Math.round(amount * 100) &&
    String(payment.currency ?? "").toUpperCase() === "GBP";
}

export async function fetchGoCardlessPayment(paymentId: string, fetcher: typeof fetch = fetch): Promise<GoCardlessPayment> {
  const token = process.env.GOCARDLESS_ACCESS_TOKEN ?? "";
  if (!token) throw new Error("GOCARDLESS_ACCESS_TOKEN is not configured.");
  const baseUrl = process.env.GOCARDLESS_ENVIRONMENT === "live"
    ? "https://api.gocardless.com"
    : "https://api-sandbox.gocardless.com";
  const response = await fetcher(`${baseUrl}/payments/${encodeURIComponent(paymentId)}`, {
    headers: { authorization: `Bearer ${token}`, "GoCardless-Version": "2015-07-06" },
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) throw new Error(`GoCardless API returned ${response.status}.`);
  const body = (await response.json()) as { payments?: GoCardlessPayment };
  if (!body.payments) throw new Error("GoCardless API returned an invalid payment response.");
  return body.payments;
}

export async function handleGoCardlessWebhookEvents(
  events: GoCardlessEvent[],
  deps: {
    fetchPayment?: (paymentId: string) => Promise<GoCardlessPayment>;
    runTransaction?: typeof withTransaction;
  } = {}
): Promise<void> {
  const fetchPayment = deps.fetchPayment ?? ((paymentId: string) => fetchGoCardlessPayment(paymentId));
  const runTransaction = deps.runTransaction ?? withTransaction;

  for (const event of events) {
    if (event.resource_type !== "payments" || !event.links?.payment) continue;
    if (event.action !== "confirmed" && event.action !== "failed") continue;

    const payment = await fetchPayment(event.links.payment);
    const bookingId = payment.metadata?.booking_id;
    if (!bookingId) continue;

    await runTransaction(async (client) => {
      if (event.action === "failed") {
        await client.query(
          `UPDATE customer_bookings SET payment_status = 'failed'
            WHERE id = $1 AND payment_status = 'link_sent'`,
          [bookingId]
        );
        return;
      }

      const result = await client.query<BookingRow>(
        `SELECT id, reference, payer_name, payer_email, total_fare_amount
           FROM customer_bookings WHERE id = $1`,
        [bookingId]
      );
      if (!result.rowCount) return;
      const booking = result.rows[0];

      if (!isGoCardlessPaymentValid(payment, booking.total_fare_amount)) {
        await client.query(
          `INSERT INTO booking_integration_alerts (id, booking_id, alert_type, details)
           VALUES ($1,$2,'gocardless-payment-amount-mismatch',$3::jsonb)
           ON CONFLICT (booking_id, alert_type) DO NOTHING`,
          [
            `gocardless-payment-mismatch-${event.id}`,
            booking.id,
            JSON.stringify({
              eventId: event.id,
              paymentId: payment.id,
              expectedAmount: Number(booking.total_fare_amount ?? 0).toFixed(2),
              receivedAmountMinor: payment.amount,
              receivedCurrency: payment.currency
            })
          ]
        );
        return;
      }

      const updated = await client.query<BookingRow>(
        `UPDATE customer_bookings
            SET payment_status = 'paid', payment_paid_at = CURRENT_TIMESTAMP
          WHERE id = $1 AND payment_status <> 'paid'
          RETURNING id, reference, payer_name, payer_email, total_fare_amount`,
        [booking.id]
      );
      if (!updated.rowCount) return;

      await client.query(
        `UPDATE booking_delivery_outbox SET delivery_status = 'skipped'
          WHERE booking_id = $1 AND event_type = 'payment_link'
            AND delivery_status IN ('pending', 'failed')`,
        [booking.id]
      );
      if (booking.payer_name && booking.payer_email) {
        await client.query(
          `INSERT INTO booking_delivery_outbox (
             id, booking_id, event_type, event_key, recipient_type, channel,
             recipient_name, recipient_contact, payload
           ) VALUES ($1,$2,'payment_paid',$3,'payer','email',$4,$5,$6::jsonb)
           ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
          [
            `gocardless-paid-${event.id}`,
            booking.id,
            payment.id,
            booking.payer_name,
            booking.payer_email,
            JSON.stringify({
              reference: booking.reference,
              payerName: booking.payer_name,
              amount: formatFareTotal(Number(booking.total_fare_amount ?? 0).toFixed(2)),
              currency: "GBP"
            })
          ]
        );
      }
    });
  }
}
