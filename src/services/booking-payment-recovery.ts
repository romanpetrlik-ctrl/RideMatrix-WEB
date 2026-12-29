import { randomUUID } from "node:crypto";
import { query, withTransaction } from "../database/connection";
import { recordAuditEvent } from "./audit-log";
import { recordBookingCustomerChanges } from "./booking-change-notifications";
import {
  AUTO_CANCEL_BEFORE_PICKUP_MS,
  canSendNewPaymentLink,
  computeReinstatedPaymentSchedule,
  resolvePaymentLinkWindow
} from "./booking-payment-timeline";
import { assignBookingWithLicensing, BookingAssignmentError } from "./licensing";
import { paymentLinksAvailable, releaseBookingPaymentLink, sendBookingPaymentLink } from "./payment-provider";

export type PinnedReason = "overdue" | "payment-expired";

/** Statuses of a booking that was never driven through to completion. */
export const UNFINISHED_BOOKING_STATUSES = ["New", "Under availability review", "Accepted", "Driver assigned"] as const;

/** Another booking of the same driver or vehicle this close to the pickup blocks a reinstatement. */
export const REINSTATE_CONFLICT_WINDOW_MS = 2 * 60 * 60_000;

/** SQL expression for the pickup instant of customer_bookings (aliased b). Kept next to the classification below. */
export const PICKUP_AT_SQL =
  "((b.service_date::date + COALESCE(b.service_time, '00:00')::time) AT TIME ZONE COALESCE(b.service_timezone, 'Europe/London'))";

export type PinClassificationInput = {
  status: string;
  paymentStatus: string | null;
  archivedAt: Date | string | null;
  pickupAt: Date;
  now: Date;
  paymentExpiryCancelledAt: Date | string | null;
  paymentExpiryDismissedAt: Date | string | null;
};

/**
 * Which pinned reason, if any, keeps a booking in the dashboard's live block regardless of date.
 * Mirrors the WHERE clause of listPinnedBookings.
 */
export function classifyPinnedBooking(input: PinClassificationInput): PinnedReason | null {
  if (input.archivedAt) return null;
  if (input.status === "Cancelled") {
    return input.paymentStatus === "expired" && input.paymentExpiryCancelledAt && !input.paymentExpiryDismissedAt
      ? "payment-expired"
      : null;
  }
  if ((UNFINISHED_BOOKING_STATUSES as readonly string[]).includes(input.status) &&
      input.pickupAt.getTime() < input.now.getTime()) {
    return "overdue";
  }
  return null;
}

export type ReinstateEligibilityInput = {
  status: string;
  paymentStatus: string | null;
  archivedAt: Date | string | null;
  pickupAt: Date;
  now: Date;
  hasAssignmentSnapshot: boolean;
  paymentMethod: string | null;
};

export type Eligibility = { ok: true } | { ok: false; reason: string };

/** Reinstatement is only for bookings cancelled by the non-payment job and only before pickup. */
export function evaluateReinstatement(input: ReinstateEligibilityInput): Eligibility {
  if (input.archivedAt) return { ok: false, reason: "Archived bookings cannot be reinstated." };
  if (input.status !== "Cancelled" || input.paymentStatus !== "expired") {
    return { ok: false, reason: "Only bookings cancelled automatically for non-payment can be reinstated." };
  }
  if (input.pickupAt.getTime() <= input.now.getTime()) {
    return { ok: false, reason: "The pickup time has already passed, so the booking cannot be reinstated." };
  }
  if (input.paymentMethod !== "payment-link") {
    return { ok: false, reason: "The booking no longer uses a payment link." };
  }
  if (!input.hasAssignmentSnapshot) {
    return {
      ok: false,
      reason: "The original driver and vehicle were not recorded when this booking was cancelled. Create the booking again or assign a driver manually."
    };
  }
  return { ok: true };
}

type AssignmentSnapshot = {
  driverId: string;
  vehicleId: string;
  licensingAuthorityId: string;
  vehicleLicenseType: string;
};

