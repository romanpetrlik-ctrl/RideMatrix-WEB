import assert from "node:assert/strict";
import test from "node:test";
import type { withTransaction } from "../database/connection";
import { markBookingPaidManually } from "./booking-manual-payment";

function fakeTransaction(row: Record<string, unknown> | undefined, calls: { sql: string; params: unknown[] }[]) {
  return (async (callback: (client: { query: (sql: string, params?: unknown[]) => Promise<unknown> }) => Promise<unknown>) =>
    callback({
      query: async (sql: string, params: unknown[] = []) => {
        calls.push({ sql, params });
        return { rowCount: row ? 1 : 0, rows: row ? [row] : [] };
      }
    })) as unknown as typeof withTransaction;
}

const input = { bookingId: "booking-1", actorAccountId: "acc-1", actorEmail: "dispatch@example.com" };
const base = { status: "Driver assigned", archived_at: null, payment_method: "card-in-vehicle", payment_status: "scheduled", total_fare_amount: "150" };

test("manual payment marks an invoice or card-in-vehicle booking paid and records who did it", async () => {
  const calls: { sql: string; params: unknown[] }[] = [];
  const result = await markBookingPaidManually(input, fakeTransaction(base, calls));
  assert.equal(result, "marked-paid");
  assert.ok(calls.some((call) => call.sql.includes("payment_status = 'paid'")));
  const audit = calls.find((call) => call.sql.includes("booking_manual_payments"));
  assert.deepEqual(audit?.params, ["booking-1", "card-in-vehicle", "150.00", "acc-1", "dispatch@example.com"]);
});

test("manual payment never settles a payment-link booking", async () => {
  const calls: { sql: string; params: unknown[] }[] = [];
  const result = await markBookingPaidManually(input, fakeTransaction({ ...base, payment_method: "payment-link" }, calls));
  assert.equal(result, "not-payable");
  assert.equal(calls.length, 1);
});

test("manual payment leaves already paid, archived and cancelled bookings unchanged", async () => {
  for (const override of [{ payment_status: "paid" }, { archived_at: "2026-12-01" }, { status: "Cancelled" }]) {
    const calls: { sql: string; params: unknown[] }[] = [];
    const result = await markBookingPaidManually(input, fakeTransaction({ ...base, ...override }, calls));
    assert.equal(result, "not-payable");
    assert.equal(calls.length, 1);
  }
});
