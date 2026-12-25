import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { initializeDatabase, query } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, type TestDatabaseContext } from "../database/test-helper";
import { airportFeeStore } from "./airport-fees";
import { scheduleBookingReminders } from "./booking-automation";
import { enqueueDelivery } from "./booking-delivery";
import type { BookingRoute, BookingRouteProvider } from "./booking-routing";
import { changeBookingServiceTime } from "./booking-service-time";
import { createCustomer } from "./customers";
import { EMPTY_FARE_SETTINGS, fareSettingsStore } from "./fare-settings";
import {
  createNewBooking,
  getBookingManagerCandidate,
  loadPricingReferenceData,
  quoteNewBooking,
  readNewBookingDraft,
  validateNewBooking
} from "./new-bookings";

let context: TestDatabaseContext | undefined;
let airportId = "";
let customerId = "";

const HOUR_MS = 60 * 60_000;
const actor = { accountId: "dispatcher-1", email: "dispatcher@example.test" };
const dependencies = { now: () => new Date(), verifyPlace: async () => ({ status: "unverified" as const }) };
const surchargeFrom = Date.now() + HOUR_MS;

function routeResult(distanceMiles: string): BookingRoute {
  return {
    status: "resolved", provider: "google-routes", distanceMeters: Number(distanceMiles) * 1609.344, distanceMiles,
    durationSeconds: 1500, trafficModel: "traffic-aware", path: [], tollsReported: false, zones: [], tunnelCrossings: [],
    computedAt: new Date().toISOString()
  };
}

const originalRoute: BookingRouteProvider = async () => routeResult("10.000000");
/** The same trip is priced at twelve miles from one hour from now, so a later pickup costs more. */
const repricedRoute: BookingRouteProvider = async (_stops, options) =>
  routeResult(options.departureTime && options.departureTime.getTime() >= surchargeFrom ? "12.000000" : "10.000000");

