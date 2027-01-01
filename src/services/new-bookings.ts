import { createHash, randomUUID } from "node:crypto";
import type pg from "pg";
import { query, withTransaction } from "../database/connection";
import { optionalActorUserId, resolveActorLabels } from "./actor-reference";
import { airportFeeStore, GENERIC_AIRPORT_INFO_URL, type AirportFeeRecord } from "./airport-fees";
import { enqueueCustomerWelcomeEmail } from "./customer-welcome";
import { createGoogleRoutesProvider, type BookingRoute, type BookingRouteProvider } from "./booking-routing";
import { isServiceTimeChangeable } from "./booking-schedule";
import {
  formatPennies,
  priceBooking,
  type BookingPrice,
  type BookingPricingInputs,
  type BookingStop,
  type BookingStops,
  type PriceLine
} from "./booking-pricing";
import { getOperationalBase, type OperationalBase } from "./dead-mileage";
import { fareSettingsStore, normalizeUkPostcode, validCalendarDate, type FareSettingsSnapshot } from "./fare-settings";
import { verifyGoogleOperationalPlace, type OperationalPlaceVerification } from "./google-places";
import { poiManagementStore, type PoiFeeRecord, type PoiRecord } from "./poi-management";
import { createCustomer, updateCustomerLastBookingAt, type CustomerCreateInput } from "./customers";
import { londonFeeScheduleStore } from "./london-fee-schedules";
import { roadChargeScheduleReferences, type RoadChargeScheduleSet } from "./road-charge-pricing";
import { listVehicleClasses, type VehicleClass } from "./vehicles";
import { enqueueWhatsAppBookingLifecycleNotification } from "./whatsapp-booking-notifications";
import { buildBookingReference, getBookingReferenceSettings } from "./booking-reference-settings";
import { formatEuropeanServiceDateTime } from "./date-time-format";
import { airportPickupWaitNotice } from "./airport-pickup-notice";
import type { OnlineBookingRequestAlert } from "./online-booking-alert";
import { bookingPaymentIndicator, type BookingPaymentIndicator } from "./booking-display";

export const BOOKING_COUNT_MAX = 7;
export const NEW_CUSTOMER_SELECTION_VALUE = "__create_new_customer__";
export const BOOKING_COUNT_FIELDS = [
  ["adults", "Adults"],
  ["children", "Children"],
  ["sportsEquipment", "Sports items"],
  ["xlBaggage", "XL bags"],
  ["lBaggage", "L bags"],
  ["cabinHandBags", "Cabin bags"],
  ["backpacks", "Backpacks"]
] as const;
export type BookingCountField = (typeof BOOKING_COUNT_FIELDS)[number][0];
export const STOP_KEYS = ["pickup", "via1", "via2", "dropoff"] as const;
export type StopKey = (typeof STOP_KEYS)[number];
export const BOOKING_PAYMENT_METHODS = [
  { value: "invoice", label: "Invoice" },
  { value: "payment-link", label: "Payment link" },
  { value: "card-in-vehicle", label: "By card in vehicle" }
] as const;
export type BookingPaymentMethod = (typeof BOOKING_PAYMENT_METHODS)[number]["value"];
export const BOOKING_PAYER_TYPES = [
  { value: "booking_manager", label: "Booking manager" },
  { value: "lead_passenger", label: "Lead passenger" },
  { value: "other", label: "Someone else / company" }
] as const;
export type BookingPayerType = (typeof BOOKING_PAYER_TYPES)[number]["value"];

export type BookingFieldError = { field: string; message: string };

export type BookingManagerCandidate = {
  customerId: string;
  name: string;
  phone: string;
  email: string;
  company: string | null;
  isBusiness: boolean;
  customerDiscountPercentage?: string | null;
};

export type SubmittedStop = {
  kind: string;
  managedId: string;
  placeId: string;
  label: string;
  houseNameNumber: string;
  /** Set only by server-side importers: a free-text address accepted as-is (never read from form input). */
  trusted?: boolean;
};

/** An aggregator job (for example OTS) whose accepted fare replaces the calculated price. */
export type AggregatorImport = {
  aggregatorId: string;
  aggregatorName: string;
  externalReference: string;
  /** Two-decimal GBP fare already agreed with the aggregator. */
  fare: string;
};

export type NewBookingDraft = {
  customerMode: "existing" | "new";
  customerId: string;
  newCustomerGivenName: string;
  newCustomerSurname: string;
  newCustomerPhone: string;
  newCustomerEmail: string;
  managerName: string;
  managerPhone: string;
  managerEmail: string;
  notifyBookingManager?: boolean;
  bookingManagerWhatsappOptIn: boolean;
  passengerIsManager: boolean;
  passengerName: string;
  passengerPhone: string;
  passengerEmail: string;
  passengerWhatsappOptIn: boolean;
  payerType: BookingPayerType;
  payerName: string;
  payerEmail: string;
  payerPhone: string;
  serviceDate: string;
  serviceTime: string;
  vehicleClassKey: string;
  paymentMethod: string;
  stops: Record<StopKey, SubmittedStop>;
  viaActive: { via1: boolean; via2: boolean };
  counts: Record<BookingCountField, string>;
  childSeatRequired: string;
  boosterRequired: string;
  confirmedPoiFeeIds: string[];
  returnJourney: boolean;
  returnServiceDate: string;
  returnServiceTime: string;
  saveWithUnresolvedPrice: boolean;
  flightNumber: string;
  dropoffFlightNumber: string;
  returnStops: Record<"pickup" | "dropoff", SubmittedStop>;
  returnFlightNumber: string;
  returnDropoffFlightNumber: string;
  googleReviewRequest?: boolean;
  /** Server-side only (never read from request bodies): marks an aggregator import with an agreed fare. */
  aggregatorImport?: AggregatorImport;
  quotedTotal: string;
  quotedStatus: string;
  quotedFingerprint: string;
};

export type ValidatedJourney = {
  serviceDate: string;
  serviceTime: string;
  stops: BookingStops;
  pricingInputs: BookingPricingInputs;
  flightNumber?: string | null;
  dropoffFlightNumber?: string | null;
};

export type ValidatedBooking = ValidatedJourney & {
  returnJourney: ValidatedJourney | null;
  customerId: string;
  newCustomer: CustomerCreateInput | null;
  paymentMethod: BookingPaymentMethod;
  managerName: string;
  managerPhone: string;
  managerEmail: string;
  notifyBookingManager: boolean;
  bookingManagerWhatsappOptIn: boolean;
  passengerIsManager: boolean;
  passengerName: string;
  passengerPhone: string;
  passengerEmail: string;
  passengerWhatsappOptIn: boolean;
  payerType: BookingPayerType;
  payerName: string;
  payerEmail: string;
  payerPhone: string;
  counts: Record<BookingCountField, number>;
  childSeatRequired: boolean;
  boosterRequired: boolean;
  flightNumber: string | null;
  dropoffFlightNumber: string | null;
  googleReviewRequest: boolean;
  aggregatorImport?: AggregatorImport;
};

export type PricingReferenceData = {
  fareSettings: FareSettingsSnapshot;
  airports: AirportFeeRecord[];
  pois: PoiRecord[];
  poiFees: PoiFeeRecord[];
  operationalBase: OperationalBase | null;
  roadChargeSchedules: RoadChargeScheduleSet;
  vehicleClasses: VehicleClass[];
};

export type BookingJourneyQuote = {
  route: BookingRoute;
  price: BookingPrice;
  fingerprint: string;
  roadChargeSchedules: ReturnType<typeof roadChargeScheduleReferences>;
};

export type NewBookingQuote = BookingJourneyQuote & {
  returnQuote?: BookingJourneyQuote;
  status?: BookingPrice["status"];
  total?: string | null;
};

export type NewBookingDependencies = {
  loadReferenceData: () => Promise<PricingReferenceData>;
  verifyPlace: (placeId: string) => Promise<OperationalPlaceVerification>;
  computeRoute: BookingRouteProvider;
  now: () => Date;
};

export const SERVICE_TIMEZONE = "Europe/London";

export async function loadPricingReferenceData(): Promise<PricingReferenceData> {
  const [fareSettings, airports, pois, poiFees, operationalBase, roadChargeSchedules, vehicleClasses] = await Promise.all([
    fareSettingsStore.load(),
    airportFeeStore.list(),
    poiManagementStore.listPois(),
    poiManagementStore.listFees(),
    getOperationalBase(),
    londonFeeScheduleStore.loadPricingSchedules(),
    listVehicleClasses()
  ]);
  return { fareSettings, airports, pois, poiFees, operationalBase, roadChargeSchedules, vehicleClasses };
}

const verificationCache = new Map<string, { at: number; result: OperationalPlaceVerification }>();

