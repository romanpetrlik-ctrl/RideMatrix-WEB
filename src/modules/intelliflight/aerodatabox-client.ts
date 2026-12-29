import { normaliseFlightNumber, type AeroDataBoxFlight } from "./classify";

export const AERODATABOX_DEFAULT_HOST = "aerodatabox.p.rapidapi.com";
export const AERODATABOX_TIMEOUT_MS = 8000;

export type AeroDataBoxClient = {
  /** Returns the raw response array. Throws on any failure; callers degrade to "unknown". */
  flightStatus(flightNumber: string, date: string): Promise<AeroDataBoxFlight[]>;
};

export function aeroDataBoxCredentials(env: NodeJS.ProcessEnv = process.env): { key: string; host: string } | null {
  const key = String(env.AERODATABOX_RAPIDAPI_KEY ?? "").trim();
  if (!key) return null;
  return { key, host: String(env.AERODATABOX_RAPIDAPI_HOST ?? "").trim() || AERODATABOX_DEFAULT_HOST };
}

/** Uses "Flight status (specific date)". Flight plan, location and aircraft image options are left off. */
export function createAeroDataBoxClient(options: {
  key: string;
  host: string;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}): AeroDataBoxClient {
  const doFetch = options.fetchImpl ?? fetch;
  return {
    async flightStatus(flightNumber, date) {
      const number = normaliseFlightNumber(flightNumber);
      if (!/^[A-Z0-9]{2,8}$/.test(number) || !/^\d{4}-\d{2}-\d{2}$/.test(date)) {
        throw new TypeError("Invalid flight number or date.");
      }
      const response = await doFetch(`https://${options.host}/flights/number/${number}/${date}`, {
        method: "GET",
        headers: { "x-rapidapi-key": options.key, "x-rapidapi-host": options.host, accept: "application/json" },
        signal: AbortSignal.timeout(options.timeoutMs ?? AERODATABOX_TIMEOUT_MS)
      });
      // No data for the flight: the caller records "unknown".
      if (response.status === 204 || response.status === 404) return [];
      if (!response.ok) throw new Error(`AeroDataBox responded with HTTP ${response.status}.`);
      const body: unknown = await response.json();
      if (!Array.isArray(body)) throw new Error("Unexpected AeroDataBox response.");
      return body as AeroDataBoxFlight[];
    }
  };
}

export function createAeroDataBoxClientFromEnv(env: NodeJS.ProcessEnv = process.env): AeroDataBoxClient | null {
  const credentials = aeroDataBoxCredentials(env);
  return credentials ? createAeroDataBoxClient(credentials) : null;
}
