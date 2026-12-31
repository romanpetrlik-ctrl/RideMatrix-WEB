import type { AirportFeeRecord } from "./airport-fees";
import { formatAirportPickupTimingRule } from "./airport-fees";
import type { BookingRoute } from "./booking-routing";
import { isOperationalBaseVerified, type OperationalBase } from "./dead-mileage";
import { geodesicDistanceMiles, resolveJourneyLocationDiscount, type JourneyEndpoint } from "./fare-calculation";
import {
  calculateDistanceSlabFare,
  normalizeUkPostcode,
  resolveAdditionalDistanceSlabSets,
  resolveLocationDiscountRules,
  resolveRadiusLocationDiscountRules,
  validateDistanceSlabsForm,
  type AdditionalDistanceSlabSet,
  type FareSettingsConfiguration,
  type FixedFareEndpoint,
  type MinimumFareRule
} from "./fare-settings";
import type { PoiFeeRecord, PoiRecord } from "./poi-management";
import { roadChargeLines, type RoadChargeLineOptions, type RoadChargeScheduleSet } from "./road-charge-pricing";
import { roadChargeProfileForBookingClass } from "./road-charge-schedules";

export type BookingLocationKind = "airport" | "poi" | "address";

/** A structured journey stop. Matching always uses kind + managedId; the label is display-only. */
export type BookingStop = {
  kind: BookingLocationKind;
  managedId: string | null;
  placeId: string | null;
  label: string;
  /** Null only for a free-text address whose place could not be verified. */
  latitude: number | null;
  longitude: number | null;
  coordinatesVerified: boolean;
  /** Structured postcode (normalized "BH1 4RS"), or null when the source did not provide one. */
  postcode: string | null;
};

export type BookingStops = { pickup: BookingStop; vias: BookingStop[]; dropoff: BookingStop };

export type PriceLineStatus = "applied" | "zero" | "not-applicable" | "unresolved";

export type PriceLineType =
  | "ride-fare"
  | "location-discount"
  | "airport-pickup-fee"
  | "airport-dropoff-fee"
  | "poi-fee"
  | "toll"
  | "road-charge"
  | "tunnel-charge"
  | "time-surcharge"
  | "fixed-fare"
  | "aggregator-agreed-fare"
  | "dead-mileage"
  | "fare-adjustment"
  | "congestion-zone-risk-fee";

export type PriceLine = {
  type: PriceLineType;
  label: string;
  status: PriceLineStatus;
  /** Two-decimal GBP amount (discounts negative) for applied/zero lines; null otherwise. */
  amount: string | null;
  basis: string;
  source: Record<string, unknown>;
};

export type BookingPricingInputs = {
  serviceDate: string;
  serviceTime: string;
  vehicleClassKey: string;
  stops: BookingStops;
  customerId?: string | null;
  customerDiscountPercentage?: string | null;
  /** Set on the return leg of a return booking; drives the return ride discount. */
  journeyLeg?: "outbound" | "return" | null;
  /** POI fee IDs (trigger "confirmation") the dispatcher explicitly confirmed. */
  confirmedPoiFeeIds: string[];
};

export type BookingPricingContext = {
  configuration: FareSettingsConfiguration;
  fareSettingsVersion: number;
  airports: AirportFeeRecord[];
  pois: PoiRecord[];
  poiFees: PoiFeeRecord[];
  operationalBase: OperationalBase | null;
  route: BookingRoute;
  /** Latest stored LEZ/ULEZ/Congestion Charge/tunnel schedule versions; missing or inactive schedules leave charges unresolved. */
  roadChargeSchedules?: RoadChargeScheduleSet;
  /** Test seam only; production leaves this unset so unverified CC/tunnel geometry keeps those charges unresolved. */
  roadChargeOptions?: RoadChargeLineOptions;
};

export type BookingPrice = {
  status: "complete" | "incomplete";
  /** Sum of applied/zero lines; null whenever any line is unresolved. */
  total: string | null;
  lines: PriceLine[];
  unresolvedCount: number;
  fareSettingsVersion: number;
};

