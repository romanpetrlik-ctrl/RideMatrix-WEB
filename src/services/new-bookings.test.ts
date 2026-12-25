import assert from "node:assert/strict";
import test from "node:test";
import newBookingClient from "../../public/js/new-booking";
import type { AirportFeeRecord } from "./airport-fees";
import { EMPTY_FARE_SETTINGS } from "./fare-settings";
import type { OperationalPlaceVerification } from "./google-places";
import {
  BOOKING_COUNT_FIELDS,
  NEW_CUSTOMER_SELECTION_VALUE,
  cargoSummary,
  defaultOnlineBookingDateTime,
  defaultServiceDateTime,
  isFiveMinuteTime,
  quoteNewBooking,
  quoteJourney,
  readNewBookingDraft,
  serviceLocalToUtc,
  serviceTimeHourOptions,
  serviceTimeMinuteOptions,
  serviceTimeOptions,
  validateJourney,
  validateNewBooking,
  flightLineText,
  normaliseFlightNumber,
  type BookingManagerCandidate,
  type PricingReferenceData
} from "./new-bookings";

const timestamp = "2026-01-01T00:00:00.000Z";
const now = new Date("2027-03-10T09:00:00Z");

const airport: AirportFeeRecord = {
  id: "airport-1", displayName: "Airport One", dropoffPlaceId: "drop-place", dropoffLocationLabel: "Departures", dropoffLatitude: 51.47,
  dropoffLongitude: -0.45, dropoffFee: "6.00", pickupPlaceId: "pick-place", pickupLocationLabel: "Arrivals", pickupLatitude: 51.471,
  pickupLongitude: -0.451, pickupFee: "7.00", pickupTimeReference: "ALT", pickupDeferredEnabled: false, pickupDeferredMinutes: null,
  pickupFeeCoveredMinutes: 60, excludedFromReturnDiscount: false, createdAt: timestamp, updatedAt: timestamp
};

const reference: PricingReferenceData = {
  fareSettings: { configuration: { ...EMPTY_FARE_SETTINGS, distanceSlabs: [{ startMiles: "0", endMiles: "", ratePerMile: "2.00" }] }, currentVersion: 3, history: [], historyTotal: 0 },
  airports: [airport],
  pois: [{ id: "poi-1", displayName: "Hotel", category: "Hotel", placeId: "poi-place", locationLabel: "Lobby", latitude: 51.5, longitude: -0.12, notes: "", createdAt: timestamp, updatedAt: timestamp }],
  poiFees: [
    { id: "fee-confirm", poiId: "poi-1", poiDisplayName: "Hotel", action: "Porter", amount: "5.00", currency: "GBP", feeBasis: "", trigger: "confirmation", notes: "", createdAt: timestamp, updatedAt: timestamp },
    { id: "fee-elsewhere", poiId: "poi-2", poiDisplayName: "Other", action: "Porter", amount: "5.00", currency: "GBP", feeBasis: "", trigger: "confirmation", notes: "", createdAt: timestamp, updatedAt: timestamp }
  ],
  operationalBase: null,
  roadChargeSchedules: {},
  vehicleClasses: [{ key: "standard_sedan_hatchback", label: "Standard Sedan / Hatchback" }]
};

const verifiedPlace = (placeId: string): Extract<OperationalPlaceVerification, { status: "verified" }> => ({
  status: "verified",
  address: {
    formattedAddress: "1 High Street, Poole BH15 1AA, UK", houseNameNumber: "1", addressLine1: "High Street", addressLine2: null, addressLine3: null,
    cityTown: "Poole", county: null, state: null, postcode: "bh151aa", countryCode: "GB", countryName: "United Kingdom",
    latitude: 50.71, longitude: -1.98, providerName: "google", providerPlaceId: placeId
  }
});
const dependencies = {
  now: () => now,
  verifyPlace: async (placeId: string): Promise<OperationalPlaceVerification> => placeId === "bad" ? { status: "unverified" } : verifiedPlace(placeId)
};

