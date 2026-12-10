import assert from "node:assert/strict";
import test from "node:test";
import { allowedDriverStatuses, isAllowedDriverStatusTransition, navigationUrl, reportDriverNoShow } from "./driver-bookings";

test("driver live statuses follow the ordered journey workflow", () => {
  assert.equal(isAllowedDriverStatusTransition(null, "En route"), true);
  assert.equal(isAllowedDriverStatusTransition("En route", "Waiting near pickup"), true);
  assert.equal(isAllowedDriverStatusTransition("Waiting near pickup", "Arrived at pickup"), true);
  assert.equal(isAllowedDriverStatusTransition("Arrived at pickup", "Passenger on board"), true);
  assert.equal(isAllowedDriverStatusTransition("Journey started", "On break"), true);
  assert.equal(isAllowedDriverStatusTransition("On break", "Resume journey"), true);
  assert.equal(isAllowedDriverStatusTransition("Arrived at destination", "Extras payable"), true);
  assert.equal(isAllowedDriverStatusTransition("Extras payable", "Extras paid"), true);
  assert.equal(isAllowedDriverStatusTransition("Extras paid", "Ride finished"), true);
});

test("driver live statuses cannot skip required steps or resume a finished ride", () => {
  assert.equal(isAllowedDriverStatusTransition(null, "Arrived at pickup"), false);
  assert.equal(isAllowedDriverStatusTransition("En route", "Passenger on board"), false);
  assert.equal(isAllowedDriverStatusTransition("On break", "Arrived at destination"), false);
  assert.equal(isAllowedDriverStatusTransition("Extras payable", "Ride finished"), false);
  assert.equal(isAllowedDriverStatusTransition("Ride finished", "Journey started"), false);
});

test("driver status choices offer only the next allowed statuses", () => {
  assert.deepEqual(allowedDriverStatuses(null), ["En route"]);
  assert.deepEqual(allowedDriverStatuses("En route"), ["Waiting near pickup", "Arrived at pickup"]);
  assert.deepEqual(allowedDriverStatuses("Arrived at destination"), ["Extras payable", "Ride finished"]);
  assert.deepEqual(allowedDriverStatuses("Ride finished"), []);
  assert.deepEqual(allowedDriverStatuses("unknown"), []);
});

test("a driver no show needs a note, and is refused before any database work when the note is blank", async () => {
  assert.equal(await reportDriverNoShow({ bookingId: "b", driverId: "d", actorEmail: "d@example.test", note: "   " }), "note-required");
  assert.equal(await reportDriverNoShow({ bookingId: "b", driverId: "d", actorEmail: "d@example.test", note: "x".repeat(2001) }), "note-required");
});

test("navigation links use verified coordinates and fall back to the address text", () => {
  const verified = navigationUrl({ label: "Heathrow T2", latitude: 51.47, longitude: -0.49 });
  assert.equal(verified, "https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=51.47%2C-0.49");
  const address = navigationUrl({ label: "1 High Street, Poole", latitude: null, longitude: null });
  assert.equal(address, "https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=1%20High%20Street%2C%20Poole");
});
