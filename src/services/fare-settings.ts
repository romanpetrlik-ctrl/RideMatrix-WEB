import { randomUUID } from "node:crypto";
import { query, withTransaction } from "../database/connection";
import { actorUserId, resolveActorLabels } from "./actor-reference";
import type { AirportFeeRecord } from "./airport-fees";
import {
  RECENT_CONFIGURATION_HISTORY_LIMIT,
  resolveHistoryPage,
  type ConfigurationHistoryEntry,
  type ConfigurationHistoryPage
} from "./configuration-history";

export type FareSurchargeSettings = {
  enabled: boolean;
  percentage: string;
  startTime: string;
  endTime: string;
};

export type BankHolidaySurchargePeriod = {
  label: string;
  startDateTime: string;
  endDateTime: string;
  percentage: string;
};

export type BankHolidayFareSettings = {
  enabled: boolean;
  periods: BankHolidaySurchargePeriod[];
};

export type DistanceSlab = {
  startMiles: string;
  endMiles: string;
  ratePerMile: string;
};

/**
 * Legacy airport-specific slab set (one set shared by several airports). Read only: it is migrated to
 * additional distance slab sets by resolveAdditionalDistanceSlabSets() and is never written again.
 */
export type AirportDistanceSlabSet = {
  id: string;
  name: string;
  airportIds: string[];
  distanceSlabs: DistanceSlab[];
};

export type AdditionalSlabTargetType = "airport" | "poi";

/** A managed RideMatrix airport (Airport Fees record) or POI, referenced only by its internal ID. */
export type AdditionalSlabTarget = {
  type: AdditionalSlabTargetType;
  id: string;
};

/** `centre` is the point a location-centred radius measures from; null when the managed record has no coordinates. */
export type ManagedSlabTarget = AdditionalSlabTarget & { displayName: string; centre?: { latitude: number; longitude: number } | null };

export type AdditionalDistanceSlabSet = {
  id: string;
  name: string;
  /** Every managed airport or POI this set is linked to. Each target may belong to only one set. */
  targets: AdditionalSlabTarget[];
  distanceSlabs: DistanceSlab[];
};

/** Set shape saved before one set could link several targets; read only and converted on load. */
export type LegacyAdditionalDistanceSlabSet = Omit<AdditionalDistanceSlabSet, "targets"> & { target: AdditionalSlabTarget };

export type AdditionalDistanceSlabSetFormValues = {
  name: string;
  targetKeys: string[];
  distanceSlabs: DistanceSlab[];
};

export type DeadMileageSettings = {
  enabled: boolean;
  freeRadiusMiles: string;
  ratePerMile: string;
};

export const MAX_DEAD_MILEAGE_RADIUS_MILES = Math.PI * (6_371_008.8 / 1609.344);

export type MinimumFareRule = {
  id: string;
  name: string;
  poiId: string;
  minimumBaseFare: string;
};

export type MinimumFareRuleFormValues = Omit<MinimumFareRule, "id">;

export type FixedFareEndpoint =
  | { type: "poi"; poiId: string }
  | { type: "postcode"; postcode: string; scope: "full" | "outward" };

export type FixedFareRule = {
  id: string;
  name: string;
  origin: FixedFareEndpoint;
  destination: FixedFareEndpoint;
  baseFare: string;
};

export type FixedFareRuleFormValues = {
  name: string;
  originType: string;
  originPoiId: string;
  originPostcode: string;
  originPostcodeScope: string;
  destinationType: string;
  destinationPoiId: string;
  destinationPostcode: string;
  destinationPostcodeScope: string;
  baseFare: string;
};

export type LocationDiscountPostcodePrecision = "full" | "outward";

/**
 * Percentage discount for journeys between one managed airport/POI (exact internal RideMatrix ID) and an
 * explicit set of UK postcode entries, in either direction. An active radius rule for the same location takes
 * precedence (see resolveJourneyLocationDiscount).
 */
export type LocationDiscountRule = {
  id: string;
  name: string;
  /** Every managed airport or POI the rule applies to; an endpoint matches when it is one of them. */
  locations: AdditionalSlabTarget[];
  postcodePrecision: LocationDiscountPostcodePrecision;
  /** Normalized entries: full postcodes as "BH1 4RS", outward codes as "BH22". */
  postcodes: string[];
  /** Normalized decimal percentage greater than 0 and at most 100, e.g. "10" or "12.5". */
  discountPercentage: string;
  /** Inclusive Europe/London local dates (YYYY-MM-DD); "" means unbounded. */
  startDate: string;
  endDate: string;
  enabled: boolean;
  /** The future pricing basis: only the standard Distance Slabs base fare is discounted. */
  discountBasis: "standard-distance-slabs-base-fare";
};

export type LegacyLocationDiscountRule = Omit<LocationDiscountRule, "locations"> & { location: AdditionalSlabTarget };

export type LocationDiscountFormValues = {
  name: string;
  locationKeys: string[];
  postcodePrecision: string;
  postcodes: string;
  discountPercentage: string;
  startDate: string;
  endDate: string;
  enabled: string;
};

/**
 * Percentage discount for journeys between one managed airport/POI (exact internal RideMatrix ID) and any
 * endpoint whose coordinates lie within a straight-line (geodesic) radius of the verified operational-base
 * coordinates, in either direction. An enabled rule effective on the service date takes exclusive precedence
 * over postcode-scoped location discounts for the same location: outside the radius no discount applies.
 */
export type RadiusLocationDiscountRule = {
  id: string;
  name: string;
  locations: AdditionalSlabTarget[];
  /** Normalized decimal miles (greater than 0, up to 3 decimal places); the boundary itself is included. */
  radiusMiles: string;
  discountPercentage: string;
  /** Inclusive Europe/London local dates (YYYY-MM-DD); "" means unbounded. */
  startDate: string;
  endDate: string;
  enabled: boolean;
  /** "operational-base": distance from the operational base. "location": distance from the managed airport's pickup point or POI. */
  radiusCentre: "operational-base" | "location";
  discountBasis: "standard-distance-slabs-base-fare";
};

export type LegacyRadiusLocationDiscountRule = Omit<RadiusLocationDiscountRule, "locations"> & { location: AdditionalSlabTarget };

export type RadiusLocationDiscountFormValues = {
  name: string;
  radiusCentre: string;
  locationKeys: string[];
  radiusMiles: string;
  discountPercentage: string;
  startDate: string;
  endDate: string;
  enabled: string;
};

export type FareSettingsConfiguration = {
  timezone: "Europe/London";
  matchingBasis: "scheduled-service-time";
  interval: "start-inclusive-end-exclusive";
  precedence: "bank-holiday-over-daily";
  distanceSlabs: DistanceSlab[];
  /** Legacy key; superseded by additionalDistanceSlabSets. */
  airportDistanceSlabSets?: AirportDistanceSlabSet[];
  additionalDistanceSlabSets?: Array<AdditionalDistanceSlabSet | LegacyAdditionalDistanceSlabSet>;
  deadMileage: DeadMileageSettings;
  minimumFareRules: MinimumFareRule[];
  fixedFares: FixedFareRule[];
  locationDiscounts?: Array<LocationDiscountRule | LegacyLocationDiscountRule>;
  radiusLocationDiscounts?: Array<RadiusLocationDiscountRule | LegacyRadiusLocationDiscountRule>;
  dailySurcharge: FareSurchargeSettings;
  bankHolidaySurcharge: BankHolidayFareSettings;
  /** Discount on the ride fare of a return leg only; not applied when the customer has a profile discount. */
  returnRideDiscount?: ReturnRideDiscountSettings;
  congestionZoneRiskSurcharge?: CongestionZoneRiskSurchargeSettings;
};

export type ReturnRideDiscountSettings = {
  enabled: boolean;
  percentage: string;
};

/** Operator-set risk fee for journeys that enter the London Congestion Charge zone. Independent of the TfL charge. */
export type CongestionZoneRiskSurchargeSettings = {
  enabled: boolean;
  amount: string;
};

export type FareSettingsHistoryEntry = ConfigurationHistoryEntry;

