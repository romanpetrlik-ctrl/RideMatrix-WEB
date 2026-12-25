import assert from "node:assert/strict";
import test from "node:test";
import type { AirportFeeRecord } from "./airport-fees";
import { formatFareTotal, priceBooking, type BookingPricingContext, type BookingPricingInputs, type BookingStop, type PriceLine } from "./booking-pricing";
import type { BookingRoute, RoadChargeZoneDetection } from "./booking-routing";
import { EARTH_RADIUS_MILES, type OperationalBase } from "./dead-mileage";
import {
  EMPTY_FARE_SETTINGS,
  type FareSettingsConfiguration,
  type LocationDiscountRule,
  type RadiusLocationDiscountRule
} from "./fare-settings";
import type { PoiFeeRecord, PoiRecord } from "./poi-management";
import { applyRoadChargeActivation, roadChargeScheduleSeeds } from "./road-charge-schedules";

const timestamp = "2026-01-01T00:00:00.000Z";
const slabs = [
  { startMiles: "0", endMiles: "10", ratePerMile: "2.00" },
  { startMiles: "10", endMiles: "30", ratePerMile: "1.50" },
  { startMiles: "30", endMiles: "", ratePerMile: "1.00" }
];

function airport(id: string, overrides: Partial<AirportFeeRecord> = {}): AirportFeeRecord {
  return {
    id,
    displayName: `Airport ${id}`,
    dropoffPlaceId: `${id}-drop`,
    dropoffLocationLabel: "Departures",
    dropoffLatitude: 51.47,
    dropoffLongitude: -0.45,
    dropoffFee: "6.00",
    pickupPlaceId: `${id}-pick`,
    pickupLocationLabel: "Arrivals",
    pickupLatitude: 51.471,
    pickupLongitude: -0.451,
    pickupFee: "7.00",
    pickupTimeReference: "ALT",
    pickupDeferredEnabled: false,
    pickupDeferredMinutes: null,
    pickupFeeCoveredMinutes: 60,
    excludedFromReturnDiscount: false,
    createdAt: timestamp,
    updatedAt: timestamp,
    ...overrides
  };
}

function poi(id: string): PoiRecord {
  return { id, displayName: `POI ${id}`, category: "Hotel", placeId: `${id}-place`, locationLabel: "Front door", latitude: 51.5, longitude: -0.12, notes: "", createdAt: timestamp, updatedAt: timestamp };
}

function poiFee(id: string, poiId: string, overrides: Partial<PoiFeeRecord> = {}): PoiFeeRecord {
  return { id, poiId, poiDisplayName: `POI ${poiId}`, action: "Entry", amount: "4.50", currency: "GBP", feeBasis: "Per entry", trigger: "selection", notes: "", createdAt: timestamp, updatedAt: timestamp, ...overrides };
}

const base: OperationalBase = { operatorId: "op", latitude: 50.8, longitude: -1.9, providerPlaceId: "base", coordinatesVerified: true, updatedAt: timestamp };
const northOfBase = (miles: number) => 50.8 + (miles / EARTH_RADIUS_MILES) * 180 / Math.PI;

function airportStop(id: string): BookingStop {
  return { kind: "airport", managedId: id, placeId: `${id}-pick`, label: `Airport ${id}`, latitude: 51.47, longitude: -0.45, coordinatesVerified: true, postcode: null };
}
function poiStop(id: string, label = `POI ${id}`): BookingStop {
  return { kind: "poi", managedId: id, placeId: `${id}-place`, label, latitude: 51.5, longitude: -0.12, coordinatesVerified: true, postcode: null };
}
function addressStop(latitude: number, postcode: string | null, label = "1 High Street"): BookingStop {
  return { kind: "address", managedId: null, placeId: "place-address", label, latitude, longitude: -1.9, coordinatesVerified: true, postcode };
}

function route(distanceMiles: string, overrides: Partial<Extract<BookingRoute, { status: "resolved" }>> = {}): BookingRoute {
  return {
    status: "resolved",
    provider: "google-routes",
    distanceMeters: Math.round(Number(distanceMiles) * 1609.344),
    distanceMiles,
    durationSeconds: 1800,
    trafficModel: "traffic-aware",
    path: [{ latitude: 51, longitude: -1 }, { latitude: 51.1, longitude: -1.1 }],
    tollsReported: false,
    zones: [],
    tunnelCrossings: [],
    computedAt: timestamp,
    ...overrides
  };
}

function zoneHit(zone: RoadChargeZoneDetection["zone"], label: string): RoadChargeZoneDetection {
  return { zone, label, evidence: { method: "route-polygon-intersection", segmentIndex: 0, firstContact: { latitude: 51.5, longitude: -0.12 }, boundaryDataset: "test" } };
}