function parseSnapshot(value: unknown): AssignmentSnapshot | null {
  if (!value || typeof value !== "object") return null;
  const raw = value as Record<string, unknown>;
  const fields = ["driverId", "vehicleId", "licensingAuthorityId", "vehicleLicenseType"] as const;
  if (!fields.every((field) => typeof raw[field] === "string" && (raw[field] as string).trim())) return null;
  return {
    driverId: raw.driverId as string,
    vehicleId: raw.vehicleId as string,
    licensingAuthorityId: raw.licensingAuthorityId as string,
    vehicleLicenseType: raw.vehicleLicenseType as string
  };
}

export type ReinstateResult =
  | { status: "reinstated"; linkSent: boolean; linkError?: string }
  | { status: "refused"; reason: string }
  | { status: "not-found" };

class ReinstateRefusal extends Error {}

type ReinstateRow = {
  status: string;
  payment_status: string | null;
  payment_method: string | null;
  archived_at: string | null;
  pickup_at: string;
  payment_expiry_snapshot: unknown;
  reference: string;
};

/**
 * Brings a booking cancelled by the payment-expiry job back to "Driver assigned" with its original driver and vehicle,
 * then sends a new 30-minute payment link. The safer option is chosen when the resources are no longer free: the
 * reinstatement is refused (falling back to "Accepted" is not useful because payment links need an assigned driver).
 */
