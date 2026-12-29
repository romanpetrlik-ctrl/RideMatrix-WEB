/**
 * Single home for the payment-link timeline of a booking. All offsets are measured from the pickup instant, so
 * they are DST-safe; only the customer-facing clock time is formatted in the service time zone.
 */
const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;

/** The customer must have paid this long before pickup; the first link expires then. */
export const PAYMENT_DUE_BEFORE_PICKUP_MS = 24 * HOUR_MS;
/** An unpaid booking is cancelled automatically this long before pickup (or later, see resolvePaymentLinkWindow). */
export const AUTO_CANCEL_BEFORE_PICKUP_MS = 3 * HOUR_MS;
/** The first link of a booking is sent this long before pickup so that it can live until PAYMENT_DUE_BEFORE_PICKUP_MS. */
export const FIRST_LINK_SEND_BEFORE_PICKUP_MS = 36 * HOUR_MS;
/** A link must be valid for at least this long after sending. Stripe's own minimum Checkout lifetime is 30 minutes. */
export const MIN_PAYMENT_LINK_VALIDITY_MS = 30 * MINUTE_MS;
/** A link created on reinstatement is valid this long: payment is required immediately. */
export const REINSTATED_LINK_VALIDITY_MS = 30 * MINUTE_MS;
/** Stripe rejects sessions living longer than 24 hours; stay safely below. */
export const MAX_PAYMENT_LINK_VALIDITY_MS = 24 * HOUR_MS - 5 * MINUTE_MS;

export const PAYMENT_EXPIRED_CANCEL_REASON = "Payment was not received by the automated payment deadline.";

export type InitialPaymentSchedule = {
  /** When the first payment link is sent (payment_due_at). */
  linkSendAt: Date;
  /** When the first link expires and the missed-payment notice goes out; null for short-notice bookings. */
  payByAt: Date | null;
  /** When the unpaid booking is cancelled; null when it is only known once the link is sent (short notice). */
  cancelAt: Date | null;
};

/** Schedule stored when a driver is assigned to a payment-link booking. */
export function computeInitialPaymentSchedule(pickupAt: Date, now: Date): InitialPaymentSchedule {
  const pickup = pickupAt.getTime();
  const longNotice = pickup - PAYMENT_DUE_BEFORE_PICKUP_MS > now.getTime();
  const cancel = pickup - AUTO_CANCEL_BEFORE_PICKUP_MS;
  return {
    linkSendAt: longNotice ? new Date(Math.max(now.getTime(), pickup - FIRST_LINK_SEND_BEFORE_PICKUP_MS)) : now,
    payByAt: longNotice ? new Date(pickup - PAYMENT_DUE_BEFORE_PICKUP_MS) : null,
    cancelAt: cancel > now.getTime() ? new Date(cancel) : null
  };
}

export type PaymentLinkWindow = {
  /** Checkout session / link expiry. */
  expiresAt: Date;
  /** Missed-payment notice moment (equal to expiresAt) when the booking outlives the link; otherwise null. */
  payByAt: Date | null;
  /** Automatic cancellation moment: max(3 h before pickup, link expiry). */
  cancelAt: Date;
};

/**
 * Window of a link created at `now`. `payByAt` is the desired expiry (24 h before pickup for the first link, 30 minutes
 * for a reinstated booking) and `cancelAt` the stored cancellation moment; both may be null.
 */
export function resolvePaymentLinkWindow(input: {
  now: Date;
  pickupAt: Date;
  payByAt?: Date | null;
  cancelAt?: Date | null;
}): PaymentLinkWindow {
  const now = input.now.getTime();
  const minExpiry = now + MIN_PAYMENT_LINK_VALIDITY_MS;
  const defaultCancel = input.pickupAt.getTime() - AUTO_CANCEL_BEFORE_PICKUP_MS;
  const storedCancel = input.cancelAt ? input.cancelAt.getTime() : defaultCancel;
  const wantedCancel = Math.max(storedCancel, minExpiry);
  const payBy = input.payByAt ? input.payByAt.getTime() : null;
  const target = payBy !== null && payBy < wantedCancel ? payBy : wantedCancel;
  const expiresAt = Math.min(Math.max(target, minExpiry), now + MAX_PAYMENT_LINK_VALIDITY_MS);
  const cancelAt = Math.max(wantedCancel, expiresAt);
  return {
    expiresAt: new Date(expiresAt),
    payByAt: expiresAt < cancelAt ? new Date(expiresAt) : null,
    cancelAt: new Date(cancelAt)
  };
}

/** Pre-set values for a reinstated booking: a 30-minute link, then the normal cancellation moment. */
export function computeReinstatedPaymentSchedule(pickupAt: Date, now: Date): PaymentLinkWindow {
  return resolvePaymentLinkWindow({
    now,
    pickupAt,
    payByAt: new Date(now.getTime() + REINSTATED_LINK_VALIDITY_MS)
  });
}

/** Whether a dispatcher can still send a new link: after the first link lapsed and before cancellation. */
export function canSendNewPaymentLink(input: { now: Date; cancelAt: Date | null }): boolean {
  return input.cancelAt !== null && input.cancelAt.getTime() > input.now.getTime();
}

/** HH:mm in the service time zone (Europe/London by default), as shown to customers. */
export function formatCancellationTime(at: Date, timeZone = "Europe/London"): string {
  return new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
}
