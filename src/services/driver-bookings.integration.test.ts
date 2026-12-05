import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { initializeDatabase, query } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, type TestDatabaseContext } from "../database/test-helper";
import { changeBookingStatus, listBookingDashboard } from "./booking-dashboard";
import { createCustomer } from "./customers";
import { updateDriverBookingStatus } from "./driver-bookings";

const DRIVER_ID = "driver-finish-test";
const DRIVER_EMAIL = "driver@example.com";
const DISPATCHER_EMAIL = "dispatch@example.com";
const NOW = new Date("2026-12-05T16:00:00Z");
const SERVICE_DATE = "2026-12-05";

let context: TestDatabaseContext | undefined;
let customerId: string;

before(async () => {
  context = await createTestDatabaseContext("test_driver_ride_finished");
  await context.createAuthTables();
  await initializeDatabase();
  customerId = (await createCustomer({ givenName: "Ride", surname: "Passenger", email: "passenger@example.com", phone: null })).id;
});
after(async () => safeCleanupTestDatabase(context));

async function insertBooking(input: {
  id: string;
  status: string;
  liveStatus: string | null;
  extrasAmount?: string;
  extrasPaidAt?: string;
}): Promise<void> {
  await query(
    `INSERT INTO customer_bookings
      (id, customer_id, reference, service_date, service_time, pickup, dropoff, status, driver_id,
       live_status, extras_description, extras_amount, extras_paid_at, passenger_name, passenger_email, created_at)
     VALUES ($1, $2, $3, $4, '15:00', 'Office', 'Station', $5, $6, $7, $8, $9, $10, 'Ride Passenger',
             'passenger@example.com', CURRENT_TIMESTAMP::text)`,
    [input.id, customerId, input.id.toUpperCase(), SERVICE_DATE, input.status, DRIVER_ID, input.liveStatus,
      input.extrasAmount ? "Parking" : null, input.extrasAmount ?? null, input.extrasPaidAt ?? null]
  );
}

async function bookingState(id: string): Promise<{ status: string; live_status: string | null }> {
  return (await query<{ status: string; live_status: string | null }>(
    "SELECT status, live_status FROM customer_bookings WHERE id = $1", [id]
  )).rows[0];
}

async function listedIds(view: "today" | "upcoming" | "finished"): Promise<string[]> {
  return (await listBookingDashboard(view, "", NOW)).map((booking) => booking.id);
}

test("finishing a ride completes the booking, removes it from the live board and sends no customer email", async () => {
  await insertBooking({ id: "finish-ride", status: "Driver assigned", liveStatus: "Arrived at destination" });
  assert.ok((await listedIds("today")).includes("finish-ride"));

  const result = await updateDriverBookingStatus({
    bookingId: "finish-ride", driverId: DRIVER_ID, actorEmail: DRIVER_EMAIL, status: "Ride finished", now: NOW
  });
  assert.equal(result, "updated");
  assert.deepEqual(await bookingState("finish-ride"), { status: "Completed", live_status: "Ride finished" });

  const statusAudit = await query<{ previous_status: string; new_status: string; actor_user_id: string; reason: string }>(
    "SELECT previous_status, new_status, actor_user_id, reason FROM booking_status_audit WHERE booking_id = $1",
    ["finish-ride"]
  );
  assert.deepEqual(statusAudit.rows, [{
    previous_status: "Driver assigned", new_status: "Completed", actor_user_id: DRIVER_ID, reason: "Ride finished by the driver."
  }]);
  const customerAudit = await query("SELECT source FROM booking_customer_change_audit WHERE booking_id = $1", ["finish-ride"]);
  assert.deepEqual(customerAudit.rows.map((row) => row.source), ["booking-status"]);
  const changedEmails = await query(
    "SELECT id FROM booking_delivery_outbox WHERE booking_id = $1 AND event_type = 'booking_changed'", ["finish-ride"]
  );
  assert.equal(changedEmails.rowCount, 0);

  assert.ok(!(await listedIds("today")).includes("finish-ride"));
  assert.ok(!(await listedIds("upcoming")).includes("finish-ride"));
  assert.ok((await listedIds("finished")).includes("finish-ride"));
});

test("a ride with extras completes only after the extras are paid", async () => {
  await insertBooking({ id: "extras-unpaid", status: "Driver assigned", liveStatus: "Extras payable", extrasAmount: "10.00" });
  assert.equal(await updateDriverBookingStatus({
    bookingId: "extras-unpaid", driverId: DRIVER_ID, actorEmail: DRIVER_EMAIL, status: "Ride finished", now: NOW
  }), "not-changeable");
  assert.deepEqual(await bookingState("extras-unpaid"), { status: "Driver assigned", live_status: "Extras payable" });

  await insertBooking({
    id: "extras-paid", status: "Driver assigned", liveStatus: "Extras paid", extrasAmount: "10.00",
    extrasPaidAt: "2026-12-05T15:50:00.000Z"
  });
  assert.equal(await updateDriverBookingStatus({
    bookingId: "extras-paid", driverId: DRIVER_ID, actorEmail: DRIVER_EMAIL, status: "Ride finished", now: NOW
  }), "updated");
  assert.equal((await bookingState("extras-paid")).status, "Completed");
});

test("a booking already marked Ride finished stays open for the dispatcher, whose completion still emails the customer", async () => {
  await insertBooking({ id: "legacy-finished", status: "Driver assigned", liveStatus: "Ride finished" });
  assert.ok((await listedIds("today")).includes("legacy-finished"));

  const result = await changeBookingStatus({
    bookingId: "legacy-finished", status: "Completed", actorId: "dispatcher-account", actorEmail: DISPATCHER_EMAIL
  });
  assert.equal(result, "updated");
  const changedEmails = await query(
    "SELECT id FROM booking_delivery_outbox WHERE booking_id = $1 AND event_type = 'booking_changed'", ["legacy-finished"]
  );
  assert.equal(changedEmails.rowCount, 1);
});