function inputs(overrides: Partial<BookingPricingInputs> = {}): BookingPricingInputs {
  return {
    serviceDate: "2027-03-10",
    serviceTime: "10:00",
    vehicleClassKey: "standard_sedan_hatchback",
    stops: { pickup: addressStop(northOfBase(50), null, "Start"), vias: [], dropoff: addressStop(northOfBase(60), null, "End") },
    confirmedPoiFeeIds: [],
    ...overrides
  };
}

function context(overrides: Omit<Partial<BookingPricingContext>, "configuration"> & { configuration?: Partial<FareSettingsConfiguration> } = {}): BookingPricingContext {
  const { configuration, ...rest } = overrides;
  return {
    configuration: { ...EMPTY_FARE_SETTINGS, distanceSlabs: slabs, ...configuration },
    fareSettingsVersion: 7,
    airports: [airport("rm-lhr"), airport("rm-lgw")],
    pois: [poi("poi-a"), poi("poi-b")],
    poiFees: [],
    operationalBase: base,
    route: route("12"),
    roadChargeOptions: { codeCalculationBlockers: () => [] },
    ...rest
  };
}

const lineOf = (lines: PriceLine[], type: PriceLine["type"]) => lines.filter((line) => line.type === type);
const one = (lines: PriceLine[], type: PriceLine["type"]) => {
  const matches = lineOf(lines, type);
  assert.equal(matches.length, 1, `expected exactly one ${type} line`);
  return matches[0];
};
const roadCharge = (lines: PriceLine[], scheme: string) => {
  const matches = lines.filter((line) => line.type === "road-charge" && (line.source as Record<string, unknown>).scheme === scheme);
  assert.equal(matches.length, 1, `expected exactly one ${scheme} road-charge line`);
  return matches[0];
};
const pennies = (amount: string) => Math.round(Number(amount) * 100);

test("ride fare charges each Distance Slab progressively, boundaries belong to the next slab and fractions are rounded once", () => {
  const cases: Array<[string, string]> = [
    ["10", "20.00"],
    ["10.5", "20.75"],
    ["30", "50.00"],
    ["12.345678", "23.52"],
    ["145.333333", "165.33"]
  ];
  for (const [miles, expected] of cases) {
    const price = priceBooking(inputs(), context({ route: route(miles) }));
    const ride = one(price.lines, "ride-fare");
    assert.equal(ride.status, "applied", miles);
    assert.equal(ride.amount, expected, miles);
    assert.match(ride.basis, /standard Distance Slabs/);
  }
});

test("a journey touching an airport or POI linked to an additional distance slabs set prices the ride fare with that set only", () => {
  const configuration = {
    additionalDistanceSlabSets: [{
      id: "set-lhr",
      name: "Heathrow terminals",
      targets: [{ type: "airport" as const, id: "rm-lhr" }, { type: "poi" as const, id: "poi-a" }],
      distanceSlabs: [{ startMiles: "0", endMiles: "", ratePerMile: "3.00" }]
    }]
  };
  const journey = inputs({ stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: addressStop(51.2, null) } });
  const base = priceBooking(journey, context({ route: route("10") }));
  const linked = priceBooking(journey, context({ configuration, route: route("10") }));
  assert.equal(one(base.lines, "ride-fare").amount, "20.00");
  assert.equal(one(linked.lines, "ride-fare").amount, "30.00");
  assert.match(one(linked.lines, "ride-fare").basis, /additional distance slabs set "Heathrow terminals"/);
  const separateCharges = (lines: PriceLine[]) => lines.filter((line) => line.type !== "ride-fare").map((line) => [line.type, line.label, line.amount, line.status]);
  assert.deepEqual(separateCharges(linked.lines), separateCharges(base.lines), "fees and other separate charges are unchanged");

  const poiDropoff = priceBooking(inputs({ stops: { pickup: addressStop(51.2, null), vias: [], dropoff: poiStop("poi-a") } }), context({ configuration, route: route("10") }));
  assert.equal(one(poiDropoff.lines, "ride-fare").amount, "30.00");
  const bothEnds = priceBooking(inputs({ stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: poiStop("poi-a") } }), context({ configuration, route: route("10") }));
  assert.equal(one(bothEnds.lines, "ride-fare").amount, "30.00", "both ends linked to the same set use it once");
});

test("pick-up and drop-off linked to different additional distance slabs sets leave the ride fare unresolved", () => {
  const configuration = {
    additionalDistanceSlabSets: [
      { id: "set-lhr", name: "Heathrow terminals", targets: [{ type: "airport" as const, id: "rm-lhr" }], distanceSlabs: [{ startMiles: "0", endMiles: "", ratePerMile: "3.00" }] },
      { id: "set-lgw", name: "Gatwick terminals", targets: [{ type: "airport" as const, id: "rm-lgw" }], distanceSlabs: [{ startMiles: "0", endMiles: "", ratePerMile: "2.00" }] }
    ]
  };
  const price = priceBooking(inputs({ stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: airportStop("rm-lgw") } }), context({ configuration, route: route("10") }));
  assert.equal(one(price.lines, "ride-fare").status, "unresolved");
  assert.match(one(price.lines, "ride-fare").basis, /"Heathrow terminals" and drop-off to "Gatwick terminals"/);
  assert.equal(price.status, "incomplete");
  assert.equal(price.total, null);
});

