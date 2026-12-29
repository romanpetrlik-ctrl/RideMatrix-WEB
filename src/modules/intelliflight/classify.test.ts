import test from "node:test";
import assert from "node:assert/strict";
import {
  airportIataFromLabel,
  buildFreeBadge,
  buildLicensedBadge,
  classifyFlight,
  isPollDue,
  normaliseFlightNumber,
  pickFlightForAirport,
  planeFinderUrl,
  pollIntervalMinutes,
  type AeroDataBoxFlight
} from "./classify";

function flight(overrides: Partial<AeroDataBoxFlight> & { delay?: number | null; via?: "runway" | "revised" | "predicted" } = {}): AeroDataBoxFlight {
  const { delay = 0, via = "revised", ...rest } = overrides;
  const scheduled = Date.UTC(2026, 11, 26, 9, 35);
  const iso = (ms: number) => ({ utc: new Date(ms).toISOString() });
  const key = via === "runway" ? "runwayTime" : via === "predicted" ? "predictedTime" : "revisedTime";
  return {
    number: "FR 5524",
    status: "Expected",
    arrival: {
      airport: { iata: "BOH" },
      scheduledTime: iso(scheduled),
      ...(delay === null ? {} : { [key]: iso(scheduled + delay * 60000) })
    },
    ...rest
  };
}

test("classifyFlight applies the 15 and 30 minute thresholds", () => {
  assert.equal(classifyFlight(flight({ delay: 0 })).state, "on_time");
  assert.equal(classifyFlight(flight({ delay: -20 })).state, "on_time");
  assert.equal(classifyFlight(flight({ delay: 15 })).state, "on_time");
  assert.equal(classifyFlight(flight({ delay: 16 })).state, "delayed");
  assert.equal(classifyFlight(flight({ delay: 30 })).state, "delayed");
  assert.equal(classifyFlight(flight({ delay: 31 })).state, "very_delayed");
  assert.equal(classifyFlight(flight({ delay: 31 })).delayMinutes, 31);
});

test("classifyFlight prefers runway, then revised, then predicted time", () => {
  const f = flight({ delay: 5, via: "predicted" });
  f.arrival!.runwayTime = { utc: new Date(Date.UTC(2026, 11, 26, 10, 35)).toISOString() };
  f.arrival!.revisedTime = { utc: new Date(Date.UTC(2026, 11, 26, 9, 40)).toISOString() };
  assert.equal(classifyFlight(f).delayMinutes, 60);
  delete f.arrival!.runwayTime;
  assert.equal(classifyFlight(f).delayMinutes, 5);
});

test("classifyFlight handles AeroDataBox UTC strings", () => {
  const f = flight();
  f.arrival!.scheduledTime = { utc: "2026-12-26 09:35Z" };
  f.arrival!.revisedTime = { utc: "2026-12-26 10:00Z" };
  assert.equal(classifyFlight(f).delayMinutes, 25);
});

test("diverted and cancelled override delay", () => {
  assert.equal(classifyFlight(flight({ status: "Diverted", delay: 0 })).state, "diverted");
  assert.equal(classifyFlight(flight({ status: "Canceled", delay: 0 })).state, "cancelled");
});

test("missing data is unknown, never on time or cancelled", () => {
  assert.equal(classifyFlight(flight({ status: "Unknown", delay: null })).state, "unknown");
  assert.equal(classifyFlight(null).state, "unknown");
  assert.equal(classifyFlight({}).state, "unknown");
  assert.equal(classifyFlight(flight({ status: "Unknown", delay: null })).delayMinutes, null);
});

test("flight numbers are normalised and matched by arrival airport", () => {
  assert.equal(normaliseFlightNumber("fr 5524"), "FR5524");
  const list = [
    { ...flight(), arrival: { ...flight().arrival, airport: { iata: "STN" } } },
    flight()
  ];
  assert.equal(pickFlightForAirport(list, "FR5524", "BOH"), list[1]);
  assert.equal(pickFlightForAirport(list, "FR5524", "LGW"), null);
  assert.equal(pickFlightForAirport(list, "LS3624", "BOH"), null);
  assert.equal(pickFlightForAirport({}, "FR5524", "BOH"), null);
});

test("airport code and PlaneFinder link", () => {
  assert.equal(airportIataFromLabel("Bournemouth Airport (BOH) — Hurn"), "BOH");
  assert.equal(airportIataFromLabel("High Street"), null);
  assert.equal(planeFinderUrl("LS3624"), "https://planefinder.net/flight/LS3624");
  assert.equal(planeFinderUrl("???"), "https://planefinder.net/");
});

test("polling is limited to the next 24 hours and gets more frequent", () => {
  assert.equal(pollIntervalMinutes(25 * 60), null);
  assert.equal(pollIntervalMinutes(-300), null);
  assert.equal(pollIntervalMinutes(20 * 60), 180);
  assert.equal(pollIntervalMinutes(6 * 60), 60);
  assert.equal(pollIntervalMinutes(2 * 60), 30);
  assert.equal(pollIntervalMinutes(30), 10);
  const now = new Date("2026-12-26T08:00:00Z");
  assert.equal(isPollDue(30, null, now), true);
  assert.equal(isPollDue(30, new Date(now.getTime() - 5 * 60000), now), false);
  assert.equal(isPollDue(30, new Date(now.getTime() - 10 * 60000), now), true);
  assert.equal(isPollDue(25 * 60, null, now), false);
});

test("badges: free links out, licensed shows state and unknown note", () => {
  const free = buildFreeBadge("LS3624");
  assert.equal(free.mode, "free");
  assert.equal(free.href, "https://planefinder.net/flight/LS3624");
  const unknown = buildLicensedBadge("LS3624", null);
  assert.equal(unknown.cssModifier, "unknown");
  assert.equal(unknown.note, "unknown");
  assert.equal(unknown.href, null);
  assert.equal(buildLicensedBadge("LS3624", { state: "on_time", delayMinutes: 2 }).cssModifier, "on-time");
  assert.equal(buildLicensedBadge("LS3624", { state: "very_delayed", delayMinutes: 45 }).cssModifier, "very-delayed");
  assert.equal(buildLicensedBadge("LS3624", { state: "cancelled", delayMinutes: null }).cssModifier, "cancelled");
});
