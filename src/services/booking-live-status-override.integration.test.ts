import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { initializeDatabase, query } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, type TestDatabaseContext } from "../database/test-helper";
import { airportFeeStore } from "./airport-fees";
import { overrideBookingLiveStatus, resetBookingLiveStatus } from "./booking-live-status-override";
import { createCustomer } from "./customers";
import { EMPTY_FARE_SETTINGS, fareSettingsStore } from "./fare-settings";
import type { BookingRouteProvider } from "./booking-routing";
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
const actor = { accountId: "dispatcher-1", email: "dispatcher@example.test" };
const by = { actorId: actor.accountId, actorEmail: actor.email };
const dependencies = { now: () => new Date(), verifyPlace: async () => ({ status: "unverified" as const }) };
const route: BookingRouteProvider = async () => ({
  status: "resolved", provider: "google-routes", distanceMeters: 16093.44, distanceMiles: "10.000000", durationSeconds: 1500,
  trafficModel: "traffic-aware", path: [], tollsReported: false, zones: [], tunnelCrossings: [], computedAt: new Date().toISOString()
});

before(async () => {
  context = await createTestDatabaseContext("test_live_status_override");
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
  customerId = (await createCustomer({
    givenName: "Morgan", surname: "Manager", email: "morgan@example.test", phone: "+44 7911 123456"
  } as Parameters<typeof createCustomer>[0])).id;
});

after(async () => safeCleanupTestDatabase(context));

/** Creates a booking through the New Booking path, then assigns it the way the dispatcher does. */
async function assignedBooking(status = "Driver assigned") {
  const manager = await getBookingManagerCandidate(customerId);
  assert.ok(manager);
  const draft = readNewBookingDraft({
    customerId, managerName: manager.name, managerPhone: manager.phone, managerEmail: manager.email, passengerIsManager: "yes",
    serviceDate: "2027-03-10", serviceTime: "12:05", vehicleClassKey: "standard_sedan_hatchback", paymentMethod: "invoice",
    pickupKind: "airport", pickupAirportId: airportId, flightNumber: "BA249",
    dropoffKind: "airport", dropoffAirportId: airportId, adults: "2", xlBaggage: "1"
  });
  const reference = await loadPricingReferenceData();
  const { errors, booking } = await validateNewBooking(draft, reference, dependencies, getBookingManagerCandidate);
  assert.deepEqual(errors, []);
  const quote = await quoteNewBooking(booking!, reference, route);
  const saved = await createNewBooking(booking!, quote, {
    ...draft, quotedStatus: "complete", quotedTotal: quote.price.total ?? "", quotedFingerprint: quote.fingerprint
  }, actor, new Date());
  await query("UPDATE customer_bookings SET status = $2, driver_id = 'driver-1' WHERE id = $1", [saved.id, status]);
  return saved.id;
}

test("a dispatcher sets a later journey step with a reason, and the change is audited", async () => {
  const id = await assignedBooking();
  assert.equal(await overrideBookingLiveStatus({ bookingId: id, status: "Arrived at pickup", reason: "  Driver phone flat  ", ...by }), "updated");
  const row = await query<{ live_status: string }>("SELECT live_status FROM customer_bookings WHERE id = $1", [id]);
  assert.equal(row.rows[0].live_status, "Arrived at pickup");
  const audit = await query<{ previous_status: string | null; new_status: string; details: { manualOverride: boolean; reason: string } }>(
    "SELECT previous_status, new_status, details FROM booking_live_status_audit WHERE booking_id = $1", [id]
  );
  assert.equal(audit.rows.length, 1);
  assert.equal(audit.rows[0].new_status, "Arrived at pickup");
  assert.deepEqual(audit.rows[0].details, { manualOverride: true, reason: "Driver phone flat" });
});

test("moving backwards, a missing reason, or an unassigned booking are refused and change nothing", async () => {
  const id = await assignedBooking();
  await overrideBookingLiveStatus({ bookingId: id, status: "Passenger on board", reason: "Set", ...by });
  assert.equal(await overrideBookingLiveStatus({ bookingId: id, status: "En route", reason: "Back", ...by }), "not-changeable");
  assert.equal(await overrideBookingLiveStatus({ bookingId: id, status: "Journey started", reason: " ", ...by }), "reason-required");
  const accepted = await assignedBooking("Accepted");
  assert.equal(await overrideBookingLiveStatus({ bookingId: accepted, status: "En route", reason: "Late", ...by }), "not-changeable");
  const row = await query<{ live_status: string }>("SELECT live_status FROM customer_bookings WHERE id = $1", [id]);
  assert.equal(row.rows[0].live_status, "Passenger on board");
});

