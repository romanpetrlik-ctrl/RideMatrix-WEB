export type OnlineBookingRequestAlert = {
  reference: string;
  returnReference: string | null;
  serviceDateTime: string;
  pickup: string;
  dropoff: string;
  flightLine: string;
  customerName: string;
  customerEmail: string;
  customerPhone: string | null;
  quotedTotal: string | null;
};

/** Plain-text body for the dispatcher alert. Kept free of internal IDs beyond the booking references. */
export function buildOnlineRequestAlertMessage(alert: OnlineBookingRequestAlert): { subject: string; text: string } {
  const subject = `New online booking request: ${alert.reference}`;
  const journey = [
    `Booking reference: ${alert.reference}`,
    alert.returnReference ? `Return booking: ${alert.returnReference}` : null,
    `Service: ${alert.serviceDateTime}`,
    `Pickup: ${alert.pickup}`,
    `Drop-off: ${alert.dropoff}`,
    alert.flightLine.trimEnd() || null
  ].filter((line): line is string => line !== null);
  const customer = [
    `Customer: ${alert.customerName}`,
    `Customer email: ${alert.customerEmail}`,
    alert.customerPhone ? `Customer phone: ${alert.customerPhone}` : null,
    `Quoted total: ${alert.quotedTotal ? `GBP ${alert.quotedTotal}` : "not confirmed"}`
  ].filter((line): line is string => line !== null);
  const text = [
    "A new online booking request has been received.",
    "",
    ...journey,
    "",
    ...customer,
    "",
    "Review and accept the request in the booking dashboard."
  ].join("\n");
  return { subject, text };
}
