import { createHmac, timingSafeEqual } from "node:crypto";
import { query, withTransaction } from "../database/connection";
import { formatFareTotal } from "./booking-pricing";
import { enqueueDelivery } from "./booking-delivery";
import { resolvePaymentLinkWindow } from "./booking-payment-timeline";
import { getStripeCredentials, isValidStripeReturnUrl } from "./stripe-settings";

type StripeCheckoutSession = {
  id: string;
  url: string | null;
  payment_status: "paid" | "unpaid" | "no_payment_required";
  status: "open" | "complete" | "expired";
  amount_total?: number | null;
  currency?: string | null;
  metadata?: Record<string, string>;
};

async function stripeRequest<T>(path: string, init?: RequestInit, allowDisabled = false): Promise<T> {
  const { credentials } = await getStripeCredentials({ allowDisabled });
  const response = await fetch(`https://api.stripe.com/v1/${path}`, {
    ...init,
    headers: {
      authorization: `Bearer ${credentials.secretKey}`,
      ...(init?.headers ?? {})
    },
    signal: AbortSignal.timeout(15_000)
  });
  const body = await response.text();
  if (!response.ok) throw new Error(`Stripe API returned ${response.status}.`);
  try {
    return JSON.parse(body) as T;
  } catch {
    throw new Error("Stripe API returned an invalid response.");
  }
}

export async function createBookingCheckoutSession(input: {
  bookingId: string;
  reference: string;
  amount: number;
  payerEmail: string;
  payerName: string;
  /** Session expiry; always sent because Stripe's default is 24 h. Must be 30 min to 24 h ahead. */
  expiresAt: Date;
  idempotencyKey: string;
}): Promise<StripeCheckoutSession> {
  if (!Number.isFinite(input.amount) || input.amount <= 0) throw new TypeError("Booking amount must be positive.");
  if (!input.payerEmail.trim()) throw new TypeError("A payer email is required for a Stripe payment link.");
  const baseUrl = String(process.env.APP_BASE_URL ?? "").trim().replace(/\/+$/, "");
  if (!isValidStripeReturnUrl(baseUrl)) throw new Error("APP_BASE_URL must be a public HTTPS URL for payment return links.");
  const amountPence = Math.round(input.amount * 100);
  if (amountPence < 1 || amountPence > 99_999_999) throw new TypeError("Booking total is outside the Stripe-supported GBP range.");
  const params = new URLSearchParams({
    mode: "payment",
    "line_items[0][price_data][currency]": "gbp",
    "line_items[0][price_data][product_data][name]": `Taxi booking ${input.reference}`,
    "line_items[0][price_data][unit_amount]": String(amountPence),
    "line_items[0][quantity]": "1",
    customer_email: input.payerEmail.trim(),
    "metadata[booking_id]": input.bookingId,
    "metadata[booking_reference]": input.reference,
    "payment_intent_data[metadata][booking_id]": input.bookingId,
    success_url: `${baseUrl}/payment/return?result=received`,
    cancel_url: `${baseUrl}/payment/return?result=cancelled`,
    expires_at: String(Math.floor(input.expiresAt.getTime() / 1000))
  });
  return stripeRequest<StripeCheckoutSession>("checkout/sessions", {
    method: "POST",
    headers: {
      "content-type": "application/x-www-form-urlencoded",
      "idempotency-key": input.idempotencyKey
    },
    body: params
  });
}

export async function retrieveBookingCheckoutSession(sessionId: string): Promise<StripeCheckoutSession> {
  return stripeRequest<StripeCheckoutSession>(`checkout/sessions/${encodeURIComponent(sessionId)}`, undefined, true);
}

export async function expireBookingCheckoutSession(sessionId: string): Promise<void> {
  await stripeRequest<StripeCheckoutSession>(`checkout/sessions/${encodeURIComponent(sessionId)}/expire`, {
    method: "POST"
  }, true);
}

export function isStripeCheckoutPaymentValid(session: {
  amount_total?: number | null;
  currency?: string | null;
}, bookingTotal: number | string | null): boolean {
  const amount = Number(bookingTotal);
  return Number.isFinite(amount) && amount > 0 &&
    session.amount_total === Math.round(amount * 100) &&
    String(session.currency ?? "").toLowerCase() === "gbp";
}