export type FareSettingsSnapshot = {
  configuration: FareSettingsConfiguration;
  currentVersion: number;
  /** The most recent history entries only (newest first); see historyTotal for the full count. */
  history: FareSettingsHistoryEntry[];
  historyTotal: number;
};

export type FareSettingsActor = {
  accountId: string | null;
};

export type FareSettingsStore = {
  load: () => Promise<FareSettingsSnapshot>;
  loadHistoryPage: (page: number, perPage?: number) => Promise<ConfigurationHistoryPage>;
  save: (
    expectedVersion: number,
    configuration: FareSettingsConfiguration,
    actor: FareSettingsActor
  ) => Promise<void>;
};

export type FareSettingsValidation = {
  configuration: FareSettingsConfiguration;
  errors: Record<string, string>;
};

export const EMPTY_FARE_SETTINGS: FareSettingsConfiguration = {
  timezone: "Europe/London",
  matchingBasis: "scheduled-service-time",
  interval: "start-inclusive-end-exclusive",
  precedence: "bank-holiday-over-daily",
  distanceSlabs: [],
  additionalDistanceSlabSets: [],
  deadMileage: { enabled: false, freeRadiusMiles: "10", ratePerMile: "" },
  minimumFareRules: [],
  fixedFares: [],
  locationDiscounts: [],
  radiusLocationDiscounts: [],
  dailySurcharge: {
    enabled: false,
    percentage: "",
    startTime: "",
    endTime: ""
  },
  bankHolidaySurcharge: {
    enabled: false,
    periods: []
  }
};

type FareSettingsRow = {
  configuration: FareSettingsConfiguration;
  version: number;
};

type FareSettingsHistoryEntryRow = {
  version: number;
  actorUserId: string | null;
  legacyActorEmail: string | null;
  createdAt: string | Date;
};

type FareSettingsSnapshotRow = FareSettingsRow & {
  history: FareSettingsHistoryEntryRow[];
  history_total: number;
};

export class FareSettingsVersionConflictError extends Error {
  constructor() {
    super("Fare settings changed after the form was opened. Review the latest settings and try again.");
    this.name = "FareSettingsVersionConflictError";
  }
}

function submittedString(body: Record<string, unknown>, key: string): string {
  return typeof body[key] === "string" ? body[key] as string : "";
}

function validPercentage(value: string): boolean {
  if (!/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) return false;
  return Number.isFinite(Number(value)) && Number(value) >= 0;
}

type DecimalValue = { coefficient: bigint; scale: number };

function parseNonNegativeDecimal(value: string): DecimalValue | null {
  if (value.length > 80 || !/^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value)) return null;
  const [whole = "0", fraction = ""] = value.startsWith(".")
    ? ["0", value.slice(1)]
    : value.split(".");
  return { coefficient: BigInt(`${whole}${fraction}`), scale: fraction.length };
}

function normalizeMoney(value: string): string | null {
  if (!/^(?:0|[1-9]\d{0,5})(?:\.\d{1,2})?$/.test(value)) return null;
  return value.includes(".") ? value.padEnd(value.indexOf(".") + 3, "0") : `${value}.00`;
}

export function normalizeUkPostcode(value: string, scope: "full" | "outward"): string | null {
  const compact = value.trim().toUpperCase().replace(/\s+/g, "");
  const outwardPattern = /^(?:[A-PR-UWYZ](?:[0-9]{1,2}|[A-HK-Y][0-9]{1,2}|[0-9][A-HJKPSTUW]|[A-HK-Y][0-9][ABEHMNPRVWXY]))$/;
  if (scope === "outward") {
    return outwardPattern.test(compact) ? compact : null;
  }
  const match = /^(?:GIR0AA|(?:[A-PR-UWYZ](?:[0-9]{1,2}|[A-HK-Y][0-9]{1,2}|[0-9][A-HJKPSTUW]|[A-HK-Y][0-9][ABEHMNPRVWXY]))[0-9][ABDEFGHJLNPQRSTUWXYZ]{2})$/.exec(compact);
  if (!match) return null;
  return `${compact.slice(0, -3)} ${compact.slice(-3)}`;
}

function submittedValue(body: Record<string, unknown>, key: string): string {
  return typeof body[key] === "string" ? body[key] as string : "";
}

export function validateMinimumFareRuleForm(
  submitted: unknown,
  pois: AirportFeeRecord[]
): { values: MinimumFareRuleFormValues; errors: Record<string, string> } {
  const body = submitted && typeof submitted === "object"
    ? submitted as Record<string, unknown>
    : {};
  const values: MinimumFareRuleFormValues = {
    name: submittedValue(body, "name"),
    poiId: submittedValue(body, "poiId"),
    minimumBaseFare: submittedValue(body, "minimumBaseFare")
  };
  const errors: Record<string, string> = {};
  const name = values.name.trim();
  const poiId = values.poiId.trim();

  if (!name || name.length > 160) {
    errors.name = "Enter a rule name no longer than 160 characters.";
  }
  if (!poiId) {
    errors.poiId = "Select a managed airport or point of interest.";
  } else {
    const poi = pois.find((item) => item.id === poiId);
    if (!poi) {
      errors.poiId = "Select an active managed airport or point of interest.";
    }
  }
  const minimumBaseFare = normalizeMoney(values.minimumBaseFare.trim());
  if (minimumBaseFare === null) {
    errors.minimumBaseFare = "Enter a GBP amount from £0.00 to £999,999.99 with up to 2 decimal places.";
  }
  if (Object.keys(errors).length === 0 && minimumBaseFare !== null) {
    values.name = name;
    values.poiId = poiId;
    values.minimumBaseFare = minimumBaseFare;
  }

  return { values, errors };
}

function parseFixedFareEndpoint(
  body: Record<string, unknown>,
  prefix: "origin" | "destination",
  pois: AirportFeeRecord[],
  errors: Record<string, string>
): FixedFareEndpoint | null {
  const type = submittedValue(body, `${prefix}Type`).trim();
  if (type === "poi") {
    const poiId = submittedValue(body, `${prefix}PoiId`).trim();
    const poi = pois.find((item) => item.id === poiId);
    if (!poiId || !poi) {
      errors[`${prefix}PoiId`] = "Select an active managed airport or point of interest.";
      return null;
    }
    return { type: "poi", poiId };
  }
  if (type === "postcode") {
    const scope = submittedValue(body, `${prefix}PostcodeScope`).trim();
    if (scope !== "full" && scope !== "outward") {
      errors[`${prefix}PostcodeScope`] = "Choose whether this is a full postcode or outward code.";
      return null;
    }
    const postcode = normalizeUkPostcode(submittedValue(body, `${prefix}Postcode`), scope);
    if (!postcode) {
      errors[`${prefix}Postcode`] = scope === "full"
        ? "Enter a valid UK full postcode."
        : "Enter a valid UK outward postcode code.";
      return null;
    }
    return { type: "postcode", postcode, scope };
  }
  errors[`${prefix}Type`] = "Choose a managed point of interest or a postcode criterion.";
  return null;
}

export function fixedFareRuleToForm(rule: FixedFareRule): FixedFareRuleFormValues {
  return {
    name: rule.name,
    originType: rule.origin.type,
    originPoiId: rule.origin.type === "poi" ? rule.origin.poiId : "",
    originPostcode: rule.origin.type === "postcode" ? rule.origin.postcode : "",
    originPostcodeScope: rule.origin.type === "postcode" ? rule.origin.scope : "",
    destinationType: rule.destination.type,
    destinationPoiId: rule.destination.type === "poi" ? rule.destination.poiId : "",
    destinationPostcode: rule.destination.type === "postcode" ? rule.destination.postcode : "",
    destinationPostcodeScope: rule.destination.type === "postcode" ? rule.destination.scope : "",
    baseFare: rule.baseFare
  };
}

