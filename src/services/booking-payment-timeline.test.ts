import assert from "node:assert/strict";
import test from "node:test";
import {
  AUTO_CANCEL_BEFORE_PICKUP_MS,
  MAX_PAYMENT_LINK_VALIDITY_MS,
  MIN_PAYMENT_LINK_VALIDITY_MS,
  canSendNewPaymentLink,
  computeInitialPaymentSchedule,
  computeReinstatedPaymentSchedule,
  formatCancellationTime,
  resolvePaymentLinkWindow
} from "./booking-payment-timeline";
import {
  classifyPinnedBooking,
  evaluateNewPaymentLink,
  evaluateReinstatement
} from "./booking-payment-recovery";

const H = 3_600_000;
const M = 60_000;
const at = (iso: string) => new Date(iso);

test("long-notice schedule: link 24 h before pickup, cancel (pay-by) 3 h before pickup", () => {
  const pickup = at("2026-06-10T12:00:00Z");
  const schedule = computeInitialPaymentSchedule(pickup, at("2026-06-01T09:00:00Z"));
  assert.equal(schedule.linkSendAt.toISOString(), "2026-06-09T12:00:00.000Z");
  assert.equal(schedule.cancelAt?.toISOString(), "2026-06-10T09:00:00.000Z");
});

test("booking made inside the 24 h window sends the link immediately", () => {
  const pickup = at("2026-06-10T12:00:00Z");
  const now = at("2026-06-09T20:00:00Z");
  const schedule = computeInitialPaymentSchedule(pickup, now);
  assert.equal(schedule.linkSendAt.getTime(), now.getTime());
  assert.equal(schedule.cancelAt?.toISOString(), "2026-06-10T09:00:00.000Z");
});

test("pickup less than 3 h away: link now, no stored cancellation moment", () => {
  const pickup = at("2026-06-10T12:00:00Z");
  const now = at("2026-06-10T10:00:00Z");
  const schedule = computeInitialPaymentSchedule(pickup, now);
  assert.equal(schedule.linkSendAt.getTime(), now.getTime());
  assert.equal(schedule.cancelAt, null);
});

test("first link sent 24 h before pickup lives 21 h, until the cancellation moment", () => {
  const pickup = at("2026-06-10T12:00:00Z");
  const now = at("2026-06-09T12:00:00Z");
  const window = resolvePaymentLinkWindow({ now, pickupAt: pickup, cancelAt: at("2026-06-10T09:00:00Z") });
  assert.equal(window.expiresAt.toISOString(), "2026-06-10T09:00:00.000Z");
  assert.equal(window.expiresAt.getTime() - now.getTime(), 21 * H);
  assert.ok(window.expiresAt.getTime() - now.getTime() <= MAX_PAYMENT_LINK_VALIDITY_MS);
  assert.equal(window.payByAt, null);
  assert.equal(window.cancelAt.toISOString(), "2026-06-10T09:00:00.000Z");
});
test("new link between 24 h and 3 h lives until the cancellation time, capped below Stripe's 24 h limit", () => {
  const pickup = at("2026-06-10T12:00:00Z");
  const now = at("2026-06-09T13:00:00Z");
  const window = resolvePaymentLinkWindow({ now, pickupAt: pickup });
  assert.equal(window.expiresAt.toISOString(), "2026-06-10T09:00:00.000Z");
  assert.equal(window.payByAt, null);
  const farAway = resolvePaymentLinkWindow({ now: at("2026-06-01T00:00:00Z"), pickupAt: pickup });
  assert.equal(farAway.expiresAt.getTime() - at("2026-06-01T00:00:00Z").getTime(), MAX_PAYMENT_LINK_VALIDITY_MS);
});

test("short notice: link lasts at least 30 minutes and cancellation is max(3 h before pickup, link expiry)", () => {
  const pickup = at("2026-06-10T12:00:00Z");
  const twoHoursBefore = pickup.getTime() - 2 * H;
  const window = resolvePaymentLinkWindow({ now: new Date(twoHoursBefore), pickupAt: pickup });
  assert.equal(window.expiresAt.getTime(), twoHoursBefore + MIN_PAYMENT_LINK_VALIDITY_MS);
  assert.equal(window.cancelAt.getTime(), window.expiresAt.getTime());
  const tenMinutesBefore = resolvePaymentLinkWindow({ now: new Date(pickup.getTime() - 10 * M), pickupAt: pickup });
  assert.equal(tenMinutesBefore.expiresAt.getTime() - (pickup.getTime() - 10 * M), 30 * M);
  const fiveHoursBefore = resolvePaymentLinkWindow({ now: new Date(pickup.getTime() - 5 * H), pickupAt: pickup });
  assert.equal(fiveHoursBefore.expiresAt.getTime(), pickup.getTime() - AUTO_CANCEL_BEFORE_PICKUP_MS);
});

