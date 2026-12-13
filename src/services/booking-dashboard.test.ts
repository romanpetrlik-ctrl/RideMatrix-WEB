import assert from "node:assert/strict";
import test from "node:test";
import { changeBookingStatus, compactStop, passengerPhoneContact } from "./booking-dashboard";

test("passenger phone contact gives call, WhatsApp and copy values in E.164 form", () => {
  assert.deepEqual(passengerPhoneContact("+420 555 666 777"), {
    display: "+420 555 666 777",
    telHref: "tel:+420555666777",
    whatsAppHref: "https://wa.me/420555666777",
    copyValue: "+420555666777"
  });
});

test("passenger phone contact keeps an unparseable number copyable without call or WhatsApp links", () => {
  assert.deepEqual(passengerPhoneContact("12"), {
    display: "12",
    telHref: null,
    whatsAppHref: null,
    copyValue: "12"
  });
  assert.equal(passengerPhoneContact("  "), null);
});

test("booking list shows airport name for airport stops and town with postcode otherwise", () => {
  assert.equal(compactStop("Bournemouth Airport (BOH) — Premium Car Park 1, Christchurch, UK", "airport"), "Bournemouth Airport (BOH)");
  assert.equal(compactStop("2, Sway, Lymington SO41 6AE, UK", "address"), "Lymington SO41 6AE");
  assert.equal(compactStop("Old Christchurch Road, Bournemouth BH1 4RS, UK", "address"), "Bournemouth BH1 4RS");
  assert.equal(compactStop("Premium Car Park 1, Christchurch, UK", "address"), "Christchurch");
});

test("cancelling an assigned booking releases its driver and vehicle in the same transaction", async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client: any = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT status, archived_at, service_date, driver_id, vehicle_id")) {
        return { rows: [{ status: "Accepted", archived_at: null, service_date: "2026-07-01", driver_id: "driver-1", vehicle_id: "vehicle-1" }] };
      }
      if (sql.includes("SELECT b.operator_id, b.driver_id")) {
        return { rows: [{
          operator_id: "operator-1", driver_id: "driver-1", vehicle_id: "vehicle-1",
          driver_name: "Jamie Driver", vehicle_registration: "AB12 CDE"
        }] };
      }
      if (sql.includes("SELECT reference, passenger_name")) {
        return { rows: [{
          reference: "RMB-000001",
          passenger_name: "Alex Passenger",
          passenger_email: "passenger@example.test",
          booking_manager_name: null,
          booking_manager_email: null,
          notify_booking_manager: false
        }] };
      }
      return { rows: [], rowCount: 1 };
    }
  };

  const result = await changeBookingStatus({
    bookingId: "booking-1",
    status: "Cancelled",
    reason: "Customer requested cancellation",
    actorId: "admin-1",
    actorEmail: "admin@example.test",
    now: new Date("2026-07-01T10:00:00.000Z")
  }, client);

  assert.equal(result, "updated");
  assert.ok(calls.some(({ sql, params }) =>
    sql.includes("UPDATE customer_bookings") && sql.includes("assignment_review_required=$6") && params[5] === false
  ));
  assert.ok(calls.some(({ sql }) => sql.includes("'vehicle_unassigned'")));
  assert.ok(calls.some(({ sql }) => sql.includes("UPDATE customer_bookings SET status = $2")));
  assert.ok(calls.some(({ sql, params }) =>
    sql.includes("INSERT INTO booking_status_audit") && params.includes("Customer requested cancellation")
  ));
  const changeAudit = calls.find(({ sql }) => sql.includes("INSERT INTO booking_customer_change_audit"));
  const changeEmail = calls.find(({ sql }) => sql.includes("INSERT INTO booking_delivery_outbox"));
  assert.ok(changeAudit);
  assert.ok(changeEmail);
  assert.deepEqual(JSON.parse(String(changeAudit.params[3])), [
    { field: "Booking status", from: "Accepted", to: "Cancelled" }
  ]);
  assert.equal(changeEmail.params[5], "passenger@example.test");
  assert.equal(JSON.parse(String(changeEmail.params[6])).changes, "Booking status:\nPrevious value: Accepted\nNew value: Cancelled");
});

test("completed and cancelled bookings cannot be moved to another workflow status", async () => {
  for (const status of ["Cancelled", "Completed", "No Show"]) {
    const client: any = {
      async query(sql: string) {
        if (sql.includes("SELECT status, archived_at, service_date, driver_id, vehicle_id")) {
          return { rows: [{ status, archived_at: null, service_date: "2026-07-01", driver_id: null, vehicle_id: null }] };
        }
        return { rows: [], rowCount: 0 };
      }
    };
    assert.equal(await changeBookingStatus({
      bookingId: "booking-terminal",
      status: "Accepted",
      actorId: "admin-1",
      actorEmail: "admin@example.test"
    }, client), "not-changeable");
  }
});

test("marking an assigned booking as no show releases its driver and vehicle", async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client: any = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT status, archived_at, service_date, driver_id, vehicle_id")) {
        return { rows: [{ status: "Accepted", archived_at: null, service_date: "2026-07-01", driver_id: "driver-1", vehicle_id: "vehicle-1" }] };
      }
      if (sql.includes("SELECT b.operator_id, b.driver_id")) {
        return { rows: [{
          operator_id: "operator-1", driver_id: "driver-1", vehicle_id: "vehicle-1",
          driver_name: "Jamie Driver", vehicle_registration: "AB12 CDE"
        }] };
      }
      return { rows: [], rowCount: 1 };
    }
  };
  assert.equal(await changeBookingStatus({
    bookingId: "booking-no-show",
    status: "No Show",
    actorId: "admin-1",
    actorEmail: "admin@example.test"
  }, client), "updated");
  assert.ok(calls.some(({ sql, params }) =>
    sql.includes("UPDATE customer_bookings")
      && sql.includes("assignment_review_required=$6")
      && params[5] === false
      && params.includes("Booking marked as no show.")
  ));
  assert.ok(calls.some(({ sql, params }) =>
    sql.includes("INSERT INTO booking_status_audit") && params.includes("No Show")
  ));
});

test("future bookings cannot be marked no show", async () => {
  const client: any = {
    async query(sql: string) {
      if (sql.includes("SELECT status, archived_at, service_date, driver_id, vehicle_id")) {
        return { rows: [{
          status: "Accepted",
          archived_at: null,
          service_date: "2026-07-02",
          driver_id: null,
          vehicle_id: null
        }] };
      }
      return { rows: [], rowCount: 0 };
    }
  };
  assert.equal(await changeBookingStatus({
    bookingId: "future-booking",
    status: "No Show",
    actorId: "admin-1",
    actorEmail: "admin@example.test",
    now: new Date("2026-07-01T10:00:00.000Z")
  }, client), "not-changeable");
});
