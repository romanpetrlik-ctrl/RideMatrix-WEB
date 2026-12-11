import { createHmac, timingSafeEqual } from "node:crypto";
import { query, withTransaction } from "../database/connection";
import { enqueueDelivery } from "./booking-delivery";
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

export function gocardlessConfigured(): boolean {
  return Boolean(process.env.GOCARDLESS_ACCESS_TOKEN);
}

export class GoCardlessApiError extends Error {
  constructor(
    readonly status: number,
    readonly reason: string | null,
    readonly conflictingResourceId: string | null,
    message: string
  ) {
    super(message);
  }
}

async function gocardlessRequest<T>(
  path: string,
  init: { method?: string; body?: unknown; idempotencyKey?: string } = {}
): Promise<T> {
  const token = process.env.GOCARDLESS_ACCESS_TOKEN ?? "";
  if (!token) throw new Error("GOCARDLESS_ACCESS_TOKEN is not configured.");
  const baseUrl = process.env.GOCARDLESS_ENVIRONMENT === "live"
    ? "https://api.gocardless.com"
    : "https://api-sandbox.gocardless.com";
  const headers: Record<string, string> = { authorization: `Bearer ${token}`, "GoCardless-Version": "2015-07-06" };
  if (init.body !== undefined) headers["content-type"] = "application/json";
  if (init.idempotencyKey) headers["idempotency-key"] = init.idempotencyKey;
  const response = await fetch(`${baseUrl}/${path}`, {
    method: init.method ?? "GET",
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    signal: AbortSignal.timeout(15_000)
  });
  const text = await response.text();
  if (!response.ok) {
    let error: { reason?: string; message?: string; links?: { conflicting_resource_id?: string } } = {};
    try {
      error = (JSON.parse(text) as { error?: typeof error }).error ?? {};
    } catch {
      error = {};
    }
    throw new GoCardlessApiError(
      response.status,
      error.reason ?? null,
      error.links?.conflicting_resource_id ?? null,
      `GoCardless API returned ${response.status}${error.reason ? ` (${error.reason})` : ""}${error.message ? `: ${error.message}` : ""}.`
    );
  }
  try {
    return JSON.parse(text) as T;
  } catch {
    throw new Error("GoCardless API returned an invalid response.");
  }
}

export async function fetchGoCardlessPayment(paymentId: string): Promise<GoCardlessPayment> {
  const body = await gocardlessRequest<{ payments?: GoCardlessPayment }>(`payments/${encodeURIComponent(paymentId)}`);
  if (!body.payments) throw new Error("GoCardless API returned an invalid payment response.");
  return body.payments;
}

function appBaseUrl(): string {
  const baseUrl = String(process.env.APP_BASE_URL ?? "").trim().replace(/\/+$/, "");
  const url = new URL(baseUrl);
  if (url.protocol !== "https:" || url.username || url.password) {
    throw new Error("APP_BASE_URL must be a public HTTPS URL for payment return links.");
  }
  return baseUrl;
}

export async function createGoCardlessPaymentRequest(input: {
  bookingId: string;
  reference: string;
  amount: number;
  idempotencyKey: string;
}): Promise<string> {
  const amountPence = Math.round(input.amount * 100);
  if (!Number.isFinite(amountPence) || amountPence < 1) throw new TypeError("Booking amount must be positive.");
  let body: { billing_requests: { id: string } };
  try {
    body = await gocardlessRequest<{ billing_requests: { id: string } }>("billing_requests", {
      method: "POST",
      idempotencyKey: input.idempotencyKey,
      body: {
        billing_requests: {
          payment_request: {
            amount: amountPence,
            currency: "GBP",
            scheme: "faster_payments",
            description: `Taxi booking ${input.reference}`,
            metadata: { booking_id: input.bookingId, booking_reference: input.reference }
          }
        }
      }
    });
  } catch (error) {
    // A previous attempt created the billing request but its id was not saved; reuse it.
    if (error instanceof GoCardlessApiError && error.status === 409 && error.conflictingResourceId?.startsWith("BRQ")) {
      return error.conflictingResourceId;
    }
    throw error;
  }
  return body.billing_requests.id;
}