export function verifyStripeWebhookSignature(
  payload: Buffer,
  signatureHeader: string | undefined,
  secret = "",
  nowSeconds = Math.floor(Date.now() / 1000)
): boolean {
  if (!signatureHeader || !secret) return false;
  const pieces = signatureHeader.split(",").map((piece) => piece.split("=", 2));
  const timestamp = pieces.find(([key]) => key === "t")?.[1];
  const signatures = pieces.filter(([key]) => key === "v1").map(([, value]) => value);
  if (!timestamp || !/^\d+$/.test(timestamp) || Math.abs(nowSeconds - Number(timestamp)) > 300 || !signatures.length) return false;
  const expected = createHmac("sha256", secret).update(`${timestamp}.`).update(payload).digest();
  return signatures.some((signature) => {
    if (!/^[\da-f]{64}$/i.test(signature)) return false;
    const actual = Buffer.from(signature, "hex");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  });
}

export async function handleStripeWebhookEvent(event: {
  id: string;
  type: string;
  data?: { object?: {
    id: string;
    payment_status?: string;
    amount_total?: number | null;
    currency?: string | null;
    metadata?: Record<string, string>;
  } };
}, runTransaction: typeof withTransaction = withTransaction): Promise<void> {
  if (!event.id || !event.type) throw new TypeError("Stripe webhook event is incomplete.");
  await runTransaction(async (client) => {
    await client.query(
      `INSERT INTO stripe_webhook_events (event_id, event_type)
       VALUES ($1,$2) ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [event.id, event.type]
    );
    const session = event.data?.object;
    if (!session) return;
    const bookingId = session.metadata?.booking_id;
    if (!session.id) return;
    if (event.type === "checkout.session.completed" || event.type === "checkout.session.async_payment_succeeded") {
      if (session.payment_status !== "paid") return;
      const expected = await client.query<{ id: string; total_fare_amount: string | number | null }>(
        `SELECT id, total_fare_amount FROM customer_bookings WHERE stripe_checkout_session_id = $1`,
        [session.id]
      );
      if (!expected.rowCount) return;
      const matchedBooking = expected.rows[0];
      if (bookingId && bookingId !== matchedBooking.id) {
        await client.query(
          `INSERT INTO booking_integration_alerts (id, booking_id, alert_type, details)
           VALUES ($1,$2,'stripe-payment-booking-mismatch',$3::jsonb)
           ON CONFLICT (booking_id, alert_type) DO NOTHING`,
          [
            `stripe-booking-mismatch-${event.id}`,
            matchedBooking.id,
            JSON.stringify({
              eventId: event.id,
              sessionId: session.id,
              metadataBookingId: bookingId
            })
          ]
        );
      }
      if (!isStripeCheckoutPaymentValid(session, matchedBooking.total_fare_amount)) {
        await client.query(
          `INSERT INTO booking_integration_alerts (id, booking_id, alert_type, details)
           VALUES ($1,$2,'stripe-payment-amount-mismatch',$3::jsonb)
           ON CONFLICT (booking_id, alert_type) DO NOTHING`,
          [
            `stripe-payment-mismatch-${event.id}`,
            matchedBooking.id,
            JSON.stringify({
              eventId: event.id,
              expectedAmount: Number(matchedBooking.total_fare_amount ?? 0).toFixed(2),
              receivedAmountMinor: session.amount_total ?? null,
              receivedCurrency: session.currency ?? null
            })
          ]
        );
        return;
      }
      const updated = await client.query<{
        id: string;
        reference: string;
        payer_name: string | null;
        payer_email: string | null;
        total_fare_amount: string | number | null;
      }>(
        `UPDATE customer_bookings
            SET payment_status = 'paid', payment_paid_at = CURRENT_TIMESTAMP
          WHERE id = $1 AND stripe_checkout_session_id = $2 AND payment_status <> 'paid'
          RETURNING id, reference, payer_name, payer_email, total_fare_amount`,
        [matchedBooking.id, session.id]
      );
      if (updated.rowCount) {
        await client.query(
          `UPDATE booking_delivery_outbox SET delivery_status = 'skipped'
            WHERE booking_id = $1 AND event_type = 'payment_link'
              AND delivery_status IN ('pending', 'failed')`,
          [matchedBooking.id]
        );
        const updatedBooking = updated.rows[0];
        if (updatedBooking.payer_name && updatedBooking.payer_email) {
          await client.query(
            `INSERT INTO booking_delivery_outbox (
               id, booking_id, event_type, event_key, recipient_type, channel,
               recipient_name, recipient_contact, payload
             ) VALUES ($1,$2,'payment_paid',$3,'payer','email',$4,$5,$6::jsonb)
             ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
            [
              `stripe-paid-${event.id}`,
              updatedBooking.id,
              session.id,
              updatedBooking.payer_name,
              updatedBooking.payer_email,
              JSON.stringify({
                reference: updatedBooking.reference,
                payerName: updatedBooking.payer_name,
                amount: formatFareTotal(Number(updatedBooking.total_fare_amount ?? 0).toFixed(2)),
                currency: "GBP"
              })
            ]
          );
        }
      }
    } else if (event.type === "checkout.session.expired") {
      await client.query(
        `UPDATE customer_bookings
            SET payment_status = 'failed'
          WHERE stripe_checkout_session_id = $1 AND payment_status = 'link_sent'`,
        [session.id]
      );
    }
  });
}

