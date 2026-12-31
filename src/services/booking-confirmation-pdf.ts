import PDFDocument from "pdfkit";
import type { SavedNewBooking } from "./new-bookings";
import type { OperatorBrandingSettings } from "./operator-branding";
import { formatEuropeanServiceDateTime } from "./date-time-format";

function printable(value: string | null | undefined): string {
  return String(value || "Not provided")
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e]/g, " ");
}

export async function createBookingConfirmationPdf(
  booking: SavedNewBooking,
  customerName: string,
  branding: OperatorBrandingSettings | null
): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: "A4",
      margin: 52,
      compress: false,
      info: {
        Title: `Booking confirmation ${booking.reference}`,
        Author: branding?.operatorName || "RideMatrix"
      }
    });
    const chunks: Buffer[] = [];
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("error", reject);
    document.on("end", () => resolve(Buffer.concat(chunks)));

    document.fontSize(20).font("Helvetica-Bold").text(printable(branding?.operatorName || "RideMatrix"));
    document.moveDown(0.35);
    document.fontSize(16).text("Booking confirmation");
    document.moveDown(0.8);

    const line = (label: string, value: string | null | undefined) => {
      document.font("Helvetica-Bold").fontSize(10).text(`${label}: `, { continued: true });
      document.font("Helvetica").text(printable(value));
      document.moveDown(0.35);
    };

    line("Booking reference", booking.reference);
    line("Status", booking.status);
    line("Customer", customerName);
    line("Booking manager", booking.managerName);
    line("Service date", `${formatEuropeanServiceDateTime(booking.serviceDate, booking.serviceTime)}${booking.serviceTimezone ? ` (${booking.serviceTimezone})` : ""}`);
    line("Passenger", booking.passengerName || booking.managerName);
    line("Passenger contact", booking.passengerPhone);
    line("Vehicle category", booking.vehicleClassLabel || booking.vehicleClassKey);
    document.moveDown(0.35);
    document.font("Helvetica-Bold").fontSize(12).text("Journey");
    document.moveDown(0.25);
    booking.stops.forEach((stop, index) => {
      const label = stop.stopType === "pickup" ? "Pickup" : stop.stopType === "dropoff" ? "Drop-off" : `Stop ${index}`;
      document.font("Helvetica-Bold").fontSize(10).text(`${label}: `, { continued: true });
      document.font("Helvetica").text(printable(stop.label));
      document.moveDown(0.25);
    });

    if (booking.flightNumber) line("Pickup flight", booking.flightNumber);
    if (booking.dropoffFlightNumber) line("Drop-off flight", booking.dropoffFlightNumber);

    if (booking.priceHiddenFromPassenger) {
      // The fare is agreed between the operator and an aggregator; it is not part of the passenger document.
    } else if (booking.price?.status === "complete" && booking.price.total !== null) {
      document.moveDown(0.3);
      line("Quoted total", `GBP ${booking.price.total}`);
    } else {
      document.moveDown(0.3);
      line("Quoted total", "Not confirmed");
    }

    document.moveDown(1);
    document.font("Helvetica").fontSize(9).fillColor("#555555")
      .text("This confirmation reflects the booking details currently held by the operator. Contact the dispatcher to request a change.", { width: 490 });
    const contacts = [
      branding?.contactEmail ? `Email: ${branding.contactEmail}` : "",
      branding?.contactPhone ? `Phone: ${branding.contactPhone}` : ""
    ].filter(Boolean);
    if (contacts.length) {
      document.moveDown(0.5);
      document.text(printable(contacts.join(" | ")), { width: 490 });
    }

    document.end();
  });
}