function deadMileageLine(inputs: BookingPricingInputs, context: BookingPricingContext): PriceLine {
  const settings = context.configuration.deadMileage;
  const label = "Dead miles fee";
  if (!settings?.enabled) {
    return { type: "dead-mileage", label, status: "not-applicable", amount: null, basis: "Dead miles fee is inactive in Fare Settings.", source: {} };
  }
  const radius = Number(settings.freeRadiusMiles);
  const rate = Number(settings.ratePerMile);
  const operationalBase = context.operationalBase;
  const { pickup, dropoff } = inputs.stops;
  const stopsVerified = [pickup, dropoff].every((stop) =>
    stop.coordinatesVerified && typeof stop.latitude === "number" && typeof stop.longitude === "number");
  if (!operationalBase || !isOperationalBaseVerified(operationalBase) || !stopsVerified) {
    return {
      type: "dead-mileage",
      label,
      status: "unresolved",
      amount: null,
      basis: "Dead miles fee needs a verified operational base and verified pick-up and drop-off coordinates.",
      source: {}
    };
  }
  const origin = { latitude: operationalBase.latitude!, longitude: operationalBase.longitude! };
  const nearestMiles = Math.min(
    geodesicDistanceMiles(origin, { latitude: pickup.latitude!, longitude: pickup.longitude! }),
    geodesicDistanceMiles(origin, { latitude: dropoff.latitude!, longitude: dropoff.longitude! })
  );
  const chargeableMiles = Math.max(0, nearestMiles - radius);
  const pennies = BigInt(Math.round(chargeableMiles * rate * 100));
  const source = { nearestMiles, radiusMiles: radius, ratePerMile: settings.ratePerMile, chargeableMiles };
  if (pennies === 0n) {
    return { type: "dead-mileage", label, status: "zero", amount: "0.00", basis: "Nearest pick-up or drop-off is within the free radius.", source };
  }
  return {
    type: "dead-mileage",
    label,
    status: "applied",
    amount: formatPennies(pennies),
    basis: `Nearest pick-up or drop-off is ${nearestMiles.toFixed(2)} miles from the operational base; ${chargeableMiles.toFixed(2)} miles beyond the ${radius}-mile radius at £${settings.ratePerMile} per mile.`,
    source
  };
}

function toPennies(amount: string): bigint | null {
  const match = /^(-?)(\d{1,9})\.(\d{2})$/.exec(amount);
  if (!match) return null;
  const value = BigInt(match[2]) * 100n + BigInt(match[3]);
  return match[1] ? -value : value;
}

export function formatPennies(pennies: bigint): string {
  const sign = pennies < 0n ? "-" : "";
  const absolute = pennies < 0n ? -pennies : pennies;
  return `${sign}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}`;
}

export function formatFareTotal(amount: string | null): string {
  const pennies = toPennies(amount ?? "");
  if (pennies === null) return "—";
  const absolute = pennies < 0n ? -pennies : pennies;
  if (absolute % 100n !== 0n) return formatPennies(pennies);
  return `${pennies < 0n ? "-" : ""}${absolute / 100n}`;
}

function percentageOfPennies(pennies: bigint, percentage: string): bigint {
  const [whole, fraction = ""] = percentage.split(".");
  const scale = 10n ** BigInt(fraction.length);
  const percentageUnits = BigInt(whole || "0") * scale + BigInt(fraction || "0");
  const denominator = scale * 100n;
  return (pennies * percentageUnits + denominator / 2n) / denominator;
}

function money(pennies: bigint): string {
  const value = formatPennies(pennies < 0n ? -pennies : pennies);
  return `${pennies < 0n ? "-" : ""}£${value}`;
}

function feeLine(
  type: PriceLineType,
  label: string,
  amount: string,
  basis: string,
  source: Record<string, unknown>
): PriceLine {
  const pennies = toPennies(amount);
  if (pennies === null || pennies < 0n) {
    return { type, label, status: "unresolved", amount: null, basis: `Configured amount "${amount}" is not a valid GBP amount. ${basis}`, source };
  }
  return { type, label, status: pennies === 0n ? "zero" : "applied", amount: formatPennies(pennies), basis, source };
}

/** Names the free-text address (pickup or drop-off) that has no postcode, so staff know what to correct. */
function missingPostcodeMessage(stops: BookingStops): string {
  const missing = [stops.pickup, stops.dropoff]
    .filter((stop) => stop.kind === "address" && !stop.postcode)
    .map((stop) => `"${stop.label}"`);
  return missing.length
    ? `The location discount needs a postcode, and ${missing.join(" and ")} has none. Select the address again from the suggestions so its postcode is taken from the map, or correct it.`
    : "The location discount could not be resolved because the other journey endpoint has no valid structured postcode.";
}

