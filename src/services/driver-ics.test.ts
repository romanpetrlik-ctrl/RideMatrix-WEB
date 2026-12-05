import assert from "node:assert/strict";
import test from "node:test";
import { buildDriverIcs } from "./driver-ics";

test("driver ICS event uses the booking reference as UID and the service time in London local time", () => {
  const ics = buildDriverIcs({
    reference: "RMB-000007", serviceDate: "2026-12-06", serviceTime: "11:40",
    pickup: "Bournemouth Airport (BOH)", dropoff: "Lymington SO41 6AE", passengerName: "Richard Macro",
    flightNumber: "FR3949", now: new Date("2026-12-05T10:00:00Z")
  });
  assert.match(ics, /UID:RMB-000007@ridematrix\.local/);
  assert.match(ics, /DTSTART:20261206T114000Z/, "11:40 GMT in December equals 11:40 UTC");
  assert.match(ics, /DESCRIPTION:Passenger: Richard Macro\\nFlight: FR3949/);
  assert.ok(ics.endsWith("END:VCALENDAR\r\n"));
});

test("ICS text escapes separators so addresses cannot break the event", () => {
  const ics = buildDriverIcs({
    reference: "RMB-1", serviceDate: "2026-07-01", serviceTime: "09:00",
    pickup: "Flat 1; Lane, Poole", dropoff: "X", passengerName: "A"
  });
  assert.match(ics, /LOCATION:Flat 1\\; Lane\\, Poole/);
  assert.match(ics, /DTSTART:20260701T080000Z/, "09:00 BST equals 08:00 UTC");
});

test("a rescheduled driver ICS keeps the booking UID and carries the schedule sequence so the calendar entry is replaced", () => {
  const ics = buildDriverIcs({
    reference: "RMB-000042", serviceDate: "2027-03-10", serviceTime: "17:05",
    pickup: "Heathrow Terminal 2", dropoff: "Bournemouth", passengerName: "Alex Passenger",
    sequence: 2, now: new Date("2027-03-09T10:00:00Z")
  });
  assert.match(ics, /^UID:RMB-000042@ridematrix\.local\r$/m);
  assert.match(ics, /^SEQUENCE:2\r$/m);
  assert.match(ics, /^DTSTART:20270310T170500Z\r$/m);
});
