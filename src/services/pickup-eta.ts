import { query } from "../database/connection";
import { createGoogleRoutesProvider, type BookingRouteProvider, type RoutePoint } from "./booking-routing";
import { getOperationalBase } from "./dead-mileage";

export type PickupEta = {
  etaAt: string;
  durationSeconds: number;
  origin: "driver-location" | "operational-base";
};

/** Arrival at pickup = the moment the driver reports "En route" plus the drive time from the driver's position. */
export function etaFromRoute(now: Date, durationSeconds: number): string {
  return new Date(now.getTime() + Math.max(0, durationSeconds) * 1000).toISOString();
}

/** Formats an ETA as the local London clock time, for example "14:52". */
export function etaClockText(etaAt: string): string {
  return new Intl.DateTimeFormat("en-GB", {
    timeZone: "Europe/London",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).format(new Date(etaAt));
}

/**
 * Estimates arrival at the pickup. Uses the driver's reported position when available, otherwise the operator's
 * operational base. Returns null when the pickup or origin has no coordinates or routing is unavailable.
 */
export async function calculatePickupEta(input: {
  bookingId: string;
  driverLocation: RoutePoint | null;
  now: Date;
  computeRoute?: BookingRouteProvider;
}): Promise<PickupEta | null> {
  const pickupRow = await query<{ latitude: string | number | null; longitude: string | number | null }>(
    `SELECT latitude, longitude FROM booking_journey_stops
      WHERE booking_id = $1 AND stop_type = 'pickup'
      ORDER BY position ASC LIMIT 1`,
    [input.bookingId]
  );
  const pickup = pickupRow.rows[0];
  if (!pickup || pickup.latitude === null || pickup.longitude === null) return null;
  const pickupPoint = { latitude: Number(pickup.latitude), longitude: Number(pickup.longitude) };

  let origin: RoutePoint | null = input.driverLocation;
  let source: PickupEta["origin"] = "driver-location";
  if (!origin) {
    const base = await getOperationalBase();
    if (!base || base.latitude === null || base.longitude === null) return null;
    origin = { latitude: base.latitude, longitude: base.longitude };
    source = "operational-base";
  }

  const computeRoute = input.computeRoute ?? createGoogleRoutesProvider();
  const route = await computeRoute([origin, pickupPoint], { departureTime: input.now });
  if (route.status !== "resolved") return null;
  return {
    etaAt: etaFromRoute(input.now, route.durationSeconds),
    durationSeconds: route.durationSeconds,
    origin: source
  };
}