test("minimum fare applies only to the exact managed airport ID on the pickup or drop-off", () => {
  const configuration = { minimumFareRules: [{ id: "min-lhr", name: "Heathrow minimum", poiId: "rm-lhr", minimumBaseFare: "45.00" }] };
  const atHeathrow = priceBooking(inputs({ stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: addressStop(51.2, null) } }), context({ configuration }));
  assert.equal(one(atHeathrow.lines, "ride-fare").amount, "45.00");
  assert.match(one(atHeathrow.lines, "ride-fare").basis, /minimum fare rule "Heathrow minimum"/);

  const dropoffHeathrow = priceBooking(inputs({ stops: { pickup: addressStop(51.2, null), vias: [], dropoff: airportStop("rm-lhr") } }), context({ configuration }));
  assert.equal(one(dropoffHeathrow.lines, "ride-fare").amount, "45.00");

  const otherAirport = priceBooking(inputs({ stops: { pickup: airportStop("rm-lgw"), vias: [], dropoff: addressStop(51.2, null) } }), context({ configuration }));
  assert.equal(one(otherAirport.lines, "ride-fare").amount, "23.00");

  const viaOnly = priceBooking(inputs({ stops: { pickup: addressStop(51.2, null), vias: [airportStop("rm-lhr")], dropoff: addressStop(51.3, null) } }), context({ configuration }));
  assert.equal(one(viaOnly.lines, "ride-fare").amount, "23.00");

  const sameLabelDifferentId = priceBooking(
    inputs({ stops: { pickup: { ...airportStop("rm-lgw"), label: "Airport rm-lhr" }, vias: [], dropoff: addressStop(51.2, null) } }),
    context({ configuration })
  );
  assert.equal(one(sameLabelDifferentId.lines, "ride-fare").amount, "23.00");

  const longTrip = priceBooking(inputs({ stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: addressStop(51.2, null) } }), context({ configuration, route: route("40") }));
  assert.equal(one(longTrip.lines, "ride-fare").amount, "60.00");
  assert.match(one(longTrip.lines, "ride-fare").basis, /not reached/);
});

test("airport pick-up and drop-off fees are separate lines matched by exact airport ID; £0.00 and missing records stay distinct", () => {
  const price = priceBooking(
    inputs({ stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: airportStop("rm-lgw") } }),
    context({ airports: [airport("rm-lhr"), airport("rm-lgw", { dropoffFee: "0.00" })] })
  );
  const pickup = one(price.lines, "airport-pickup-fee");
  const dropoff = one(price.lines, "airport-dropoff-fee");
  assert.equal(pickup.status, "applied");
  assert.equal(pickup.amount, "7.00");
  assert.match(pickup.label, /Airport rm-lhr/);
  assert.equal(pickup.source.airportId, "rm-lhr");
  assert.equal(dropoff.status, "zero");
  assert.equal(dropoff.amount, "0.00");
  assert.match(dropoff.label, /Airport rm-lgw/);
  assert.equal(one(price.lines, "ride-fare").amount, "23.00", "airport fees are never folded into the ride fare");
  assert.equal(price.total, "30.00");

  const missing = priceBooking(
    inputs({ stops: { pickup: airportStop("rm-retired"), vias: [], dropoff: addressStop(51.2, null) } }),
    context()
  );
  assert.equal(one(missing.lines, "airport-pickup-fee").status, "unresolved");
  assert.equal(one(missing.lines, "airport-pickup-fee").amount, null);
  assert.equal(one(missing.lines, "airport-dropoff-fee").status, "not-applicable");
  assert.equal(missing.status, "incomplete");
  assert.equal(missing.total, null);
});

test("POI fees match only the selected POI ID; confirmation fees require explicit confirmation", () => {
  const poiFees = [
    poiFee("fee-entry", "poi-a"),
    poiFee("fee-valet", "poi-a", { action: "Valet", amount: "12.00", trigger: "confirmation" }),
    poiFee("fee-free", "poi-a", { action: "Drop zone", amount: "0.00" }),
    poiFee("fee-other", "poi-b", { amount: "99.00" })
  ];
  const stops = { pickup: poiStop("poi-a", "POI poi-b"), vias: [], dropoff: addressStop(51.2, null) };
  const unconfirmed = priceBooking(inputs({ stops }), context({ poiFees }));
  const fees = lineOf(unconfirmed.lines, "poi-fee");
  assert.deepEqual(fees.map((line) => [line.source.poiFeeId, line.status, line.amount]), [
    ["fee-entry", "applied", "4.50"],
    ["fee-valet", "not-applicable", null],
    ["fee-free", "zero", "0.00"]
  ]);
  assert.ok(!fees.some((line) => line.source.poiFeeId === "fee-other"), "never matched by label");

  const confirmed = priceBooking(inputs({ stops, confirmedPoiFeeIds: ["fee-valet"] }), context({ poiFees }));
  const valet = lineOf(confirmed.lines, "poi-fee").find((line) => line.source.poiFeeId === "fee-valet")!;
  assert.equal(valet.status, "applied");
  assert.equal(valet.amount, "12.00");
  assert.equal(confirmed.total, "39.00");

  const noFees = priceBooking(inputs({ stops: { pickup: poiStop("poi-b"), vias: [], dropoff: addressStop(51.2, null) } }), context());
  assert.equal(one(noFees.lines, "poi-fee").status, "not-applicable");
});