export function validateFixedFareRuleForm(
  submitted: unknown,
  pois: AirportFeeRecord[]
): { values: FixedFareRuleFormValues; rule: Omit<FixedFareRule, "id"> | null; errors: Record<string, string> } {
  const body = submitted && typeof submitted === "object"
    ? submitted as Record<string, unknown>
    : {};
  const values: FixedFareRuleFormValues = {
    name: submittedValue(body, "name"),
    originType: submittedValue(body, "originType"),
    originPoiId: submittedValue(body, "originPoiId"),
    originPostcode: submittedValue(body, "originPostcode"),
    originPostcodeScope: submittedValue(body, "originPostcodeScope"),
    destinationType: submittedValue(body, "destinationType"),
    destinationPoiId: submittedValue(body, "destinationPoiId"),
    destinationPostcode: submittedValue(body, "destinationPostcode"),
    destinationPostcodeScope: submittedValue(body, "destinationPostcodeScope"),
    baseFare: submittedValue(body, "baseFare")
  };
  const errors: Record<string, string> = {};
  const name = values.name.trim();
  if (!name || name.length > 160) {
    errors.name = "Enter a rule name no longer than 160 characters.";
  }

  const origin = parseFixedFareEndpoint(body, "origin", pois, errors);
  const destination = parseFixedFareEndpoint(body, "destination", pois, errors);
  if (origin && destination &&
      origin.type === destination.type &&
      (origin.type === "poi" && destination.type === "poi"
        ? origin.poiId === destination.poiId
        : origin.type === "postcode" && destination.type === "postcode" &&
          origin.postcode === destination.postcode && origin.scope === destination.scope)) {
    errors.destinationType = "Origin and destination must identify different locations.";
  }

  const baseFare = normalizeMoney(values.baseFare.trim());
  if (baseFare === null) {
    errors.baseFare = "Enter a GBP amount from £0.00 to £999,999.99 with up to 2 decimal places.";
  }

  if (Object.keys(errors).length || !origin || !destination || baseFare === null) {
    return { values, rule: null, errors };
  }
  values.name = name;
  values.baseFare = baseFare;
  return {
    values: { ...values, name, baseFare },
    rule: { name, origin, destination, baseFare },
    errors
  };
}

export type FareRuleJourneyEndpoint = {
  poiId?: string;
};

export function matchesMinimumFareRule(
  rule: MinimumFareRule,
  origin: FareRuleJourneyEndpoint,
  destination: FareRuleJourneyEndpoint,
  poi: AirportFeeRecord
): boolean {
  return poi.id === rule.poiId &&
    (origin.poiId === rule.poiId || destination.poiId === rule.poiId);
}

function compareDecimals(left: DecimalValue, right: DecimalValue): number {
  const scale = Math.max(left.scale, right.scale);
  const leftValue = left.coefficient * 10n ** BigInt(scale - left.scale);
  const rightValue = right.coefficient * 10n ** BigInt(scale - right.scale);
  return leftValue < rightValue ? -1 : leftValue > rightValue ? 1 : 0;
}

function equalDecimals(left: DecimalValue, right: DecimalValue): boolean {
  return compareDecimals(left, right) === 0;
}

function slabRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.map((row) => row && typeof row === "object" && !Array.isArray(row)
      ? row as Record<string, unknown>
      : {});
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => Number(left) - Number(right))
      .map(([, row]) => row && typeof row === "object" && !Array.isArray(row)
        ? row as Record<string, unknown>
        : {});
  }
  return [];
}

export type DistanceSlabFormValidation = {
  distanceSlabs: DistanceSlab[];
  errors: Record<string, string>;
};

export function validateDeadMileageSettings(submitted: unknown): DeadMileageSettings & {
  errors: Record<string, string>;
} {
  const body = submitted && typeof submitted === "object"
    ? submitted as Record<string, unknown>
    : {};
  const enabled = body.enabled === "yes";
  const freeRadiusMiles = typeof body.freeRadiusMiles === "string" ? body.freeRadiusMiles.trim() : "";
  const ratePerMile = typeof body.ratePerMile === "string" ? body.ratePerMile.trim() : "";
  const radius = parseNonNegativeDecimal(freeRadiusMiles);
  const maximumRadiusMiles = MAX_DEAD_MILEAGE_RADIUS_MILES;
  const errors: Record<string, string> = {};
  if (!radius || radius.coefficient === 0n ||
      compareDecimals(radius, parseNonNegativeDecimal(maximumRadiusMiles.toFixed(6))!) > 0) {
    errors.freeRadiusMiles = `Enter a radius greater than 0 and no greater than ${maximumRadiusMiles.toFixed(3)} miles.`;
  }
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(ratePerMile)) {
    errors.ratePerMile = "Enter a rate in pounds per mile with at most two decimal places, for example 1.00.";
  }
  return { enabled, freeRadiusMiles, ratePerMile, errors };
}

export function validateDistanceSlabsForm(submitted: unknown): DistanceSlabFormValidation {
  const body = submitted && typeof submitted === "object"
    ? submitted as Record<string, unknown>
    : {};
  const rows = slabRows(body.distanceSlabs);
  const distanceSlabs: DistanceSlab[] = rows.map((row) => ({
    startMiles: typeof row.startMiles === "string" ? row.startMiles.trim() : "",
    endMiles: typeof row.endMiles === "string" ? row.endMiles.trim() : "",
    ratePerMile: typeof row.ratePerMile === "string" ? row.ratePerMile.trim() : ""
  }));
  const errors: Record<string, string> = {};

  if (distanceSlabs.length === 0) {
    errors["distanceSlabs.0.startMiles"] = "Add at least one distance slab.";
    errors["distanceSlabs.0.endMiles"] = "The final slab must be open-ended.";
    errors["distanceSlabs.0.ratePerMile"] = "Enter a valid non-negative rate.";
    return { distanceSlabs, errors };
  }

  const starts = distanceSlabs.map((slab, index) => {
    const parsed = parseNonNegativeDecimal(slab.startMiles);
    if (!parsed) errors[`distanceSlabs.${index}.startMiles`] = "Enter a valid non-negative distance in miles.";
    return parsed;
  });
  const ends = distanceSlabs.map((slab, index) => {
    if (index === distanceSlabs.length - 1) {
      if (slab.endMiles !== "") {
        errors[`distanceSlabs.${index}.endMiles`] = "The final slab must be open-ended; leave its end distance blank.";
      }
      return null;
    }
    const parsed = parseNonNegativeDecimal(slab.endMiles);
    if (!parsed) errors[`distanceSlabs.${index}.endMiles`] = "Enter a valid non-negative end distance.";
    return parsed;
  });
  distanceSlabs.forEach((slab, index) => {
    const parsed = parseNonNegativeDecimal(slab.ratePerMile);
    if (!parsed) errors[`distanceSlabs.${index}.ratePerMile`] = "Enter a valid non-negative rate in GBP per mile.";
  });

  if (starts[0] && starts[0].coefficient !== 0n) {
    errors["distanceSlabs.0.startMiles"] = "The first slab must start at 0 miles.";
  }
  distanceSlabs.forEach((_slab, index) => {
    const start = starts[index];
    const end = ends[index];
    if (start && end && compareDecimals(end, start) <= 0) {
      errors[`distanceSlabs.${index}.endMiles`] = "The end distance must be greater than the start distance.";
    }
    if (index > 0) {
      const previousEnd = ends[index - 1];
      if (previousEnd && start && !equalDecimals(previousEnd, start)) {
        errors[`distanceSlabs.${index}.startMiles`] = compareDecimals(start, previousEnd) < 0
          ? "This slab overlaps the previous slab; start at the previous end distance."
          : "There is a gap after the previous slab; start at the previous end distance.";
      }
    }
  });

  return { distanceSlabs, errors };
}

/** True when two managed locations are the same airport or POI (exact type and internal ID). */
export function sameManagedLocation(a: AdditionalSlabTarget, b: AdditionalSlabTarget): boolean {
  return Boolean(a.id) && a.type === b.type && a.id === b.id;
}

function sharesLocation(a: AdditionalSlabTarget[], b: AdditionalSlabTarget[]): boolean {
  return a.some((item) => b.some((other) => sameManagedLocation(item, other)));
}

/** Rules saved with a single `location` are read as a one-item `locations` list. */
export function resolveLocationDiscountRules(configuration: FareSettingsConfiguration): LocationDiscountRule[] {
  return (configuration.locationDiscounts ?? []).map((rule) => {
    if ("locations" in rule) return rule;
    const { location, ...rest } = rule;
    return { ...rest, locations: location.id ? [location] : [] };
  });
}