export async function reinstateBooking(input: {
  bookingId: string;
  actorId: string;
  actorEmail: string;
  now?: Date;
}): Promise<ReinstateResult> {
  const now = input.now ?? new Date();
  if (!(await paymentLinksAvailable())) {
    return { status: "refused", reason: "Payment links are not available: enable and configure the payment provider first." };
  }
  try {
    const outcome = await withTransaction(async (client) => {
      const found = await client.query<ReinstateRow>(
        `SELECT b.status, b.payment_status, b.payment_method, b.archived_at, b.payment_expiry_snapshot, b.reference,
                ${PICKUP_AT_SQL} AS pickup_at
           FROM customer_bookings b WHERE b.id = $1 FOR UPDATE`,
        [input.bookingId]
      );
      const booking = found.rows[0];
      if (!booking) return "not-found" as const;
      const snapshot = parseSnapshot(booking.payment_expiry_snapshot);
      const pickupAt = new Date(booking.pickup_at);
      const eligibility = evaluateReinstatement({
        status: booking.status,
        paymentStatus: booking.payment_status,
        archivedAt: booking.archived_at,
        pickupAt,
        now,
        hasAssignmentSnapshot: snapshot !== null,
        paymentMethod: booking.payment_method
      });
      if (!eligibility.ok) throw new ReinstateRefusal(eligibility.reason);
      if (!snapshot) throw new ReinstateRefusal("No assignment snapshot.");

      const conflict = await client.query<{ reference: string }>(
        `SELECT b.reference FROM customer_bookings b
          WHERE b.id <> $1 AND b.archived_at IS NULL AND b.status = 'Driver assigned'
            AND (b.driver_id::text = $2 OR b.vehicle_id = $3)
            AND ${PICKUP_AT_SQL} BETWEEN $4::timestamptz AND $5::timestamptz
          LIMIT 1`,
        [
          input.bookingId, snapshot.driverId, snapshot.vehicleId,
          new Date(pickupAt.getTime() - REINSTATE_CONFLICT_WINDOW_MS).toISOString(),
          new Date(pickupAt.getTime() + REINSTATE_CONFLICT_WINDOW_MS).toISOString()
        ]
      );
      if (conflict.rows[0]) {
        throw new ReinstateRefusal(
          `The original driver or vehicle is no longer free: booking ${conflict.rows[0].reference} is assigned to them at a nearby time. Assign another driver manually instead.`
        );
      }
      const license = await client.query<{ id: string }>(
        `SELECT id FROM vehicle_licensing_authorities
          WHERE vehicle_id = $1 AND licensing_authority_id = $2 AND license_type = $3
            AND active = TRUE AND revoked_at IS NULL
          ORDER BY valid_from DESC, id LIMIT 1`,
        [snapshot.vehicleId, snapshot.licensingAuthorityId, snapshot.vehicleLicenseType]
      );
      if (!license.rows[0]) {
        throw new ReinstateRefusal("The original vehicle no longer has a matching active licence. Assign a vehicle manually instead.");
      }

      const changedAt = now.toISOString();
      await client.query("UPDATE customer_bookings SET status = 'Accepted' WHERE id = $1", [input.bookingId]);
      await client.query(
        `INSERT INTO booking_status_audit
           (id, booking_id, previous_status, new_status, reason, actor_user_id, actor_user_email, changed_at)
         VALUES ($1,$2,'Cancelled','Accepted',$3,$4,$5,$6)`,
        [randomUUID(), input.bookingId, "Reinstated after automatic cancellation for non-payment.",
          input.actorId, input.actorEmail, changedAt]
      );
      await recordBookingCustomerChanges(client, {
        bookingId: input.bookingId,
        actorId: input.actorId,
        actorEmail: input.actorEmail,
        source: "payment-expiry-reinstate",
        changes: [{ field: "Booking status", from: "Cancelled", to: "Accepted" }],
        notifyCustomer: false
      });
      try {
        await assignBookingWithLicensing({
          bookingId: input.bookingId,
          driverId: snapshot.driverId,
          vehicleLicenseId: license.rows[0].id,
          licensingAuthorityId: snapshot.licensingAuthorityId,
          vehicleLicenseType: snapshot.vehicleLicenseType as never,
          actorId: input.actorId,
          source: "payment-expiry-reinstate",
          reason: "Booking reinstated after automatic cancellation for non-payment."
        }, client);
      } catch (error) {
        if (error instanceof BookingAssignmentError) {
          throw new ReinstateRefusal(`The original driver or vehicle can no longer be assigned: ${error.message}`);
        }
        throw error;
      }
      const schedule = computeReinstatedPaymentSchedule(pickupAt, now);
      await client.query(
        `UPDATE customer_bookings
            SET payment_status = 'scheduled', payment_checkout_revision = payment_checkout_revision + 1,
                stripe_checkout_session_id = NULL, stripe_checkout_url = NULL,
                gocardless_billing_request_id = NULL, gocardless_flow_url = NULL,
                payment_due_at = $2::timestamptz, payment_pay_by_at = $3::timestamptz,
                payment_deadline_at = $4::timestamptz, payment_missed_notified_at = NULL,
                payment_expiry_cancelled_at = NULL, payment_expiry_snapshot = NULL,
                payment_expiry_dismissed_at = NULL, payment_expiry_dismissed_by = NULL,
                payment_expiry_dismissed_by_email = NULL
          WHERE id = $1`,
        [input.bookingId, changedAt, schedule.payByAt?.toISOString() ?? null, schedule.cancelAt.toISOString()]
      );
      await recordAuditEvent(client, {
        category: "booking",
        eventType: "payment_expiry_reinstated",
        summary: `Booking ${booking.reference} reinstated after automatic cancellation for non-payment.`,
        actorEmail: input.actorEmail,
        bookingId: input.bookingId,
        occurredAt: now
      });
      return "reinstated" as const;
    });
    if (outcome === "not-found") return { status: "not-found" };
  } catch (error) {
    if (error instanceof ReinstateRefusal) return { status: "refused", reason: error.message };
    throw error;
  }
  try {
    const sent = await sendBookingPaymentLink({ bookingId: input.bookingId, now });
    return sent === "sent" ? { status: "reinstated", linkSent: true } : { status: "reinstated", linkSent: false };
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown payment link failure.";
    console.error(`[booking-payment-recovery] Reinstated ${input.bookingId} but the payment link failed: ${message}`);
    return { status: "reinstated", linkSent: false, linkError: message };
  }
}

export type SendNewLinkResult =
  | { status: "sent" }
  | { status: "refused"; reason: string }
  | { status: "link-failed"; message: string }
  | { status: "not-found" };

export type NewLinkEligibilityInput = {
  status: string;
  paymentStatus: string | null;
  paymentMethod: string | null;
  archivedAt: Date | string | null;
  now: Date;
  cancelAt: Date | null;
};

