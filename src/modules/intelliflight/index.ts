/** IntelliFlight module entry point. The core only talks to this module through ../registry. */
import { currentOperatorId, isModuleEnabled } from "../entitlements";
import { registerModule, type AppModule, type FlightBadgeExtension } from "../registry";
import { createAeroDataBoxClientFromEnv, type AeroDataBoxClient } from "./aerodatabox-client";
import { buildFreeBadge, buildLicensedBadge, airportIataFromLabel } from "./classify";
import { cacheKey, loadCachedStatuses, refreshFlightStatuses, type CachedFlightStatus } from "./store";

export const INTELLIFLIGHT_MODULE_KEY = "intelliflight";

export { aeroDataBoxCredentials } from "./aerodatabox-client";

export type IntelliFlightDeps = {
  operatorId?: () => Promise<string | null>;
  isEnabled?: (operatorId: string | null) => Promise<boolean>;
  client?: () => AeroDataBoxClient | null;
};

export function createIntelliFlightModule(deps: IntelliFlightDeps = {}): AppModule {
  const operatorId = deps.operatorId ?? currentOperatorId;
  const isEnabled = deps.isEnabled ?? ((id: string | null) => isModuleEnabled(id, INTELLIFLIGHT_MODULE_KEY));
  const makeClient = deps.client ?? (() => createAeroDataBoxClientFromEnv());

  const flightBadges: FlightBadgeExtension = async (requests) => {
    const views = new Map<string, ReturnType<typeof buildFreeBadge>>();
    const operator = await operatorId();
    // Free mode: no licence, no AeroDataBox involvement at all.
    if (!operator || !(await isEnabled(operator))) {
      for (const request of requests) views.set(request.bookingId, buildFreeBadge(request.flightNumber));
      return views;
    }
    let cached = new Map<string, CachedFlightStatus>();
    try {
      cached = await loadCachedStatuses(operator, requests);
    } catch (error) {
      console.error("[intelliflight] Could not read cached flight statuses:", error);
    }
    for (const request of requests) {
      const iata = airportIataFromLabel(request.pickupAirportLabel);
      const status = iata ? cached.get(cacheKey(request.flightNumber, request.serviceDate, iata)) ?? null : null;
      views.set(request.bookingId, buildLicensedBadge(request.flightNumber, status));
    }
    return views;
  };

  return {
    key: INTELLIFLIGHT_MODULE_KEY,
    meta: {
      name: "IntelliFlight",
      description: "Live flight status badges (on time, delayed, diverted, cancelled) on airport pickups. Without a licence flight badges stay blue and link to PlaneFinder.",
      tier: "premium",
      settingsRoute: "/plugins/intelliflight",
      licenceHint: "Premium module. Activate the licence on the plugin's settings page to get live flight status."
    },
    flightBadges,
    async runJob(now) {
      const operator = await operatorId();
      if (!operator || !(await isEnabled(operator))) return "IntelliFlight: off";
      const client = makeClient();
      if (!client) return "IntelliFlight: AeroDataBox credentials missing";
      const { polled, failed } = await refreshFlightStatuses({ operatorId: operator, client, now });
      return `IntelliFlight: flights polled ${polled}; failed ${failed}`;
    }
  };
}

export function registerIntelliFlightModule(): void {
  registerModule(createIntelliFlightModule());
}