/** Radius rules saved with a single `location` are read as a one-item `locations` list. */
export function resolveRadiusLocationDiscountRules(configuration: FareSettingsConfiguration): RadiusLocationDiscountRule[] {
  return (configuration.radiusLocationDiscounts ?? []).map((rule) => {
    if ("locations" in rule) return rule;
    const { location, ...rest } = rule;
    return { ...rest, locations: location.id ? [location] : [] };
  });
}

/** Resolves ticked airport/POI keys to active managed locations; an unknown key is an error and nothing is substituted. */
function resolveLinkedLocations(keys: string[], targets: ManagedSlabTarget[], errors: Record<string, string>): AdditionalSlabTarget[] {
  if (!keys.length) {
    errors.locationKeys = "Select at least one managed airport or POI.";
    return [];
  }
  const linked: AdditionalSlabTarget[] = [];
  for (const key of keys) {
    const parsed = parseAdditionalSlabTargetKey(key);
    const managed = parsed && targets.find((item) => item.type === parsed.type && item.id === parsed.id);
    if (!managed) {
      errors.locationKeys = "The selected airport or POI is missing or no longer available. Select an active managed airport or POI; no other location is substituted.";
      return [];
    }
    if (!linked.some((item) => sameManagedLocation(item, managed))) linked.push({ type: managed.type, id: managed.id });
  }
  return linked;
}

export function additionalSlabTargetKey(target: AdditionalSlabTarget): string {
  return `${target.type}:${target.id}`;
}

export function parseAdditionalSlabTargetKey(value: string): AdditionalSlabTarget | null {
  const match = /^(airport|poi):(.+)$/.exec(value.trim());
  return match ? { type: match[1] as AdditionalSlabTargetType, id: match[2] } : null;
}

/**
 * Returns the saved additional distance slab sets. When only legacy airport-specific sets exist, each
 * legacy set is split into one set per airport (same name and an independent copy of its slabs) so every
 * set links exactly one airport. The first airport keeps the legacy set ID; later airports get a stable,
 * derived ID so edit links remain valid before the migrated data is first saved.
 */
export function resolveAdditionalDistanceSlabSets(configuration: FareSettingsConfiguration): AdditionalDistanceSlabSet[] {
  if (Array.isArray(configuration.additionalDistanceSlabSets)) {
    return configuration.additionalDistanceSlabSets.map((set) => "targets" in set
      ? set
      : { id: set.id, name: set.name, targets: set.target.id ? [set.target] : [], distanceSlabs: set.distanceSlabs });
  }
  return (configuration.airportDistanceSlabSets ?? []).flatMap((set) => {
    const airportIds = set.airportIds.length ? set.airportIds : [""];
    return airportIds.map((airportId, index) => ({
      id: index === 0 ? set.id : `${set.id}--${airportId}`,
      name: set.name,
      targets: airportId ? [{ type: "airport" as const, id: airportId }] : [],
      distanceSlabs: set.distanceSlabs.map((slab) => ({ ...slab }))
    }));
  });
}

/** Returns a configuration that stores additional sets under the current key and drops the legacy key. */
export function withAdditionalDistanceSlabSets(
  configuration: FareSettingsConfiguration,
  sets: AdditionalDistanceSlabSet[]
): FareSettingsConfiguration {
  const { airportDistanceSlabSets: _legacy, ...rest } = configuration;
  return { ...rest, additionalDistanceSlabSets: sets };
}

/** Ticked airport/POI keys from a form post: one tick arrives as a string, several as an array. */
export function submittedTargetKeys(value: unknown): string[] {
  const items: unknown[] = Array.isArray(value) ? value : [value];
  return [...new Set(items.flatMap((item) => typeof item === "string" && item.trim() ? [item.trim()] : []))];
}

export type AdditionalDistanceSlabSetValidation = {
  values: AdditionalDistanceSlabSetFormValues;
  targets: AdditionalSlabTarget[] | null;
  errors: Record<string, string>;
};

/**
 * Each set links one or more managed airports or POIs by internal RideMatrix ID, and each target may be
 * linked to at most one set. Slab rules are identical to the base Distance Slabs validation.
 */
export function validateAdditionalDistanceSlabSetForm(
  submitted: unknown,
  targets: ManagedSlabTarget[],
  existingSets: AdditionalDistanceSlabSet[],
  editingId = ""
): AdditionalDistanceSlabSetValidation {
  const body = submitted && typeof submitted === "object" ? submitted as Record<string, unknown> : {};
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const targetKeys = submittedTargetKeys(body.targetKeys);
  const slabValidation = validateDistanceSlabsForm({ distanceSlabs: body.distanceSlabs });
  const errors: Record<string, string> = { ...slabValidation.errors };

  if (!name || name.length > 160) errors.name = "Enter a set name no longer than 160 characters.";

  const linked: AdditionalSlabTarget[] = [];
  if (!targetKeys.length) errors.targetKeys = "Select at least one airport or POI to link this set to.";
  for (const key of targetKeys) {
    const parsed = parseAdditionalSlabTargetKey(key);
    const managed = parsed && targets.find((item) => item.type === parsed.type && item.id === parsed.id);
    if (!managed) {
      errors.targetKeys = "A selected airport or POI is missing or no longer available. Select only active managed airports or POIs; no other location is substituted.";
      break;
    }
    const conflict = existingSets.find((set) => set.id !== editingId &&
      set.targets.some((item) => item.type === managed.type && item.id === managed.id));
    if (conflict) {
      errors.targetKeys = `${managed.displayName} is already linked to the additional distance slab set "${conflict.name}". Each airport or POI can be linked to only one set.`;
      break;
    }
    linked.push({ type: managed.type, id: managed.id });
  }

  return {
    values: { name, targetKeys, distanceSlabs: slabValidation.distanceSlabs },
    targets: Object.keys(errors).length ? null : linked,
    errors
  };
}

export const MAX_LOCATION_DISCOUNT_POSTCODES = 500;

const locationDiscountDatePattern = /^(\d{4})-(\d{2})-(\d{2})$/;

/** True for a real calendar date written as YYYY-MM-DD. */
export function validCalendarDate(value: string): boolean {
  const match = locationDiscountDatePattern.exec(value);
  if (!match) return false;
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  if (year < 1 || month < 1 || month > 12 || day < 1) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function normalizeDiscountPercentage(value: string): string | null {
  if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(value)) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > 100) return null;
  return String(numeric);
}

/** Outward code of a normalized full postcode ("BH1 4RS" → "BH1"). */
function outwardCodeOf(fullPostcode: string): string {
  return fullPostcode.slice(0, fullPostcode.indexOf(" "));
}

function datePeriodsOverlap(
  left: Pick<LocationDiscountRule, "startDate" | "endDate">,
  right: Pick<LocationDiscountRule, "startDate" | "endDate">
): boolean {
  return (!left.startDate || !right.endDate || left.startDate <= right.endDate) &&
    (!right.startDate || !left.endDate || right.startDate <= left.endDate);
}

function describeValidity(rule: Pick<LocationDiscountRule, "startDate" | "endDate">): string {
  if (!rule.startDate && !rule.endDate) return "with no date limits";
  if (rule.startDate && rule.endDate) return `valid ${rule.startDate} to ${rule.endDate}`;
  return rule.startDate ? `valid from ${rule.startDate}` : `valid until ${rule.endDate}`;
}

export function locationDiscountRuleToForm(rule: LocationDiscountRule): LocationDiscountFormValues {
  return {
    name: rule.name,
    locationKeys: rule.locations.map((item) => additionalSlabTargetKey(item)),
    postcodePrecision: rule.postcodePrecision,
    postcodes: rule.postcodes.join("\n"),
    discountPercentage: rule.discountPercentage,
    startDate: rule.startDate,
    endDate: rule.endDate,
    enabled: rule.enabled ? "yes" : "no"
  };
}

/**
 * Finds the first conflict between a candidate rule and other saved rules. Rules conflict when they target
 * the same managed location, their validity periods overlap, and a postcode entry is identical at the same
 * precision or a full postcode falls inside an outward-code entry. Disabled rules are included so that
 * enabling a rule can never create ambiguous (stacked) discounts.
 */
