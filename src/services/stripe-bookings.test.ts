import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import test from "node:test";
import type { PoolClient } from "pg";
import { withTransaction } from "../database/connection";
import {
  handleStripeWebhookEvent,
  isStripeCheckoutPaymentValid,
  verifyStripeWebhookSignature
} from "./stripe-bookings";
import { checkStripeAccountApi } from "./stripe-settings";

test("Stripe webhook signature accepts valid payloads and rejects tampering or stale signatures", () => {
  const secret = "whsec_test";
  const timestamp = 1_800_000_000;
  const payload = Buffer.from('{"id":"evt_test","type":"checkout.session.completed"}');
  const digest = createHmac("sha256", secret).update(`${timestamp}.`).update(payload).digest("hex");
  const header = `t=${timestamp},v1=${digest}`;

  assert.equal(verifyStripeWebhookSignature(payload, header, secret, timestamp), true);
  assert.equal(verifyStripeWebhookSignature(Buffer.from(`${payload.toString()} `), header, secret, timestamp), false);
  assert.equal(verifyStripeWebhookSignature(payload, header, secret, timestamp + 301), false);
  assert.equal(verifyStripeWebhookSignature(payload, header, "", timestamp), false);
  assert.equal(verifyStripeWebhookSignature(payload, "invalid", secret, timestamp), false);
  assert.equal(verifyStripeWebhookSignature(payload, header, undefined, timestamp), false);
});

test("Stripe paid sessions must match the booking amount in GBP", () => {
  assert.equal(isStripeCheckoutPaymentValid({ amount_total: 12500, currency: "gbp" }, "125.00"), true);
  assert.equal(isStripeCheckoutPaymentValid({ amount_total: 12499, currency: "gbp" }, "125.00"), false);
  assert.equal(isStripeCheckoutPaymentValid({ amount_total: 12500, currency: "usd" }, "125.00"), false);
  assert.equal(isStripeCheckoutPaymentValid({ amount_total: null, currency: "gbp" }, "125.00"), false);
});

test("Stripe payment webhook reprocesses recorded events and matches the stored checkout session", async () => {
  const queries: Array<{ sql: string; params?: unknown[] }> = [];
  const client = {
    query: async (sql: string, params?: unknown[]) => {
      queries.push({ sql, params });
      if (sql.includes("SELECT id, total_fare_amount FROM customer_bookings")) {
        return { rowCount: 1, rows: [{ id: "booking-1", total_fare_amount: "31.50" }] };
      }
      if (sql.includes("UPDATE customer_bookings")) {
        return {
          rowCount: 1,
          rows: [{
            id: "booking-1",
            reference: "RMB-000004",
            payer_name: "Test Passenger",
            payer_email: "passenger@example.com",
            total_fare_amount: "31.50"
          }]
        };
      }
      return { rowCount: 0, rows: [] };
    }
  } as unknown as PoolClient;
  const transaction: typeof withTransaction = async (callback) => callback(client);

  await handleStripeWebhookEvent({
    id: "evt_already_recorded",
    type: "checkout.session.completed",
    data: {
      object: {
        id: "cs_test_booking_1",
        payment_status: "paid",
        amount_total: 3150,
        currency: "gbp"
      }
    }
  }, transaction);

  assert.ok(queries.some(({ sql }) => sql.includes("INSERT INTO stripe_webhook_events")));
  assert.ok(queries.some(({ sql, params }) =>
    sql.includes("WHERE stripe_checkout_session_id = $1") && params?.[0] === "cs_test_booking_1"
  ));
  assert.ok(queries.some(({ sql, params }) =>
    sql.includes("SET payment_status = 'paid'") && params?.[0] === "booking-1"
  ));
});

test("Stripe account checks report status without exposing the provider response body", async () => {
  await assert.rejects(
    checkStripeAccountApi("sk_test_example", async () => new Response("sensitive provider response", { status: 401 })),
    (error: unknown) => error instanceof Error &&
      error.message.includes("HTTP 401") &&
      !error.message.includes("sensitive")
  );
});