async function cachedVerifyPlace(placeId: string): Promise<OperationalPlaceVerification> {
  const cached = verificationCache.get(placeId);
  if (cached && Date.now() - cached.at < 10 * 60_000) return cached.result;
  const result = await verifyGoogleOperationalPlace(placeId);
  if (result.status === "verified") {
    if (verificationCache.size > 500) verificationCache.delete(verificationCache.keys().next().value!);
    verificationCache.set(placeId, { at: Date.now(), result });
  }
  return result;
}

export const defaultNewBookingDependencies: NewBookingDependencies = {
  loadReferenceData: loadPricingReferenceData,
  verifyPlace: cachedVerifyPlace,
  computeRoute: createGoogleRoutesProvider(),
  now: () => new Date()
};

function text(body: Record<string, unknown>, key: string, max = 300): string {
  const value = body[key];
  return typeof value === "string" ? value.trim().slice(0, max) : "";
}

function list(body: Record<string, unknown>, key: string): string[] {
  const value = body[key];
  const values = Array.isArray(value) ? value : value === undefined ? [] : [value];
  return values.filter((entry): entry is string => typeof entry === "string").map((entry) => entry.trim()).filter(Boolean).slice(0, 50);
}

export function readNewBookingDraft(body: unknown): NewBookingDraft {
  const source = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const stop = (key: StopKey | "dropoff", prefix = ""): SubmittedStop => {
    const base = prefix ? `${prefix}${key.charAt(0).toUpperCase()}${key.slice(1)}` : key;
    const kind = text(source, `${base}Kind`, 20);
    return {
      kind,
      managedId: kind === "airport" ? text(source, `${base}AirportId`, 100) : kind === "poi" ? text(source, `${base}PoiId`, 100) : "",
      placeId: kind === "address" ? text(source, `${base}PlaceId`, 300) : "",
      label: kind === "address" ? text(source, `${base}Label`, 300) : "",
      houseNameNumber: kind === "address" ? text(source, `${base}HouseNameNumber`, 120) : ""
    };
  };
  const counts = Object.fromEntries(BOOKING_COUNT_FIELDS.map(([field]) => [field, text(source, field, 5)])) as Record<BookingCountField, string>;
  const selectedCustomer = text(source, "customerId", 100);
  const customerMode = selectedCustomer === NEW_CUSTOMER_SELECTION_VALUE ? "new" : "existing";
  return {
    customerMode,
    customerId: customerMode === "new" ? "" : selectedCustomer,
    newCustomerGivenName: text(source, "newCustomerGivenName", 200),
    newCustomerSurname: text(source, "newCustomerSurname", 200),
    newCustomerPhone: text(source, "newCustomerPhone", 50),
    newCustomerEmail: text(source, "newCustomerEmail", 254),
    managerName: text(source, "managerName", 200),
    managerPhone: text(source, "managerPhone", 50),
    managerEmail: text(source, "managerEmail", 254),
    notifyBookingManager: text(source, "notifyBookingManager") === "yes",
    bookingManagerWhatsappOptIn: text(source, "bookingManagerWhatsappOptIn") === "yes",
    payerType: BOOKING_PAYER_TYPES.some(({ value }) => value === source.payerType)
      ? source.payerType as BookingPayerType : "booking_manager",
    payerName: text(source, "payerName", 200),
    payerEmail: text(source, "payerEmail", 254),
    payerPhone: text(source, "payerPhone", 50),
    passengerIsManager: text(source, "passengerIsManager") === "yes",
    passengerName: text(source, "passengerName", 200),
    flightNumber: text(source, "flightNumber", 20),
    dropoffFlightNumber: text(source, "dropoffFlightNumber", 20),
    googleReviewRequest: source.googleReviewRequest === "yes",
    passengerPhone: text(source, "passengerPhone", 50),
    passengerEmail: text(source, "passengerEmail", 254),
    passengerWhatsappOptIn: text(source, "passengerWhatsappOptIn") === "yes",
    serviceDate: text(source, "serviceDate", 20),
    serviceTime: timeFromParts(source, "serviceTime"),
    returnJourney: text(source, "returnJourney") === "yes",
    returnServiceDate: text(source, "returnServiceDate", 20),
    returnServiceTime: timeFromParts(source, "returnServiceTime"),
    vehicleClassKey: text(source, "vehicleClassKey", 100),
    paymentMethod: text(source, "paymentMethod", 40),
    stops: { pickup: stop("pickup"), via1: stop("via1"), via2: stop("via2"), dropoff: stop("dropoff") },
    returnStops: { pickup: stop("pickup", "return"), dropoff: stop("dropoff", "return") },
    returnFlightNumber: text(source, "returnFlightNumber", 20),
    returnDropoffFlightNumber: text(source, "returnDropoffFlightNumber", 20),
    viaActive: { via1: text(source, "via1Active") === "yes", via2: text(source, "via2Active") === "yes" },
    counts,
    childSeatRequired: text(source, "childSeatRequired", 5),
    boosterRequired: text(source, "boosterRequired", 5),
    confirmedPoiFeeIds: list(source, "confirmedPoiFeeIds"),
    saveWithUnresolvedPrice: text(source, "saveWithUnresolvedPrice") === "yes",
    quotedTotal: text(source, "quotedTotal", 20),
    quotedStatus: text(source, "quotedStatus", 20),
    quotedFingerprint: text(source, "quotedFingerprint", 64)
  };
}

function timeFromParts(source: Record<string, unknown>, field: string): string {
  const hour = text(source, `${field}Hour`, 2);
  const minute = text(source, `${field}Minute`, 2);
  return /^\d{2}$/.test(hour) && /^\d{2}$/.test(minute)
    ? `${hour}:${minute}`
    : text(source, field, 10);
}

/** Five-minute time options in 24-hour HH:mm. */
export function serviceTimeOptions(): string[] {
  const options: string[] = [];
  for (let minutes = 0; minutes < 24 * 60; minutes += 5) {
    options.push(`${String(Math.floor(minutes / 60)).padStart(2, "0")}:${String(minutes % 60).padStart(2, "0")}`);
  }
  return options;
}

export function serviceTimeHourOptions(): string[] {
  return Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0"));
}

export function serviceTimeMinuteOptions(): string[] {
  return Array.from({ length: 12 }, (_, minute) => String(minute * 5).padStart(2, "0"));
}

export function isFiveMinuteTime(value: string): boolean {
  return /^([01]\d|2[0-3]):[0-5][05]$/.test(value);
}

