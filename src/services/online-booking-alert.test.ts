import assert from "node:assert/strict";
import test from "node:test";
import { normaliseAlertEmail } from "./booking-integration-settings";
import { buildOnlineRequestAlertMessage } from "./online-booking-alert";

test("alert address is trimmed, optional and rejected when malformed", () => {
  assert.equal(normaliseAlertEmail("  dispatch@example.test "), "dispatch@example.test");
  assert.equal(normaliseAlertEmail("   "), null);
  assert.throws(() => normaliseAlertEmail("dispatch@"), TypeError);
  assert.throws(() => normaliseAlertEmail("a b@example.test"), TypeError);
});

test("online request alert lists journey, flights and contact without internal IDs", () => {
  const { subject, text } = buildOnlineRequestAlertMessage({
    reference: "RMB-000042",
    returnReference: null,
    serviceDateTime: "20-09-2099 22:45",
    pickup: "Heathrow Airport",
    dropoff: "BH25 0TD",
    flightLine: "Flight: BA249\n",
    customerName: "Alex Example",
    customerEmail: "alex@example.test",
    customerPhone: null,
    quotedTotal: "25.00"
  });
  assert.equal(subject, "New online booking request: RMB-000042");
  assert.match(text, /Booking reference: RMB-000042/);
  assert.match(text, /Flight: BA249/);
  assert.match(text, /Quoted total: GBP 25\.00/);
  assert.doesNotMatch(text, /Return booking/);
  assert.doesNotMatch(text, /\n\n\n/);
});

test("online request alert names both references for a return booking and marks unconfirmed prices", () => {
  const { text } = buildOnlineRequestAlertMessage({
    reference: "RMB-000043", returnReference: "RMB-000044", serviceDateTime: "x", pickup: "A", dropoff: "B",
    flightLine: "", customerName: "C", customerEmail: "c@example.test", customerPhone: "+447700900000", quotedTotal: null
  });
  assert.match(text, /Return booking: RMB-000044/);
  assert.match(text, /Quoted total: not confirmed/);
  assert.match(text, /Customer phone: \+447700900000/);
});