test("radius discount takes exclusive precedence for its location, never falls back to postcode rules and never stacks", () => {
  const radius: RadiusLocationDiscountRule = {
    id: "radius-lhr", name: "Local radius", locations: [{ type: "airport", id: "rm-lhr" }], radiusMiles: "10", discountPercentage: "10",
    startDate: "", endDate: "", enabled: true, radiusCentre: "operational-base", discountBasis: "standard-distance-slabs-base-fare"
  };
  const postcode = (id: string, airportId: string): LocationDiscountRule => ({
    id, name: `Postcode ${id}`, locations: [{ type: "airport", id: airportId }], postcodePrecision: "outward", postcodes: ["BH21"],
    discountPercentage: "25", startDate: "", endDate: "", enabled: true, discountBasis: "standard-distance-slabs-base-fare"
  });
  const configuration = { radiusLocationDiscounts: [radius], locationDiscounts: [postcode("pc-lhr", "rm-lhr"), postcode("pc-lgw", "rm-lgw")] };
  const journey = (airportId: string, milesFromBase: number) => inputs({
    stops: { pickup: addressStop(northOfBase(milesFromBase), "BH21 1AA"), vias: [], dropoff: airportStop(airportId) }
  });

  const within = priceBooking(journey("rm-lhr", 3), context({ configuration, route: route("40") }));
  const withinDiscounts = lineOf(within.lines, "location-discount");
  assert.equal(withinDiscounts.length, 1);
  assert.equal(withinDiscounts[0].status, "applied");
  assert.equal(withinDiscounts[0].source.ruleId, "radius-lhr");
  assert.equal(withinDiscounts[0].amount, "-6.00", "10% of the £60.00 ride fare only");
  assert.equal(within.total, "60.00", "60.00 ride − 6.00 discount + 6.00 airport drop-off fee");

  const outside = priceBooking(journey("rm-lhr", 25), context({ configuration, route: route("40") }));
  assert.equal(one(outside.lines, "location-discount").status, "not-applicable");
  assert.equal(one(outside.lines, "location-discount").amount, null);
  assert.match(one(outside.lines, "location-discount").basis, /postcode rules are not used/);
  assert.equal(outside.total, "66.00");

  const otherLocation = priceBooking(journey("rm-lgw", 25), context({ configuration, route: route("40") }));
  assert.equal(one(otherLocation.lines, "location-discount").source.ruleId, "pc-lgw");
  assert.equal(one(otherLocation.lines, "location-discount").amount, "-15.00");
});

test("a location discount cannot take the minimum-raised ride fare below the minimum and never applies to fees", () => {
  const radius: RadiusLocationDiscountRule = {
    id: "radius-lhr", name: "Local radius", locations: [{ type: "airport", id: "rm-lhr" }], radiusMiles: "10", discountPercentage: "20",
    startDate: "", endDate: "", enabled: true, radiusCentre: "operational-base", discountBasis: "standard-distance-slabs-base-fare"
  };
  const price = priceBooking(
    inputs({ stops: { pickup: addressStop(northOfBase(2), null), vias: [], dropoff: airportStop("rm-lhr") } }),
    context({ configuration: { radiusLocationDiscounts: [radius], minimumFareRules: [{ id: "m", name: "Min", poiId: "rm-lhr", minimumBaseFare: "50.00" }] } })
  );
  assert.equal(one(price.lines, "ride-fare").amount, "50.00");
  assert.equal(one(price.lines, "location-discount").amount, "0.00");
  assert.equal(one(price.lines, "location-discount").status, "zero");
  assert.equal(one(price.lines, "airport-dropoff-fee").amount, "6.00");
  assert.equal(price.total, "56.00");
});

test("a discount is limited so the ride fare stays at the minimum when the slab fare is higher", () => {
  const price = priceBooking(
    inputs({ customerDiscountPercentage: "20", stops: { pickup: addressStop(51.2, null), vias: [], dropoff: airportStop("rm-lhr") } }),
    context({ configuration: { minimumFareRules: [{ id: "min-lhr", name: "Heathrow minimum", poiId: "rm-lhr", minimumBaseFare: "22.00" }] } })
  );
  assert.equal(one(price.lines, "ride-fare").amount, "23.00");
  assert.equal(one(price.lines, "location-discount").amount, "-1.00");
  assert.equal(one(price.lines, "location-discount").status, "applied");
  assert.match(one(price.lines, "location-discount").basis, /limited so the ride fare stays at the £22\.00 minimum fare/);
  assert.equal(price.total, "28.00");
});