function endpoint(stop: BookingStop): JourneyEndpoint {
  return {
    managedLocation: stop.kind === "address" || !stop.managedId ? null : { type: stop.kind, id: stop.managedId },
    postcode: stop.postcode,
    coordinates: stop.latitude === null || stop.longitude === null ? null : { latitude: stop.latitude, longitude: stop.longitude }
  };
}

/** The additional distance slabs set linked to this stop's managed airport or POI; free-text addresses never match. */
function linkedSlabSet(stop: BookingStop, sets: AdditionalDistanceSlabSet[]): AdditionalDistanceSlabSet | null {
  if (stop.kind === "address" || !stop.managedId) return null;
  const target = { type: stop.kind, id: stop.managedId };
  return sets.find((set) => set.targets.some((item) => item.type === target.type && item.id === target.id)) ?? null;
}

function rideFareLine(inputs: BookingPricingInputs, context: BookingPricingContext): PriceLine {
  const label = "Ride fare";
  const sets = resolveAdditionalDistanceSlabSets(context.configuration);
  const pickupSet = linkedSlabSet(inputs.stops.pickup, sets);
  const dropoffSet = linkedSlabSet(inputs.stops.dropoff, sets);
  const slabSet = pickupSet ?? dropoffSet;
  const slabs = slabSet ? slabSet.distanceSlabs : (context.configuration.distanceSlabs ?? []);
  const slabSource = slabSet ? `additional distance slabs set "${slabSet.name}"` : "standard Distance Slabs";
  const minimumRules = matchingMinimumFareRules(inputs, context);
  const source: Record<string, unknown> = {
    fareSettingsVersion: context.fareSettingsVersion,
    distanceSlabs: slabs.map((slab) => ({ ...slab })),
    distanceSlabsSet: slabSet ? { id: slabSet.id, name: slabSet.name } : null,
    minimumFareRules: minimumRules.map((rule) => ({ ...rule }))
  };
  if (context.route.status !== "resolved") {
    return { type: "ride-fare", label, status: "unresolved", amount: null, basis: `Route distance unavailable: ${context.route.message}`, source };
  }
  source.distanceMiles = context.route.distanceMiles;
  if (pickupSet && dropoffSet && pickupSet.id !== dropoffSet.id) {
    return {
      type: "ride-fare",
      label,
      status: "unresolved",
      amount: null,
      basis: `Pick-up is linked to the additional distance slabs set "${pickupSet.name}" and drop-off to "${dropoffSet.name}"; the ride fare cannot choose between them.`,
      source
    };
  }
  if (!slabs.length || Object.keys(validateDistanceSlabsForm({ distanceSlabs: slabs }).errors).length) {
    const basis = slabSet
      ? `The additional distance slabs set "${slabSet.name}" has no valid schedule.`
      : "No valid Distance Slabs schedule is configured in Fare Settings.";
    return { type: "ride-fare", label, status: "unresolved", amount: null, basis, source };
  }
  let slabFare: string;
  try {
    slabFare = calculateDistanceSlabFare(slabs, context.route.distanceMiles);
  } catch (error) {
    if (!(error instanceof TypeError)) throw error;
    return { type: "ride-fare", label, status: "unresolved", amount: null, basis: error.message, source };
  }
  source.distanceSlabsFare = slabFare;
  let pennies = toPennies(slabFare)!;
  const parts = [`${Number(context.route.distanceMiles).toFixed(2)} mi on ${slabSource} = £${slabFare}`];
  let governing: (typeof minimumRules)[number] | null = null;
  for (const rule of minimumRules) {
    const minimum = toPennies(rule.minimumBaseFare);
    if (minimum === null) {
      return { type: "ride-fare", label, status: "unresolved", amount: null, basis: `Minimum fare rule "${rule.name}" has an invalid amount.`, source };
    }
    if (minimum > pennies) {
      pennies = minimum;
      governing = rule;
    }
  }
  if (governing) {
    parts.push(`minimum fare rule "${governing.name}" (£${governing.minimumBaseFare}) applies`);
  } else if (minimumRules.length) {
    parts.push(`minimum fare ${minimumRules.map((rule) => `"${rule.name}" £${rule.minimumBaseFare}`).join(", ")} not reached`);
  }
  source.minimumFareRuleApplied = governing?.id ?? null;
  return {
    type: "ride-fare",
    label,
    status: pennies === 0n ? "zero" : "applied",
    amount: formatPennies(pennies),
    basis: parts.join("; ") + ".",
    source
  };
}