function checkoutIdempotencyKey(bookingId: string, paymentDueAt: string, revision: number): string {
  const base = `booking-checkout-${bookingId}-${new Date(paymentDueAt).getTime()}`;
  return revision > 0 ? `${base}-r${revision}` : base;
}

export async function sendBookingPaymentLink(input: {
  bookingId: string;
  now?: Date;
}): Promise<"sent" | "not-due" | "not-payable"> {
  const result = await query<{
    reference: string;
    status: string;
    archived_at: string | null;
    payment_method: string | null;
    payment_status: string;
    payment_due_at: string | null;
    payment_deadline_at: string | null;
    total_fare_amount: string | number | null;
    payer_name: string | null;
    payer_email: string | null;
    payer_phone: string | null;
    stripe_checkout_session_id: string | null;
    stripe_checkout_url: string | null;
    payment_checkout_revision: number;
    payment_pay_by_at: string | null;
    pickup_at: string;
  }>(
    `SELECT reference, status, archived_at, payment_method, payment_status,
            payment_due_at, payment_deadline_at, total_fare_amount,
            payer_name, payer_email, payer_phone, stripe_checkout_session_id, stripe_checkout_url,
            payment_checkout_revision, payment_pay_by_at,
            (service_date::date + COALESCE(service_time, '00:00')::time)
              AT TIME ZONE COALESCE(service_timezone, 'Europe/London') AS pickup_at
       FROM customer_bookings WHERE id = $1`,
    [input.bookingId]
  );
  const booking = result.rows[0];
  if (!booking || booking.archived_at || booking.status !== "Driver assigned" ||
      booking.payment_method !== "payment-link" || booking.payment_status === "paid" ||
      booking.payment_status === "expired") return "not-payable";
  const now = input.now ?? new Date();
  if (!booking.payment_due_at || new Date(booking.payment_due_at).getTime() > now.getTime()) return "not-due";
  const amount = Number(booking.total_fare_amount);
  if (!booking.payer_email || !booking.payer_name || !Number.isFinite(amount) || amount <= 0) {
    throw new Error(`Booking ${input.bookingId} has incomplete payer details or total fare; Stripe checkout cannot be created.`);
  }
  let sessionId = booking.stripe_checkout_session_id;
  let paymentUrl = booking.stripe_checkout_url;
  if (!sessionId || !paymentUrl) {
    const window = resolvePaymentLinkWindow({
      now,
      pickupAt: new Date(booking.pickup_at),
      payByAt: booking.payment_pay_by_at ? new Date(booking.payment_pay_by_at) : null,
      cancelAt: booking.payment_deadline_at ? new Date(booking.payment_deadline_at) : null
    });
    const session = await createBookingCheckoutSession({
      bookingId: input.bookingId,
      reference: booking.reference,
      amount,
      payerEmail: booking.payer_email,
      payerName: booking.payer_name,
      expiresAt: window.expiresAt,
      idempotencyKey: checkoutIdempotencyKey(input.bookingId, booking.payment_due_at, booking.payment_checkout_revision)
    });
    if (!session.url) throw new Error(`Stripe returned no checkout URL for booking ${input.bookingId}.`);
    sessionId = session.id;
    paymentUrl = session.url;
    const updated = await query(
      `UPDATE customer_bookings
          SET stripe_checkout_session_id = $2, stripe_checkout_url = $3,
              payment_status = 'link_sent', payment_link_sent_at = COALESCE(payment_link_sent_at, $4),
              payment_pay_by_at = $5, payment_deadline_at = $6
        WHERE id = $1 AND status = 'Driver assigned' AND archived_at IS NULL
          AND payment_status <> 'paid'`,
      [input.bookingId, sessionId, paymentUrl, now.toISOString(),
        window.payByAt?.toISOString() ?? null, window.cancelAt.toISOString()]
    );
    if (!updated.rowCount) return "not-payable";
  }
  const payload = {
    reference: booking.reference,
    paymentUrl,
    amount: formatFareTotal(amount.toFixed(2)),
    currency: "GBP"
  };
  await enqueueDelivery({
    bookingId: input.bookingId,
    eventType: "payment_link",
    recipientType: "payer",
    channel: "email",
    recipientName: booking.payer_name,
    recipientContact: booking.payer_email,
    payload,
    eventKey: booking.payment_checkout_revision > 0 ? `checkout-revision-${booking.payment_checkout_revision}` : ""
  });
  return "sent";
}