export function evaluateNewPaymentLink(input: NewLinkEligibilityInput): Eligibility {
  if (input.archivedAt || input.status !== "Driver assigned" || input.paymentMethod !== "payment-link") {
    return { ok: false, reason: "A new payment link can only be sent for an active payment-link booking with an assigned driver." };
  }
  if (!["scheduled", "link_sent", "failed"].includes(input.paymentStatus ?? "scheduled")) {
    return { ok: false, reason: "This booking is already paid or its payment cannot be retried." };
  }
  if (!canSendNewPaymentLink({ now: input.now, cancelAt: input.cancelAt })) {
    return { ok: false, reason: "The automatic cancellation time has passed." };
  }
  return { ok: true };
}

/** Dispatcher action: replaces the outstanding link with a fresh one valid until the cancellation time (min. 30 minutes). */
export async function sendNewPaymentLink(input: {
  bookingId: string;
  actorId: string;
  actorEmail: string;
  now?: Date;
}): Promise<SendNewLinkResult> {
  const now = input.now ?? new Date();
  if (!(await paymentLinksAvailable())) {
    return { status: "refused", reason: "Payment links are not available: enable and configure the payment provider first." };
  }
  const found = await query<{
    status: string;
    payment_status: string | null;
    payment_method: string | null;
    archived_at: string | null;
    payment_deadline_at: string | null;
    stripe_checkout_session_id: string | null;
    gocardless_billing_request_id: string | null;
    reference: string;
    pickup_at: string;
  }>(
    `SELECT b.status, b.payment_status, b.payment_method, b.archived_at, b.payment_deadline_at,
            b.stripe_checkout_session_id, b.gocardless_billing_request_id, b.reference,
            ${PICKUP_AT_SQL} AS pickup_at
       FROM customer_bookings b WHERE b.id = $1`,
    [input.bookingId]
  );
  const booking = found.rows[0];
  if (!booking) return { status: "not-found" };
  const pickupAt = new Date(booking.pickup_at);
  const cancelAt = booking.payment_deadline_at ? new Date(booking.payment_deadline_at)
    : new Date(pickupAt.getTime() - AUTO_CANCEL_BEFORE_PICKUP_MS);
  const eligibility = evaluateNewPaymentLink({
    status: booking.status,
    paymentStatus: booking.payment_status,
    paymentMethod: booking.payment_method,
    archivedAt: booking.archived_at,
    now,
    cancelAt: pickupAt.getTime() > now.getTime() ? cancelAt : null
  });
  if (!eligibility.ok) return { status: "refused", reason: eligibility.reason };
  if (booking.stripe_checkout_session_id || booking.gocardless_billing_request_id) {
    const released = await releaseBookingPaymentLink({
      stripeSessionId: booking.stripe_checkout_session_id,
      gocardlessBillingRequestId: booking.gocardless_billing_request_id
    });
    if (!released) return { status: "refused", reason: "The customer has already paid or authorised the current link." };
  }
  const window = resolvePaymentLinkWindow({ now, pickupAt });
  const updated = await withTransaction(async (client) => {
    const result = await client.query(
      `UPDATE customer_bookings
          SET payment_checkout_revision = payment_checkout_revision + 1,
              stripe_checkout_session_id = NULL, stripe_checkout_url = NULL,
              gocardless_billing_request_id = NULL, gocardless_flow_url = NULL,
              payment_status = 'scheduled', payment_due_at = $2::timestamptz,
              payment_pay_by_at = NULL, payment_missed_notified_at = NULL,
              payment_deadline_at = $3::timestamptz
        WHERE id = $1 AND status = 'Driver assigned' AND archived_at IS NULL
          AND payment_status IN ('scheduled', 'link_sent', 'failed')`,
      [input.bookingId, now.toISOString(), window.cancelAt.toISOString()]
    );
    if (!result.rowCount) return false;
    await recordAuditEvent(client, {
      category: "booking",
      eventType: "payment_link_resent",
      summary: `New payment link requested for booking ${booking.reference}.`,
      actorEmail: input.actorEmail,
      bookingId: input.bookingId,
      occurredAt: now
    });
    return true;
  });
  if (!updated) return { status: "refused", reason: "The booking changed while the link was being replaced. Reload and try again." };
  try {
    const sent = await sendBookingPaymentLink({ bookingId: input.bookingId, now });
    return sent === "sent" ? { status: "sent" } : { status: "link-failed", message: "The booking is not payable." };
  } catch (error) {
    return { status: "link-failed", message: error instanceof Error ? error.message : "Unknown payment link failure." };
  }
}