/** Service date and time in London, offset from now and rounded down to five minutes. */
function londonAt(hoursFromNow: number): { date: string; time: string } {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23"
  }).formatToParts(new Date(Date.now() + hoursFromNow * HOUR_MS)).map((part) => [part.type, part.value]));
  const minute = String(Math.floor(Number(parts.minute) / 5) * 5).padStart(2, "0");
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${minute}` };
}

before(async () => {
  context = await createTestDatabaseContext("test_service_time");
  await context.createAuthTables();
  await initializeDatabase();
  await fareSettingsStore.save(0, { ...EMPTY_FARE_SETTINGS, distanceSlabs: [{ startMiles: "0", endMiles: "", ratePerMile: "2.00" }] }, actor);
  const airport = await airportFeeStore.save(null, {
    id: "", displayName: "Test Airport", dropoffPlaceId: "drop-place", dropoffLocationLabel: "Departures", dropoffLatitude: "51.47",
    dropoffLongitude: "-0.45", dropoffFee: "0.00", pickupPlaceId: "pick-place", pickupLocationLabel: "Arrivals", pickupLatitude: "51.471",
    pickupLongitude: "-0.451", pickupFee: "7.00", pickupTimeReference: "ALT", pickupDeferredPolicy: "no", pickupDeferredMinutes: "0",
    pickupFeeCoveredMinutes: "60",
    excludeFromReturnDiscount: "no"
  }, actor);
  assert.ok(airport);
  airportId = airport.id;
  const customer = await createCustomer({
    givenName: "Morgan", surname: "Manager", email: "morgan@example.test", phone: "+44 7911 123456"
  } as Parameters<typeof createCustomer>[0]);
  customerId = customer.id;
});

after(async () => safeCleanupTestDatabase(context));

async function createBookingAt(date: string, time: string) {
  const manager = await getBookingManagerCandidate(customerId);
  assert.ok(manager);
  const draft = readNewBookingDraft({
    customerId, managerName: manager.name, managerPhone: manager.phone, managerEmail: manager.email, passengerIsManager: "yes",
    serviceDate: date, serviceTime: time, vehicleClassKey: "standard_sedan_hatchback", paymentMethod: "invoice",
    pickupKind: "airport", pickupAirportId: airportId, flightNumber: "BA249",
    dropoffKind: "airport", dropoffAirportId: airportId, adults: "2", xlBaggage: "1"
  });
  const reference = await loadPricingReferenceData();
  const { errors, booking } = await validateNewBooking(draft, reference, dependencies, getBookingManagerCandidate);
  assert.deepEqual(errors, []);
  assert.ok(booking);
  const quote = await quoteNewBooking(booking, reference, originalRoute);
  assert.equal(quote.price.total, "27.00");
  return createNewBooking(booking, quote, {
    ...draft, quotedStatus: "complete", quotedTotal: "27.00", quotedFingerprint: quote.fingerprint
  }, actor, new Date());
}

function changeTo(bookingId: string, target: { date: string; time: string }, reason = "Customer phoned to move the pickup") {
  return changeBookingServiceTime({
    bookingId, serviceDate: target.date, serviceTime: target.time, reason,
    actorAccountId: actor.accountId, actorEmail: actor.email,
    dependencies: { computeRoute: repricedRoute }
  });
}

test("a pickup time change re-prices an unpaid booking, adds the difference to the total and queues the change e-mail", async () => {
  const saved = await createBookingAt(londonAt(72).date, "12:00");
  await enqueueDelivery({
    bookingId: saved.id, eventType: "customer_reminder_24h", recipientType: "lead_passenger", channel: "email",
    recipientName: "Morgan Manager", recipientContact: "morgan@example.test", payload: { reference: saved.reference }
  });
  const later = londonAt(20);

  const result = await changeTo(saved.id, later);
  assert.deepEqual(result, {
    status: "changed", outcome: "amended", previousTotal: "27.00", newTotal: "31.00", priceDifference: "4.00", paymentLinkResent: false
  });

  const booking = await query<{ service_date: string; service_time: string; service_schedule_revision: number; total_fare_amount: string }>(
    "SELECT service_date, service_time, service_schedule_revision, total_fare_amount FROM customer_bookings WHERE id = $1",
    [saved.id]
  );
  assert.deepEqual(booking.rows[0], {
    service_date: later.date, service_time: later.time, service_schedule_revision: 1, total_fare_amount: "31.00"
  });
  const snapshot = await query<{ total_amount: string }>("SELECT total_amount FROM booking_price_snapshots WHERE booking_id = $1", [saved.id]);
  assert.equal(snapshot.rows[0].total_amount, "27.00", "the original price snapshot stays immutable");
  const adjustments = await query<{ previous_total: string; new_total: string }>(
    "SELECT previous_total, new_total FROM booking_fare_adjustments WHERE booking_id = $1", [saved.id]
  );
  assert.deepEqual(adjustments.rows, [{ previous_total: "27.00", new_total: "31.00" }]);
  const audit = await query(
    `SELECT previous_service_time, new_service_time, schedule_revision, price_outcome, price_difference
       FROM booking_service_time_changes WHERE booking_id = $1`,
    [saved.id]
  );
  assert.deepEqual(audit.rows, [{
    previous_service_time: "12:00", new_service_time: later.time, schedule_revision: 1, price_outcome: "amended", price_difference: "4.00"
  }]);

  const emails = await query<{ delivery_status: string; payload: { changes: string } }>(
    "SELECT delivery_status, payload FROM booking_delivery_outbox WHERE booking_id = $1 AND event_type = 'booking_changed'",
    [saved.id]
  );
  assert.equal(emails.rows.length, 1);
  assert.equal(emails.rows[0].delivery_status, "pending");
  assert.match(emails.rows[0].payload.changes, /Pickup date and time/);
  assert.match(emails.rows[0].payload.changes, /Total fare/);

  await scheduleBookingReminders();
  const reminders = await query<{ event_key: string; delivery_status: string }>(
    `SELECT event_key, delivery_status FROM booking_delivery_outbox
      WHERE booking_id = $1 AND event_type = 'customer_reminder_24h' ORDER BY created_at, event_key`,
    [saved.id]
  );
  assert.deepEqual(reminders.rows, [
    { event_key: "", delivery_status: "skipped" },
    { event_key: "schedule-1", delivery_status: "pending" }
  ], "the reminder for the old time is skipped and the new time gets its own reminder");
});

test("a paid booking keeps its total and records the price difference for manual settlement", async () => {
  const saved = await createBookingAt(londonAt(72).date, "12:00");
  await query("UPDATE customer_bookings SET payment_status = 'paid' WHERE id = $1", [saved.id]);

  const result = await changeTo(saved.id, londonAt(20));
  assert.deepEqual(result, {
    status: "changed", outcome: "manual-settlement", previousTotal: "27.00", newTotal: "27.00", priceDifference: "4.00", paymentLinkResent: false
  });
  const total = await query<{ total_fare_amount: string }>("SELECT total_fare_amount FROM customer_bookings WHERE id = $1", [saved.id]);
  assert.equal(total.rows[0].total_fare_amount, "27.00");
  const adjustments = await query("SELECT 1 FROM booking_fare_adjustments WHERE booking_id = $1", [saved.id]);
  assert.equal(adjustments.rows.length, 0);
});

test("a pickup time change is refused for a past time or once the journey has started, and writes nothing", async () => {
  const saved = await createBookingAt(londonAt(72).date, "12:00");

  const past = londonAt(-48);
  assert.deepEqual(await changeTo(saved.id, past), { status: "in-past" });

  await query("UPDATE customer_bookings SET live_status = 'En route' WHERE id = $1", [saved.id]);
  assert.deepEqual(await changeTo(saved.id, londonAt(20)), { status: "not-changeable" });

  const row = await query<{ service_time: string; service_schedule_revision: number }>(
    "SELECT service_time, service_schedule_revision FROM customer_bookings WHERE id = $1", [saved.id]
  );
  assert.deepEqual(row.rows[0], { service_time: "12:00", service_schedule_revision: 0 });
});

test("moving a payment-link booking moves its payment window to the new pickup time when the price is unchanged", async () => {
  const saved = await createBookingAt(londonAt(72).date, "12:00");
  await query(
    `UPDATE customer_bookings
        SET payment_method = 'payment-link', payment_due_at = CURRENT_TIMESTAMP + INTERVAL '3 days',
            payment_deadline_at = CURRENT_TIMESTAMP + INTERVAL '3 days'
      WHERE id = $1`,
    [saved.id]
  );
  const later = londonAt(20);

  const result = await changeBookingServiceTime({
    bookingId: saved.id, serviceDate: later.date, serviceTime: later.time, reason: "Customer phoned",
    actorAccountId: actor.accountId, actorEmail: actor.email,
    dependencies: { computeRoute: originalRoute }
  });
  assert.deepEqual(result, {
    status: "changed", outcome: "unchanged", previousTotal: "27.00", newTotal: "27.00", priceDifference: "0.00", paymentLinkResent: false
  });
  const windows = await query<{ due: Date; deadline: Date }>(
    "SELECT payment_due_at AS due, payment_deadline_at AS deadline FROM customer_bookings WHERE id = $1", [saved.id]
  );
  const now = Date.now();
  assert.ok(windows.rows[0].due.getTime() <= now + 60_000, "the pickup is within 24 hours, so the link is due now");
  assert.ok(
    windows.rows[0].deadline.getTime() >= now + 15 * HOUR_MS && windows.rows[0].deadline.getTime() <= now + 19 * HOUR_MS,
    "the payment deadline is three hours before the new pickup"
  );
});