test("customer discount replaces rather than stacks with location discounts and leaves fees unchanged", () => {
  const radius: RadiusLocationDiscountRule = {
    id: "radius-lhr", name: "Local radius", locations: [{ type: "airport", id: "rm-lhr" }], radiusMiles: "10", discountPercentage: "10",
    startDate: "", endDate: "", enabled: true, radiusCentre: "operational-base", discountBasis: "standard-distance-slabs-base-fare"
  };
  const price = priceBooking(
    inputs({
      customerId: "cust-discount",
      customerDiscountPercentage: "15.00",
      stops: { pickup: addressStop(northOfBase(2), "BH21 1AA"), vias: [], dropoff: airportStop("rm-lhr") }
    }),
    context({
      configuration: { radiusLocationDiscounts: [radius] },
      route: route("40")
    })
  );
  const discount = one(price.lines, "location-discount");
  assert.equal(discount.label, "Customer discount (15.00%)");
  assert.equal(discount.amount, "-9.00", "15% of the £60.00 ride fare");
  assert.equal(discount.source.ruleId, undefined, "the location rule is suppressed");
  assert.equal(discount.source.precedence, "customer-discount-over-location-discount");
  assert.equal(one(price.lines, "airport-dropoff-fee").amount, "6.00");
  assert.equal(price.total, "57.00");
});

test("return ride discount applies to a return leg only and is replaced by a customer discount", () => {
  const returnDiscount = { returnRideDiscount: { enabled: true, percentage: "5" } };
  const outbound = priceBooking(
    inputs({ stops: { pickup: addressStop(northOfBase(2), "BH21 1AA"), vias: [], dropoff: airportStop("rm-lhr") } }),
    context({ configuration: returnDiscount, route: route("40") })
  );
  assert.equal(outbound.lines.some((line) => line.label.startsWith("Return ride discount")), false, "outbound is full price");

  const returnLeg = priceBooking(
    inputs({ journeyLeg: "return", stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: addressStop(northOfBase(2), "BH21 1AA") } }),
    context({ configuration: returnDiscount, route: route("40") })
  );
  const discount = one(returnLeg.lines, "location-discount");
  assert.equal(discount.label, "Return ride discount (5%)");
  assert.equal(discount.amount, "-3.00", "5% of the £60.00 ride fare");

  const withCustomer = priceBooking(
    inputs({ journeyLeg: "return", customerId: "cust-discount", customerDiscountPercentage: "15.00", stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: addressStop(northOfBase(2), "BH21 1AA") } }),
    context({ configuration: returnDiscount, route: route("40") })
  );
  assert.equal(one(withCustomer.lines, "location-discount").label, "Customer discount (15.00%)");
});

test("every component is its own line and the total equals the sum of resolved lines", () => {
  const price = priceBooking(
    inputs({ stops: { pickup: airportStop("rm-lhr"), vias: [poiStop("poi-a")], dropoff: addressStop(51.2, null) } }),
    context({ poiFees: [poiFee("fee-entry", "poi-a")] })
  );
  assert.equal(price.status, "complete");
  const types = price.lines.map((line) => line.type);
  for (const type of ["ride-fare", "location-discount", "airport-pickup-fee", "airport-dropoff-fee", "poi-fee", "toll", "road-charge", "time-surcharge", "fixed-fare", "dead-mileage"] as const) {
    assert.ok(types.includes(type), type);
  }
  assert.ok(!types.includes("parking" as never), "parking is never a dispatcher price line");
  assert.ok(!types.includes("extra-waiting" as never), "extra waiting is never a dispatcher price line");
  const sum = price.lines.reduce((total, line) => total + (line.amount === null ? 0 : pennies(line.amount)), 0);
  assert.equal(pennies(price.total!), Math.floor(sum / 100) * 100, "the total is the line sum floored to whole pounds");
  assert.equal(price.total, "34.00");
  assert.equal(price.fareSettingsVersion, 7);
});

test("the payable total is floored to whole pounds without rounding individual price lines", () => {
  const price = priceBooking(
    inputs({
      stops: { pickup: addressStop(51.2, null), vias: [poiStop("poi-a")], dropoff: addressStop(51.3, null) }
    }),
    context({ poiFees: [poiFee("fee-a", "poi-a", { amount: "1.97" })], route: route("12") })
  );
  const linesTotal = price.lines.reduce((sum, line) => sum + (line.amount === null ? 0 : pennies(line.amount)), 0);
  assert.equal(one(price.lines, "poi-fee").amount, "1.97");
  assert.equal(linesTotal, 2497);
  assert.equal(price.total, "24.00");
  assert.equal(pennies(price.total!), 2400);
  assert.equal(formatFareTotal(price.total), "24");
  assert.equal(formatFareTotal("24.50"), "24.50", "a non-whole stored total keeps its pence");
});

