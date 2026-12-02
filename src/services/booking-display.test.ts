import assert from "node:assert/strict";
import test from "node:test";
import { bookingPaymentIndicator, bookingStatusLabel } from "./booking-display";

test("assigned booking status includes the assigned driver when available", () => {
  assert.equal(bookingStatusLabel("Driver assigned", " Roman P "), "Assigned: Roman P");
  assert.equal(bookingStatusLabel("Driver assigned", null), "Driver assigned");
  assert.equal(bookingStatusLabel("Accepted", "Roman P"), "Accepted");
});

test("payment-link indicator distinguishes unsent, sent-unpaid and paid links", () => {
  assert.equal(bookingPaymentIndicator("payment-link", "scheduled", false), "not-sent");
  assert.equal(bookingPaymentIndicator("payment-link", "failed", true), "sent-unpaid");
  assert.equal(bookingPaymentIndicator("payment-link", "paid", true), "paid");
  assert.equal(bookingPaymentIndicator("invoice", "paid", true), null);
});