const manager: BookingManagerCandidate = { customerId: "customer-from-store", name: "Store Manager", phone: "+44 7700 900123", email: "manager@example.test", company: null, isBusiness: false };
const loadManager = async (id: string) => id === manager.customerId ? manager : null;

function body(overrides: Record<string, unknown> = {}) {
  return {
    customerId: manager.customerId,
    managerName: manager.name,
    managerPhone: manager.phone,
    managerEmail: manager.email,
    passengerIsManager: "yes",
    passengerEmail: manager.email,
    passengerWhatsappOptIn: "",
    bookingManagerWhatsappOptIn: "",
    payerType: "booking_manager",
    payerName: manager.name,
    payerEmail: manager.email,
    payerPhone: manager.phone,
    serviceDate: "2027-03-10",
    serviceTime: "12:05",
    vehicleClassKey: "standard_sedan_hatchback",
    paymentMethod: "invoice",
    pickupKind: "airport",
    flightNumber: "BA249",
    pickupAirportId: "airport-1",
    dropoffKind: "address",
    dropoffLabel: "1 High Street",
    dropoffPlaceId: "place-1",
    dropoffHouseNameNumber: "",
    adults: "1",
    ...overrides
  };
}

test("time options are 24-hour HH:mm in five-minute steps, in the service timezone", () => {
  const options = serviceTimeOptions();
  assert.equal(options.length, 288);
  assert.equal(options[0], "00:00");
  assert.equal(options[1], "00:05");
  assert.equal(options[156], "13:00");
  assert.equal(options.at(-1), "23:55");
  assert.ok(options.every(isFiveMinuteTime));
  assert.deepEqual(serviceTimeHourOptions(), Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0")));
  assert.deepEqual(serviceTimeMinuteOptions(), Array.from({ length: 12 }, (_, minute) => String(minute * 5).padStart(2, "0")));
  for (const invalid of ["10:07", "24:00", "9:00", "1:00 PM", "12:60"]) assert.equal(isFiveMinuteTime(invalid), false, invalid);
  assert.equal(serviceLocalToUtc("2027-01-15", "10:00").toISOString(), "2027-01-15T10:00:00.000Z");
  assert.equal(serviceLocalToUtc("2027-07-15", "10:00").toISOString(), "2027-07-15T09:00:00.000Z");
  assert.deepEqual(defaultServiceDateTime(new Date("2027-07-15T09:01:30Z")), { date: "2027-07-15", time: "10:05" });
  assert.deepEqual(
    defaultOnlineBookingDateTime(new Date("2027-03-10T09:55:40Z"), 12),
    { date: "2027-03-10", time: "22:00" }
  );
  assert.deepEqual(
    defaultOnlineBookingDateTime(new Date("2027-03-10T20:01:00Z"), 12),
    { date: "2027-03-11", time: "08:05" }
  );
});

test("passenger is synchronized with the booking manager on the server when the checkbox is ticked", async () => {
  const synced = await validateNewBooking(readNewBookingDraft(body({ passengerName: "Stale Name", passengerPhone: "000" })), reference, dependencies, loadManager);
  assert.deepEqual(synced.errors, []);
  assert.equal(synced.booking!.passengerName, "Store Manager");
  assert.equal(synced.booking!.passengerPhone, "+44 7700 900123");
  assert.equal(synced.booking!.passengerIsManager, true);

  const independent = await validateNewBooking(readNewBookingDraft(body({ passengerIsManager: "", passengerName: "Pat Passenger", passengerPhone: "+44 7700 900456" })), reference, dependencies, loadManager);
  assert.equal(independent.booking!.passengerName, "Pat Passenger");
  assert.equal(independent.booking!.passengerPhone, "+44 7700 900456");
  assert.equal(independent.booking!.passengerIsManager, false);

  const missing = await validateNewBooking(readNewBookingDraft(body({ passengerIsManager: "" })), reference, dependencies, loadManager);
  assert.deepEqual(missing.errors.map((error) => error.field).sort(), ["passengerName", "passengerPhone"]);
});

test("booking manager must be an existing active customer and contact details are validated", async () => {
  const unknown = await validateNewBooking(readNewBookingDraft(body({ customerId: "not-a-customer" })), reference, dependencies, loadManager);
  assert.ok(unknown.errors.some((error) => error.field === "customerId"));
  const invalid = await validateNewBooking(readNewBookingDraft(body({ managerName: "", managerPhone: "abc", managerEmail: "nope" })), reference, dependencies, loadManager);
  assert.deepEqual(invalid.errors.map((error) => error.field).sort(), ["managerEmail", "managerName", "managerPhone", "passengerEmail"]);
});

test("customer-profile discount is derived from the selected customer, not the submitted form", async () => {
  const selectedManager = { ...manager, customerDiscountPercentage: "12.50" };
  const result = await validateNewBooking(
    readNewBookingDraft(body({ customerDiscountPercentage: "99" })),
    reference,
    dependencies,
    async (id) => id === manager.customerId ? selectedManager : null
  );
  assert.deepEqual(result.errors, []);
  assert.equal(result.booking?.pricingInputs.customerId, manager.customerId);
  assert.equal(result.booking?.pricingInputs.customerDiscountPercentage, "12.50");
});

test("vehicle category is required and unrecognized categories are rejected on the server", async () => {
  const missing = await validateNewBooking(readNewBookingDraft(body({ vehicleClassKey: "" })), reference, dependencies, loadManager);
  assert.ok(missing.errors.some((error) => error.field === "vehicleClassKey"));
  const unknown = await validateNewBooking(readNewBookingDraft(body({ vehicleClassKey: "not-active" })), reference, dependencies, loadManager);
  assert.ok(unknown.errors.some((error) => error.field === "vehicleClassKey"));
  const selected = await validateNewBooking(readNewBookingDraft(body()), reference, dependencies, loadManager);
  assert.deepEqual(selected.errors, []);
  assert.equal(selected.booking?.pricingInputs.vehicleClassKey, "standard_sedan_hatchback");
});

test("booking payment methods are validated against the enabled settings", async () => {
  const cardInVehicle = await validateNewBooking(
    readNewBookingDraft(body({ paymentMethod: "card-in-vehicle" })),
    reference,
    dependencies,
    loadManager,
    ["invoice", "card-in-vehicle"]
  );
  assert.deepEqual(cardInVehicle.errors, []);
  assert.equal(cardInVehicle.booking?.paymentMethod, "card-in-vehicle");

  const disabled = await validateNewBooking(
    readNewBookingDraft(body({ paymentMethod: "payment-link" })),
    reference,
    dependencies,
    loadManager,
    ["invoice"]
  );
  assert.equal(disabled.booking, null);
  assert.ok(disabled.errors.some((error) => error.field === "paymentMethod"));
});

test("new individual customer details validate and become the booking manager without creating records during quote validation", async () => {
  const draft = readNewBookingDraft(body({
    customerId: NEW_CUSTOMER_SELECTION_VALUE,
    customerMode: "existing",
    newCustomerGivenName: "Taylor",
    newCustomerSurname: "Passenger",
    newCustomerPhone: "+44 7700 900123",
    newCustomerEmail: "taylor@example.test"
  }));
  assert.equal(draft.customerMode, "new");
  assert.equal(draft.customerId, "", "the dropdown sentinel is never treated as a customer ID");
  const result = await validateNewBooking(draft, reference, dependencies, async () => null);
  assert.deepEqual(result.errors, []);
  assert.equal(result.booking?.customerId, "");
  assert.deepEqual(result.booking?.newCustomer, {
    givenName: "Taylor",
    surname: "Passenger",
    phone: "+44 7700 900123",
    email: "taylor@example.test",
    source: "manual"
  });
  assert.equal(result.booking?.managerName, "Taylor Passenger");
  assert.equal(result.booking?.managerPhone, "+44 7700 900123");
  const invalid = await validateNewBooking(readNewBookingDraft(body({
    customerId: NEW_CUSTOMER_SELECTION_VALUE,
    newCustomerGivenName: "",
    newCustomerSurname: "Passenger",
    newCustomerPhone: "bad",
    newCustomerEmail: "not-an-email"
  })), reference, dependencies, async () => null);
  assert.deepEqual(invalid.errors.map((error) => error.field).sort(), ["newCustomerEmail", "newCustomerGivenName", "newCustomerPhone", "passengerEmail"]);
});

test("passenger and luggage counts default to 0, accept 0–7 and reject anything else", async () => {
  const defaults = await validateNewBooking(readNewBookingDraft(body()), reference, dependencies, loadManager);
  assert.deepEqual(defaults.booking!.counts, { adults: 1, children: 0, sportsEquipment: 0, xlBaggage: 0, lBaggage: 0, cabinHandBags: 0, backpacks: 0 });
  const max = Object.fromEntries(BOOKING_COUNT_FIELDS.map(([field]) => [field, "7"]));
  assert.deepEqual((await validateNewBooking(readNewBookingDraft(body(max)), reference, dependencies, loadManager)).errors, []);
  for (const bad of ["8", "-1", "1.5", "two"]) {
    const result = await validateNewBooking(readNewBookingDraft(body({ xlBaggage: bad })), reference, dependencies, loadManager);
    assert.deepEqual(result.errors.map((error) => error.field), ["xlBaggage"], bad);
  }
  const nobody = await validateNewBooking(readNewBookingDraft(body({ adults: "0" })), reference, dependencies, loadManager);
  assert.deepEqual(nobody.errors.map((error) => error.field), ["adults"]);
  const seat = await validateNewBooking(readNewBookingDraft(body({ childSeatRequired: "maybe" })), reference, dependencies, loadManager);
  assert.deepEqual(seat.errors.map((error) => error.field), ["childSeatRequired"]);
});

test("cargo summary is identical on the server and in the browser", () => {
  const cases = [
    [{ adults: 0, children: 0, sportsEquipment: 0, xlBaggage: 0, lBaggage: 0, cabinHandBags: 0, backpacks: 0 }, false, false],
    [{ adults: 2, children: 1, sportsEquipment: 1, xlBaggage: 2, lBaggage: 1, cabinHandBags: 3, backpacks: 1 }, true, true],
    [{ adults: 1, children: 0, sportsEquipment: 7, xlBaggage: 0, lBaggage: 0, cabinHandBags: 1, backpacks: 0 }, false, true]
  ] as const;
  for (const [counts, childSeat, booster] of cases) {
    assert.equal(newBookingClient.cargoSummary({ ...counts }, childSeat, booster), cargoSummary({ ...counts }, childSeat, booster));
  }
  assert.equal(
    cargoSummary(cases[1][0], true, true),
    "3 passengers (2 adults, 1 child) · 7 bags (XL 2, L 1, Cabin 3, Backpack 1) · 1 sports item · Requires child seat and booster"
  );
});

test("cargo summary lists only non-zero bag types and omits the bag part when there are none", () => {
  const none = { adults: 1, children: 0, sportsEquipment: 0, xlBaggage: 0, lBaggage: 0, cabinHandBags: 0, backpacks: 0 };
  const mixed = { ...none, xlBaggage: 0, lBaggage: 2, cabinHandBags: 2, backpacks: 0 };
  assert.equal(cargoSummary(none, false, false), "1 passenger (1 adult, 0 children) · 0 sports items · No child seat or booster");
  assert.equal(cargoSummary(mixed, false, false), "1 passenger (1 adult, 0 children) · 4 bags (L 2, Cabin 2) · 0 sports items · No child seat or booster");
  assert.equal(newBookingClient.cargoSummary({ ...mixed }, false, false), cargoSummary({ ...mixed }, false, false));
  assert.equal(newBookingClient.cargoSummary({ ...none }, false, false), cargoSummary({ ...none }, false, false));
});

test("journey keeps structured stop IDs, ordered vias and rejects invalid date/time or via order", async () => {
  const draft = readNewBookingDraft(body({
    via1Active: "yes", via1Kind: "poi", via1PoiId: "poi-1",
    via2Active: "yes", via2Kind: "address", via2Label: "Unverified Lane", via2PlaceId: "bad", via2HouseNameNumber: "2"
  }));
  const journey = await validateJourney(draft, reference, dependencies, []);
  assert.ok(journey);
  assert.equal(journey.stops.pickup.managedId, "airport-1");
  assert.equal(journey.stops.pickup.latitude, 51.471, "pickup side coordinates of the exact airport record");
  assert.deepEqual(journey.stops.vias.map((stop) => [stop.kind, stop.managedId, stop.coordinatesVerified]), [["poi", "poi-1", true], ["address", null, false]]);
  assert.equal(journey.stops.dropoff.postcode, "BH15 1AA");
  assert.equal(journey.stops.dropoff.placeId, "place-1");
  assert.equal(journey.stops.dropoff.label, "1 High Street, Poole BH15 1AA, UK");

  let routed = false;
  const quote = await quoteJourney(journey, reference, async () => { routed = true; throw new Error("must not route"); });
  assert.equal(routed, false, "an unverified stop is never routed by guessing");
  assert.equal(quote.route.status, "unresolved");
  assert.equal(quote.price.status, "incomplete");
  assert.equal(quote.price.total, null);

  const errors: Array<{ field: string; message: string }> = [];
  assert.equal(await validateJourney(readNewBookingDraft(body({ via2Active: "yes", via2Kind: "poi", via2PoiId: "poi-1" })), reference, dependencies, errors), null);
  assert.ok(errors.some((error) => error.field === "via1Kind"));

  for (const [field, overrides] of [
    ["serviceTime", { serviceTime: "12:03" }],
    ["serviceTime", { serviceTime: "08:00" }],
    ["serviceDate", { serviceDate: "2027-02-30" }],
    ["serviceTime", { serviceDate: "2027-03-28", serviceTime: "01:30" }],
    ["pickupKind", { pickupAirportId: "unknown-airport" }],
    ["confirmedPoiFeeIds", { confirmedPoiFeeIds: ["fee-unknown"] }]
  ] as const) {
    const fieldErrors: Array<{ field: string; message: string }> = [];
    assert.equal(await validateJourney(readNewBookingDraft(body(overrides)), reference, dependencies, fieldErrors), null, field);
    assert.ok(fieldErrors.some((error) => error.field === field), `${field}: ${JSON.stringify(fieldErrors)}`);
  }
});

test("return journeys use their own stops (reverse address copies the outbound route), keep vias reversed and use their own date/time", async () => {
  const draft = readNewBookingDraft(body({
    via1Active: "yes", via1Kind: "airport", via1AirportId: "airport-1",
    via2Active: "yes", via2Kind: "address", via2Label: "Via Lane", via2PlaceId: "via-place",
    returnJourney: "yes", returnServiceDate: "2027-03-10",
    returnServiceTimeHour: "14", returnServiceTimeMinute: "30",
    returnPickupKind: "address", returnPickupLabel: "1 High Street", returnPickupPlaceId: "place-1",
    returnDropoffKind: "airport", returnDropoffAirportId: "airport-1", returnDropoffFlightNumber: "BA250"
  }));
  const { errors, booking } = await validateNewBooking(draft, reference, dependencies, loadManager);
  assert.deepEqual(errors, []);
  assert.ok(booking?.returnJourney);
  assert.equal(booking.returnJourney.serviceTime, "14:30");
  assert.equal(booking.returnJourney.stops.pickup.label, booking.stops.dropoff.label);
  assert.equal(booking.returnJourney.stops.dropoff.label, "Airport One — Departures");
  assert.equal(booking.returnJourney.flightNumber, null);
  assert.equal(booking.returnJourney.dropoffFlightNumber, "BA250");
  assert.deepEqual(
    booking.returnJourney.stops.vias.map((stop) => stop.label),
    [...booking.stops.vias].reverse().map((stop) => stop.label)
  );

  const routeCalls: Array<Array<{ latitude: number; longitude: number }>> = [];
  const quote = await quoteNewBooking(booking, reference, async (points) => {
    routeCalls.push(points);
    return {
      status: "resolved",
      provider: "google-routes",
      distanceMeters: 16093,
      distanceMiles: "10.000000",
      durationSeconds: 1800,
      trafficModel: "traffic-aware",
      path: points,
      tollsReported: false,
      zones: [],
      tunnelCrossings: [],
      computedAt: timestamp
    };
  });
  assert.equal(routeCalls.length, 2);
  assert.deepEqual(routeCalls[1][0], routeCalls[0].at(-1));
  assert.equal(routeCalls[1].length, routeCalls[0].length);
  assert.equal(quote.status, "complete");
  assert.equal(quote.total, "53.00");
  assert.ok(quote.returnQuote);

  const sameTime = await validateNewBooking(readNewBookingDraft(body({
    returnJourney: "yes", returnServiceDate: "2027-03-10",
    returnServiceTimeHour: "12", returnServiceTimeMinute: "05"
  })), reference, dependencies, loadManager);
  assert.equal(sameTime.booking, null);
  assert.ok(sameTime.errors.some((error) => error.field === "returnServiceDate"));
});

test("return airport pickup requires a flight number", async () => {
  const result = await validateNewBooking(readNewBookingDraft(body({
    returnJourney: "yes", returnServiceDate: "2027-03-10",
    returnServiceTimeHour: "14", returnServiceTimeMinute: "30",
    returnPickupKind: "airport", returnPickupAirportId: "airport-1",
    returnDropoffKind: "address", returnDropoffLabel: "1 High Street", returnDropoffPlaceId: "place-1"
  })), reference, dependencies, loadManager);
  assert.equal(result.booking, null);
  assert.ok(result.errors.some((error) => error.field === "returnFlightNumber"));
});

test("addresses picked at a managed airport or POI place resolve to that location, so its fares and discounts apply", async () => {
  const journey = await validateJourney(readNewBookingDraft(body({
    pickupKind: "address", pickupAirportId: "", pickupPlaceId: "pick-place", pickupLabel: "Arrivals Road",
    dropoffKind: "address", dropoffPlaceId: "drop-place", dropoffLabel: "Departures Road",
    via1Active: "yes", via1Kind: "address", via1PlaceId: "poi-place", via1Label: "Hotel Road", via1HouseNameNumber: "9"
  })), reference, dependencies, []);
  assert.ok(journey);
  assert.equal(journey.stops.pickup.kind, "airport");
  assert.equal(journey.stops.pickup.managedId, "airport-1");
  assert.equal(journey.stops.dropoff.kind, "airport");
  assert.equal(journey.stops.dropoff.managedId, "airport-1");
  assert.deepEqual([journey.stops.vias[0].kind, journey.stops.vias[0].managedId], ["poi", "poi-1"]);
});

test("a verified address needs no house name or number, and an entered one is saved in the resolved stop label", async () => {
  const verifiedWithoutHouse: OperationalPlaceVerification = {
    status: "verified",
    address: { ...verifiedPlace("place-1").address, houseNameNumber: null }
  };
  const dependenciesWithoutHouse = { ...dependencies, verifyPlace: async () => verifiedWithoutHouse };
  const errors: Array<{ field: string; message: string }> = [];
  const withoutHouse = await validateJourney(readNewBookingDraft(body()), reference, dependenciesWithoutHouse, errors);
  assert.deepEqual(errors, []);
  assert.equal(withoutHouse!.stops.dropoff.label, "1 High Street, Poole BH15 1AA, UK");
  const notApplicable = await validateJourney(readNewBookingDraft(body({ dropoffHouseNameNumber: "na" })), reference, dependenciesWithoutHouse, []);
  assert.equal(notApplicable!.stops.dropoff.label, "1 High Street, Poole BH15 1AA, UK", "na / N/A means no house name");

  const manual = await validateJourney(readNewBookingDraft(body({
    dropoffHouseNameNumber: "The Old Rectory"
  })), reference, dependenciesWithoutHouse, []);
  assert.equal(manual!.stops.dropoff.label, "The Old Rectory, 1 High Street, Poole BH15 1AA, UK");

  const unverifiedErrors: Array<{ field: string; message: string }> = [];
  const unverified = await validateJourney(readNewBookingDraft(body({
    via1Active: "yes", via1Kind: "address", via1Label: "Unverified Lane", via1PlaceId: "bad"
  })), reference, dependencies, unverifiedErrors);
  assert.equal(unverified, null);
  assert.ok(unverifiedErrors.some((error) => error.field === "via1HouseNameNumber"));
});

test("removed dispatcher parking and waiting fields are ignored rather than parsed", async () => {
  const errors: Array<{ field: string; message: string }> = [];
  const journey = await validateJourney(readNewBookingDraft(body({ parkingRequired: "yes", extraWaitingMinutes: "999" })), reference, dependencies, errors);
  assert.ok(journey, JSON.stringify(errors));
  assert.equal(errors.length, 0);
});

test("confirmed POI fees are kept only for POIs selected in the journey", async () => {
  const journey = await validateJourney(readNewBookingDraft(body({
    dropoffKind: "poi", dropoffPoiId: "poi-1", confirmedPoiFeeIds: ["fee-confirm", "fee-elsewhere"]
  })), reference, dependencies, []);
  assert.deepEqual(journey!.pricingInputs.confirmedPoiFeeIds, ["fee-confirm"]);
});

test("browser passenger sync, via ordering and route summary helpers", () => {
  const managerValues = { name: "Manager", phone: "0123", email: "manager@example.test" };
  const renamedManager = { name: "Renamed", phone: "0999", email: "new@example.test" };
  const own = { name: "Pat", phone: "0456", email: "pat@example.test" };
  assert.deepEqual(newBookingClient.passengerState(managerValues, own, true), {
    name: "Manager", phone: "0123", email: "manager@example.test", readOnly: true
  });
  assert.deepEqual(newBookingClient.passengerState(renamedManager, own, true), {
    name: "Renamed", phone: "0999", email: "new@example.test", readOnly: true
  });
  assert.deepEqual(newBookingClient.passengerState(managerValues, own, false), {
    name: "Pat", phone: "0456", email: "pat@example.test", readOnly: false
  });

  assert.equal(newBookingClient.nextViaToAdd({ via1: false, via2: false }), "via1");
  assert.equal(newBookingClient.nextViaToAdd({ via1: true, via2: false }), "via2");
  assert.equal(newBookingClient.nextViaToAdd({ via1: true, via2: true }), null);
  assert.deepEqual(newBookingClient.removeVia({ via1: true, via2: true }, "via1"), { via1: true, via2: false, shiftVia2IntoVia1: true });
  assert.deepEqual(newBookingClient.removeVia({ via1: true, via2: true }, "via2"), { via1: true, via2: false, shiftVia2IntoVia1: false });
  assert.deepEqual(newBookingClient.activeStopKeys({ via1: true, via2: false }), ["pickup", "via1", "dropoff"]);

  assert.deepEqual(newBookingClient.routeSummary({ status: "unresolved", message: "No key" }), { distance: "Unresolved", duration: "Unresolved", charges: "Unresolved", message: "No key" });
  assert.deepEqual(
    newBookingClient.routeSummary({ status: "resolved", distanceMiles: "20.123456", durationSeconds: 4500, tollsReported: true, zones: [{ label: "London ULEZ" }] }),
    { distance: "20.12 miles", duration: "1 h 15 min", charges: "Tolls reported on route; Enters London ULEZ", message: "" }
  );
});

test("browser price breakdown escapes labels, keeps lines separate and shows Total payable last", () => {
  const html = newBookingClient.priceBreakdownHtml({
    status: "complete",
    total: "27.50",
    lines: [
      { type: "ride-fare", label: "Ride fare", status: "applied", amount: "25.00", basis: "12 mi" },
      { type: "location-discount", label: "Location discount", status: "applied", amount: "-2.50", basis: "10%" },
      { type: "poi-fee", label: "POI fee — <b>Hotel</b>", status: "applied", amount: "5.00", basis: "Porter" }
    ]
  });
  assert.equal((html.match(/data-price-line=/g) ?? []).length, 3);
  assert.match(html, /&lt;b&gt;Hotel&lt;\/b&gt;/);
  assert.match(html, /−£2\.50/);
  assert.match(html, /Total payable[\s\S]*£27\.5/);
  assert.ok(html.lastIndexOf("data-price-line=") < html.indexOf("Total payable"));
  const returnHtml = newBookingClient.priceBreakdownHtml(
    { status: "complete", total: "27.50", lines: [] },
    false,
    { status: "complete", total: "15.30", lines: [] },
    "complete",
    "42.80"
  );
  assert.match(returnHtml, /Outbound journey[\s\S]*Return journey[\s\S]*<strong>Combined total:<\/strong>\s*£42\.8/);
  const incomplete = newBookingClient.priceBreakdownHtml({ status: "incomplete", total: null, lines: [{ type: "road-charge", label: "London ULEZ daily charge", status: "unresolved", amount: null, basis: "" }] });
  assert.match(incomplete, /Not confirmed/);
  assert.match(incomplete, /1 item unresolved/);
});

test("price displays hide zero and inactive fees and public breakdowns omit pricing basis", () => {
  const price = {
    status: "complete",
    total: "25.00",
    lines: [
      { type: "ride-fare", label: "Ride fare", status: "applied", amount: "25.00", basis: "Distance slab £2/mile" },
      { type: "airport-fee", label: "Airport fee", status: "zero", amount: "0.00", basis: "Disabled" },
      { type: "poi-fee", label: "Inactive POI", status: "not-applicable", amount: "0.00", basis: "Not configured" }
    ]
  };
  const internal = newBookingClient.priceBreakdownHtml(price);
  const publicView = newBookingClient.priceBreakdownHtml(price, true);
  assert.equal((internal.match(/data-price-line=/g) ?? []).length, 1);
  assert.match(internal, /Distance slab £2\/mile/);
  assert.equal((publicView.match(/data-price-line=/g) ?? []).length, 1);
  assert.doesNotMatch(publicView, /Basis|Distance slab|Disabled|Not configured/);
  assert.match(publicView, /<th scope="col">Item<\/th><th scope="col">Status<\/th><th scope="col" class="booking-price__amount">Amount<\/th>/);
});

test("flight numbers are normalised to uppercase codes and reject malformed input", () => {
  assert.equal(normaliseFlightNumber(" ba 249 "), "BA249");
  assert.equal(normaliseFlightNumber("FR1234"), "FR1234");
  assert.equal(normaliseFlightNumber("BA-249"), null);
  assert.equal(normaliseFlightNumber("X"), null);
  assert.equal(normaliseFlightNumber(""), null);
});

test("flight lines for e-mails list each recorded flight and stay empty when none", () => {
  assert.equal(flightLineText(null, null), "");
  assert.equal(flightLineText("BA249", null), "Flight: BA249\n");
  assert.equal(flightLineText("BA249", "FR1234"), "Flight: BA249\nDrop-off flight: FR1234\n");
});