test("reinstated link is valid for 30 minutes and the cancellation moment never precedes it", () => {
  const pickup = at("2026-06-10T12:00:00Z");
  const now = at("2026-06-09T20:00:00Z");
  const window = computeReinstatedPaymentSchedule(pickup, now);
  assert.equal(window.expiresAt.getTime() - now.getTime(), 30 * M);
  assert.equal(window.cancelAt.toISOString(), "2026-06-10T09:00:00.000Z");
  const late = computeReinstatedPaymentSchedule(pickup, new Date(pickup.getTime() - 3 * H - 10 * M));
  assert.ok(late.cancelAt.getTime() >= late.expiresAt.getTime());
});

test("cancellation time is formatted in Europe/London across DST", () => {
  assert.equal(formatCancellationTime(at("2026-01-15T09:30:00Z")), "09:30");
  assert.equal(formatCancellationTime(at("2026-07-15T09:30:00Z")), "10:30");
  assert.equal(formatCancellationTime(at("2026-03-29T00:30:00Z")), "00:30");
  assert.equal(formatCancellationTime(at("2026-03-29T01:30:00Z")), "02:30");
});

test("a new link can be sent only before the cancellation moment", () => {
  const now = at("2026-06-09T13:00:00Z");
  assert.equal(canSendNewPaymentLink({ now, cancelAt: at("2026-06-10T09:00:00Z") }), true);
  assert.equal(canSendNewPaymentLink({ now, cancelAt: at("2026-06-09T12:00:00Z") }), false);
  assert.equal(canSendNewPaymentLink({ now, cancelAt: null }), false);
});

const now = at("2026-06-10T10:00:00Z");
const pin = (over: Record<string, unknown>) => classifyPinnedBooking({
  status: "Driver assigned",
  paymentStatus: "paid",
  archivedAt: null,
  pickupAt: at("2026-06-10T08:00:00Z"),
  now,
  paymentExpiryCancelledAt: null,
  paymentExpiryDismissedAt: null,
  ...over
} as Parameters<typeof classifyPinnedBooking>[0]);

test("unfinished bookings past pickup are pinned as overdue", () => {
  for (const status of ["New", "Under availability review", "Accepted", "Driver assigned"]) {
    assert.equal(pin({ status }), "overdue");
  }
  assert.equal(pin({ pickupAt: at("2026-06-10T11:00:00Z") }), null);
});

test("completed, no-show, archived and plain cancelled bookings are not pinned", () => {
  assert.equal(pin({ status: "Completed" }), null);
  assert.equal(pin({ status: "No Show" }), null);
  assert.equal(pin({ archivedAt: "2026-06-09T00:00:00Z" }), null);
  assert.equal(pin({ status: "Cancelled", paymentStatus: "scheduled" }), null);
});

test("payment-expired cancellations are pinned until dismissed, regardless of pickup", () => {
  const expired = { status: "Cancelled", paymentStatus: "expired", paymentExpiryCancelledAt: "2026-06-09T09:00:00Z" };
  assert.equal(pin(expired), "payment-expired");
  assert.equal(pin({ ...expired, pickupAt: at("2026-06-20T08:00:00Z") }), "payment-expired");
  assert.equal(pin({ ...expired, paymentExpiryDismissedAt: "2026-06-09T10:00:00Z" }), null);
});

const reinstate = (over: Record<string, unknown>) => evaluateReinstatement({
  status: "Cancelled",
  paymentStatus: "expired",
  archivedAt: null,
  pickupAt: at("2026-06-11T08:00:00Z"),
  now,
  hasAssignmentSnapshot: true,
  paymentMethod: "payment-link",
  ...over
} as Parameters<typeof evaluateReinstatement>[0]);

test("reinstatement rules", () => {
  assert.deepEqual(reinstate({}), { ok: true });
  assert.equal(reinstate({ paymentStatus: "scheduled" }).ok, false);
  assert.equal(reinstate({ status: "Accepted" }).ok, false);
  assert.equal(reinstate({ pickupAt: at("2026-06-10T09:00:00Z") }).ok, false);
  assert.equal(reinstate({ archivedAt: "2026-06-10T00:00:00Z" }).ok, false);
  assert.equal(reinstate({ hasAssignmentSnapshot: false }).ok, false);
});

test("new payment link rules", () => {
  const base = {
    status: "Driver assigned",
    paymentStatus: "failed",
    paymentMethod: "payment-link",
    archivedAt: null,
    now,
    cancelAt: at("2026-06-10T12:00:00Z")
  };
  const check = (over: Record<string, unknown>) =>
    evaluateNewPaymentLink({ ...base, ...over } as Parameters<typeof evaluateNewPaymentLink>[0]);
  assert.equal(check({}).ok, true);
  assert.equal(check({ paymentStatus: "paid" }).ok, false);
  assert.equal(check({ status: "Cancelled" }).ok, false);
  assert.equal(check({ cancelAt: at("2026-06-10T09:00:00Z") }).ok, false);
});