/** Minimum-fare rules for the active managed airport on the journey's pickup or drop-off. */
function matchingMinimumFareRules(inputs: BookingPricingInputs, context: BookingPricingContext): MinimumFareRule[] {
  const pickupAirport = inputs.stops.pickup.kind === "airport" ? inputs.stops.pickup.managedId : null;
  const dropoffAirport = inputs.stops.dropoff.kind === "airport" ? inputs.stops.dropoff.managedId : null;
  const activeAirportIds = new Set(context.airports.map((airport) => airport.id));
  return (context.configuration.minimumFareRules ?? []).filter((rule) =>
    activeAirportIds.has(rule.poiId) && (rule.poiId === pickupAirport || rule.poiId === dropoffAirport));
}

/** The highest valid minimum base fare among the matching rules, or null when none applies. */
function minimumFareFloor(rules: MinimumFareRule[]): bigint | null {
  let floor: bigint | null = null;
  for (const rule of rules) {
    const minimum = toPennies(rule.minimumBaseFare);
    if (minimum !== null && (floor === null || minimum > floor)) floor = minimum;
  }
  return floor;
}

/** A ride-fare discount, limited so the discounted ride fare never falls below the minimum fare floor. */
function limitedRideDiscount(ridePennies: bigint, percentage: string, floor: bigint | null): { pennies: bigint; limited: boolean } {
  const discount = percentageOfPennies(ridePennies, percentage);
  if (floor === null) return { pennies: discount, limited: false };
  const headroom = ridePennies > floor ? ridePennies - floor : 0n;
  return discount > headroom ? { pennies: headroom, limited: true } : { pennies: discount, limited: false };
}

function floorNote(limited: boolean, floor: bigint | null): string {
  return limited && floor !== null ? ` The discount is limited so the ride fare stays at the £${formatPennies(floor)} minimum fare.` : "";
}

function floorSource(limited: boolean, floor: bigint | null) {
  return { minimumFareFloor: floor === null ? null : formatPennies(floor), limitedToMinimumFare: limited };
}

/** A stored customer discount of "0.00" is no discount, so it must not block return or location discounts. */
function activeCustomerDiscount(value: string | null | undefined): string | null {
  return value && Number(value) > 0 ? value : null;
}

/** True when the pick-up or drop-off managed airport is ticked "Exclude from the return ride discount". */
function returnDiscountExcludedByAirport(inputs: BookingPricingInputs, context: BookingPricingContext): boolean {
  return [inputs.stops.pickup, inputs.stops.dropoff].some((stop) => stop.kind === "airport" && Boolean(stop.managedId)
    && context.airports.some((airport) => airport.id === stop.managedId && airport.excludedFromReturnDiscount));
}

