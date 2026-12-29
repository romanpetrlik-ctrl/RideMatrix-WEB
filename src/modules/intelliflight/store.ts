import { query as defaultQuery } from "../../database/connection";
import type { FlightBadgeRequest } from "../registry";
import type { AeroDataBoxClient } from "./aerodatabox-client";
import {
  airportIataFromLabel,
  classifyFlight,
  isPollDue,
  normaliseFlightNumber,
  pickFlightForAirport,
  type FlightState
} from "./classify";

export const INTELLIFLIGHT_MAX_CALLS_PER_RUN = 60;

export type QueryFn = (text: string, params?: unknown[]) => Promise<{ rows: any[] }>;

export type CachedFlightStatus = { state: FlightState; delayMinutes: number | null; fetchedAt: Date };

export function cacheKey(flightNumber: string, flightDate: string, airportIata: string): string {
  return `${normaliseFlightNumber(flightNumber)}|${flightDate}|${airportIata.toUpperCase()}`;
}

/** Cached statuses for the operator, keyed by cacheKey(). Never calls the API. */
export async function loadCachedStatuses(
  operatorId: string,
  requests: FlightBadgeRequest[],
  run: QueryFn = defaultQuery
): Promise<Map<string, CachedFlightStatus>> {
  const wanted = requests.filter((request) => airportIataFromLabel(request.pickupAirportLabel));
  const result = new Map<string, CachedFlightStatus>();
  if (wanted.length === 0) return result;
  const rows = await run(
    `SELECT flight_number, flight_date, arrival_iata, state, delay_minutes, fetched_at
       FROM intelliflight_flight_status
      WHERE operator_id = $1 AND flight_date = ANY($2::text[]) AND flight_number = ANY($3::text[])`,
    [operatorId, [...new Set(wanted.map((r) => r.serviceDate))], [...new Set(wanted.map((r) => normaliseFlightNumber(r.flightNumber)))]]
  );
  for (const row of rows.rows) {
    result.set(cacheKey(row.flight_number, row.flight_date, row.arrival_iata), {
      state: row.state,
      delayMinutes: row.delay_minutes,
      fetchedAt: new Date(row.fetched_at)
    });
  }
  return result;
}

type Candidate = {
  flightNumber: string;
  flightDate: string;
  iata: string;
  minutesToPickup: number;
  fetchedAt: Date | null;
};

async function loadCandidates(operatorId: string, now: Date, run: QueryFn): Promise<Candidate[]> {
  const rows = await run(
    `SELECT b.flight_number, b.service_date, b.service_time, stop.label,
            EXTRACT(EPOCH FROM (
              ((b.service_date::date + COALESCE(b.service_time, '00:00')::time)
                AT TIME ZONE COALESCE(b.service_timezone, 'Europe/London')) - $1::timestamptz)) / 60 AS minutes_to_pickup
       FROM customer_bookings b
       JOIN LATERAL (
         SELECT label, location_kind FROM booking_journey_stops
          WHERE booking_id = b.id AND stop_type = 'pickup' ORDER BY position ASC LIMIT 1
       ) stop ON stop.location_kind = 'airport'
      WHERE b.flight_number IS NOT NULL AND b.archived_at IS NULL
        AND b.status IN ('New', 'Under availability review', 'Accepted', 'Driver assigned')
        AND b.service_date IN ($2, $3)`,
    [now.toISOString(), now.toISOString().slice(0, 10), new Date(now.getTime() + 86400000).toISOString().slice(0, 10)]
  );
  const seen = new Map<string, Candidate>();
  for (const row of rows.rows) {
    const iata = airportIataFromLabel(row.label);
    const minutes = Number(row.minutes_to_pickup);
    if (!iata || !Number.isFinite(minutes)) continue;
    const key = cacheKey(row.flight_number, row.service_date, iata);
    const existing = seen.get(key);
    // Several bookings can share a flight: poll by the earliest pickup.
    if (!existing || minutes < existing.minutesToPickup) {
      seen.set(key, { flightNumber: normaliseFlightNumber(row.flight_number), flightDate: row.service_date, iata, minutesToPickup: minutes, fetchedAt: null });
    }
  }
  const candidates = [...seen.values()];
  if (candidates.length === 0) return candidates;
  const cached = await run(
    `SELECT flight_number, flight_date, arrival_iata, fetched_at FROM intelliflight_flight_status
      WHERE operator_id = $1 AND flight_date = ANY($2::text[])`,
    [operatorId, [...new Set(candidates.map((c) => c.flightDate))]]
  );
  const fetchedAt = new Map<string, Date>(
    cached.rows.map((row: any) => [cacheKey(row.flight_number, row.flight_date, row.arrival_iata), new Date(row.fetched_at)])
  );
  for (const candidate of candidates) candidate.fetchedAt = fetchedAt.get(cacheKey(candidate.flightNumber, candidate.flightDate, candidate.iata)) ?? null;
  return candidates;
}

