import assert from "node:assert/strict";
import test from "node:test";
import { liveStatusOverrideTargets } from "./booking-live-status-override";

test("a dispatcher can set only later journey steps, never extras statuses or an earlier step", () => {
  assert.deepEqual(liveStatusOverrideTargets("En route"), [
    "Waiting near pickup", "Arrived at pickup", "Passenger on board", "Journey started",
    "On break", "Resume journey", "Arrived at destination", "Ride finished"
  ]);
  assert.deepEqual(liveStatusOverrideTargets("Arrived at destination"), ["Ride finished"]);
  assert.deepEqual(liveStatusOverrideTargets("Ride finished"), []);
  assert.ok(!liveStatusOverrideTargets(null).includes("Extras payable"));
  assert.ok(!liveStatusOverrideTargets(null).includes("Extras paid"));
  assert.ok(!liveStatusOverrideTargets("Journey started").includes("En route"), "never moves backwards");
});