function discountLine(inputs: BookingPricingInputs, context: BookingPricingContext, ride: PriceLine): PriceLine {
  const customerDiscount = activeCustomerDiscount(inputs.customerDiscountPercentage);
  const floor = minimumFareFloor(matchingMinimumFareRules(inputs, context));
  const returnDiscount = context.configuration.returnRideDiscount;
  if (!customerDiscount && inputs.journeyLeg === "return" && returnDiscount?.enabled
    && !returnDiscountExcludedByAirport(inputs, context)) {
    const percentage = returnDiscount.percentage;
    const label = `Return ride discount (${percentage}%)`;
    const source = { source: "return-ride-discount", discountPercentage: percentage };
    if (ride.status === "unresolved" || ride.amount === null) {
      return {
        type: "location-discount",
        label,
        status: "unresolved",
        amount: null,
        basis: "A return ride discount applies, but the ride fare it applies to is unresolved.",
        source
      };
    }
    const { pennies, limited } = limitedRideDiscount(toPennies(ride.amount)!, percentage, floor);
    return {
      type: "location-discount",
      label,
      status: pennies === 0n ? "zero" : "applied",
      amount: formatPennies(-pennies),
      basis: `Return ride discount of ${percentage}% applied to the return ride fare (£${ride.amount}) only; fees are never discounted.${floorNote(limited, floor)}`,
      source: { ...source, ...floorSource(limited, floor) }
    };
  }
  if (customerDiscount) {
    const source = {
      source: "customer-profile",
      customerId: inputs.customerId ?? null,
      discountPercentage: customerDiscount,
      precedence: "customer-discount-over-location-discount"
    };
    if (ride.status === "unresolved" || ride.amount === null) {
      return {
        type: "location-discount",
        label: `Customer discount (${customerDiscount}%)`,
        status: "unresolved",
        amount: null,
        basis: "A customer-profile discount applies, but the ride fare it applies to is unresolved.",
        source
      };
    }
    const { pennies, limited } = limitedRideDiscount(toPennies(ride.amount)!, customerDiscount, floor);
    return {
      type: "location-discount",
      label: `Customer discount (${customerDiscount}%)`,
      status: pennies === 0n ? "zero" : "applied",
      amount: formatPennies(-pennies),
      basis: `Customer-profile discount of ${customerDiscount}% applied to the ride fare (£${ride.amount}) only; it takes precedence over location discounts, and fees are never discounted.${floorNote(limited, floor)}`,
      source: { ...source, ...floorSource(limited, floor) }
    };
  }
  const resolution = resolveJourneyLocationDiscount({
    postcodeRules: resolveLocationDiscountRules(context.configuration),
    radiusRules: resolveRadiusLocationDiscountRules(context.configuration),
    origin: endpoint(inputs.stops.pickup),
    destination: endpoint(inputs.stops.dropoff),
    serviceDate: inputs.serviceDate,
    operationalBase: context.operationalBase,
    locationCentres: [
      ...context.airports.map((airport) => ({ location: { type: "airport" as const, id: airport.id }, latitude: airport.pickupLatitude, longitude: airport.pickupLongitude })),
      ...context.pois.map((poi) => ({ location: { type: "poi" as const, id: poi.id }, latitude: poi.latitude, longitude: poi.longitude }))
    ]
  });
  const label = "Location discount";
  if (resolution.status === "unresolved") {
    const basis = resolution.reason === "missing-postcode"
      ? missingPostcodeMessage(inputs.stops)
      : resolution.message;
    return { type: "location-discount", label, status: "unresolved", amount: null, basis, source: { ruleIds: resolution.ruleIds, reason: resolution.reason } };
  }
  if (resolution.status === "no-match") {
    const superseded = resolution.precedence.supersededPostcodeRuleIds.length
      ? " A radius rule governs this location and the other endpoint is outside its radius, so postcode rules are not used."
      : "";
    return {
      type: "location-discount",
      label,
      status: "not-applicable",
      amount: null,
      basis: `No active location discount matches this journey.${superseded}`,
      source: { precedence: resolution.precedence }
    };
  }
  const describe = resolution.source === "postcode"
    ? `Location-based discount "${resolution.rule.name}" (${resolution.discountPercentage}%, postcode ${resolution.endpointPostcode} matched ${resolution.matchedEntry})`
    : resolution.source === "location-radius"
      ? `Location radius discount "${resolution.rule.name}" (${resolution.discountPercentage}%, within ${resolution.rule.radiusMiles} mi of the airport or POI; endpoint ${resolution.endpointDistanceMiles} mi away)`
      : `Operational-base radius discount "${resolution.rule.name}" (${resolution.discountPercentage}%, within ${resolution.rule.radiusMiles} mi; endpoint ${resolution.endpointDistanceMiles} mi from base)`;
  const source = {
    source: resolution.source,
    ruleId: resolution.rule.id,
    direction: resolution.direction,
    discountPercentage: resolution.discountPercentage,
    precedence: resolution.precedence,
    ...(resolution.source === "postcode"
      ? { endpointPostcode: resolution.endpointPostcode, matchedEntry: resolution.matchedEntry }
      : { radiusMiles: resolution.rule.radiusMiles, endpointDistanceMiles: resolution.endpointDistanceMiles, operationalBase: resolution.operationalBase, centreLocation: resolution.centreLocation })
  };
  if (ride.status === "unresolved" || ride.amount === null) {
    return { type: "location-discount", label: `${label}: ${resolution.rule.name}`, status: "unresolved", amount: null, basis: `${describe} matches, but the ride fare it applies to is unresolved.`, source };
  }
  const { pennies, limited } = limitedRideDiscount(toPennies(ride.amount)!, resolution.discountPercentage, floor);
  return {
    type: "location-discount",
    label: `${label}: ${resolution.rule.name}`,
    status: pennies === 0n ? "zero" : "applied",
    amount: formatPennies(-pennies),
    basis: `${describe} applied to the ride fare (£${ride.amount}) only; fees are never discounted.${floorNote(limited, floor)}`,
    source: { ...source, ...floorSource(limited, floor) }
  };
}