export async function createGoCardlessPaymentFlow(billingRequestId: string, idempotencyKey: string): Promise<string> {
  const baseUrl = appBaseUrl();
  try {
    const body = await gocardlessRequest<{ billing_request_flows: { authorisation_url: string } }>("billing_request_flows", {
      method: "POST",
      idempotencyKey,
      body: {
        billing_request_flows: {
          redirect_uri: `${baseUrl}/payment/return?result=received`,
          exit_uri: `${baseUrl}/payment/return?result=cancelled`,
          links: { billing_request: billingRequestId }
        }
      }
    });
    return body.billing_request_flows.authorisation_url;
  } catch (error) {
    // A previous attempt already created the flow for this key; fetch its authorisation URL.
    if (error instanceof GoCardlessApiError && error.status === 409 && error.conflictingResourceId?.startsWith("BRF")) {
      const existing = await gocardlessRequest<{ billing_request_flows: { authorisation_url: string } }>(
        `billing_request_flows/${encodeURIComponent(error.conflictingResourceId)}`
      );
      return existing.billing_request_flows.authorisation_url;
    }
    throw error;
  }
}

export async function getGoCardlessBillingRequestStatus(billingRequestId: string): Promise<string> {
  const body = await gocardlessRequest<{ billing_requests: { status: string } }>(
    `billing_requests/${encodeURIComponent(billingRequestId)}`
  );
  return body.billing_requests.status;
}

export async function cancelGoCardlessBillingRequest(billingRequestId: string): Promise<void> {
  await gocardlessRequest(`billing_requests/${encodeURIComponent(billingRequestId)}/actions/cancel`, {
    method: "POST",
    body: {}
  });
}

export async function sendGoCardlessPaymentLink(input: {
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
    gocardless_flow_url: string | null;
    stripe_checkout_session_id: string | null;
    payment_checkout_revision: number;
  }>(
    `SELECT reference, status, archived_at, payment_method, payment_status, payment_due_at, payment_deadline_at,
            total_fare_amount, payer_name, payer_email, gocardless_flow_url, stripe_checkout_session_id,
            payment_checkout_revision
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
    throw new Error(`Booking ${input.bookingId} has incomplete payer details or total fare; GoCardless payment link cannot be created.`);
  }

  let paymentUrl = booking.gocardless_flow_url;
  if (!paymentUrl) {
    if (booking.stripe_checkout_session_id) {
      throw new Error(`Booking ${input.bookingId} still has an open Stripe Checkout session; release it before sending a GoCardless link.`);
    }
    const idempotencyBase = `booking-gc-${input.bookingId}-${new Date(booking.payment_due_at).getTime()}-r${booking.payment_checkout_revision}`;
    const billingRequestId = await createGoCardlessPaymentRequest({
      bookingId: input.bookingId,
      reference: booking.reference,
      amount,
      idempotencyKey: idempotencyBase
    });
    paymentUrl = await createGoCardlessPaymentFlow(billingRequestId, `${idempotencyBase}-flow`);
    const updated = await query(
      `UPDATE customer_bookings
          SET gocardless_billing_request_id = $2, gocardless_flow_url = $3,
              payment_status = 'link_sent', payment_link_sent_at = COALESCE(payment_link_sent_at, $4)
        WHERE id = $1 AND status = 'Driver assigned' AND archived_at IS NULL
          AND payment_status <> 'paid' AND gocardless_flow_url IS NULL`,
      [input.bookingId, billingRequestId, paymentUrl, now.toISOString()]
    );
    if (!updated.rowCount) return "not-payable";
  }

  await enqueueDelivery({
    bookingId: input.bookingId,
    eventType: "payment_link",
    recipientType: "payer",
    channel: "email",
    recipientName: booking.payer_name,
    recipientContact: booking.payer_email,
    payload: {
      reference: booking.reference,
      paymentUrl,
      amount: formatFareTotal(amount.toFixed(2)),
      currency: "GBP"
    },
    eventKey: booking.payment_checkout_revision > 0 ? `checkout-revision-${booking.payment_checkout_revision}` : ""
  });
  return "sent";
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