function zonedParts(date: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat("en-GB", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date).map((part) => [part.type, part.value]));
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}` };
}

/** Converts a local wall-clock date/time in the service timezone to a UTC instant. */
export function serviceLocalToUtc(date: string, time: string, timeZone = SERVICE_TIMEZONE): Date {
  const naive = new Date(`${date}T${time}:00Z`);
  let guess = naive.getTime();
  for (let i = 0; i < 2; i += 1) {
    const local = zonedParts(new Date(guess), timeZone);
    const offset = new Date(`${local.date}T${local.time}:00Z`).getTime() - guess;
    guess = naive.getTime() - offset;
  }
  return new Date(guess);
}

/** Default service date/time: now in the service timezone rounded up to the next five minutes. */
export function defaultServiceDateTime(now: Date, timeZone = SERVICE_TIMEZONE): { date: string; time: string } {
  const rounded = new Date(Math.ceil(now.getTime() / 300_000) * 300_000);
  return zonedParts(rounded, timeZone);
}

export function defaultOnlineBookingDateTime(
  now: Date,
  minimumNoticeHours: number,
  timeZone = SERVICE_TIMEZONE
): { date: string; time: string } {
  if (!Number.isFinite(minimumNoticeHours) || minimumNoticeHours < 0) {
    throw new TypeError("Minimum online booking notice must be a non-negative number of hours.");
  }
  const eligibleAt = new Date(now.getTime() + minimumNoticeHours * 60 * 60_000);
  const rounded = new Date(Math.ceil(eligibleAt.getTime() / 300_000) * 300_000);
  return zonedParts(rounded, timeZone);
}

export function formatInServiceTimezone(value: string | Date, timeZone = SERVICE_TIMEZONE): string {
  const parts = zonedParts(new Date(value), timeZone);
  return `${parts.date} ${parts.time}`;
}

function parseCount(value: string): number | null {
  if (value === "") return 0;
  if (!/^\d$/.test(value)) return null;
  const count = Number(value);
  return count <= BOOKING_COUNT_MAX ? count : null;
}

function yesNo(value: string): boolean | null {
  if (value === "yes") return true;
  if (value === "no" || value === "") return false;
  return null;
}

function isValidEmail(email: string): boolean {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function isValidPhone(phone: string): boolean {
  return /^\+?[0-9 ()-]{7,20}$/.test(phone) && phone.replace(/\D/g, "").length >= 7;
}

const STOP_TITLES: Record<StopKey, string> = { pickup: "Pickup", via1: "Via 1", via2: "Via 2", dropoff: "Drop-off" };

function formatAddressLabel(houseNameNumber: string, address: string): string {
  const house = houseNameNumber.trim();
  const formattedAddress = address.trim();
  const normalizedAddress = formattedAddress.toLocaleLowerCase("en-GB");
  const normalizedHouse = house.toLocaleLowerCase("en-GB");
  const addressStartsWithHouse = normalizedAddress === normalizedHouse
    || normalizedAddress.startsWith(`${normalizedHouse},`)
    || normalizedAddress.startsWith(`${normalizedHouse} `);
  return house && !addressStartsWithHouse
    ? `${house}, ${formattedAddress}`
    : formattedAddress;
}

async function resolveStop(
  key: StopKey,
  submitted: SubmittedStop,
  reference: PricingReferenceData,
  verifyPlace: NewBookingDependencies["verifyPlace"],
  errors: BookingFieldError[]
): Promise<BookingStop | null> {
  const title = STOP_TITLES[key];
  const field = `${key}Kind`;
  if (submitted.kind === "airport") {
    const airport = reference.airports.find((record) => record.id === submitted.managedId);
    if (!airport) {
      errors.push({ field, message: `${title}: select an active managed airport.` });
      return null;
    }
    const pickupSide = key === "pickup";
    return {
      kind: "airport",
      managedId: airport.id,
      placeId: pickupSide ? airport.pickupPlaceId : airport.dropoffPlaceId,
      label: `${airport.displayName} — ${pickupSide ? airport.pickupLocationLabel : airport.dropoffLocationLabel}`,
      latitude: pickupSide ? airport.pickupLatitude : airport.dropoffLatitude,
      longitude: pickupSide ? airport.pickupLongitude : airport.dropoffLongitude,
      coordinatesVerified: true,
      postcode: null
    };
  }
  if (submitted.kind === "poi") {
    const poi = reference.pois.find((record) => record.id === submitted.managedId);
    if (!poi) {
      errors.push({ field, message: `${title}: select an active managed POI.` });
      return null;
    }
    return {
      kind: "poi",
      managedId: poi.id,
      placeId: poi.placeId,
      label: `${poi.displayName} — ${poi.locationLabel}`,
      latitude: poi.latitude,
      longitude: poi.longitude,
      coordinatesVerified: true,
      postcode: null
    };
  }
  if (submitted.kind === "address" && submitted.placeId) {
    // A place picked from search that is a managed airport or POI must match that location so its fares and location discounts apply.
    const airport = reference.airports.find((record) =>
      (key === "pickup" ? record.pickupPlaceId : record.dropoffPlaceId) === submitted.placeId);
    if (airport) return resolveStop(key, { ...submitted, kind: "airport", managedId: airport.id }, reference, verifyPlace, errors);
    const poi = reference.pois.find((record) => record.placeId === submitted.placeId);
    if (poi) return resolveStop(key, { ...submitted, kind: "poi", managedId: poi.id }, reference, verifyPlace, errors);
  }
  if (submitted.kind === "address" && submitted.trusted && submitted.label) {
    return {
      kind: "address",
      managedId: null,
      placeId: null,
      label: submitted.label,
      latitude: null,
      longitude: null,
      coordinatesVerified: false,
      postcode: null
    };
  }
  if (submitted.kind === "address") {
    if (!submitted.label) {
      errors.push({ field, message: `${title}: enter or select an address.` });
      if (!submitted.houseNameNumber) {
        errors.push({ field: `${key}HouseNameNumber`, message: `${title}: enter a house name or number.` });
      }
      return null;
    }
    if (submitted.placeId) {
      const verification = await verifyPlace(submitted.placeId);
      if (verification.status === "outside_uk") {
        errors.push({ field, message: `${title}: the selected address is outside the UK.` });
        return null;
      }
      if (verification.status === "verified") {
        // A verified place is complete without a house name or number; the field only prefixes the label.
        const entered = /^(n\/?a|not applicable)$/i.test(submitted.houseNameNumber.trim()) ? "" : submitted.houseNameNumber;
        const houseNameNumber = entered || verification.address.houseNameNumber || "";
        return {
          kind: "address",
          managedId: null,
          placeId: verification.address.providerPlaceId,
          label: formatAddressLabel(houseNameNumber, verification.address.formattedAddress || submitted.label),
          latitude: verification.address.latitude,
          longitude: verification.address.longitude,
          coordinatesVerified: true,
          postcode: normalizeUkPostcode(verification.address.postcode, "full")
        };
      }
    }
    if (!submitted.houseNameNumber) {
      errors.push({ field: `${key}HouseNameNumber`, message: `${title}: enter a house name or number.` });
      return null;
    }
    return {
      kind: "address",
      managedId: null,
      placeId: null,
      label: formatAddressLabel(submitted.houseNameNumber, submitted.label),
      latitude: null,
      longitude: null,
      coordinatesVerified: false,
      postcode: null
    };
  }
  errors.push({ field, message: `${title} is required.` });
  return null;
}

/** Validates date/time, ordered stops and pricing inputs; used by both the quote endpoint and save. */
export async function validateJourney(
  draft: NewBookingDraft,
  reference: PricingReferenceData,
  dependencies: Pick<NewBookingDependencies, "verifyPlace" | "now">,
  errors: BookingFieldError[]
): Promise<ValidatedJourney | null> {
  const initialErrors = errors.length;
  if (!validCalendarDate(draft.serviceDate)) {
    errors.push({ field: "serviceDate", message: "Enter a valid service date." });
  }
  if (!isFiveMinuteTime(draft.serviceTime)) {
    errors.push({ field: "serviceTime", message: "Select a service time in 24-hour HH:mm using five-minute steps." });
  }
  if (!reference.vehicleClasses.some((item) => item.key === draft.vehicleClassKey)) {
    errors.push({ field: "vehicleClassKey", message: "Select an active vehicle class." });
  }
  if (validCalendarDate(draft.serviceDate) && isFiveMinuteTime(draft.serviceTime)) {
    const serviceInstant = serviceLocalToUtc(draft.serviceDate, draft.serviceTime);
    const roundTrip = zonedParts(serviceInstant, SERVICE_TIMEZONE);
    if (roundTrip.date !== draft.serviceDate || roundTrip.time !== draft.serviceTime) {
      errors.push({ field: "serviceTime", message: `Select a valid service time in ${SERVICE_TIMEZONE}.` });
    }
    const local = defaultServiceDateTime(new Date(dependencies.now().getTime() - 300_000));
    if (`${draft.serviceDate}T${draft.serviceTime}` < `${local.date}T${local.time}`) {
      errors.push({ field: "serviceTime", message: `The service date and time must not be in the past (${SERVICE_TIMEZONE}).` });
    }
  }
  const resolved: Partial<Record<StopKey, BookingStop>> = {};
  for (const key of STOP_KEYS) {
    if ((key === "via1" || key === "via2") && !draft.viaActive[key]) continue;
    const stop = await resolveStop(key, draft.stops[key], reference, dependencies.verifyPlace, errors);
    if (stop) resolved[key] = stop;
  }
  if (draft.viaActive.via2 && !draft.viaActive.via1) {
    errors.push({ field: "via1Kind", message: "Add Via 1 before Via 2." });
  }
  const knownConfirmationFees = new Set(reference.poiFees.filter((fee) => fee.trigger === "confirmation").map((fee) => fee.id));
  if (draft.confirmedPoiFeeIds.some((id) => !knownConfirmationFees.has(id))) {
    errors.push({ field: "confirmedPoiFeeIds", message: "A confirmed POI fee is no longer configured. Refresh the price." });
  }
  if (errors.length > initialErrors || !resolved.pickup || !resolved.dropoff) return null;
  const stops: BookingStops = {
    pickup: resolved.pickup,
    vias: [resolved.via1, resolved.via2].filter((stop): stop is BookingStop => Boolean(stop)),
    dropoff: resolved.dropoff
  };
  const selectedPoiIds = new Set([stops.pickup, ...stops.vias, stops.dropoff].filter((stop) => stop.kind === "poi").map((stop) => stop.managedId));
  return {
    serviceDate: draft.serviceDate,
    serviceTime: draft.serviceTime,
    stops,
    pricingInputs: {
      serviceDate: draft.serviceDate,
      serviceTime: draft.serviceTime,
      vehicleClassKey: draft.vehicleClassKey,
      stops,
      confirmedPoiFeeIds: draft.confirmedPoiFeeIds.filter((id) =>
        reference.poiFees.some((fee) => fee.id === id && selectedPoiIds.has(fee.poiId)))
    }
  };
}

/** Return journey draft: the return stops and date/time, validated like the outbound journey (vias mirror the outbound ones). */
function returnDraftFrom(draft: NewBookingDraft): NewBookingDraft {
  const noVia: SubmittedStop = { kind: "", managedId: "", placeId: "", label: "", houseNameNumber: "" };
  return {
    ...draft,
    serviceDate: draft.returnServiceDate,
    serviceTime: draft.returnServiceTime,
    stops: { pickup: draft.returnStops.pickup, via1: noVia, via2: noVia, dropoff: draft.returnStops.dropoff },
    viaActive: { via1: false, via2: false },
    flightNumber: draft.returnFlightNumber,
    dropoffFlightNumber: draft.returnDropoffFlightNumber
  };
}

/** Maps a journey validation field (e.g. `pickupKind`, `serviceDate`) to its return-journey field name. */
function returnFieldName(field: string): string {
  return `return${field.charAt(0).toUpperCase()}${field.slice(1)}`;
}

export async function validateNewBooking(
  draft: NewBookingDraft,
  reference: PricingReferenceData,
  dependencies: Pick<NewBookingDependencies, "verifyPlace" | "now">,
  loadManager: (customerId: string) => Promise<BookingManagerCandidate | null>,
  availablePaymentMethods: readonly BookingPaymentMethod[] = BOOKING_PAYMENT_METHODS.map(({ value }) => value)
): Promise<{ errors: BookingFieldError[]; booking: ValidatedBooking | null }> {
  const errors: BookingFieldError[] = [];
  const manager = draft.customerMode === "existing" && draft.customerId ? await loadManager(draft.customerId) : null;
  let newCustomer: CustomerCreateInput | null = null;
  let managerName = draft.managerName;
  let managerPhone = draft.managerPhone;
  let managerEmail = draft.managerEmail;
  if (draft.customerMode === "existing") {
    if (!manager) errors.push({ field: "customerId", message: "Select an existing active customer as booking manager." });
    if (!managerName) errors.push({ field: "managerName", message: "Enter the booking manager's name." });
    if (!isValidPhone(managerPhone)) errors.push({ field: "managerPhone", message: "Enter a valid booking manager phone number." });
    if (managerEmail && !isValidEmail(managerEmail)) errors.push({ field: "managerEmail", message: "Enter a valid booking manager email address." });
  } else {
    if (!draft.newCustomerGivenName) errors.push({ field: "newCustomerGivenName", message: "Enter the customer's first name." });
    if (!draft.newCustomerSurname) errors.push({ field: "newCustomerSurname", message: "Enter the customer's surname." });
    if (!isValidPhone(draft.newCustomerPhone)) errors.push({ field: "newCustomerPhone", message: "Enter a valid customer phone number." });
    if (draft.newCustomerEmail && !isValidEmail(draft.newCustomerEmail)) errors.push({ field: "newCustomerEmail", message: "Enter a valid customer email address." });
    managerName = [draft.newCustomerGivenName, draft.newCustomerSurname].filter(Boolean).join(" ");
    managerPhone = draft.newCustomerPhone;
    managerEmail = draft.newCustomerEmail;
    newCustomer = {
      givenName: draft.newCustomerGivenName,
      surname: draft.newCustomerSurname,
      phone: draft.newCustomerPhone,
      email: draft.newCustomerEmail || null,
      source: "manual"
    };
  }
  const flightNumber = normaliseFlightNumber(draft.flightNumber);
  if (draft.stops.pickup.kind === "airport" && !flightNumber) {
    errors.push({ field: "flightNumber", message: "Enter the flight number for an airport pickup." });
  } else if (draft.flightNumber.trim() && !flightNumber) {
    errors.push({ field: "flightNumber", message: "Enter a flight number such as BA249 (letters and digits only)." });
  }
  const dropoffFlightNumber = normaliseFlightNumber(draft.dropoffFlightNumber);
  if (draft.dropoffFlightNumber.trim() && !dropoffFlightNumber) {
    errors.push({ field: "dropoffFlightNumber", message: "Enter a flight number such as BA249 (letters and digits only)." });
  }
  if (!availablePaymentMethods.includes(draft.paymentMethod as BookingPaymentMethod)) {
    errors.push({ field: "paymentMethod", message: "Select a payment method for this booking." });
  }
  const passengerName = draft.passengerIsManager ? managerName : draft.passengerName;
  const passengerPhone = draft.passengerIsManager ? managerPhone : draft.passengerPhone;
  const passengerEmail = draft.passengerIsManager ? managerEmail : draft.passengerEmail;
  if (!draft.passengerIsManager) {
    if (!passengerName) errors.push({ field: "passengerName", message: "Enter the passenger's name." });
    if (!isValidPhone(passengerPhone)) errors.push({ field: "passengerPhone", message: "Enter a valid passenger phone number." });
  }
  if (passengerEmail && !isValidEmail(passengerEmail)) {
    errors.push({ field: "passengerEmail", message: "Enter a valid passenger email address." });
  }
  const payerContact = draft.payerType === "booking_manager"
    ? { name: managerName, email: managerEmail, phone: managerPhone }
    : draft.payerType === "lead_passenger"
      ? { name: passengerName, email: passengerEmail, phone: passengerPhone }
      : { name: "", email: "", phone: "" };
  const payerName = draft.payerName || payerContact.name;
  const payerEmail = draft.payerEmail || payerContact.email;
  const payerPhone = draft.payerPhone || payerContact.phone;
  if (!payerName) errors.push({ field: "payerName", message: "Enter the payer's name." });
  if (!isValidEmail(payerEmail)) errors.push({ field: "payerEmail", message: "Enter a valid payer email address." });
  if (payerPhone && !isValidPhone(payerPhone)) errors.push({ field: "payerPhone", message: "Enter a valid payer phone number." });
  const counts = {} as Record<BookingCountField, number>;
  for (const [field, label] of BOOKING_COUNT_FIELDS) {
    const count = parseCount(draft.counts[field]);
    if (count === null) errors.push({ field, message: `${label} must be a whole number from 0 to ${BOOKING_COUNT_MAX}.` });
    else counts[field] = count;
  }
  if (!errors.some((error) => error.field === "adults" || error.field === "children") && counts.adults + counts.children < 1) {
    errors.push({ field: "adults", message: "At least one adult or child passenger is required." });
  }
  const childSeat = yesNo(draft.childSeatRequired);
  const booster = yesNo(draft.boosterRequired);
  if (childSeat === null) errors.push({ field: "childSeatRequired", message: "Select whether a child seat is required." });
  if (booster === null) errors.push({ field: "boosterRequired", message: "Select whether a booster is required." });
  const journey = await validateJourney(draft, reference, dependencies, errors);
  if (errors.length || !journey || (draft.customerMode === "existing" && !manager)) return { errors, booking: null };
  let returnJourney: ValidatedJourney | null = null;
  if (draft.returnJourney) {
    const returnErrors: BookingFieldError[] = [];
    const validatedReturn = await validateJourney(returnDraftFrom(draft), reference, dependencies, returnErrors);
    errors.push(...returnErrors.map((error) => ({ ...error, field: returnFieldName(error.field) })));
    const returnFlightNumber = normaliseFlightNumber(draft.returnFlightNumber);
    if (draft.returnStops.pickup.kind === "airport" && !returnFlightNumber) {
      errors.push({ field: "returnFlightNumber", message: "Enter the flight number for an airport pickup." });
    } else if (draft.returnFlightNumber.trim() && !returnFlightNumber) {
      errors.push({ field: "returnFlightNumber", message: "Enter a flight number such as BA249 (letters and digits only)." });
    }
    const returnDropoffFlightNumber = normaliseFlightNumber(draft.returnDropoffFlightNumber);
    if (draft.returnDropoffFlightNumber.trim() && !returnDropoffFlightNumber) {
      errors.push({ field: "returnDropoffFlightNumber", message: "Enter a flight number such as BA249 (letters and digits only)." });
    }
    if (validCalendarDate(draft.returnServiceDate) && isFiveMinuteTime(draft.returnServiceTime)) {
      const outboundInstant = serviceLocalToUtc(journey.serviceDate, journey.serviceTime);
      const returnInstant = serviceLocalToUtc(draft.returnServiceDate, draft.returnServiceTime);
      if (returnInstant.getTime() <= outboundInstant.getTime()) {
        errors.push({ field: "returnServiceDate", message: "The return journey must be after the outbound journey." });
      }
    }
    if (validatedReturn) {
      const stops: BookingStops = {
        pickup: validatedReturn.stops.pickup,
        vias: [...journey.stops.vias].reverse(),
        dropoff: validatedReturn.stops.dropoff
      };
      returnJourney = {
        serviceDate: validatedReturn.serviceDate,
        serviceTime: validatedReturn.serviceTime,
        stops,
        pricingInputs: { ...validatedReturn.pricingInputs, stops, journeyLeg: "return" },
        flightNumber: draft.returnStops.pickup.kind === "airport" ? returnFlightNumber : null,
        dropoffFlightNumber: draft.returnStops.dropoff.kind === "airport" ? returnDropoffFlightNumber : null
      };
    }
  }
  if (errors.length) return { errors, booking: null };
  const pricingInputs = {
    ...journey.pricingInputs,
    customerId: manager?.customerId ?? null,
    customerDiscountPercentage: manager?.customerDiscountPercentage ?? null
  };
  return {
    errors,
    booking: {
      ...journey,
      pricingInputs,
      returnJourney,
      customerId: manager?.customerId ?? "",
      newCustomer,
      paymentMethod: draft.paymentMethod as BookingPaymentMethod,
      managerName,
      managerPhone,
      managerEmail,
      notifyBookingManager: Boolean(draft.notifyBookingManager),
      bookingManagerWhatsappOptIn: Boolean(draft.bookingManagerWhatsappOptIn),
      passengerIsManager: draft.passengerIsManager,
      passengerName,
      passengerPhone,
      passengerEmail,
      passengerWhatsappOptIn: Boolean(draft.passengerWhatsappOptIn),
      payerType: draft.payerType,
      payerName,
      payerEmail,
      payerPhone,
      counts,
      childSeatRequired: childSeat === true,
      boosterRequired: booster === true,
      flightNumber: draft.stops.pickup.kind === "airport" ? flightNumber : null,
      dropoffFlightNumber: draft.stops.dropoff.kind === "airport" ? dropoffFlightNumber : null,
      googleReviewRequest: Boolean(draft.googleReviewRequest),
      ...(draft.aggregatorImport ? { aggregatorImport: draft.aggregatorImport } : {})
    }
  };
}

/** Text for e-mail templates: one line per recorded flight, or an empty string when there are none. */
export function flightLineText(flightNumber: string | null | undefined, dropoffFlightNumber: string | null | undefined): string {
  return [
    flightNumber ? `Flight: ${flightNumber}` : "",
    dropoffFlightNumber ? `Drop-off flight: ${dropoffFlightNumber}` : ""
  ].filter(Boolean).map((line) => `${line}\n`).join("");
}

/** Flight numbers are stored as uppercase IATA-style codes, for example BA249. */
export function normaliseFlightNumber(value: string): string | null {
  const normalised = value.replace(/\s+/g, "").toUpperCase();
  return /^[A-Z0-9]{2,8}$/.test(normalised) ? normalised : null;
}

export function routeStops(stops: BookingStops) {
  const ordered = [stops.pickup, ...stops.vias, stops.dropoff];
  return ordered.every((stop) => stop.latitude !== null && stop.longitude !== null)
    ? ordered.map((stop) => ({ latitude: stop.latitude!, longitude: stop.longitude! }))
    : null;
}

export async function quoteJourney(
  journey: ValidatedJourney,
  reference: PricingReferenceData,
  computeRoute: BookingRouteProvider
): Promise<BookingJourneyQuote> {
  const points = routeStops(journey.stops);
  const route: BookingRoute = points
    ? await computeRoute(points, { departureTime: serviceLocalToUtc(journey.serviceDate, journey.serviceTime) })
    : { status: "unresolved", reason: "missing-stops", message: "One or more stops is an unverified address without coordinates, so the route cannot be calculated." };
  const price = priceBooking(journey.pricingInputs, {
    configuration: reference.fareSettings.configuration,
    fareSettingsVersion: reference.fareSettings.currentVersion,
    airports: reference.airports,
    pois: reference.pois,
    poiFees: reference.poiFees,
    operationalBase: reference.operationalBase,
    route,
    roadChargeSchedules: reference.roadChargeSchedules
  });
  const roadChargeSchedules = roadChargeScheduleReferences(reference.roadChargeSchedules);
  const fingerprint = createHash("sha256").update(JSON.stringify({
    pricingInputs: journey.pricingInputs,
    price: {
      status: price.status,
      total: price.total,
      fareSettingsVersion: price.fareSettingsVersion,
      lines: price.lines
    },
    roadChargeSchedules
  })).digest("hex");
  return { route, price, fingerprint, roadChargeSchedules };
}

function fareTotalPennies(amount: string): bigint {
  const match = /^(-?)(\d{1,9})\.(\d{2})$/.exec(amount);
  if (!match) throw new Error("A complete booking quote must have a valid GBP total.");
  const pennies = BigInt(match[2]) * 100n + BigInt(match[3]);
  return match[1] ? -pennies : pennies;
}

/** The fare already accepted with an aggregator replaces the calculated price; no routing or fare rules apply. */
function agreedFareQuote(booking: ValidatedBooking, agreed: AggregatorImport, reference: PricingReferenceData): NewBookingQuote {
  fareTotalPennies(agreed.fare);
  const price: BookingPrice = {
    status: "complete",
    total: agreed.fare,
    lines: [{
      type: "aggregator-agreed-fare",
      label: `Fare accepted from ${agreed.aggregatorName}`,
      status: "applied",
      amount: agreed.fare,
      basis: `Fare agreed with ${agreed.aggregatorName} for job ${agreed.externalReference}; it replaces the calculated price.`,
      source: { aggregatorId: agreed.aggregatorId, externalReference: agreed.externalReference }
    }],
    unresolvedCount: 0,
    fareSettingsVersion: reference.fareSettings.currentVersion
  };
  const route: BookingRoute = {
    status: "unresolved",
    reason: "missing-stops",
    message: "Route calculation is not used for aggregator jobs with an agreed fare."
  };
  const roadChargeSchedules = roadChargeScheduleReferences(reference.roadChargeSchedules);
  const fingerprint = createHash("sha256").update(JSON.stringify({
    pricingInputs: booking.pricingInputs,
    agreed: { fare: agreed.fare, aggregatorId: agreed.aggregatorId, externalReference: agreed.externalReference }
  })).digest("hex");
  return { route, price, fingerprint, roadChargeSchedules };
}

export async function quoteNewBooking(
  booking: ValidatedBooking,
  reference: PricingReferenceData,
  computeRoute: BookingRouteProvider
): Promise<NewBookingQuote> {
  if (booking.aggregatorImport) return agreedFareQuote(booking, booking.aggregatorImport, reference);
  const outbound = await quoteJourney(booking, reference, computeRoute);
  if (!booking.returnJourney) return outbound;
  const returnQuote = await quoteJourney(booking.returnJourney, reference, computeRoute);
  const status = outbound.price.status === "complete" && returnQuote.price.status === "complete" ? "complete" : "incomplete";
  const total = status === "complete"
    ? formatPennies(fareTotalPennies(outbound.price.total!) + fareTotalPennies(returnQuote.price.total!))
    : null;
  const fingerprint = createHash("sha256").update(JSON.stringify({
    outbound: outbound.fingerprint,
    return: returnQuote.fingerprint
  })).digest("hex");
  return { ...outbound, returnQuote, status, total, fingerprint };
}

type ManagerRow = {
  id: string;
  given_name: string;
  surname: string;
  email: string | null;
  phone: string | null;
  company: string | null;
  customer_discount_percentage: string | number | null;
  booker_full_name: string | null;
  booker_email: string | null;
  booker_phone: string | null;
  registered_name: string | null;
};

function managerFromRow(row: ManagerRow): BookingManagerCandidate {
  const business = Boolean(row.booker_full_name);
  return {
    customerId: row.id,
    name: business ? row.booker_full_name! : [row.given_name, row.surname].filter(Boolean).join(" ").trim(),
    phone: (business ? row.booker_phone : row.phone) ?? "",
    email: (business ? row.booker_email : row.email) ?? "",
    company: row.registered_name ?? row.company,
    isBusiness: business,
    customerDiscountPercentage: row.customer_discount_percentage === null
      ? null
      : Number(row.customer_discount_percentage).toFixed(2)
  };
}

const MANAGER_SELECT = `
  SELECT c.id, c.given_name, c.surname, c.email, c.phone, c.company, c.customer_discount_percentage,
         b.booker_full_name, b.booker_email, b.booker_phone, b.registered_name
    FROM customers c
    LEFT JOIN business_customers b ON b.customer_id = c.id
   WHERE c.deleted_at IS NULL AND c.inactive_at IS NULL AND c.anonymized_at IS NULL
     AND c.erasure_requested_at IS NULL AND c.status = 'Active'`;

/** Active customers usable as booking manager (business customers use their booker contact). */
export async function listBookingManagerCandidates(limit = 500): Promise<BookingManagerCandidate[]> {
  const result = await query<ManagerRow>(`${MANAGER_SELECT}
   ORDER BY lower(c.surname), lower(c.given_name), c.id
   LIMIT $1`, [limit]);
  return result.rows.map(managerFromRow);
}

export async function getBookingManagerCandidate(customerId: string): Promise<BookingManagerCandidate | null> {
  const result = await query<ManagerRow>(`${MANAGER_SELECT} AND c.id = $1`, [customerId]);
  return result.rows[0] ? managerFromRow(result.rows[0]) : null;
}

export async function getBookingManagerCandidateByEmail(email: string): Promise<BookingManagerCandidate | null> {
  const result = await query<ManagerRow>(
    `${MANAGER_SELECT}
      AND lower(btrim(COALESCE(NULLIF(btrim(b.booker_email), ''), c.email))) = $1
      ORDER BY c.id
      LIMIT 2`,
    [email.trim().toLowerCase()]
  );
  return result.rows.length === 1
    ? { ...managerFromRow(result.rows[0]), email: email.trim().toLowerCase() }
    : null;
}

export type BookingActor = { accountId: string; email: string };
export type PublicBookingActor = { publicBooking: true; email: string };

export class BookingPriceChangedError extends Error {
  constructor() {
    super("The price changed since it was last shown. Review the updated breakdown before saving.");
  }
}

export class UnresolvedPriceNotAcknowledgedError extends Error {
  constructor() {
    super("The price is incomplete. Tick “Save with price unresolved” to save this booking without a confirmed total.");
  }
}

async function nextBookingReference(client: pg.PoolClient): Promise<string> {
  const referenceSettings = await getBookingReferenceSettings(client);
  await client.query("INSERT INTO id_sequences (name, value) VALUES ('new_booking_reference', 0) ON CONFLICT (name) DO NOTHING");
  for (let attempt = 0; attempt < 20; attempt += 1) {
    const result = await client.query<{ value: string | number }>(
      "UPDATE id_sequences SET value = value + 1 WHERE name = 'new_booking_reference' RETURNING value"
    );
    const reference = buildBookingReference(result.rows[0].value, referenceSettings);
    const exists = await client.query("SELECT 1 FROM customer_bookings WHERE reference = $1 LIMIT 1", [reference]);
    if (!exists.rowCount) return reference;
  }
  throw new Error("Could not allocate a unique booking reference.");
}

function stopRow(stop: BookingStop) {
  return [stop.kind, stop.managedId, stop.placeId, stop.label, stop.latitude, stop.longitude, stop.postcode, stop.coordinatesVerified];
}

function routeForSnapshot(route: BookingRoute) {
  return route.status === "resolved"
    ? { ...route, path: route.path.map((point) => [Number(point.latitude.toFixed(5)), Number(point.longitude.toFixed(5))]) }
    : route;
}

/** Rejects a save unless the dispatcher saw this exact server price (and acknowledged it if incomplete). */
export function assertQuoteAcknowledged(
  price: BookingPrice,
  fingerprint: string,
  draft: Pick<NewBookingDraft, "quotedTotal" | "quotedStatus" | "quotedFingerprint" | "saveWithUnresolvedPrice">
): void {
  const shownTotal = draft.quotedStatus === "complete" ? draft.quotedTotal : "";
  if (draft.quotedStatus !== price.status || (price.status === "complete" && shownTotal !== price.total) || draft.quotedFingerprint !== fingerprint) {
    throw new BookingPriceChangedError();
  }
  if (price.status === "incomplete" && !draft.saveWithUnresolvedPrice) throw new UnresolvedPriceNotAcknowledgedError();
}

async function persistBookingLeg(
  client: pg.PoolClient,
  booking: ValidatedBooking,
  journey: ValidatedJourney,
  quote: BookingJourneyQuote,
  journeyGroupId: string | null,
  journeyLeg: "outbound" | "return" | null,
  customerId: string,
  actor: BookingActor | PublicBookingActor,
  actorAccountId: string | null,
  isPublicBooking: boolean,
  createdAt: string
): Promise<{ id: string; reference: string }> {
  const { price, route } = quote;
  const id = randomUUID();
  const snapshotId = randomUUID();
  const reference = await nextBookingReference(client);
  await client.query(
    `INSERT INTO customer_bookings (
       id, customer_id, reference, service_date, pickup, dropoff, status, created_at,
       total_fare_amount, service_time, service_timezone, created_by_account_id, created_by_user_id,
       booking_manager_name, booking_manager_phone, booking_manager_email, passenger_is_booking_manager,
       passenger_name, passenger_phone, adults, children, sports_equipment, xl_baggage, l_baggage,
       cabin_hand_bags, backpacks, child_seat_required, booster_required, price_status,
       vehicle_class_key, payment_method, notify_booking_manager, booking_manager_whatsapp_opt_in,
       passenger_email, passenger_whatsapp_opt_in,
       payer_type, payer_name, payer_email, payer_phone, journey_group_id, journey_leg, flight_number, dropoff_flight_number, google_review_requested,
       aggregator_id, external_reference, price_hidden_from_passenger
     ) VALUES ($1,$2,$3,$4,$5,$6,'New',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,$33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44,$45,$46)`,
    [
      id, customerId, reference, journey.serviceDate, journey.stops.pickup.label, journey.stops.dropoff.label, createdAt,
      price.total, journey.serviceTime, SERVICE_TIMEZONE, actorAccountId, optionalActorUserId(actorAccountId),
      booking.managerName, booking.managerPhone, booking.managerEmail || null, booking.passengerIsManager,
      booking.passengerName, booking.passengerPhone, booking.counts.adults, booking.counts.children,
      booking.counts.sportsEquipment, booking.counts.xlBaggage, booking.counts.lBaggage,
      booking.counts.cabinHandBags, booking.counts.backpacks, booking.childSeatRequired, booking.boosterRequired,
      price.status, booking.pricingInputs.vehicleClassKey, booking.paymentMethod, booking.notifyBookingManager,
      booking.bookingManagerWhatsappOptIn, booking.passengerEmail || null, booking.passengerWhatsappOptIn, booking.payerType,
      booking.payerName, booking.payerEmail, booking.payerPhone || null, journeyGroupId, journeyLeg, journey.flightNumber ?? null,
      journey.dropoffFlightNumber ?? null,
      journeyLeg === "return" ? false : booking.googleReviewRequest,
      booking.aggregatorImport?.aggregatorId ?? null,
      booking.aggregatorImport?.externalReference ?? null,
      Boolean(booking.aggregatorImport)
    ]
  );
  const ordered: Array<["pickup" | "via" | "dropoff", BookingStop]> = [
    ["pickup", journey.stops.pickup],
    ...journey.stops.vias.map((stop) => ["via", stop] as ["via", BookingStop]),
    ["dropoff", journey.stops.dropoff]
  ];
  for (const [position, [type, stop]] of ordered.entries()) {
    await client.query(
      `INSERT INTO booking_journey_stops (booking_id, position, stop_type, location_kind, managed_location_id,
         provider_place_id, label, latitude, longitude, postcode, coordinates_verified)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [id, position, type, ...stopRow(stop)]
    );
  }
  await client.query(
    `INSERT INTO booking_price_snapshots (id, booking_id, status, total_amount, fare_settings_version, inputs, route,
       calculation, unresolved_acknowledged,        created_at, created_by_account_id, created_by_user_id)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      snapshotId, id, price.status, price.total, price.fareSettingsVersion,
      JSON.stringify(journey.pricingInputs), JSON.stringify(routeForSnapshot(route)),
      JSON.stringify({ unresolvedCount: price.unresolvedCount, method: "booking-pricing-v2", roadChargeSchedules: quote.roadChargeSchedules }),
             price.status === "incomplete", createdAt, actorAccountId, optionalActorUserId(actorAccountId)
    ]
  );
  for (const [position, line] of price.lines.entries()) {
    await client.query(
      `INSERT INTO booking_price_line_items (snapshot_id, position, line_type, label, status, amount, basis, source)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [snapshotId, position, line.type, line.label, line.status, line.amount, line.basis, JSON.stringify(line.source)]
    );
  }
  await updateCustomerLastBookingAt(customerId, serviceLocalToUtc(journey.serviceDate, journey.serviceTime).toISOString(), client);
  await enqueueWhatsAppBookingLifecycleNotification(client, { bookingId: id, eventType: "booking_received", eventKey: "New" });
  const notificationEmail = booking.passengerEmail || (isPublicBooking ? actor.email : "");
  if (notificationEmail.trim()) {
    const pickupAirportId = journey.stops.pickup.kind === "airport" ? journey.stops.pickup.managedId : null;
    const airportWait = pickupAirportId
      ? (await client.query<{ display_name: string; info_url: string | null; pickup_deferred_enabled: boolean | null; pickup_deferred_minutes: number | null; pickup_fee_covered_minutes: number | null }>(
          `SELECT display_name, info_url, pickup_deferred_enabled, pickup_deferred_minutes, pickup_fee_covered_minutes
             FROM airport_fee_configurations WHERE id = $1`,
          [pickupAirportId]
        )).rows[0]
      : undefined;
    const payload = {
      reference,
      serviceDateTime: formatEuropeanServiceDateTime(journey.serviceDate, journey.serviceTime),
      pickup: journey.stops.pickup.label,
      dropoff: journey.stops.dropoff.label,
      flightLine: flightLineText(journey.flightNumber, journey.dropoffFlightNumber),
      passengerName: booking.passengerName,
      bookingStatus: isPublicBooking ? "New (awaiting availability check)" : "New",
      airportPickupNotice: airportWait
        ? airportPickupWaitNotice({
          pickupDeferredEnabled: airportWait.pickup_deferred_enabled,
          pickupDeferredMinutes: airportWait.pickup_deferred_minutes,
          pickupFeeCoveredMinutes: airportWait.pickup_fee_covered_minutes
        })
        : null
    };
    await client.query(
      `INSERT INTO booking_delivery_outbox (
         id, booking_id, event_type, event_key, recipient_type, channel,
         recipient_name, recipient_contact, payload,          created_by_account_id, created_by_user_id
       ) VALUES ($1,$2,'booking_received','','lead_passenger','email',$3,$4,$5::jsonb,$6,$7)
       ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
      [randomUUID(), id, booking.passengerName, notificationEmail.trim(),
                 JSON.stringify(payload), actorAccountId, optionalActorUserId(actorAccountId)]
    );
    if (pickupAirportId && airportWait) {
      // One info email per booking and airport; a different airport would produce a different event key.
      await client.query(
        `INSERT INTO booking_delivery_outbox (
           id, booking_id, event_type, event_key, recipient_type, channel,
           recipient_name, recipient_contact, payload, created_by_account_id, created_by_user_id
         ) VALUES ($1,$2,'airport_info',$3,'lead_passenger','email',$4,$5,$6::jsonb,$7,$8)
         ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
        [randomUUID(), id, pickupAirportId, booking.passengerName, notificationEmail.trim(),
          JSON.stringify({
            reference: payload.reference,
            serviceDateTime: payload.serviceDateTime,
            pickup: payload.pickup,
            dropoff: payload.dropoff,
            flightLine: payload.flightLine,
            passengerName: payload.passengerName,
            airportName: airportWait.display_name,
            airportInfoUrl: airportWait.info_url || GENERIC_AIRPORT_INFO_URL
          }), actorAccountId, optionalActorUserId(actorAccountId)]
      );
    }
  }
  return { id, reference };
}