/**
 * Polls AeroDataBox for airport pickups in the next ~24 hours that are due for a refresh. Every API call is
 * logged in intelliflight_api_usage per operator. Errors degrade to "unknown" and never throw.
 */
export async function refreshFlightStatuses(input: {
  operatorId: string;
  client: AeroDataBoxClient;
  now?: Date;
  run?: QueryFn;
  maxCalls?: number;
}): Promise<{ polled: number; failed: number }> {
  const now = input.now ?? new Date();
  const run = input.run ?? defaultQuery;
  const candidates = (await loadCandidates(input.operatorId, now, run))
    .filter((candidate) => isPollDue(candidate.minutesToPickup, candidate.fetchedAt, now))
    .sort((a, b) => a.minutesToPickup - b.minutesToPickup)
    .slice(0, input.maxCalls ?? INTELLIFLIGHT_MAX_CALLS_PER_RUN);
  let failed = 0;
  for (const candidate of candidates) {
    let outcome: "ok" | "no_data" | "error" = "ok";
    let errorMessage: string | null = null;
    let classification = classifyFlight(null);
    let providerStatus: string | null = null;
    try {
      const flights = await input.client.flightStatus(candidate.flightNumber, candidate.flightDate);
      const flight = pickFlightForAirport(flights, candidate.flightNumber, candidate.iata);
      if (!flight) outcome = "no_data";
      classification = classifyFlight(flight);
      providerStatus = flight?.status ?? null;
    } catch (error) {
      outcome = "error";
      failed += 1;
      errorMessage = (error instanceof Error ? error.message : "Request failed").slice(0, 300);
    }
    try {
      await run(
        `INSERT INTO intelliflight_api_usage (operator_id, called_at, flight_number, flight_date, outcome)
         VALUES ($1, $2, $3, $4, $5)`,
        [input.operatorId, now.toISOString(), candidate.flightNumber, candidate.flightDate, outcome]
      );
      if (outcome === "error") {
        // Keep any earlier status; fetched_at moves forward so a failing flight is not retried every run.
        await run(
          `INSERT INTO intelliflight_flight_status
             (operator_id, flight_number, flight_date, arrival_iata, state, last_error, fetched_at)
           VALUES ($1, $2, $3, $4, 'unknown', $5, $6)
           ON CONFLICT (operator_id, flight_number, flight_date, arrival_iata)
           DO UPDATE SET last_error = EXCLUDED.last_error, fetched_at = EXCLUDED.fetched_at`,
          [input.operatorId, candidate.flightNumber, candidate.flightDate, candidate.iata, errorMessage, now.toISOString()]
        );
      } else {
        await run(
          `INSERT INTO intelliflight_flight_status
             (operator_id, flight_number, flight_date, arrival_iata, state, provider_status, delay_minutes,
              scheduled_arrival, best_arrival, last_error, fetched_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, NULL, $10)
           ON CONFLICT (operator_id, flight_number, flight_date, arrival_iata)
           DO UPDATE SET state = EXCLUDED.state, provider_status = EXCLUDED.provider_status,
             delay_minutes = EXCLUDED.delay_minutes, scheduled_arrival = EXCLUDED.scheduled_arrival,
             best_arrival = EXCLUDED.best_arrival, last_error = NULL, fetched_at = EXCLUDED.fetched_at`,
          [
            input.operatorId, candidate.flightNumber, candidate.flightDate, candidate.iata, classification.state,
            providerStatus, classification.delayMinutes, classification.scheduledArrival?.toISOString() ?? null,
            classification.bestArrival?.toISOString() ?? null, now.toISOString()
          ]
        );
      }
    } catch (error) {
      failed += 1;
      console.error("[intelliflight] Could not store flight status:", error);
    }
  }
  return { polled: candidates.length, failed };
}
