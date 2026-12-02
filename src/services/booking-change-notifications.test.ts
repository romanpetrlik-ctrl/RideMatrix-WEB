import assert from "node:assert/strict";
import test from "node:test";
import {
  formatBookingCustomerChanges,
  recordBookingCustomerChanges
} from "./booking-change-notifications";

test("booking change details render old and new customer-visible values", () => {
  assert.equal(formatBookingCustomerChanges([
    { field: "Booking status", from: "Accepted", to: "Driver assigned" },
    { field: "Vehicle", from: " Not set\n", to: "AB12 CDE" },
    { field: "Driver", from: "Jamie Driver", to: "Jamie Driver" }
  ]), "Booking status:\nPrevious value: Accepted\nNew value: Driver assigned\n\nVehicle:\nPrevious value: Not set\nNew value: AB12 CDE");
});

test("booking changes are audited and queued to the opted-in booking manager atomically", async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client: any = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT reference, passenger_name")) {
        return { rows: [{
          reference: "RMB-000042",
          passenger_name: "Alex Passenger",
          passenger_email: "passenger@example.test",
          booking_manager_name: "Booking Manager",
          booking_manager_email: "manager@example.test",
          notify_booking_manager: true
        }] };
      }
      return { rows: [], rowCount: 1 };
    }
  };

  await recordBookingCustomerChanges(client, {
    bookingId: "booking-42",
    actorId: "admin-1",
    actorEmail: "admin@example.test",
    source: "booking-assignment",
    changes: [{ field: "Vehicle", from: "Not assigned", to: "AB12 CDE" }]
  });

  const audit = calls.find(({ sql }) => sql.includes("INSERT INTO booking_customer_change_audit"));
  const delivery = calls.find(({ sql }) => sql.includes("INSERT INTO booking_delivery_outbox"));
  assert.ok(audit);
  assert.ok(delivery);
  assert.deepEqual(JSON.parse(String(audit.params[3])), [
    { field: "Vehicle", from: "Not assigned", to: "AB12 CDE" }
  ]);
  assert.equal(delivery.params[3], "booking_manager");
  assert.equal(delivery.params[5], "manager@example.test");
  const payload = JSON.parse(String(delivery.params[6]));
  assert.equal(payload.reference, "RMB-000042");
  assert.equal(payload.passengerName, "Booking Manager");
  assert.equal(payload.changes, "Vehicle:\nPrevious value: Not assigned\nNew value: AB12 CDE");
});

test("booking changes remain audited when no customer email is available", async () => {
  const calls: Array<{ sql: string; params: unknown[] }> = [];
  const client: any = {
    async query(sql: string, params: unknown[] = []) {
      calls.push({ sql, params });
      if (sql.includes("SELECT reference, passenger_name")) {
        return { rows: [{
          reference: "RMB-000043",
          passenger_name: "Alex Passenger",
          passenger_email: null,
          booking_manager_name: null,
          booking_manager_email: "manager@example.test",
          notify_booking_manager: false
        }] };
      }
      return { rows: [], rowCount: 1 };
    }
  };

  await recordBookingCustomerChanges(client, {
    bookingId: "booking-43",
    actorId: "admin-1",
    actorEmail: "admin@example.test",
    source: "booking-status",
    changes: [{ field: "Booking status", from: "New", to: "Accepted" }]
  });

  assert.ok(calls.some(({ sql }) => sql.includes("INSERT INTO booking_customer_change_audit")));
  assert.equal(calls.some(({ sql }) => sql.includes("INSERT INTO booking_delivery_outbox")), false);
  assert.ok(calls.some(({ sql }) => sql.includes("booking-change-email-recipient-missing")));
});