/**
 * Persists the booking, its ordered stops, the price snapshot and every line item in one transaction. The
 * snapshot is recalculated server-side; a quote the dispatcher has not seen is never saved silently.
 */
export async function createNewBooking(
  booking: ValidatedBooking,
  quote: NewBookingQuote,
  draft: Pick<NewBookingDraft, "quotedTotal" | "quotedStatus" | "quotedFingerprint" | "saveWithUnresolvedPrice">,
  actor: BookingActor | PublicBookingActor,
  now: Date,
  options: { publicBookingFlowToken?: string } = {}
): Promise<{ id: string; reference: string; customerId: string; returnId?: string; returnReference?: string }> {
  const price = quote.price;
  const overallStatus = quote.status ?? price.status;
  const overallTotal = quote.total !== undefined ? quote.total : price.total;
  assertQuoteAcknowledged({ ...price, status: overallStatus, total: overallTotal }, quote.fingerprint, draft);
  if (Boolean(booking.returnJourney) !== Boolean(quote.returnQuote)) {
    throw new BookingPriceChangedError();
  }
  const createdAt = now.toISOString();
  return withTransaction(async (client) => {
    const isPublicBooking = "publicBooking" in actor;
    const actorAccountId = isPublicBooking ? null : actor.accountId;
    const newCustomer = booking.newCustomer
      ? await createCustomer({
          ...booking.newCustomer,
          ...(isPublicBooking ? { source: "public-booking" } : {})
        }, client)
      : null;
    const customerId = newCustomer?.id ?? booking.customerId;
    if (!customerId) throw new Error("A booking requires a valid existing or new customer.");
    const journeyGroupId = booking.returnJourney ? randomUUID() : null;
    if (journeyGroupId) {
      await client.query(
        `INSERT INTO booking_journey_groups (id, created_at,         created_by_account_id, created_by_user_id)
         VALUES ($1,$2,$3,$4)`,
                [journeyGroupId, createdAt, actorAccountId, optionalActorUserId(actorAccountId)]
      );
    }
    const outbound = await persistBookingLeg(
      client, booking, booking, quote, journeyGroupId, booking.returnJourney ? "outbound" : null, customerId, actor,
      actorAccountId, isPublicBooking, createdAt
    );
    if (!booking.aggregatorImport) {
      await enqueueCustomerWelcomeEmail(client, {
        customerId, bookingId: outbound.id, reference: outbound.reference,
        actorAccountId, actorUserId: optionalActorUserId(actorAccountId)
      });
    }
    const returned = booking.returnJourney && quote.returnQuote
      ? await persistBookingLeg(
        client,
        booking,
        { ...booking.returnJourney, pricingInputs: booking.returnJourney.pricingInputs },
        quote.returnQuote,
        journeyGroupId,
        "return",
        customerId,
        actor,
        actorAccountId,
        isPublicBooking,
        createdAt
      )
      : null;
    if (isPublicBooking && options.publicBookingFlowToken) {
      const flowHash = createHash("sha256").update(options.publicBookingFlowToken).digest("hex");
      const consumed = await client.query(
        `DELETE FROM public_booking_widget_drafts
          WHERE flow_token_hash = $1
            AND submitted_at IS NULL
            AND expires_at > CURRENT_TIMESTAMP
          RETURNING id`,
        [flowHash]
      );
      if (!consumed.rowCount) throw new Error("The verified public booking session expired before the booking could be saved.");
    }
    if (isPublicBooking) {
      const alertSettings = await client.query<{ online_request_alert_email: string | null }>(
        `SELECT online_request_alert_email FROM booking_integration_settings WHERE id = 1`
      );
      const alertEmail = alertSettings.rows[0]?.online_request_alert_email?.trim();
      if (alertEmail) {
        const alertPayload: OnlineBookingRequestAlert = {
          reference: outbound.reference,
          returnReference: returned?.reference ?? null,
          serviceDateTime: formatEuropeanServiceDateTime(booking.serviceDate, booking.serviceTime),
          pickup: booking.stops.pickup.label,
          dropoff: booking.stops.dropoff.label,
          flightLine: flightLineText(booking.flightNumber, booking.dropoffFlightNumber),
          customerName: booking.managerName,
          customerEmail: booking.managerEmail,
          customerPhone: booking.managerPhone || null,
          quotedTotal: overallTotal == null ? null : String(overallTotal)
        };
        await client.query(
          `INSERT INTO booking_delivery_outbox (
             id, booking_id, event_type, event_key, recipient_type, channel,
             recipient_name, recipient_contact, payload,              created_by_account_id, created_by_user_id
           ) VALUES ($1,$2,'online_request_alert','','staff_alert','email',$3,$4,$5::jsonb,NULL,NULL)
           ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
          [randomUUID(), outbound.id, "Online booking alert", alertEmail, JSON.stringify(alertPayload)]
        );
      }
    }
    return {
      ...outbound,
      customerId,
      ...(returned ? { returnId: returned.id, returnReference: returned.reference } : {})
    };
  });
}

export type SavedBookingStop = BookingStop & { position: number; stopType: "pickup" | "via" | "dropoff" };

export type SavedServiceTimeChange = {
  previousDate: string;
  previousTime: string | null;
  newDate: string;
  newTime: string;
  outcome: string;
  priceDifference: string | null;
  reason: string;
  actorLabel: string;
  createdAt: string;
};

export type SavedNewBooking = {
  flightNumber?: string | null;
  dropoffFlightNumber?: string | null;
  id: string;
  customerId: string;
  reference: string;
  createdAt: string;
  createdByLabel: string | null;
  serviceDate: string;
  serviceTime: string | null;
  serviceTimezone: string | null;
  status: string;
  liveStatus: string | null;
  serviceTimeChangeable: boolean;
  externalReference?: string | null;
  priceHiddenFromPassenger?: boolean;
  serviceTimeChanges: SavedServiceTimeChange[];
  driverName?: string | null;
  paymentStatus?: string;
  paymentLinkSent?: boolean;
  managerName: string | null;
  managerPhone: string | null;
  managerEmail: string | null;
  vehicleClassKey: string | null;
  vehicleClassLabel: string | null;
  paymentMethod: BookingPaymentMethod | null;
  paymentIndicator?: BookingPaymentIndicator;
  passengerIsManager: boolean | null;
  passengerName: string | null;
  passengerPhone: string | null;
  counts: Record<BookingCountField, number | null>;
  childSeatRequired: boolean | null;
  boosterRequired: boolean | null;
  stops: SavedBookingStop[];
  price: null | {
    status: "complete" | "incomplete";
    total: string | null;
    fareSettingsVersion: number | null;
    route: BookingRoute | (Record<string, unknown> & { status: string });
    createdAt: string;
    createdByLabel: string;
    lines: PriceLine[];
  };
};

function amountText(value: string | number | null): string | null {
  return value === null ? null : Number(value).toFixed(2);
}

export async function getNewBooking(id: string): Promise<SavedNewBooking | null> {
  const bookingResult = await query(
    `SELECT b.*, vc.label AS vehicle_class_label, dp.short_name AS driver_name
       FROM customer_bookings b
       LEFT JOIN vehicle_classes vc ON vc.key = b.vehicle_class_key
       LEFT JOIN driver_profiles dp ON dp.driver_id = b.driver_id
      WHERE b.id = $1`,
    [id]
  );
  const row = bookingResult.rows[0];
  if (!row) return null;
  const [stopsResult, snapshotResult, adjustmentsResult, serviceTimeChangesResult] = await Promise.all([
    query(`SELECT * FROM booking_journey_stops WHERE booking_id = $1 ORDER BY position`, [id]),
    query(`SELECT * FROM booking_price_snapshots WHERE booking_id = $1`, [id]),
    query<{ previous_total: string; new_total: string; reason: string }>(
      `SELECT previous_total, new_total, reason FROM booking_fare_adjustments WHERE booking_id = $1 ORDER BY id`,
      [id]
    ),
    query<{
      previous_service_date: string; previous_service_time: string | null; new_service_date: string;
      new_service_time: string; price_outcome: string; price_difference: string | null; reason: string;
      actor_user_id: string | null; actor_email: string | null; created_at: Date | string;
    }>(
      `SELECT previous_service_date, previous_service_time, new_service_date, new_service_time, price_outcome,
              price_difference, reason, actor_user_id, actor_email, created_at
         FROM booking_service_time_changes WHERE booking_id = $1 ORDER BY id DESC`,
      [id]
    )
  ]);
  const snapshot = snapshotResult.rows[0];
  const lines = snapshot
    ? (await query(`SELECT * FROM booking_price_line_items WHERE snapshot_id = $1 ORDER BY position`, [snapshot.id])).rows
    : [];
  const adjustments = adjustmentsResult.rows;
  const actorLabel = await resolveActorLabels([
    { userId: row.created_by_user_id, legacyEmail: row.created_by_email },
    ...(snapshot ? [{ userId: snapshot.created_by_user_id, legacyEmail: snapshot.created_by_email }] : []),
    ...serviceTimeChangesResult.rows.map((change) => ({ userId: change.actor_user_id, legacyEmail: change.actor_email }))
  ]);
  return {
    id: row.id,
    customerId: row.customer_id,
    reference: row.reference,
    createdAt: row.created_at,
    createdByLabel: row.created_by_user_id || row.created_by_email
      ? actorLabel({ userId: row.created_by_user_id, legacyEmail: row.created_by_email })
      : null,
    serviceDate: row.service_date,
    serviceTime: row.service_time,
    serviceTimezone: row.service_timezone,
    status: row.status,
    liveStatus: row.live_status ?? null,
    serviceTimeChangeable: isServiceTimeChangeable(row),
    externalReference: row.external_reference ?? null,
    priceHiddenFromPassenger: Boolean(row.price_hidden_from_passenger),
    serviceTimeChanges: serviceTimeChangesResult.rows.map((change) => ({
      previousDate: change.previous_service_date,
      previousTime: change.previous_service_time,
      newDate: change.new_service_date,
      newTime: change.new_service_time,
      outcome: change.price_outcome,
      priceDifference: amountText(change.price_difference),
      reason: change.reason,
      actorLabel: actorLabel({ userId: change.actor_user_id, legacyEmail: change.actor_email }),
      createdAt: new Date(change.created_at).toISOString()
    })),
    driverName: row.driver_name,
    paymentStatus: row.payment_status,
    paymentLinkSent: Boolean(row.stripe_checkout_session_id || row.payment_link_sent_at),
    paymentIndicator: bookingPaymentIndicator(
      row.payment_method,
      row.payment_status,
      Boolean(row.stripe_checkout_session_id || row.payment_link_sent_at)
    ),
    flightNumber: row.flight_number ?? null,
    dropoffFlightNumber: row.dropoff_flight_number ?? null,
    managerName: row.booking_manager_name,
    managerPhone: row.booking_manager_phone,
    managerEmail: row.booking_manager_email,
    vehicleClassKey: row.vehicle_class_key,
    vehicleClassLabel: row.vehicle_class_label,
    paymentMethod: row.payment_method,
    passengerIsManager: row.passenger_is_booking_manager,
    passengerName: row.passenger_name,
    passengerPhone: row.passenger_phone,
    counts: {
      adults: row.adults,
      children: row.children,
      sportsEquipment: row.sports_equipment,
      xlBaggage: row.xl_baggage,
      lBaggage: row.l_baggage,
      cabinHandBags: row.cabin_hand_bags,
      backpacks: row.backpacks
    },
    childSeatRequired: row.child_seat_required,
    boosterRequired: row.booster_required,
    stops: stopsResult.rows.map((stop) => ({
      position: stop.position,
      stopType: stop.stop_type,
      kind: stop.location_kind,
      managedId: stop.managed_location_id,
      placeId: stop.provider_place_id,
      label: stop.label,
      latitude: stop.latitude,
      longitude: stop.longitude,
      postcode: stop.postcode,
      coordinatesVerified: stop.coordinates_verified
    })),
    price: snapshot ? {
      status: snapshot.status,
      total: adjustments.length ? amountText(row.total_fare_amount) : amountText(snapshot.total_amount),
      fareSettingsVersion: snapshot.fare_settings_version,
      route: snapshot.route,
      createdAt: new Date(snapshot.created_at).toISOString(),
      createdByLabel: actorLabel({ userId: snapshot.created_by_user_id, legacyEmail: snapshot.created_by_email }),
      lines: [
        ...lines.map((line) => ({
          type: line.line_type,
          label: line.label,
          status: line.status,
          amount: amountText(line.amount),
          basis: line.basis,
          source: line.source
        })),
        ...adjustments.map((adjustment) => ({
          type: "fare-adjustment",
          label: `Fare amended: ${adjustment.reason}`,
          status: "applied",
          amount: ((Math.round(Number(adjustment.new_total) * 100) - Math.round(Number(adjustment.previous_total) * 100)) / 100).toFixed(2),
          basis: "Dispatcher fare amendment; the original price snapshot is unchanged.",
          source: {}
        }))
      ]
    } : null
  };
}

/** Plain-language cargo/passenger summary shared by the server view and client script. */
export function cargoSummary(counts: Record<BookingCountField, number>, childSeat: boolean, booster: boolean): string {
  const passengers = counts.adults + counts.children;
  const bagTypes: [string, number][] = [
    ["XL", counts.xlBaggage],
    ["L", counts.lBaggage],
    ["Cabin", counts.cabinHandBags],
    ["Backpack", counts.backpacks]
  ];
  const bags = bagTypes.reduce((sum, [, count]) => sum + count, 0);
  const parts = [
    `${passengers} passenger${passengers === 1 ? "" : "s"} (${counts.adults} adult${counts.adults === 1 ? "" : "s"}, ${counts.children} child${counts.children === 1 ? "" : "ren"})`,
    ...(bags ? [`${bags} bag${bags === 1 ? "" : "s"} (${bagTypes.filter(([, count]) => count > 0).map(([label, count]) => `${label} ${count}`).join(", ")})`] : []),
    `${counts.sportsEquipment} sports item${counts.sportsEquipment === 1 ? "" : "s"}`
  ];
  const seats = [childSeat ? "child seat" : "", booster ? "booster" : ""].filter(Boolean);
  parts.push(seats.length ? `Requires ${seats.join(" and ")}` : "No child seat or booster");
  return parts.join(" · ");
}
