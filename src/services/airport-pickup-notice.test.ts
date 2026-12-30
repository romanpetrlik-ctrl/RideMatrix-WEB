import assert from "node:assert/strict";
import test from "node:test";
import { airportPickupWaitNotice } from "./airport-pickup-notice";

test("allowance adds deferred minutes only when deferral is enabled", () => {
  assert.match(airportPickupWaitNotice({ pickupDeferredEnabled: true, pickupDeferredMinutes: 30, pickupFeeCoveredMinutes: 15 }) ?? "", /up to 45 minutes/);
  assert.match(airportPickupWaitNotice({ pickupDeferredEnabled: false, pickupDeferredMinutes: 30, pickupFeeCoveredMinutes: 15 }) ?? "", /up to 15 minutes/);
});

test("no notice is written when the airport has no waiting allowance", () => {
  assert.equal(airportPickupWaitNotice({ pickupDeferredEnabled: false, pickupDeferredMinutes: null, pickupFeeCoveredMinutes: null }), null);
});