test("Ride finished completes the booking, but unpaid extras block it", async () => {
  const blocked = await assignedBooking();
  await query("UPDATE customer_bookings SET extras_description = 'Extra stop', extras_amount = 10, live_status = 'Arrived at destination' WHERE id = $1", [blocked]);
  assert.equal(await overrideBookingLiveStatus({ bookingId: blocked, status: "Ride finished", reason: "Done", ...by }), "not-changeable");

  const id = await assignedBooking();
  await query("UPDATE customer_bookings SET live_status = 'Arrived at destination' WHERE id = $1", [id]);
  assert.equal(await overrideBookingLiveStatus({ bookingId: id, status: "Ride finished", reason: "Phone died at drop-off", ...by }), "updated");
  const row = await query<{ status: string; live_status: string }>("SELECT status, live_status FROM customer_bookings WHERE id = $1", [id]);
  assert.deepEqual(row.rows[0], { status: "Completed", live_status: "Ride finished" });
});

test("a dispatcher resets a mistaken journey step to Not started with a reason, audited, and refuses closed or extras states", async () => {
  const id = await assignedBooking();
  await overrideBookingLiveStatus({ bookingId: id, status: "Arrived at pickup", reason: "Set", ...by });
  assert.equal(await resetBookingLiveStatus({ bookingId: id, reason: "  Wrong step  ", ...by }), "reset");
  const row = await query<{ live_status: string | null }>("SELECT live_status FROM customer_bookings WHERE id = $1", [id]);
  assert.equal(row.rows[0].live_status, null);
  const audit = await query<{ previous_status: string | null; new_status: string | null; details: { reset: boolean; reason: string } }>(
    "SELECT previous_status, new_status, details FROM booking_live_status_audit WHERE booking_id = $1 ORDER BY occurred_at", [id]
  );
  assert.equal(audit.rows.at(-1)?.new_status, null);
  assert.equal(audit.rows.at(-1)?.previous_status, "Arrived at pickup");
  assert.deepEqual(audit.rows.at(-1)?.details, { manualOverride: true, reset: true, reason: "Wrong step" });

  assert.equal(await resetBookingLiveStatus({ bookingId: id, reason: "Again", ...by }), "not-changeable");
  assert.equal(await resetBookingLiveStatus({ bookingId: id, reason: " ", ...by }), "reason-required");

  const extras = await assignedBooking();
  await query("UPDATE customer_bookings SET extras_description = 'Stop', extras_amount = 10, live_status = 'Extras payable' WHERE id = $1", [extras]);
  assert.equal(await resetBookingLiveStatus({ bookingId: extras, reason: "Mistake", ...by }), "not-changeable");

  const done = await assignedBooking();
  await query("UPDATE customer_bookings SET live_status = 'Ride finished' WHERE id = $1", [done]);
  assert.equal(await resetBookingLiveStatus({ bookingId: done, reason: "Mistake", ...by }), "not-changeable");
});

test("a reset queues the apology SMS to the lead passenger only when SMS is enabled", async () => {
  const id = await assignedBooking();
  await overrideBookingLiveStatus({ bookingId: id, status: "En route", reason: "Set", ...by });
  await query("UPDATE sms_settings SET enabled = FALSE WHERE id = 1");
  assert.equal(await resetBookingLiveStatus({ bookingId: id, reason: "Mistake", ...by }), "reset");
  const disabled = await query("SELECT id FROM booking_delivery_outbox WHERE booking_id = $1 AND channel = 'sms' AND payload->>'correction' = 'true'", [id]);
  assert.equal(disabled.rows.length, 0);

  const enabledId = await assignedBooking();
  await overrideBookingLiveStatus({ bookingId: enabledId, status: "En route", reason: "Set", ...by });
  await query("UPDATE sms_settings SET enabled = TRUE WHERE id = 1");
  assert.equal(await resetBookingLiveStatus({ bookingId: enabledId, reason: "Mistake", ...by }), "reset");
  await query("UPDATE sms_settings SET enabled = FALSE WHERE id = 1");
  const queued = await query<{ recipient_contact: string; payload: { customerName: string; operatorName: string } }>(
    "SELECT recipient_contact, payload FROM booking_delivery_outbox WHERE booking_id = $1 AND channel = 'sms' AND payload->>'correction' = 'true'",
    [enabledId]
  );
  assert.equal(queued.rows.length, 1);
  assert.equal(queued.rows[0].recipient_contact, "447911123456");
  assert.equal(queued.rows[0].payload.customerName, "Morgan");
});