function airportLines(inputs: BookingPricingInputs, context: BookingPricingContext): PriceLine[] {
  const lines: PriceLine[] = [];
  const entries: Array<["airport-pickup-fee" | "airport-dropoff-fee", BookingStop, string]> = [
    ["airport-pickup-fee", inputs.stops.pickup, "Airport pick-up fee"],
    ["airport-dropoff-fee", inputs.stops.dropoff, "Airport drop-off fee"]
  ];
  for (const [type, stop, label] of entries) {
    if (stop.kind !== "airport" || !stop.managedId) {
      lines.push({ type, label, status: "not-applicable", amount: null, basis: `The ${type === "airport-pickup-fee" ? "pickup" : "drop-off"} is not a managed airport.`, source: {} });
      continue;
    }
    const airport = context.airports.find((record) => record.id === stop.managedId);
    if (!airport) {
      lines.push({ type, label, status: "unresolved", amount: null, basis: "The selected airport has no active Airport Fees record.", source: { airportId: stop.managedId } });
      continue;
    }
    const pickup = type === "airport-pickup-fee";
    const amount = pickup ? airport.pickupFee : airport.dropoffFee;
    const basis = pickup
      ? `Airport Fees record "${airport.displayName}" pick-up fee. ${formatAirportPickupTimingRule(airport)}`
      : `Airport Fees record "${airport.displayName}" drop-off fee.`;
    lines.push(feeLine(type, `${label} — ${airport.displayName}`, amount, basis, {
      airportId: airport.id,
      airportUpdatedAt: airport.updatedAt,
      configuredAmount: amount,
      ...(pickup ? {
        pickupTimeReference: airport.pickupTimeReference,
        pickupDeferredMinutes: airport.pickupDeferredMinutes,
        pickupFeeCoveredMinutes: airport.pickupFeeCoveredMinutes
      } : {})
    }));
  }
  return lines;
}

function poiLines(inputs: BookingPricingInputs, context: BookingPricingContext): PriceLine[] {
  const lines: PriceLine[] = [];
  const ordered = [inputs.stops.pickup, ...inputs.stops.vias, inputs.stops.dropoff];
  const seen = new Set<string>();
  for (const stop of ordered) {
    if (stop.kind !== "poi" || !stop.managedId || seen.has(stop.managedId)) continue;
    seen.add(stop.managedId);
    const poi = context.pois.find((record) => record.id === stop.managedId);
    const name = poi?.displayName ?? stop.label;
    if (!poi) {
      lines.push({ type: "poi-fee", label: `POI fee — ${name}`, status: "unresolved", amount: null, basis: "The selected POI is no longer an active managed POI.", source: { poiId: stop.managedId } });
      continue;
    }
    const fees = context.poiFees.filter((fee) => fee.poiId === poi.id);
    if (!fees.length) {
      lines.push({ type: "poi-fee", label: `POI fee — ${name}`, status: "not-applicable", amount: null, basis: "No POI fee is configured for this POI.", source: { poiId: poi.id } });
      continue;
    }
    for (const fee of fees) {
      const label = `POI fee — ${name}: ${fee.action}`;
      const source = { poiId: poi.id, poiFeeId: fee.id, action: fee.action, trigger: fee.trigger, configuredAmount: fee.amount, feeUpdatedAt: fee.updatedAt };
      const basis = `${fee.feeBasis || "Configured POI fee"} (trigger: ${fee.trigger === "selection" ? "on POI selection" : "on dispatcher confirmation"}).`;
      if (fee.trigger === "confirmation" && !inputs.confirmedPoiFeeIds.includes(fee.id)) {
        lines.push({ type: "poi-fee", label, status: "not-applicable", amount: null, basis: `Not confirmed by the dispatcher. ${basis}`, source });
        continue;
      }
      lines.push(feeLine("poi-fee", label, fee.amount, basis, source));
    }
  }
  return lines;
}