export function findLocationDiscountConflict(
  candidate: Omit<LocationDiscountRule, "id"> & { id?: string },
  rules: LocationDiscountRule[]
): { rule: LocationDiscountRule; postcode: string; conflictingEntry: string } | null {
  for (const rule of rules) {
    if (candidate.id && rule.id === candidate.id) continue;
    if (!sharesLocation(rule.locations, candidate.locations)) continue;
    if (!datePeriodsOverlap(candidate, rule)) continue;
    const existing = new Set(rule.postcodes);
    for (const postcode of candidate.postcodes) {
      if (candidate.postcodePrecision === rule.postcodePrecision) {
        if (existing.has(postcode)) return { rule, postcode, conflictingEntry: postcode };
      } else if (candidate.postcodePrecision === "full") {
        const outward = outwardCodeOf(postcode);
        if (existing.has(outward)) return { rule, postcode, conflictingEntry: outward };
      } else {
        const covered = rule.postcodes.find((full) => outwardCodeOf(full) === postcode);
        if (covered) return { rule, postcode, conflictingEntry: covered };
      }
    }
  }
  return null;
}

export type LocationDiscountValidation = {
  values: LocationDiscountFormValues;
  rule: Omit<LocationDiscountRule, "id"> | null;
  errors: Record<string, string>;
};

/**
 * Validates a location-based discount rule. Errors are keyed by form field name. The location must be an
 * active managed airport or POI identified by its internal ID; postcode entries are normalized for the
 * explicitly selected precision and stored without duplicates; overlapping rules are rejected.
 */
export function validateLocationDiscountForm(
  submitted: unknown,
  targets: ManagedSlabTarget[],
  existingRules: LocationDiscountRule[],
  editingId = ""
): LocationDiscountValidation {
  const body = submitted && typeof submitted === "object" ? submitted as Record<string, unknown> : {};
  const values: LocationDiscountFormValues = {
    name: submittedValue(body, "name"),
    locationKeys: submittedTargetKeys(body.locationKeys),
    postcodePrecision: submittedValue(body, "postcodePrecision"),
    postcodes: submittedValue(body, "postcodes"),
    discountPercentage: submittedValue(body, "discountPercentage"),
    startDate: submittedValue(body, "startDate"),
    endDate: submittedValue(body, "endDate"),
    enabled: submittedValue(body, "enabled")
  };
  const errors: Record<string, string> = {};

  const name = values.name.trim();
  if (!name || name.length > 160) errors.name = "Enter a rule name or description no longer than 160 characters.";

  const locations = resolveLinkedLocations(values.locationKeys, targets, errors);

  const precision = values.postcodePrecision.trim();
  const validPrecision = precision === "full" || precision === "outward";
  if (!validPrecision) errors.postcodePrecision = "Choose whether the entries are full postcodes or outward codes.";

  const entries = values.postcodes.split(/[\n\r,;]+/).map((entry) => entry.trim()).filter(Boolean);
  const postcodes: string[] = [];
  if (values.postcodes.length > 20_000 || entries.length > MAX_LOCATION_DISCOUNT_POSTCODES) {
    errors.postcodes = `Enter no more than ${MAX_LOCATION_DISCOUNT_POSTCODES} postcode entries.`;
  } else if (entries.length === 0) {
    errors.postcodes = "Enter at least one UK postcode entry.";
  } else if (validPrecision) {
    const invalid: string[] = [];
    const duplicates: string[] = [];
    for (const entry of entries) {
      const normalized = normalizeUkPostcode(entry, precision);
      if (!normalized) {
        if (precision === "full" && normalizeUkPostcode(entry, "outward")) {
          invalid.push(`${entry} is an outward code, not a full postcode; choose Outward code precision to match the whole area`);
        } else if (precision === "outward" && normalizeUkPostcode(entry, "full")) {
          invalid.push(`${entry} is a full postcode, not an outward code; choose Full postcode precision for exact postcodes`);
        } else {
          invalid.push(`${entry} is not a valid UK ${precision === "full" ? "full postcode" : "outward code"}`);
        }
      } else if (postcodes.includes(normalized)) {
        if (!duplicates.includes(normalized)) duplicates.push(normalized);
      } else {
        postcodes.push(normalized);
      }
    }
    if (invalid.length) {
      errors.postcodes = `${invalid.slice(0, 5).join("; ")}${invalid.length > 5 ? `; and ${invalid.length - 5} more` : ""}.`;
    } else if (duplicates.length) {
      errors.postcodes = `Remove duplicate postcode entries: ${duplicates.join(", ")}.`;
    }
  }

  const discountPercentage = normalizeDiscountPercentage(values.discountPercentage.trim());
  if (discountPercentage === null) {
    errors.discountPercentage = "Enter a percentage greater than 0 and no more than 100, with up to 2 decimal places.";
  }

  const startDate = values.startDate.trim();
  const endDate = values.endDate.trim();
  if (startDate && !validCalendarDate(startDate)) errors.startDate = "Enter a valid start date or leave it blank.";
  if (endDate && !validCalendarDate(endDate)) errors.endDate = "Enter a valid end date or leave it blank.";
  if (!errors.startDate && !errors.endDate && startDate && endDate && endDate < startDate) {
    errors.endDate = "The end date cannot be before the start date.";
  }

  const enabled = values.enabled.trim();
  if (enabled !== "yes" && enabled !== "no") errors.enabled = "Choose whether this rule is enabled or disabled.";

  if (Object.keys(errors).length || !locations.length || !validPrecision || discountPercentage === null) {
    return { values, rule: null, errors };
  }
  const rule: Omit<LocationDiscountRule, "id"> = {
    name,
    locations,
    postcodePrecision: precision,
    postcodes,
    discountPercentage,
    startDate,
    endDate,
    enabled: enabled === "yes",
    discountBasis: "standard-distance-slabs-base-fare"
  };
  const conflict = findLocationDiscountConflict({ ...rule, id: editingId }, existingRules);
  if (conflict) {
    const shared = targets.find((item) => sharesLocation([item], locations) && sharesLocation([item], conflict.rule.locations));
    const precisionLabel = conflict.rule.postcodePrecision === "full" ? "full postcode" : "outward code";
    errors.postcodes = `${conflict.postcode} overlaps the ${precisionLabel} entry ${conflict.conflictingEntry} in the rule "${conflict.rule.name}" ` +
      `(${describeValidity(conflict.rule)}${conflict.rule.enabled ? "" : ", currently disabled"}) for the same ${shared?.displayName ?? "airport or POI"} location and an overlapping validity period. ` +
      "Location-based discounts cannot be stacked or combined; remove the overlapping entry or change the validity dates.";
    return { values, rule: null, errors };
  }
  return {
    values: { ...values, name, postcodePrecision: precision, postcodes: postcodes.join("\n"), discountPercentage, startDate, endDate, enabled },
    rule,
    errors
  };
}

/** Upper bound for a radius around the operational base: half the Earth's circumference (same convention as dead mileage). */
export const MAX_RADIUS_LOCATION_DISCOUNT_MILES = MAX_DEAD_MILEAGE_RADIUS_MILES;

function normalizeRadiusMiles(value: string): string | null {
  if (!/^\d{1,5}(?:\.\d{1,3})?$/.test(value)) return null;
  const numeric = Number(value);
  if (!Number.isFinite(numeric) || numeric <= 0 || numeric > MAX_RADIUS_LOCATION_DISCOUNT_MILES) return null;
  return String(numeric);
}

export function radiusLocationDiscountRuleToForm(rule: RadiusLocationDiscountRule): RadiusLocationDiscountFormValues {
  return {
    name: rule.name,
    radiusCentre: rule.radiusCentre,
    locationKeys: rule.locations.map((item) => additionalSlabTargetKey(item)),
    radiusMiles: rule.radiusMiles,
    discountPercentage: rule.discountPercentage,
    startDate: rule.startDate,
    endDate: rule.endDate,
    enabled: rule.enabled ? "yes" : "no"
  };
}

/**
 * Finds another radius rule for the same managed location whose validity period overlaps the candidate's.
 * Disabled rules are included so enabling a rule can never create two competing radius rules.
 */
