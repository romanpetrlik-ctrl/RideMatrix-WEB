import type { VehicleClass } from "./vehicles";
import { normalizePhoneToE164 } from "./phone-numbers";
import {
  BOOKING_COUNT_FIELDS,
  type AggregatorImport,
  type BookingManagerCandidate,
  type NewBookingDraft,
  type SubmittedStop
} from "./new-bookings";
import type { BusinessCustomerInput } from "./business-customers";

/** Maximum accepted size of the pasted OTS summary. The raw text is never stored or logged. */
export const OTS_SUMMARY_MAX_LENGTH = 10_000;

export class OtsSummaryError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OtsSummaryError";
  }
}

export type OtsSummary = {
  externalReference: string;
  vehicleText: string;
  passengers: number;
  serviceDate: string;
  serviceTime: string;
  pickup: string;
  dropoff: string;
  passengerName: string;
  passengerPhone: string;
  fare: string;
};

const HEADINGS = [
  "desired vehicle",
  "luggage",
  "starting",
  "route",
  "pick-up instructions",
  "head passenger",
  "mobile number",
  "fare accepted"
] as const;
type Heading = (typeof HEADINGS)[number];

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

function headingOf(line: string): Heading | null {
  const lower = line.trim().toLowerCase().replace(/\s+/g, " ");
  return HEADINGS.find((heading) => lower === heading || lower.startsWith(`${heading} (`)) ?? null;
}

function parseStarting(value: string): { date: string; time: string } | null {
  const match = /(\d{1,2})(?:st|nd|rd|th)?\s+([A-Za-z]+)\s+(\d{4}),?\s+(\d{1,2}):(\d{2})\s*(am|pm)?/i.exec(value);
  if (!match) return null;
  const month = MONTHS.indexOf(match[2].toLowerCase()) + 1;
  const day = Number(match[1]);
  const year = Number(match[3]);
  let hour = Number(match[4]);
  const minute = Number(match[5]);
  const meridiem = match[6]?.toLowerCase();
  if (!month || day < 1 || day > 31 || minute > 59) return null;
  if (meridiem) {
    if (hour < 1 || hour > 12) return null;
    hour = (hour % 12) + (meridiem === "pm" ? 12 : 0);
  } else if (hour > 23) return null;
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day) return null;
  const pad = (n: number) => String(n).padStart(2, "0");
  return { date: `${year}-${pad(month)}-${pad(day)}`, time: `${pad(hour)}:${pad(minute)}` };
}

/** Parses the text produced by OTS "Copy Summary To Clipboard". Pick-up instructions are deliberately discarded. */
export function parseOtsSummary(text: string): OtsSummary {
  if (!text.trim()) throw new OtsSummaryError("Paste the OTS booking details first.");
  if (text.length > OTS_SUMMARY_MAX_LENGTH) throw new OtsSummaryError("The pasted text is too long to be an OTS booking summary.");
  const lines = text.split(/\r?\n/);
  const sections = new Map<Heading, string[]>();
  let current: Heading | null = null;
  let externalReference = "";
  for (const raw of lines) {
    const line = raw.trim();
    const journey = /^Journey\s+(OTS-[A-Za-z0-9-]+)$/i.exec(line);
    if (journey) {
      externalReference = journey[1].toUpperCase();
      current = null;
      continue;
    }
    const heading = headingOf(line);
    if (heading) {
      current = heading;
      if (!sections.has(heading)) sections.set(heading, []);
      continue;
    }
    if (current && line) sections.get(current)!.push(line);
  }
  const first = (heading: Heading) => sections.get(heading)?.[0] ?? "";
  const missing: string[] = [];

  if (!externalReference) missing.push("Journey number");
  const vehicleText = first("desired vehicle");
  if (!vehicleText) missing.push("Desired Vehicle");
  const passengersMatch = /\((\d{1,2})\s*persons?\)/i.exec(vehicleText);
  const passengers = passengersMatch ? Number(passengersMatch[1]) : 0;
  if (vehicleText && !passengers) missing.push("number of persons in Desired Vehicle");
  const starting = parseStarting(first("starting"));
  if (!starting) missing.push("Starting date and time");
  let pickup = "";
  let dropoff = "";
  for (const line of sections.get("route") ?? []) {
    const stripped = line.replace(/^[•\-*\s]+/, "");
    const pick = /^Pick[\s-]*Up\s*:\s*(.+)$/i.exec(stripped);
    const drop = /^Drop[\s-]*Off\s*:\s*(.+)$/i.exec(stripped);
    if (pick && !pickup) pickup = pick[1].trim();
    if (drop && !dropoff) dropoff = drop[1].trim();
  }
  if (!pickup) missing.push("Pick Up");
  if (!dropoff) missing.push("Drop Off");
  const passengerName = first("head passenger");
  if (!passengerName) missing.push("Head Passenger");
  const passengerPhone = first("mobile number");
  if (!passengerPhone) missing.push("Mobile Number");
  const fareMatch = /£\s*(\d{1,6}(?:,\d{3})*(?:\.\d{1,2})?)/.exec((sections.get("fare accepted") ?? []).join(" "));
  if (!fareMatch) missing.push("Fare Accepted");
  if (missing.length) {
    throw new OtsSummaryError(`This does not look like a complete OTS summary. Missing: ${missing.join(", ")}.`);
  }
  return {
    externalReference,
    vehicleText,
    passengers,
    serviceDate: starting!.date,
    serviceTime: starting!.time,
    pickup: pickup.slice(0, 300),
    dropoff: dropoff.slice(0, 300),
    passengerName: passengerName.slice(0, 200),
    passengerPhone: passengerPhone.slice(0, 50),
    fare: Number(fareMatch![1].replace(/,/g, "")).toFixed(2)
  };
}