function minutesOf(time: string): number {
  const [hours, minutes] = time.split(":").map(Number);
  return hours * 60 + minutes;
}

function validSurchargePercentage(value: string): boolean {
  return /^(?:\d+(?:\.\d+)?|\.\d+)$/.test(value) && Number.isFinite(Number(value)) && Number(value) >= 0;
}

function percentageSurchargeLine(
  label: string,
  kind: "Daily" | "Bank-holiday",
  percentage: string,
  ride: PriceLine,
  source: Record<string, unknown>
): PriceLine {
  if (!validSurchargePercentage(percentage)) {
    return { type: "time-surcharge", label, status: "unresolved", amount: null, basis: `${kind} surcharge has an invalid percentage and cannot be calculated.`, source };
  }
  if (ride.status === "unresolved" || ride.amount === null) {
    return { type: "time-surcharge", label, status: "unresolved", amount: null, basis: `${kind} surcharge of ${percentage}% applies, but the ride fare it is based on is unresolved.`, source };
  }
  const ridePennies = toPennies(ride.amount);
  if (ridePennies === null) {
    return { type: "time-surcharge", label, status: "unresolved", amount: null, basis: `${kind} surcharge applies, but the ride fare amount is invalid.`, source };
  }
  const surchargePennies = percentageOfPennies(ridePennies, percentage);
  return {
    type: "time-surcharge",
    label,
    status: surchargePennies === 0n ? "zero" : "applied",
    amount: formatPennies(surchargePennies),
    basis: `${kind} surcharge of ${percentage}% applied to the ride fare (£${ride.amount}) only, before discounts; separate fees and charges are excluded.`,
    source: { ...source, calculationBase: "ride-fare-before-discount", rideFare: ride.amount }
  };
}

/**
 * Flat operator-set risk fee for any journey whose route enters the London Congestion Charge zone (the same zone
 * detection as the TfL charge). Its amount is set in Fare settings and does not follow TfL prices.
 */
function congestionZoneRiskLine(context: BookingPricingContext): PriceLine | null {
  const setting = context.configuration.congestionZoneRiskSurcharge;
  if (!setting?.enabled) return null;
  const label = "Congestion zone risk fee";
  const source = { source: "congestion-zone-risk-fee" };
  if (context.route.status !== "resolved") {
    return { type: "congestion-zone-risk-fee", label, status: "unresolved", amount: null, basis: "The route is unresolved, so it cannot be checked for the London Congestion Charge zone.", source };
  }
  const entered = context.route.zones.some((zone) => zone.zone === "london-congestion-charge");
  if (!entered) return null;
  return feeLine("congestion-zone-risk-fee", label, setting.amount,
    "The journey enters the London Congestion Charge zone. This operator risk fee is independent of the TfL charge.", source);
}

function surchargeLine(inputs: BookingPricingInputs, context: BookingPricingContext, ride: PriceLine): PriceLine {
  const label = "Time-based fare surcharge";
  const local = `${inputs.serviceDate}T${inputs.serviceTime}`;
  const bankHoliday = context.configuration.bankHolidaySurcharge;
  const period = bankHoliday?.enabled
    ? bankHoliday.periods.find((entry) => entry.startDateTime <= local && local < entry.endDateTime)
    : undefined;
  if (period) {
    return percentageSurchargeLine(`${label} — ${period.label}`, "Bank-holiday", period.percentage, ride, { period });
  }
  const daily = context.configuration.dailySurcharge;
  if (daily?.enabled && /^\d{2}:\d{2}$/.test(daily.startTime) && /^\d{2}:\d{2}$/.test(daily.endTime)) {
    const start = minutesOf(daily.startTime);
    const end = minutesOf(daily.endTime);
    const at = minutesOf(inputs.serviceTime);
    const within = start <= end ? at >= start && at < end : at >= start || at < end;
    if (within) {
      return percentageSurchargeLine(`${label} — daily ${daily.startTime}–${daily.endTime}`, "Daily", daily.percentage, ride, { daily });
    }
  }
  return { type: "time-surcharge", label, status: "not-applicable", amount: null, basis: "No enabled daily or bank-holiday surcharge covers this service time.", source: {} };
}

