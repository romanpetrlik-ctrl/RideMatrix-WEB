import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import type { withTransaction } from "../database/connection";
import {
  createGoCardlessPaymentFlow,
  createGoCardlessPaymentRequest,
  handleGoCardlessWebhookEvents,
  isGoCardlessPaymentValid,
  verifyGoCardlessWebhookSignature,
  type GoCardlessPayment
} from "./gocardless-bookings";

const payment = (overrides: Partial<GoCardlessPayment> = {}): GoCardlessPayment => ({
  id: "PM_test",
  amount: 12500,
  currency: "GBP",
  status: "confirmed",
  metadata: { booking_id: "booking-1" },
  ...overrides
});

function fakeTransaction(bookingTotal: string, calls: { sql: string; params: unknown[] }[]) {
  return (async (callback: (client: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<unknown>) =>
    callback({
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        if (sql.includes("SELECT id, reference")) {
          return {
            rowCount: 1,
            rows: [{ id: "booking-1", reference: "REF1", payer_name: "Jane", payer_email: "jane@example.com", total_fare_amount: bookingTotal }]
          };
        }
        return { rowCount: 1, rows: [{ id: "booking-1" }] };
      }
    })) as unknown as typeof withTransaction;
}

test("GoCardless webhook signature accepts only the HMAC of the raw body", () => {
  const secret = "whsec_gc_test";
  const payload = Buffer.from('{"events":[]}');
  const signature = createHmac("sha256", secret).update(payload).digest("hex");

  assert.equal(verifyGoCardlessWebhookSignature(payload, signature, secret), true);
  assert.equal(verifyGoCardlessWebhookSignature(Buffer.from('{"events":[ ]}'), signature, secret), false);
  assert.equal(verifyGoCardlessWebhookSignature(payload, signature, ""), false);
  assert.equal(verifyGoCardlessWebhookSignature(payload, "not-hex", secret), false);
});

test("GoCardless payment must match the booking amount in GBP", () => {
  assert.equal(isGoCardlessPaymentValid(payment(), "125.00"), true);
  assert.equal(isGoCardlessPaymentValid(payment({ amount: 12499 }), "125.00"), false);
  assert.equal(isGoCardlessPaymentValid(payment({ currency: "EUR" }), "125.00"), false);
});

test("confirmed GoCardless payment marks the matching booking paid and queues the receipt", async () => {
  const calls: { sql: string; params: unknown[] }[] = [];
  await handleGoCardlessWebhookEvents(
    [{ id: "EV1", resource_type: "payments", action: "confirmed", links: { payment: "PM_test" } }],
    { fetchPayment: async () => payment(), runTransaction: fakeTransaction("125.00", calls) }
  );

  assert.ok(calls.some((call) => call.sql.includes("payment_status = 'paid'")));
  assert.ok(calls.some((call) => call.sql.includes("'payment_paid'") && call.params[0] === "gocardless-paid-EV1"));
  assert.ok(!calls.some((call) => call.sql.includes("gocardless-payment-amount-mismatch")));
});

test("GoCardless payment with a different amount raises an alert instead of marking the booking paid", async () => {
  const calls: { sql: string; params: unknown[] }[] = [];
  await handleGoCardlessWebhookEvents(
    [{ id: "EV2", resource_type: "payments", action: "confirmed", links: { payment: "PM_test" } }],
    { fetchPayment: async () => payment({ amount: 100 }), runTransaction: fakeTransaction("125.00", calls) }
  );

  assert.ok(calls.some((call) => call.sql.includes("gocardless-payment-amount-mismatch")));
  assert.ok(!calls.some((call) => call.sql.includes("payment_status = 'paid'")));
});

test("a 409 idempotency conflict reuses the billing request and flow that already exist", async () => {
  const originalFetch = globalThis.fetch;
  const originalEnv = { token: process.env.GOCARDLESS_ACCESS_TOKEN, base: process.env.APP_BASE_URL };
  process.env.GOCARDLESS_ACCESS_TOKEN = "test-token";
  process.env.APP_BASE_URL = "https://app.example.com";
  const conflict = (resource: string) => new Response(JSON.stringify({
    error: { reason: "idempotent_creation_conflict", message: "already created", links: { conflicting_resource_id: resource } }
  }), { status: 409 });
  const ok = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
  globalThis.fetch = (async (url: string | URL | Request) => {
    const href = String(url);
    if (href.endsWith("/billing_requests")) return conflict("BRQ_existing");
    if (href.endsWith("/billing_request_flows")) return conflict("BRF_existing");
    if (href.endsWith("/billing_request_flows/BRF_existing")) {
      return ok({ billing_request_flows: { authorisation_url: "https://pay.example.com/BRF_existing" } });
    }
    throw new Error(`unexpected ${href}`);
  }) as typeof fetch;
  try {
    const billingRequestId = await createGoCardlessPaymentRequest({
      bookingId: "booking-1", reference: "REF1", amount: 38, idempotencyKey: "key-1"
    });
    assert.equal(billingRequestId, "BRQ_existing");
    const url = await createGoCardlessPaymentFlow(billingRequestId, "key-1-flow");
    assert.equal(url, "https://pay.example.com/BRF_existing");
  } finally {
    globalThis.fetch = originalFetch;
    process.env.GOCARDLESS_ACCESS_TOKEN = originalEnv.token;
    process.env.APP_BASE_URL = originalEnv.base;
  }
});