export function findRadiusLocationDiscountConflict(
  candidate: Pick<RadiusLocationDiscountRule, "locations" | "startDate" | "endDate"> & { id?: string },
  rules: RadiusLocationDiscountRule[]
): RadiusLocationDiscountRule | null {
  return rules.find((rule) =>
    (!candidate.id || rule.id !== candidate.id) &&
    sharesLocation(rule.locations, candidate.locations) &&
    datePeriodsOverlap(candidate, rule)) ?? null;
}

export type RadiusLocationDiscountValidation = {
  values: RadiusLocationDiscountFormValues;
  rule: Omit<RadiusLocationDiscountRule, "id"> | null;
  errors: Record<string, string>;
};

/**
 * Validates an operational-base radius discount. The location must be an active managed airport/POI selected
 * by internal ID, and the operational base must have verified coordinates because the radius is measured from
 * them. Overlapping rules for the same location are rejected rather than combined.
 */
export function validateRadiusLocationDiscountForm(
  submitted: unknown,
  targets: ManagedSlabTarget[],
  existingRules: RadiusLocationDiscountRule[],
  operationalBaseVerified: boolean,
  editingId = ""
): RadiusLocationDiscountValidation {
  const body = submitted && typeof submitted === "object" ? submitted as Record<string, unknown> : {};
  const values: RadiusLocationDiscountFormValues = {
    name: submittedValue(body, "name"),
    radiusCentre: submittedValue(body, "radiusCentre") || "operational-base",
    locationKeys: submittedTargetKeys(body.locationKeys),
    radiusMiles: submittedValue(body, "radiusMiles"),
    discountPercentage: submittedValue(body, "discountPercentage"),
    startDate: submittedValue(body, "startDate"),
    endDate: submittedValue(body, "endDate"),
    enabled: submittedValue(body, "enabled")
  };
  const errors: Record<string, string> = {};

  const name = values.name.trim();
  if (!name || name.length > 160) errors.name = "Enter a rule name or description no longer than 160 characters.";

  const locations = resolveLinkedLocations(values.locationKeys, targets, errors);
  const radiusCentre = values.radiusCentre.trim();
  const missingCentre = radiusCentre === "location"
    ? targets.find((item) => sharesLocation([item], locations) && !item.centre)
    : undefined;
  if (radiusCentre !== "operational-base" && radiusCentre !== "location") {
    errors.radiusCentre = "Choose whether the radius is measured from the operational base or from the airport or POI.";
  }

  const radiusMiles = normalizeRadiusMiles(values.radiusMiles.trim());
  if (radiusMiles === null) {
    errors.radiusMiles = `Enter a radius greater than 0 and no greater than ${MAX_RADIUS_LOCATION_DISCOUNT_MILES.toFixed(3)} miles, with up to 3 decimal places.`;
  } else if (radiusCentre === "operational-base" && !operationalBaseVerified) {
    errors.radiusMiles = "The operational base has no verified coordinates. Complete or correct the existing operational-base location first; no postcode centroid or other point is substituted.";
  } else if (missingCentre) {
    errors.locationKeys = `${missingCentre.displayName} has no coordinates, so a radius cannot be measured from it. Add coordinates to the airport or POI first.`;
  }

  const discountPercentage = normalizeDiscountPercentage(values.discountPercentage.trim());
  if (discountPercentage === null) {
    errors.discountPercentage = "Enter a percentage greater than 0 and no more than 100, with up to 2 decimal places.";
  }

  const startDate = values.startDate.trim();
  const endDate = values.endDate.trim();
  if (startDate && !validCalendarDate(startDate)) errors.startDate = "Enter a valid start date or leave it blank.";
  if (endDate && !validCalendarDate(endDate)) errors.endDate = "Enter a valid end date or leave it blank.";
  if (!errors.startDate && !errors.endDate && startDate && endDate && endDate < startDate) {
    errors.endDate = "The end date cannot be before the start date.";
  }

  const enabled = values.enabled.trim();
  if (enabled !== "yes" && enabled !== "no") errors.enabled = "Choose whether this rule is enabled or disabled.";

  if (Object.keys(errors).length || !locations.length || radiusMiles === null || discountPercentage === null) {
    return { values, rule: null, errors };
  }
  const conflict = findRadiusLocationDiscountConflict({ id: editingId, locations, startDate, endDate }, existingRules);
  if (conflict) {
    const shared = targets.find((item) => sharesLocation([item], locations) && sharesLocation([item], conflict.locations));
    const conflictKind = conflict.radiusCentre === "location" ? "location radius" : "operational-base radius";
    errors.locationKeys = `${shared?.displayName ?? "This airport or POI"} already has the ${conflictKind} discount "${conflict.name}" ` +
      `(${describeValidity(conflict)}${conflict.enabled ? "" : ", currently disabled"}) for an overlapping validity period. ` +
      "Radius discounts for the same location cannot be stacked, combined or chosen between; change the validity dates or edit the existing rule.";
    return { values, rule: null, errors };
  }
  return {
    values: { ...values, name, radiusCentre, radiusMiles, discountPercentage, startDate, endDate, enabled },
    rule: {
      name,
      locations,
      radiusMiles,
      discountPercentage,
      startDate,
      endDate,
      enabled: enabled === "yes",
      radiusCentre: radiusCentre as RadiusLocationDiscountRule["radiusCentre"],
      discountBasis: "standard-distance-slabs-base-fare"
    },
    errors
  };
}

/** A journey endpoint from structured booking/location data. */
export type LocationDiscountJourneyEndpoint = {
  /** Set only when the endpoint is a selected managed airport/POI record. */
  managedLocation?: AdditionalSlabTarget | null;
  /** Structured postcode from the selected address / Google Places address components; never parsed from text. */
  postcode?: string | null;
};

export type LocationDiscountMatch =
  | {
    status: "matched";
    rule: LocationDiscountRule;
    direction: "postcode-to-location" | "location-to-postcode";
    endpointPostcode: string;
    matchedEntry: string;
    discountPercentage: string;
  }
  | { status: "no-match" }
  | { status: "unresolved"; reason: "missing-postcode" | "invalid-service-date" | "ambiguous-rules"; ruleIds: string[] };

/**
 * Evaluates enabled location-based discount rules for one journey. Used by resolveJourneyLocationDiscount in
 * fare-calculation.ts, which applies operational-base radius precedence first; not connected to booking prices.
 * A rule matches only when one endpoint is the exact managed location ID and the other endpoint's structured
 * postcode equals a configured entry (full precision) or its outward code equals one (outward precision).
 * If a relevant endpoint has no valid structured full postcode, the result is unresolved rather than guessed.
 * More than one matching rule is reported as unresolved; discounts are never stacked or selected.
 */
export function matchLocationDiscount(
  rules: LocationDiscountRule[],
  origin: LocationDiscountJourneyEndpoint,
  destination: LocationDiscountJourneyEndpoint,
  serviceDate: string
): LocationDiscountMatch {
  const sameLocation = (endpoint: LocationDiscountJourneyEndpoint, rule: LocationDiscountRule) => {
    const managedLocation = endpoint.managedLocation;
    return Boolean(managedLocation && rule.locations.some((item) => sameManagedLocation(item, managedLocation)));
  };
  const relevant = rules.filter((rule) => rule.enabled && (sameLocation(origin, rule) || sameLocation(destination, rule)));
  if (!relevant.length) return { status: "no-match" };
  if (!validCalendarDate(serviceDate)) {
    return { status: "unresolved", reason: "invalid-service-date", ruleIds: relevant.map((rule) => rule.id) };
  }
  const active = relevant.filter((rule) =>
    (!rule.startDate || rule.startDate <= serviceDate) && (!rule.endDate || serviceDate <= rule.endDate));

  const matches: Extract<LocationDiscountMatch, { status: "matched" }>[] = [];
  const unresolved: string[] = [];
  for (const rule of active) {
    const pairs: Array<[LocationDiscountJourneyEndpoint, LocationDiscountJourneyEndpoint, "postcode-to-location" | "location-to-postcode"]> = [
      [destination, origin, "postcode-to-location"],
      [origin, destination, "location-to-postcode"]
    ];
    for (const [locationEndpoint, otherEndpoint, direction] of pairs) {
      if (!sameLocation(locationEndpoint, rule)) continue;
      const postcode = typeof otherEndpoint.postcode === "string"
        ? normalizeUkPostcode(otherEndpoint.postcode, "full")
        : null;
      if (!postcode) {
        if (!unresolved.includes(rule.id)) unresolved.push(rule.id);
        continue;
      }
      const candidate = rule.postcodePrecision === "full" ? postcode : outwardCodeOf(postcode);
      if (rule.postcodes.includes(candidate) && !matches.some((match) => match.rule.id === rule.id)) {
        matches.push({ status: "matched", rule, direction, endpointPostcode: postcode, matchedEntry: candidate, discountPercentage: rule.discountPercentage });
      }
    }
  }
  if (unresolved.length) return { status: "unresolved", reason: "missing-postcode", ruleIds: unresolved };
  if (matches.length > 1) return { status: "unresolved", reason: "ambiguous-rules", ruleIds: matches.map((match) => match.rule.id) };
  return matches[0] ?? { status: "no-match" };
}