/** Ordered preference lists of RideMatrix vehicle class keys per OTS vehicle family. */
function preferredClassKeys(vehicleText: string, passengers: number): string[] {
  const text = vehicleText.toLowerCase();
  if (/wheelchair/.test(text)) return ["wheelchair_accessible"];
  if (/coach/.test(text)) return ["coach", "minibus"];
  if (/minibus|mini bus/.test(text)) return ["minibus", "coach"];
  if (/mpv|people carrier|multi|\bvan\b/.test(text)) return passengers > 6 ? ["minibus", "multi_seater"] : ["multi_seater", "minibus"];
  if (/luxury|first class/.test(text)) return ["luxury", "executive"];
  if (/executive|business|premium/.test(text)) return ["executive", "premium_sedan_hatchback", "luxury"];
  const big = passengers > 4;
  if (/estate/.test(text)) return big ? ["multi_seater", "minibus"] : ["standard_estate", "premium_estate", "multi_seater"];
  if (/saloon|sedan|hatch|car/.test(text)) {
    return big
      ? passengers > 6 ? ["minibus", "multi_seater"] : ["multi_seater", "minibus"]
      : ["standard_sedan_hatchback", "standard_estate", "premium_sedan_hatchback", "multi_seater"];
  }
  return [];
}

/** Nearest active RideMatrix vehicle class for an OTS "Desired Vehicle", or null when none fits. */
export function mapOtsVehicleClass(vehicleText: string, passengers: number, classes: readonly Pick<VehicleClass, "key">[]): string | null {
  const active = new Set(classes.map((item) => item.key));
  return preferredClassKeys(vehicleText, passengers).find((key) => active.has(key)) ?? null;
}

/** Editable values carried through the preview step. */
export type OtsPreviewValues = {
  externalReference: string;
  serviceDate: string;
  serviceTime: string;
  pickup: string;
  dropoff: string;
  passengerName: string;
  passengerPhone: string;
  passengers: string;
  suitcases: string;
  vehicleClassKey: string;
  fare: string;
};

export function previewValuesFromSummary(summary: OtsSummary, vehicleClassKey: string | null): OtsPreviewValues {
  return {
    externalReference: summary.externalReference,
    serviceDate: summary.serviceDate,
    serviceTime: summary.serviceTime,
    pickup: summary.pickup,
    dropoff: summary.dropoff,
    passengerName: summary.passengerName,
    passengerPhone: summary.passengerPhone,
    passengers: String(summary.passengers),
    suitcases: "",
    vehicleClassKey: vehicleClassKey ?? "",
    fare: summary.fare
  };
}

export function readPreviewValues(body: unknown): OtsPreviewValues {
  const source = body && typeof body === "object" ? body as Record<string, unknown> : {};
  const text = (key: string, max: number) => typeof source[key] === "string" ? (source[key] as string).trim().slice(0, max) : "";
  return {
    externalReference: text("externalReference", 80),
    serviceDate: text("serviceDate", 10),
    serviceTime: text("serviceTime", 5),
    pickup: text("pickup", 300),
    dropoff: text("dropoff", 300),
    passengerName: text("passengerName", 200),
    passengerPhone: text("passengerPhone", 50),
    passengers: text("passengers", 3),
    suitcases: text("suitcases", 3),
    vehicleClassKey: text("vehicleClassKey", 100),
    fare: text("fare", 12)
  };
}

