export type BookingPaymentIndicator = "not-sent" | "sent-unpaid" | "paid" | null;

export function bookingStatusLabel(status: string, driverName?: string | null): string {
  const name = driverName?.trim();
  return status === "Driver assigned" && name ? `Assigned: ${name}` : status;
}

export function bookingPaymentIndicator(
  paymentMethod: string | null | undefined,
  paymentStatus: string | null | undefined,
  paymentLinkSent: boolean
): BookingPaymentIndicator {
  if (paymentMethod !== "payment-link") return null;
  if (paymentStatus === "paid") return "paid";
  return paymentLinkSent || paymentStatus === "link_sent" ? "sent-unpaid" : "not-sent";
}