export type PaymentRecoveryState = {
  canReinstate: boolean;
  reinstateBlockedReason: string | null;
  canSendNewLink: boolean;
  paymentExpiredPending: boolean;
};

/** What the dispatcher may do about the payment of a booking right now (detail page). */
export async function loadPaymentRecoveryState(bookingId: string, now = new Date()): Promise<PaymentRecoveryState> {
  const found = await query<{
    status: string;
    payment_status: string | null;
    payment_method: string | null;
    archived_at: string | null;
    payment_deadline_at: string | null;
    payment_expiry_snapshot: unknown;
    payment_expiry_cancelled_at: string | null;
    payment_expiry_dismissed_at: string | null;
    pickup_at: string;
  }>(
    `SELECT b.status, b.payment_status, b.payment_method, b.archived_at, b.payment_deadline_at,
            b.payment_expiry_snapshot, b.payment_expiry_cancelled_at, b.payment_expiry_dismissed_at,
            ${PICKUP_AT_SQL} AS pickup_at
       FROM customer_bookings b WHERE b.id = $1`,
    [bookingId]
  );
  const row = found.rows[0];
  const none = { canReinstate: false, reinstateBlockedReason: null, canSendNewLink: false, paymentExpiredPending: false };
  if (!row) return none;
  const pickupAt = new Date(row.pickup_at);
  const reinstate = evaluateReinstatement({
    status: row.status,
    paymentStatus: row.payment_status,
    archivedAt: row.archived_at,
    pickupAt,
    now,
    hasAssignmentSnapshot: parseSnapshot(row.payment_expiry_snapshot) !== null,
    paymentMethod: row.payment_method
  });
  const cancelAt = row.payment_deadline_at ? new Date(row.payment_deadline_at)
    : new Date(pickupAt.getTime() - AUTO_CANCEL_BEFORE_PICKUP_MS);
  const newLink = evaluateNewPaymentLink({
    status: row.status,
    paymentStatus: row.payment_status,
    paymentMethod: row.payment_method,
    archivedAt: row.archived_at,
    now,
    cancelAt: pickupAt.getTime() > now.getTime() ? cancelAt : null
  });
  return {
    canReinstate: reinstate.ok,
    reinstateBlockedReason: reinstate.ok ? null : (row.payment_status === "expired" && row.status === "Cancelled" ? reinstate.reason : null),
    canSendNewLink: newLink.ok,
    paymentExpiredPending: classifyPinnedBooking({
      status: row.status,
      paymentStatus: row.payment_status,
      archivedAt: row.archived_at,
      pickupAt,
      now,
      paymentExpiryCancelledAt: row.payment_expiry_cancelled_at,
      paymentExpiryDismissedAt: row.payment_expiry_dismissed_at
    }) === "payment-expired"
  };
}

/** Records that a dispatcher dealt with a payment-expired booking, which removes it from the pinned block. */
export async function dismissPaymentExpiredBooking(input: {
  bookingId: string;
  actorId: string;
  actorEmail: string;
  now?: Date;
}): Promise<"dismissed" | "not-pending"> {
  const now = input.now ?? new Date();
  return withTransaction(async (client) => {
    const result = await client.query<{ reference: string }>(
      `UPDATE customer_bookings
          SET payment_expiry_dismissed_at = $2, payment_expiry_dismissed_by = $3,
              payment_expiry_dismissed_by_email = $4
        WHERE id = $1 AND status = 'Cancelled' AND payment_status = 'expired'
          AND payment_expiry_cancelled_at IS NOT NULL AND payment_expiry_dismissed_at IS NULL
        RETURNING reference`,
      [input.bookingId, now.toISOString(), input.actorId, input.actorEmail]
    );
    if (!result.rows[0]) return "not-pending";
    await recordAuditEvent(client, {
      category: "booking",
      eventType: "payment_expiry_dismissed",
      summary: `Payment-expired booking ${result.rows[0].reference} marked as handled.`,
      actorEmail: input.actorEmail,
      bookingId: input.bookingId,
      occurredAt: now
    });
    return "dismissed";
  });
}