export type OtsValueError = { field: string; message: string };

export function validatePreviewValues(values: OtsPreviewValues): OtsValueError[] {
  const errors: OtsValueError[] = [];
  if (!/^OTS-[A-Za-z0-9-]+$/.test(values.externalReference)) errors.push({ field: "externalReference", message: "The OTS journey number is missing or invalid." });
  if (!/^\d{1,6}(\.\d{1,2})?$/.test(values.fare) || Number(values.fare) <= 0) errors.push({ field: "fare", message: "Enter the accepted fare as a positive amount, for example 48.00." });
  if (!values.pickup) errors.push({ field: "pickup", message: "Enter the pick-up address." });
  if (!values.dropoff) errors.push({ field: "dropoff", message: "Enter the drop-off address." });
  if (!values.passengerName) errors.push({ field: "passengerName", message: "Enter the head passenger's name." });
  if (!/^\d{1,2}$/.test(values.passengers) || Number(values.passengers) < 1 || Number(values.passengers) > 7) {
    errors.push({ field: "passengers", message: "Passengers must be a whole number from 1 to 7." });
  }
  if (!/^\d{1,2}$/.test(values.suitcases) || Number(values.suitcases) > 7) {
    errors.push({ field: "suitcases", message: "Enter the number of suitcases (0 to 7)." });
  }
  return errors;
}

export type OtsDraftContext = {
  aggregator: { id: string; name: string; customerId: string };
  manager: BookingManagerCandidate;
  business: BusinessCustomerInput | null;
};

function trustedStop(label: string): SubmittedStop {
  return { kind: "address", managedId: "", placeId: "", label, houseNameNumber: "", trusted: true };
}

function e164(phone: string): string {
  return normalizePhoneToE164(phone) ?? phone;
}

/** Booking draft for the existing validation/pricing pipeline: always invoiced to the aggregator, fare overridden. */
export function buildOtsBookingDraft(values: OtsPreviewValues, context: OtsDraftContext): NewBookingDraft {
  const emptyStop = { kind: "", managedId: "", placeId: "", label: "", houseNameNumber: "" };
  const counts = Object.fromEntries(BOOKING_COUNT_FIELDS.map(([field]) => [field, "0"])) as NewBookingDraft["counts"];
  counts.adults = values.passengers;
  counts.lBaggage = values.suitcases;
  const aggregatorImport: AggregatorImport = {
    aggregatorId: context.aggregator.id,
    aggregatorName: context.aggregator.name,
    externalReference: values.externalReference,
    fare: Number(values.fare).toFixed(2)
  };
  const accountsName = context.business?.accountsFullName || context.manager.name;
  return {
    customerMode: "existing",
    customerId: context.aggregator.customerId,
    newCustomerGivenName: "",
    newCustomerSurname: "",
    newCustomerPhone: "",
    newCustomerEmail: "",
    managerName: context.manager.name,
    managerPhone: context.manager.phone,
    managerEmail: context.manager.email,
    notifyBookingManager: false,
    bookingManagerWhatsappOptIn: false,
    passengerIsManager: false,
    passengerName: values.passengerName,
    passengerPhone: e164(values.passengerPhone),
    passengerEmail: "",
    passengerWhatsappOptIn: false,
    payerType: "other",
    payerName: accountsName || context.aggregator.name,
    payerEmail: context.business?.accountsEmail || context.manager.email,
    payerPhone: context.business?.accountsPhone || context.manager.phone,
    serviceDate: values.serviceDate,
    serviceTime: values.serviceTime,
    vehicleClassKey: values.vehicleClassKey,
    paymentMethod: "invoice",
    stops: { pickup: trustedStop(values.pickup), via1: { ...emptyStop }, via2: { ...emptyStop }, dropoff: trustedStop(values.dropoff) },
    viaActive: { via1: false, via2: false },
    counts,
    childSeatRequired: "no",
    boosterRequired: "no",
    confirmedPoiFeeIds: [],
    returnJourney: false,
    returnServiceDate: "",
    returnServiceTime: "",
    saveWithUnresolvedPrice: false,
    flightNumber: "",
    dropoffFlightNumber: "",
    returnStops: { pickup: { ...emptyStop }, dropoff: { ...emptyStop } },
    returnFlightNumber: "",
    returnDropoffFlightNumber: "",
    googleReviewRequest: false,
    aggregatorImport,
    quotedTotal: "",
    quotedStatus: "",
    quotedFingerprint: ""
  };
}
