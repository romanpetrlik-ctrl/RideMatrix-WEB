/** Pure IntelliFlight logic: flight status classification and AeroDataBox payload helpers. No I/O here. */
import type { FlightBadgeView } from "../registry";

export const INTELLIFLIGHT_DELAYED_MINUTES = 15;
export const INTELLIFLIGHT_VERY_DELAYED_MINUTES = 30;

export const FLIGHT_STATES = ["on_time", "delayed", "very_delayed", "diverted", "cancelled", "unknown"] as const;
export type FlightState = (typeof FLIGHT_STATES)[number];

export type AeroDataBoxTime = { utc?: string | null; local?: string | null } | null | undefined;

export type AeroDataBoxFlight = {
  number?: string | null;
  status?: string | null;
  arrival?: {
    airport?: { iata?: string | null; icao?: string | null; name?: string | null } | null;
    scheduledTime?: AeroDataBoxTime;
    revisedTime?: AeroDataBoxTime;
    predictedTime?: AeroDataBoxTime;
    runwayTime?: AeroDataBoxTime;
  } | null;
};

export type FlightClassification = {
  state: FlightState;
  delayMinutes: number | null;
  scheduledArrival: Date | null;
  bestArrival: Date | null;
};

function parseTime(value: AeroDataBoxTime): Date | null {
  const raw = value?.utc ?? null;
  if (!raw) return null;
  // AeroDataBox UTC strings look like "2026-12-26 09:35Z"; normalise to ISO.
  const date = new Date(raw.includes("T") ? raw : raw.replace(" ", "T"));
  return Number.isNaN(date.getTime()) ? null : date;
}

/** "FR 5524" and "fr5524" both become "FR5524". */
export function normaliseFlightNumber(value: string | null | undefined): string {
  return String(value ?? "").replace(/\s+/g, "").toUpperCase();
}

/**
 * Classifies the arrival of a flight. Missing data is never treated as on time:
 * status "Unknown" or a missing actual/estimated time yields "unknown", never "cancelled".
 */
export function classifyFlight(flight: AeroDataBoxFlight | null | undefined): FlightClassification {
  const arrival = flight?.arrival;
  const scheduledArrival = parseTime(arrival?.scheduledTime);
  const bestArrival = parseTime(arrival?.runwayTime) ?? parseTime(arrival?.revisedTime) ?? parseTime(arrival?.predictedTime);
  const status = String(flight?.status ?? "").trim().toLowerCase();
  const delayMinutes = scheduledArrival && bestArrival
    ? Math.round((bestArrival.getTime() - scheduledArrival.getTime()) / 60000)
    : null;
  const result = (state: FlightState): FlightClassification => ({ state, delayMinutes, scheduledArrival, bestArrival });

  if (status === "canceled" || status === "cancelled") return result("cancelled");
  if (status === "diverted") return result("diverted");
  if (delayMinutes === null) return result("unknown");
  if (delayMinutes > INTELLIFLIGHT_VERY_DELAYED_MINUTES) return result("very_delayed");
  if (delayMinutes > INTELLIFLIGHT_DELAYED_MINUTES) return result("delayed");
  return result("on_time");
}

/** Picks the response entry for the booking's flight that lands at the pickup airport. */
export function pickFlightForAirport(
  flights: unknown,
  flightNumber: string,
  airportIata: string | null
): AeroDataBoxFlight | null {
  if (!Array.isArray(flights) || !airportIata) return null;
  const wantedNumber = normaliseFlightNumber(flightNumber);
  const wantedAirport = airportIata.toUpperCase();
  const match = (flights as AeroDataBoxFlight[]).find((flight) =>
    flight && normaliseFlightNumber(flight.number) === wantedNumber &&
    String(flight.arrival?.airport?.iata ?? "").toUpperCase() === wantedAirport
  );
  return match ?? null;
}

/** Managed airport labels contain the IATA code in brackets, e.g. "Bournemouth Airport (BOH)". */
export function airportIataFromLabel(label: string | null | undefined): string | null {
  const match = /\(([A-Za-z]{3})\)/.exec(String(label ?? ""));
  return match ? match[1].toUpperCase() : null;
}

export function planeFinderUrl(flightNumber: string): string {
  const number = normaliseFlightNumber(flightNumber);
  return /^[A-Z0-9]{2,8}$/.test(number)
    ? `https://planefinder.net/flight/${encodeURIComponent(number)}`
    : "https://planefinder.net/";
}

/**
 * Minutes between polls for a booking whose pickup is `minutesToPickup` away. Null means do not poll
 * (more than 24 hours ahead, or long past). Closer to arrival gives fresher data.
 */
export function pollIntervalMinutes(minutesToPickup: number): number | null {
  if (minutesToPickup > 24 * 60 || minutesToPickup < -120) return null;
  if (minutesToPickup > 12 * 60) return 180;
  if (minutesToPickup > 4 * 60) return 60;
  if (minutesToPickup > 90) return 30;
  return 10;
}

export function isPollDue(minutesToPickup: number, fetchedAt: Date | null, now: Date): boolean {
  const interval = pollIntervalMinutes(minutesToPickup);
  if (interval === null) return false;
  return !fetchedAt || now.getTime() - fetchedAt.getTime() >= interval * 60000;
}

const STATE_TITLES: Record<FlightState, string> = {
  on_time: "On time",
  delayed: "Delayed more than 15 minutes",
  very_delayed: "Delayed more than 30 minutes",
  diverted: "Diverted",
  cancelled: "Cancelled",
  unknown: "No live data for this flight yet"
};

export function buildFreeBadge(flightNumber: string): FlightBadgeView {
  return {
    mode: "free", cssModifier: "free", label: flightNumber, note: null,
    title: "Track this flight on Plane Finder", href: planeFinderUrl(flightNumber)
  };
}

export function buildLicensedBadge(
  flightNumber: string,
  status: { state: FlightState; delayMinutes: number | null } | null
): FlightBadgeView {
  const state = status?.state ?? "unknown";
  const delayed = state === "delayed" || state === "very_delayed";
  return {
    mode: "licensed",
    cssModifier: state.replace("_", "-"),
    label: flightNumber,
    note: state === "unknown" ? "unknown" : delayed && status?.delayMinutes != null ? `+${status.delayMinutes} min` : null,
    title: STATE_TITLES[state],
    href: null
  };
}