export function calculateDistanceSlabFare(distanceSlabs: DistanceSlab[], distanceMiles: string): string {
  const distance = parseNonNegativeDecimal(distanceMiles);
  const validation = validateDistanceSlabsForm({ distanceSlabs });
  if (!distance || Object.keys(validation.errors).length > 0) {
    throw new TypeError("A valid distance and contiguous distance-slab schedule are required.");
  }

  const products: DecimalValue[] = [];
  for (const slab of distanceSlabs) {
    const start = parseNonNegativeDecimal(slab.startMiles);
    const end = slab.endMiles === "" ? null : parseNonNegativeDecimal(slab.endMiles);
    const rate = parseNonNegativeDecimal(slab.ratePerMile);
    if (!start || !rate || (slab.endMiles !== "" && !end)) {
      throw new TypeError("A valid distance and contiguous distance-slab schedule are required.");
    }
    if (compareDecimals(distance, start) <= 0) continue;

    const portionEnd = end && compareDecimals(distance, end) < 0 ? distance : end ?? distance;
    const commonScale = Math.max(start.scale, portionEnd.scale);
    const portion = portionEnd.coefficient * 10n ** BigInt(commonScale - portionEnd.scale) -
      start.coefficient * 10n ** BigInt(commonScale - start.scale);
    if (portion <= 0n) continue;
    products.push({
      coefficient: portion * rate.coefficient,
      scale: commonScale + rate.scale
    });
  }

  const totalScale = Math.max(0, ...products.map((product) => product.scale));
  const total = products.reduce(
    (sum, product) => sum + product.coefficient * 10n ** BigInt(totalScale - product.scale),
    0n
  );
  const pennyScale = totalScale - 2;
  const pennies = pennyScale <= 0
    ? total * 10n ** BigInt(-pennyScale)
    : (() => {
      const divisor = 10n ** BigInt(pennyScale);
      const quotient = total / divisor;
      return total % divisor * 2n >= divisor ? quotient + 1n : quotient;
    })();
  return `${pennies / 100n}.${String(pennies % 100n).padStart(2, "0")}`;
}

function validTime(value: string): boolean {
  return /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value);
}

function validLocalDateTime(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(value);
  if (!match) return false;
  const [, yearText, monthText, dayText, hourText, minuteText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const hour = Number(hourText);
  const minute = Number(minuteText);
  if (year < 1 || month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return false;

  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, 0, 0);
  return date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute;
}

function periodRows(value: unknown): Record<string, unknown>[] {
  if (Array.isArray(value)) {
    return value.filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row));
  }
  if (value && typeof value === "object") {
    return Object.entries(value as Record<string, unknown>)
      .sort(([left], [right]) => Number(left) - Number(right))
      .map(([, row]) => row)
      .filter((row): row is Record<string, unknown> => Boolean(row) && typeof row === "object" && !Array.isArray(row));
  }
  return [];
}

export function validateFareSettingsForm(
  submitted: unknown,
  current: FareSettingsConfiguration = EMPTY_FARE_SETTINGS
): FareSettingsValidation {
  const body = submitted && typeof submitted === "object"
    ? submitted as Record<string, unknown>
    : {};
  const errors: Record<string, string> = {};
  const hasDailySettings = Object.prototype.hasOwnProperty.call(body, "dailyEnabled");
  const hasBankHolidaySettings = Object.prototype.hasOwnProperty.call(body, "bankHolidayEnabled");
  const hasPeriods = Object.prototype.hasOwnProperty.call(body, "periods") || body.periodsSubmitted === "yes";
  const dailyEnabled = hasDailySettings
    ? submittedString(body, "dailyEnabled")
    : current.dailySurcharge.enabled ? "yes" : "no";
  const bankHolidayEnabled = hasBankHolidaySettings
    ? submittedString(body, "bankHolidayEnabled")
    : current.bankHolidaySurcharge.enabled ? "yes" : "no";
  const hasReturnDiscountSettings = Object.prototype.hasOwnProperty.call(body, "returnDiscountEnabled");
  const returnDiscountEnabledValue = hasReturnDiscountSettings ? submittedString(body, "returnDiscountEnabled") : "";
  const returnRideDiscount: ReturnRideDiscountSettings | undefined = hasReturnDiscountSettings
    ? {
      enabled: returnDiscountEnabledValue === "yes",
      percentage: returnDiscountEnabledValue === "yes" ? submittedString(body, "returnDiscountPercentage").trim() : ""
    }
    : current.returnRideDiscount;
  if (hasReturnDiscountSettings && returnDiscountEnabledValue !== "yes" && returnDiscountEnabledValue !== "no") {
    errors.returnDiscountEnabled = "Select Yes or No for the return ride discount.";
  }
  if (returnRideDiscount?.enabled && (!validPercentage(returnRideDiscount.percentage) || Number(returnRideDiscount.percentage) > 100 || Number(returnRideDiscount.percentage) === 0)) {
    errors.returnDiscountPercentage = "Enter a percentage above 0 and up to 100.";
  }
  const hasRiskSettings = Object.prototype.hasOwnProperty.call(body, "congestionRiskEnabled");
  const riskEnabledValue = hasRiskSettings ? submittedString(body, "congestionRiskEnabled") : "";
  const congestionZoneRiskSurcharge: CongestionZoneRiskSurchargeSettings | undefined = hasRiskSettings
    ? {
      enabled: riskEnabledValue === "yes",
      amount: riskEnabledValue === "yes" ? submittedString(body, "congestionRiskAmount").trim() : ""
    }
    : current.congestionZoneRiskSurcharge;
  if (hasRiskSettings && riskEnabledValue !== "yes" && riskEnabledValue !== "no") {
    errors.congestionRiskEnabled = "Select Yes or No for the congestion zone risk fee.";
  }
  if (congestionZoneRiskSurcharge?.enabled && !(/^(?:\d+(?:\.\d{1,2})?|\.\d{1,2})$/.test(congestionZoneRiskSurcharge.amount))) {
    errors.congestionRiskAmount = "Enter a fee in pounds with up to 2 decimal places, for example 5.00.";
  }

  if (hasDailySettings && dailyEnabled !== "yes" && dailyEnabled !== "no") {
    errors.dailyEnabled = "Select Yes or No for the daily fare surcharge.";
  }
  if (hasBankHolidaySettings && bankHolidayEnabled !== "yes" && bankHolidayEnabled !== "no") {
    errors.bankHolidayEnabled = "Select Yes or No for the bank holiday fare surcharge.";
  }

  let dailySurcharge: FareSurchargeSettings;
  if (!hasDailySettings) {
    dailySurcharge = { ...current.dailySurcharge };
  } else if (dailyEnabled === "no") {
    dailySurcharge = { ...current.dailySurcharge, enabled: false };
  } else {
    dailySurcharge = {
      enabled: dailyEnabled === "yes",
      percentage: submittedString(body, "dailyPercentage").trim(),
      startTime: submittedString(body, "dailyStartTime").trim(),
      endTime: submittedString(body, "dailyEndTime").trim()
    };
  }

  if (dailySurcharge.enabled) {
    if (!dailySurcharge.percentage || !validPercentage(dailySurcharge.percentage)) {
      errors.dailyPercentage = "Enter a valid non-negative percentage.";
    }
    if (!dailySurcharge.startTime || !validTime(dailySurcharge.startTime)) {
      errors.dailyStartTime = "Enter a valid start time.";
    }
    if (!dailySurcharge.endTime || !validTime(dailySurcharge.endTime)) {
      errors.dailyEndTime = "Enter a valid end time.";
    }
    if (validTime(dailySurcharge.startTime) &&
        validTime(dailySurcharge.endTime) &&
        dailySurcharge.startTime === dailySurcharge.endTime) {
      errors.dailyEndTime = "The end time must differ from the start time.";
    }
  }

  const periods: BankHolidaySurchargePeriod[] = [];
  (hasPeriods ? periodRows(body.periods) : current.bankHolidaySurcharge.periods)
    .filter((row) => !("remove" in row) || row.remove !== "yes")
    .forEach((row) => {
      const index = periods.length;
      const period = {
        label: typeof row.label === "string" ? row.label.trim() : "",
        startDateTime: typeof row.startDateTime === "string" ? row.startDateTime.trim() : "",
        endDateTime: typeof row.endDateTime === "string" ? row.endDateTime.trim() : "",
        percentage: typeof row.percentage === "string" ? row.percentage.trim() : ""
      };
      if (!period.label && !period.startDateTime && !period.endDateTime && !period.percentage) return;

      periods.push(period);
      if (!period.label || period.label.length > 160) {
        errors[`periods.${index}.label`] = "Enter a descriptive label no longer than 160 characters.";
      }
      if (!validLocalDateTime(period.startDateTime)) {
        errors[`periods.${index}.startDateTime`] = "Enter a valid local start date and time.";
      }
      if (!validLocalDateTime(period.endDateTime)) {
        errors[`periods.${index}.endDateTime`] = "Enter a valid local end date and time.";
      }
      if (!period.percentage || !validPercentage(period.percentage)) {
        errors[`periods.${index}.percentage`] = "Enter a valid non-negative percentage.";
      }
      if (validLocalDateTime(period.startDateTime) &&
          validLocalDateTime(period.endDateTime) &&
          period.endDateTime <= period.startDateTime) {
        errors[`periods.${index}.endDateTime`] = "The end date and time must be after the start.";
      }
    });

  const validPeriods = periods
    .filter((period) => validLocalDateTime(period.startDateTime) && validLocalDateTime(period.endDateTime) &&
      period.endDateTime > period.startDateTime)
    .sort((left, right) => left.startDateTime.localeCompare(right.startDateTime));
  for (let index = 1; index < validPeriods.length; index += 1) {
    if (validPeriods[index].startDateTime < validPeriods[index - 1].endDateTime) {
      errors.bankHolidayPeriods = "Bank holiday surcharge periods cannot overlap. Adjust the dates and times before saving.";
      break;
    }
  }

  const bankHolidaySurcharge: BankHolidayFareSettings = {
    enabled: bankHolidayEnabled === "yes",
    periods
  };
  if (bankHolidaySurcharge.enabled && periods.length === 0) {
    errors.bankHolidayPeriods = "Add at least one bank holiday surcharge period before enabling this setting.";
  }

  return {
    configuration: {
      timezone: "Europe/London",
      matchingBasis: "scheduled-service-time",
      interval: "start-inclusive-end-exclusive",
      precedence: "bank-holiday-over-daily",
      distanceSlabs: current.distanceSlabs ?? [],
      ...(current.airportDistanceSlabSets ? { airportDistanceSlabSets: current.airportDistanceSlabSets } : {}),
      ...(current.additionalDistanceSlabSets ? { additionalDistanceSlabSets: current.additionalDistanceSlabSets } : {}),
      deadMileage: current.deadMileage ?? { enabled: false, freeRadiusMiles: "", ratePerMile: "" },
      minimumFareRules: current.minimumFareRules ?? [],
      fixedFares: current.fixedFares ?? [],
      ...(current.locationDiscounts ? { locationDiscounts: current.locationDiscounts } : {}),
      ...(current.radiusLocationDiscounts ? { radiusLocationDiscounts: current.radiusLocationDiscounts } : {}),
      dailySurcharge,
      bankHolidaySurcharge,
      ...(returnRideDiscount ? { returnRideDiscount } : {}),
      ...(congestionZoneRiskSurcharge ? { congestionZoneRiskSurcharge } : {})
    },
    errors
  };
}