test("unresolved route, tolls, zones, parking and waiting make the price incomplete without a total", () => {
  const noRoute = priceBooking(inputs(), context({ route: { status: "unresolved", reason: "routing-not-configured", message: "Routing off." } }));
  assert.equal(noRoute.status, "incomplete");
  assert.equal(noRoute.total, null);
  assert.equal(one(noRoute.lines, "ride-fare").status, "unresolved");
  assert.match(one(noRoute.lines, "ride-fare").basis, /Routing off/);
  assert.equal(one(noRoute.lines, "toll").status, "unresolved");

  const charges = priceBooking(
    inputs(),
    context({ route: route("12", { tollsReported: true, zones: [zoneHit("london-ulez", "London ULEZ"), zoneHit("london-congestion-charge", "Congestion Charge zone")] }) })
  );
  assert.equal(one(charges.lines, "ride-fare").amount, "23.00");
  assert.equal(one(charges.lines, "toll").status, "unresolved");
  assert.equal(roadCharge(charges.lines, "london-lez").status, "not-applicable", "the default standard car is not charged by LEZ");
  assert.equal(roadCharge(charges.lines, "london-ulez").status, "zero", "the default standard car is ULEZ-compliant");
  assert.equal(roadCharge(charges.lines, "london-ulez").amount, "0.00");
  assert.equal(roadCharge(charges.lines, "london-congestion-charge").status, "unresolved", "an inactive CC schedule cannot confirm a detected charge");
  assert.ok(charges.lines.every((line) => line.status !== "unresolved" || line.amount === null), "unresolved lines never carry invented amounts");
  assert.equal(charges.unresolvedCount, 2);
  assert.equal(charges.total, null);

  const noSlabs = priceBooking(inputs(), context({ configuration: { distanceSlabs: [] } }));
  assert.equal(one(noSlabs.lines, "ride-fare").status, "unresolved");
  assert.match(one(noSlabs.lines, "ride-fare").basis, /No valid Distance Slabs/);
});

test("daily surcharge is calculated from the ride fare while matching fixed fare stays unresolved", () => {
  const price = priceBooking(
    inputs({ serviceTime: "23:30", stops: { pickup: poiStop("poi-a"), vias: [], dropoff: poiStop("poi-b") } }),
    context({
      configuration: {
        dailySurcharge: { enabled: true, percentage: "20", startTime: "22:00", endTime: "06:00" },
        fixedFares: [{ id: "ff", name: "A to B", origin: { type: "poi", poiId: "poi-a" }, destination: { type: "poi", poiId: "poi-b" }, baseFare: "80.00" }]
      }
    })
  );
  const surcharge = one(price.lines, "time-surcharge");
  assert.equal(surcharge.status, "applied");
  assert.equal(surcharge.amount, "4.60");
  assert.match(surcharge.basis, /ride fare \(£23\.00\) only, before discounts; separate fees and charges are excluded/);
  assert.equal(one(price.lines, "fixed-fare").status, "unresolved");
  assert.equal(price.total, null);
});

test("surcharge percentages retain their configured decimal precision", () => {
  const price = priceBooking(
    inputs({ serviceTime: "23:30" }),
    context({
      configuration: {
        dailySurcharge: { enabled: true, percentage: "2.588", startTime: "22:00", endTime: "06:00" }
      }
    })
  );
  assert.equal(one(price.lines, "time-surcharge").amount, "0.60");
});

test("a Christmas bank-holiday surcharge uses only ride fare and takes precedence over the daily surcharge", () => {
  const price = priceBooking(
    inputs({
      serviceDate: "2026-12-25",
      serviceTime: "10:30",
      stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: airportStop("rm-lgw") }
    }),
    context({
      configuration: {
        dailySurcharge: { enabled: true, percentage: "20", startTime: "10:00", endTime: "11:00" },
        bankHolidaySurcharge: {
          enabled: true,
          periods: [{
            label: "Christmas",
            startDateTime: "2026-12-24T18:00",
            endDateTime: "2026-12-27T06:00",
            percentage: "35"
          }]
        }
      },
      route: route("12")
    })
  );
  const surcharge = one(price.lines, "time-surcharge");
  assert.equal(surcharge.status, "applied");
  assert.equal(surcharge.label, "Time-based fare surcharge — Christmas");
  assert.equal(surcharge.amount, "8.05");
  assert.match(surcharge.basis, /ride fare \(£23\.00\) only, before discounts; separate fees and charges are excluded/);
  assert.equal(one(price.lines, "airport-pickup-fee").amount, "7.00");
  assert.equal(one(price.lines, "airport-dropoff-fee").amount, "6.00");
  assert.equal(price.status, "complete");
  assert.equal(price.total, "44.00");
});