function fixedEndpointMatches(rule: FixedFareEndpoint, stop: BookingStop): boolean | "unknown" {
  if (rule.type === "poi") return Boolean(stop.managedId) && stop.kind !== "address" && stop.managedId === rule.poiId;
  if (!stop.postcode) return "unknown";
  const full = normalizeUkPostcode(stop.postcode, "full");
  if (!full) return "unknown";
  return rule.scope === "full" ? full === rule.postcode : full.slice(0, full.indexOf(" ")) === rule.postcode;
}

function fixedFareLine(inputs: BookingPricingInputs, context: BookingPricingContext): PriceLine {
  const matches: NonNullable<typeof context.configuration.fixedFares> = [];
  let unknownMatch = false;
  for (const rule of context.configuration.fixedFares ?? []) {
    const originMatches = fixedEndpointMatches(rule.origin, inputs.stops.pickup);
    const destinationMatches = fixedEndpointMatches(rule.destination, inputs.stops.dropoff);
    if (originMatches === false || destinationMatches === false) continue;
    if (originMatches === true && destinationMatches === true) matches.push(rule);
    else unknownMatch = true;
  }
  if (unknownMatch) {
    return {
      type: "fixed-fare",
      label: matches.length ? `Fixed fare rule — ${matches.map((rule) => rule.name).join(", ")}` : "Fixed fare rule — postcode match unknown",
      status: "unresolved",
      amount: null,
      basis: "A configured fixed fare rule may match this journey, but a required endpoint postcode is unavailable, so the fixed fare cannot be ruled out.",
      source: { fixedFareRuleIds: matches.map((rule) => rule.id), postcodeMatchUnknown: true }
    };
  }
  if (!matches.length) {
    return { type: "fixed-fare", label: "Fixed fare rule", status: "not-applicable", amount: null, basis: "No fixed fare rule matches this pickup → drop-off.", source: {} };
  }
  return {
    type: "fixed-fare",
    label: `Fixed fare rule — ${matches.map((rule) => rule.name).join(", ")}`,
    status: "unresolved",
    amount: null,
    basis: "A fixed fare rule matches this journey, but how fixed fares replace Distance Slabs pricing has not been defined; the quote cannot be confirmed.",
    source: { fixedFareRuleIds: matches.map((rule) => rule.id) }
  };
}

/**
 * Prices a booking as separately itemized lines. The ride fare is the standard Distance Slabs fare raised to any
 * minimum fare rule for the exact pickup/drop-off airport ID; discounts and time-based surcharges use that ride fare
 * only, before discounts, while every fee and charge is its own line. A total is returned only when no line is unresolved.
 */
export function priceBooking(inputs: BookingPricingInputs, context: BookingPricingContext): BookingPrice {
  const ride = rideFareLine(inputs, context);
  const lines: PriceLine[] = [
    ride,
    discountLine(inputs, context, ride),
    ...airportLines(inputs, context),
    ...poiLines(inputs, context),
    ...roadChargeLines(inputs.serviceDate, inputs.serviceTime, roadChargeProfileForBookingClass(inputs.vehicleClassKey), context.route, context.roadChargeSchedules ?? {}, context.roadChargeOptions),
    surchargeLine(inputs, context, ride),
    fixedFareLine(inputs, context),
    deadMileageLine(inputs, context),
  ];
  const riskLine = congestionZoneRiskLine(context);
  if (riskLine) lines.push(riskLine);
  const unresolvedCount = lines.filter((line) => line.status === "unresolved").length;
  const unroundedTotal = unresolvedCount
    ? null
    : lines.reduce((sum, line) => sum + (line.amount === null ? 0n : toPennies(line.amount)!), 0n);
  if (unroundedTotal !== null && unroundedTotal < 0n) {
    throw new Error("Booking total cannot be negative.");
  }
  const total = unroundedTotal === null ? null : formatPennies((unroundedTotal / 100n) * 100n);
  return { status: unresolvedCount ? "incomplete" : "complete", total, lines, unresolvedCount, fareSettingsVersion: context.fareSettingsVersion };
}

export function describeMoney(amount: string | null): string {
  if (amount === null) return "—";
  return money(toPennies(amount) ?? 0n);
}
