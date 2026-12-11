import PDFDocument from "pdfkit";
import { query } from "../database/connection";
import { INITIAL_SETUP_KEY } from "./system-setup";

export type PaymentReceiptDetails = {
  operatorName: string;
  operatorAddress: string;
  bookingReference: string;
  paidAt: Date | string;
  passengerName: string;
  pickup: string;
  dropoff: string;
  amountPaid: string | number;
  paymentMethod: string;
};

export type PaymentReceiptAttachment = {
  filename: string;
  content: Buffer;
  contentType: "application/pdf";
};

type PaidBookingRow = {
  reference: string;
  payment_paid_at: Date | string | null;
  total_fare_amount: string | number | null;
  payment_method: string | null;
  stripe_checkout_session_id: string | null;
  gocardless_billing_request_id: string | null;
  passenger_name: string | null;
  booking_manager_name: string | null;
  payer_name: string | null;
  pickup: string;
  dropoff: string;
};

type OperatorReceiptRow = {
  operator_name: string;
  formatted_address: string | null;
  address_line1: string | null;
  address_line2: string | null;
  address_line3: string | null;
  city_town: string | null;
  county: string | null;
  postcode: string | null;
  country_name: string | null;
};

function printable(value: string): string {
  return value.normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x20-\x7e£]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function formatReceiptDate(value: Date | string): string {
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) throw new TypeError("Payment receipt date is invalid.");
  return new Intl.DateTimeFormat("en-GB", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
    timeZone: "Europe/London"
  }).format(date);
}

function formatPaymentMethod(value: string | null, provider: "stripe" | "gocardless"): string {
  if (value === "payment-link") {
    return provider === "gocardless" ? "Online payment (GoCardless Pay by Bank)" : "Online payment (Stripe)";
  }
  if (value === "invoice") return "Invoice";
  if (value === "card-in-vehicle") return "By card in vehicle";
  return "Recorded payment";
}

export async function createPaymentReceiptPdf(receipt: PaymentReceiptDetails): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const document = new PDFDocument({
      size: "A4",
      margin: 52,
      compress: false,
      info: {
        Title: `RideMatrix Receipt ${receipt.bookingReference}`,
        Author: receipt.operatorName
      }
    });
    const chunks: Buffer[] = [];
    document.on("data", (chunk: Buffer) => chunks.push(chunk));
    document.on("error", reject);
    document.on("end", () => resolve(Buffer.concat(chunks)));

    document.font("Helvetica-Bold").fontSize(18).text("RideMatrix Receipt");
    document.moveDown(0.35);
    document.font("Helvetica-Bold").fontSize(11).text(printable(receipt.operatorName));
    document.font("Helvetica").fontSize(10).text(printable(receipt.operatorAddress), { width: 490 });
    document.moveDown(1);

    const line = (label: string, value: string) => {
      document.font("Helvetica-Bold").fontSize(10).text(`${label}: `, { continued: true });
      document.font("Helvetica").text(printable(value), { width: 440 });
      document.moveDown(0.45);
    };

    line("Booking ID", receipt.bookingReference);
    line("Date", formatReceiptDate(receipt.paidAt));
    line("Passenger", receipt.passengerName);
    line("Journey", `${receipt.pickup} -> ${receipt.dropoff}`);
    line("Amount Paid", `£${Number(receipt.amountPaid).toFixed(2)}`);
    line("Payment Method", receipt.paymentMethod);
    line("Status", "PAID");

    document.moveDown(1);
    document.font("Helvetica").fontSize(9).fillColor("#555555")
      .text("This receipt confirms payment in full.", { width: 490 });
    document.end();
  });
}

export async function createPaidBookingReceiptAttachment(bookingId: string): Promise<PaymentReceiptAttachment> {
  const bookingResult = await query<PaidBookingRow>(
    `SELECT b.reference, b.payment_paid_at, b.total_fare_amount, b.payment_method,
            b.stripe_checkout_session_id, b.gocardless_billing_request_id,
            b.passenger_name, b.booking_manager_name, b.payer_name,
            COALESCE(pickup_stop.label, b.pickup) AS pickup,
            COALESCE(dropoff_stop.label, b.dropoff) AS dropoff
       FROM customer_bookings b
       LEFT JOIN LATERAL (
         SELECT label FROM booking_journey_stops
          WHERE booking_id = b.id AND stop_type = 'pickup'
          ORDER BY position ASC LIMIT 1
       ) pickup_stop ON TRUE
       LEFT JOIN LATERAL (
         SELECT label FROM booking_journey_stops
          WHERE booking_id = b.id AND stop_type = 'dropoff'
          ORDER BY position DESC LIMIT 1
       ) dropoff_stop ON TRUE
      WHERE b.id = $1 AND b.payment_status = 'paid'`,
    [bookingId]
  );
  const booking = bookingResult.rows[0];
  if (!booking) throw new Error(`Cannot create a payment receipt for booking ${bookingId}: booking is missing or not paid.`);
  if (!booking.payment_paid_at) throw new Error(`Cannot create a payment receipt for booking ${bookingId}: payment date is missing.`);
  const amount = Number(booking.total_fare_amount);
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error(`Cannot create a payment receipt for booking ${bookingId}: paid amount is invalid.`);
  }
  const passengerName = [booking.passenger_name, booking.booking_manager_name, booking.payer_name]
    .find((value) => Boolean(value?.trim()))?.trim();
  if (!passengerName) throw new Error(`Cannot create a payment receipt for booking ${bookingId}: passenger name is missing.`);

  const operatorResult = await query<OperatorReceiptRow>(
    `SELECT COALESCE(NULLIF(btrim(o.trading_name), ''), o.legal_name) AS operator_name,
            a.formatted_address, a.address_line1, a.address_line2, a.address_line3,
            a.city_town, a.county, a.postcode, a.country_name
       FROM system_setup_state s
       JOIN operators o ON o.id = s.operator_id
       LEFT JOIN operator_addresses a
         ON a.operator_id = o.id AND a.address_type = 'registered_pho'
      WHERE s.setup_key = $1
      LIMIT 1`,
    [INITIAL_SETUP_KEY]
  );
  const operator = operatorResult.rows[0];
  if (!operator) throw new Error("Cannot create a payment receipt: operator business details are not configured.");
  const operatorAddress = operator.formatted_address?.trim() || [
    operator.address_line1,
    operator.address_line2,
    operator.address_line3,
    operator.city_town,
    operator.county,
    operator.postcode,
    operator.country_name
  ].filter((value): value is string => Boolean(value?.trim())).join(", ");
  if (!operatorAddress) throw new Error("Cannot create a payment receipt: operator registered address is not configured.");

  const content = await createPaymentReceiptPdf({
    operatorName: operator.operator_name,
    operatorAddress,
    bookingReference: booking.reference,
    paidAt: booking.payment_paid_at,
    passengerName,
    pickup: booking.pickup,
    dropoff: booking.dropoff,
    amountPaid: amount,
    paymentMethod: formatPaymentMethod(
      booking.payment_method,
      booking.gocardless_billing_request_id && !booking.stripe_checkout_session_id ? "gocardless" : "stripe"
    )
  });
  const safeReference = booking.reference.replace(/[^A-Z0-9._-]/gi, "-");
  return {
    filename: `Receipt-${safeReference}.pdf`,
    content,
    contentType: "application/pdf"
  };
}