test("unknown postcodes keep potentially matching fixed fares unresolved", () => {
  const fixedFares = [{
    id: "postcode-fare",
    name: "BH15 to DT1",
    origin: { type: "postcode" as const, postcode: "BH15", scope: "outward" as const },
    destination: { type: "postcode" as const, postcode: "DT1 1AA", scope: "full" as const },
    baseFare: "80.00"
  }];
  for (const postcode of [null, "not a postcode"]) {
    const price = priceBooking(inputs({
      stops: {
        pickup: addressStop(50.7, "BH15 1AA"),
        vias: [],
        dropoff: addressStop(50.8, postcode)
      }
    }), context({ configuration: { fixedFares } }));
    assert.equal(one(price.lines, "fixed-fare").status, "unresolved", String(postcode));
    assert.match(one(price.lines, "fixed-fare").basis, /postcode is unavailable/);
    assert.equal(price.total, null);
  }

  const definiteMismatch = priceBooking(inputs({
    stops: {
      pickup: addressStop(50.7, "BH14 1AA"),
      vias: [],
      dropoff: addressStop(50.8, null)
    }
  }), context({ configuration: { fixedFares } }));
  assert.equal(one(definiteMismatch.lines, "fixed-fare").status, "not-applicable");
});

test("an active LEZ does not charge the default standard car, and fare discounts never reduce road charges", () => {
  const schedule = applyRoadChargeActivation(roadChargeScheduleSeeds["london-lez"], { action: "enable", verifiedOn: "2026-11-19", sourcesConfirmed: true }, { accountId: "u", email: "a@example.com" }, new Date("2026-11-20T00:00:00Z"));
  const roadChargeSchedules = { "london-lez": { scheme: "london-lez" as const, version: 3, status: "active", schedule } };
  const radius: RadiusLocationDiscountRule = {
    id: "radius-lhr", name: "Local radius", locations: [{ type: "airport", id: "rm-lhr" }], radiusMiles: "10", discountPercentage: "50",
    startDate: "", endDate: "", enabled: true, radiusCentre: "operational-base", discountBasis: "standard-distance-slabs-base-fare"
  };
  const journey = { stops: { pickup: addressStop(northOfBase(2), null), vias: [], dropoff: airportStop("rm-lhr") } };
  const lezRoute = route("12", { zones: [zoneHit("london-lez", "London Low Emission Zone (LEZ)")] });
  const price = priceBooking(inputs(journey), context({ route: lezRoute, roadChargeSchedules, configuration: { radiusLocationDiscounts: [radius] } }));
  assert.equal(one(price.lines, "ride-fare").amount, "23.00");
  assert.equal(one(price.lines, "location-discount").amount, "-11.50", "the discount is calculated on the ride fare only");
  const charge = roadCharge(price.lines, "london-lez");
  assert.equal(charge.status, "not-applicable", "the default standard car is not charged by LEZ");
  assert.equal(charge.amount, null);
  assert.equal(price.status, "complete");
  assert.equal(price.total, "17.00", "23.00 ride fare less the 50% discount, plus the £6.00 airport drop-off fee; the £0.00 ULEZ line adds nothing");

  const inactive = priceBooking(inputs(journey), context({ route: lezRoute }));
  assert.equal(roadCharge(inactive.lines, "london-lez").status, "not-applicable", "the default car exemption does not need a loaded schedule");
  assert.equal(inactive.total, "29.00", "without the radius discount: 23.00 ride fare plus the £6.00 airport drop-off fee");
});

test("dead miles fee is charged per mile beyond the radius from the nearer of pick-up or drop-off", () => {
  const enabled = { deadMileage: { enabled: true, freeRadiusMiles: "10", ratePerMile: "1.00" } };
  const outside = priceBooking(inputs({ stops: { pickup: addressStop(northOfBase(17), null), vias: [], dropoff: addressStop(northOfBase(60), null) } }), context({ configuration: enabled }));
  assert.equal(one(outside.lines, "dead-mileage").status, "applied");
  assert.equal(one(outside.lines, "dead-mileage").amount, "7.00");

  const nearerDropoff = priceBooking(inputs({ stops: { pickup: addressStop(northOfBase(30), null), vias: [], dropoff: addressStop(northOfBase(14), null) } }), context({ configuration: { deadMileage: { enabled: true, freeRadiusMiles: "10", ratePerMile: "1.50" } } }));
  assert.equal(one(nearerDropoff.lines, "dead-mileage").amount, "6.00");

  const withinRadius = priceBooking(inputs({ stops: { pickup: addressStop(northOfBase(5), null), vias: [], dropoff: addressStop(northOfBase(60), null) } }), context({ configuration: enabled }));
  assert.equal(one(withinRadius.lines, "dead-mileage").status, "zero");
});