export const fareSettingsStore: FareSettingsStore = {
  async load() {
    // Version is UNIQUE, so ordering by it is deterministic even when timestamps tie.
    const result = await query<FareSettingsSnapshotRow>(
      `SELECT state.configuration, state.version,
              (SELECT COUNT(*)::int FROM fare_settings_history) AS history_total,
              COALESCE(
                (SELECT json_agg(
                    json_build_object(
                      'version', recent.version,
                      'actorUserId', recent.actor_user_id,
                      'legacyActorEmail', recent.actor_email,
                      'createdAt', recent.occurred_at
                    ) ORDER BY recent.version DESC
                  )
                   FROM (SELECT version, actor_user_id, actor_email, occurred_at
                           FROM fare_settings_history
                          ORDER BY version DESC
                          LIMIT $1) AS recent),
                '[]'::json
              ) AS history
         FROM fare_settings_current AS state
        WHERE state.id = 1`,
      [RECENT_CONFIGURATION_HISTORY_LIMIT]
    );
    const row = result.rows[0];
    if (!row) throw new Error("Fare settings configuration is missing.");
    const label = await resolveActorLabels(row.history.map((item) => ({ userId: item.actorUserId, legacyEmail: item.legacyActorEmail })));
    return {
      configuration: row.configuration,
      currentVersion: row.version,
      history: row.history.map((item) => ({
        version: item.version,
        actorLabel: label({ userId: item.actorUserId, legacyEmail: item.legacyActorEmail }),
        createdAt: new Date(item.createdAt).toISOString()
      })),
      historyTotal: row.history_total
    };
  },

  async loadHistoryPage(requestedPage, perPage) {
    const count = await query<{ total: number }>("SELECT COUNT(*)::int AS total FROM fare_settings_history");
    const totalRecords = count.rows[0]?.total ?? 0;
    const page = resolveHistoryPage(requestedPage, totalRecords, perPage);
    const result = await query<{ version: number; actor_user_id: string | null; actor_email: string | null; occurred_at: string | Date }>(
      `SELECT version, actor_user_id, actor_email, occurred_at
         FROM fare_settings_history
        ORDER BY version DESC
        LIMIT $1 OFFSET $2`,
      [page.perPage, page.offset]
    );
    const label = await resolveActorLabels(result.rows.map((row) => ({ userId: row.actor_user_id, legacyEmail: row.actor_email })));
    return {
      entries: result.rows.map((row) => ({
        version: row.version,
        actorLabel: label({ userId: row.actor_user_id, legacyEmail: row.actor_email }),
        createdAt: new Date(row.occurred_at).toISOString()
      })),
      page: page.page,
      perPage: page.perPage,
      totalPages: page.totalPages,
      totalRecords
    };
  },

  async save(expectedVersion, configuration, actor) {
    await withTransaction(async (client) => {
      const current = await client.query<FareSettingsRow>(
        `SELECT configuration, version
           FROM fare_settings_current
          WHERE id = 1
          FOR UPDATE`
      );
      const latest = current.rows[0];
      if (!latest || latest.version !== expectedVersion) {
        throw new FareSettingsVersionConflictError();
      }

      const nextVersion = latest.version + 1;
      await client.query(
        `UPDATE fare_settings_current
            SET configuration = $1::jsonb, version = $2, updated_by_account_id = $3,
                updated_by_user_id = $4, updated_at = CURRENT_TIMESTAMP
          WHERE id = 1`,
        [JSON.stringify(configuration), nextVersion, actor.accountId, actorUserId({ id: actor.accountId })]
      );
      await client.query(
        `INSERT INTO fare_settings_history
          (id, version, configuration, actor_account_id, actor_user_id)
         VALUES ($1, $2, $3::jsonb, $4, $5)`,
        [randomUUID(), nextVersion, JSON.stringify(configuration), actor.accountId, actorUserId({ id: actor.accountId })]
      );
    });
  }
};
