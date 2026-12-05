import assert from "node:assert/strict";
import test from "node:test";
import { isServiceTimeChangeable, scheduleEventKey } from "./booking-schedule";

test("a pickup time can be changed until the driver starts the journey, and never for a closed or archived booking", () => {
  const open = { status: "Driver assigned", archived_at: null, live_status: null };
  assert.equal(isServiceTimeChangeable(open), true);
  assert.equal(isServiceTimeChangeable({ ...open, status: "Accepted" }), true);
  assert.equal(isServiceTimeChangeable({ ...open, status: "Completed" }), false);
  assert.equal(isServiceTimeChangeable({ ...open, status: "Cancelled" }), false);
  assert.equal(isServiceTimeChangeable({ ...open, status: "No Show" }), false);
  assert.equal(isServiceTimeChangeable({ ...open, archived_at: "2027-03-01T00:00:00Z" }), false);
  assert.equal(isServiceTimeChangeable({ ...open, live_status: "En route" }), false);
});

test("the original schedule keeps the empty event key so queued messages still match, and each later change gets its own key", () => {
  assert.equal(scheduleEventKey(0), "");
  assert.equal(scheduleEventKey(1), "schedule-1");
  assert.equal(scheduleEventKey(2), "schedule-2");
});