test("dead miles fee is not applicable when inactive and unresolved without verified coordinates", () => {
  const inactive = priceBooking(inputs({ stops: { pickup: addressStop(northOfBase(17), null), vias: [], dropoff: addressStop(northOfBase(60), null) } }), context({ configuration: { deadMileage: { enabled: false, freeRadiusMiles: "10", ratePerMile: "1.00" } } }));
  assert.equal(one(inactive.lines, "dead-mileage").status, "not-applicable");

  const unverified: BookingPricingInputs = inputs({ stops: { pickup: { ...addressStop(northOfBase(17), null), coordinatesVerified: false }, vias: [], dropoff: addressStop(northOfBase(60), null) } });
  const price = priceBooking(unverified, context({ configuration: { deadMileage: { enabled: true, freeRadiusMiles: "10", ratePerMile: "1.00" } } }));
  assert.equal(one(price.lines, "dead-mileage").status, "unresolved");
  assert.equal(price.total, null);
});

test("an address without a postcode makes the location discount unresolved and names that address", () => {
  const postcodeRule: LocationDiscountRule = {
    id: "pc-lhr", name: "Postcode lhr", locations: [{ type: "airport", id: "rm-lhr" }], postcodePrecision: "outward", postcodes: ["SO41"],
    discountPercentage: "10", startDate: "", endDate: "", enabled: true, discountBasis: "standard-distance-slabs-base-fare"
  };
  const price = priceBooking(
    inputs({ stops: { pickup: addressStop(51.2, null, "Undershore Road, Lymington SO41 5SB, UK"), vias: [], dropoff: airportStop("rm-lhr") } }),
    context({ configuration: { locationDiscounts: [postcodeRule] }, route: route("20") })
  );
  const discount = one(price.lines, "location-discount");
  assert.equal(discount.status, "unresolved");
  assert.match(discount.basis, /has none\. Select the address again/);
  assert.match(discount.basis, /"Undershore Road, Lymington SO41 5SB, UK"/);
  assert.equal(price.status, "incomplete");
});

test("a customer stored with a 0.00 discount still gets the return ride discount", () => {
  const returnDiscount = { returnRideDiscount: { enabled: true, percentage: "5" } };
  const price = priceBooking(
    inputs({ journeyLeg: "return", customerId: "cust-zero", customerDiscountPercentage: "0.00", stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: addressStop(northOfBase(2), "BH21 1AA") } }),
    context({ configuration: returnDiscount, route: route("40") })
  );
  const discount = one(price.lines, "location-discount");
  assert.equal(discount.label, "Return ride discount (5%)");
  assert.equal(discount.amount, "-3.00");
});

test("an airport ticked as excluded from the return ride discount keeps the return leg at full price", () => {
  const returnDiscount = { returnRideDiscount: { enabled: true, percentage: "5" } };
  const returnLeg = (excludedAirport: boolean) => priceBooking(
    inputs({ journeyLeg: "return", stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: addressStop(northOfBase(2), "BH21 1AA") } }),
    context({
      configuration: returnDiscount,
      route: route("40"),
      airports: [airport("rm-lhr", { excludedFromReturnDiscount: excludedAirport }), airport("rm-lgw")]
    })
  );
  assert.equal(returnLeg(false).lines.some((line) => line.label.startsWith("Return ride discount")), true);
  assert.equal(returnLeg(true).lines.some((line) => line.label.startsWith("Return ride discount")), false);
});

test("an excluded airport still blocks the return discount for a customer with a 0.00 discount", () => {
  const price = priceBooking(
    inputs({ journeyLeg: "return", customerId: "cust-zero", customerDiscountPercentage: "0.00", stops: { pickup: airportStop("rm-lhr"), vias: [], dropoff: addressStop(northOfBase(2), "BH21 1AA") } }),
    context({
      configuration: { returnRideDiscount: { enabled: true, percentage: "5" } },
      route: route("40"),
      airports: [airport("rm-lhr", { excludedFromReturnDiscount: true }), airport("rm-lgw")]
    })
  );
  assert.equal(price.lines.some((line) => line.label.startsWith("Return ride discount")), false);
});

test("the congestion zone risk fee follows the operator amount and applies only when the route enters the CC zone", () => {
  const risk = { congestionZoneRiskSurcharge: { enabled: true, amount: "7.50" } };
  const inZone = priceBooking(inputs(), context({
    configuration: risk,
    route: route("12", { zones: [zoneHit("london-congestion-charge", "Congestion Charge zone")] })
  }));
  assert.equal(one(inZone.lines, "congestion-zone-risk-fee").amount, "7.50");
  const outside = priceBooking(inputs(), context({ configuration: risk, route: route("12") }));
  assert.equal(outside.lines.some((line) => line.type === "congestion-zone-risk-fee"), false);
  const disabled = priceBooking(inputs(), context({
    configuration: { congestionZoneRiskSurcharge: { enabled: false, amount: "7.50" } },
    route: route("12", { zones: [zoneHit("london-congestion-charge", "Congestion Charge zone")] })
  }));
  assert.equal(disabled.lines.some((line) => line.type === "congestion-zone-risk-fee"), false);
});
