import { serviceLocalToUtc } from "./new-bookings";

export type DriverIcsInput = {
  reference: string;
  serviceDate: string;
  serviceTime: string;
  pickup: string;
  dropoff: string;
  passengerName: string;
  flightNumber?: string | null;
  dropoffFlightNumber?: string | null;
  /** Incremented on every service time change so calendar clients replace the existing event. */
  sequence?: number;
  now?: Date;
};

function escapeIcsText(value: string): string {
  return value.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\r?\n/g, "\\n");
}

function utcStamp(date: Date): string {
  return date.toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

/** Builds an iCalendar event for one assigned booking. The UID is the booking reference so resends update the same event. */
export function buildDriverIcs(input: DriverIcsInput): string {
  const start = serviceLocalToUtc(input.serviceDate, input.serviceTime);
  const end = new Date(start.getTime() + 60 * 60 * 1000);
  const flights = [input.flightNumber && `Flight: ${input.flightNumber}`, input.dropoffFlightNumber && `Drop-off flight: ${input.dropoffFlightNumber}`]
    .filter(Boolean)
    .join("\n");
  const description = [`Passenger: ${input.passengerName}`, flights].filter(Boolean).join("\n");
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//RideMatrix//Driver journey//EN",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${escapeIcsText(input.reference)}@ridematrix.local`,
    `DTSTAMP:${utcStamp(input.now ?? new Date())}`,
    `SEQUENCE:${input.sequence ?? 0}`,
    `DTSTART:${utcStamp(start)}`,
    `DTEND:${utcStamp(end)}`,
    `SUMMARY:${escapeIcsText(`Journey ${input.reference}: ${input.pickup} → ${input.dropoff}`)}`,
    `LOCATION:${escapeIcsText(input.pickup)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    "END:VEVENT",
    "END:VCALENDAR"
  ];
  return `${lines.join("\r\n")}\r\n`;
}
