import { query, withTransaction } from "../database/connection";
import { optionalActorUserId } from "./actor-reference";
import { type BookingCustomerChange, recordBookingCustomerChanges } from "./booking-change-notifications";
import { recordBookingIntegrationAlert } from "./booking-delivery";
import { computeInitialPaymentSchedule } from "./booking-payment-timeline";
import type { BookingPricingInputs } from "./booking-pricing";
import { SCHEDULE_DEPENDENT_EVENT_TYPES, isServiceTimeChangeable } from "./booking-schedule";
import { type BookingRouteProvider, createGoogleRoutesProvider } from "./booking-routing";
import { formatEuropeanServiceDateTime } from "./date-time-format";
import { validCalendarDate } from "./fare-settings";
import { DriverIcsError, queueDriverIcs } from "./driver-ics-delivery";
import {
  isFiveMinuteTime,
  loadPricingReferenceData,
  quoteJourney,
  serviceLocalToUtc,
  type PricingReferenceData,
  type ValidatedJourney
} from "./new-bookings";
import { releaseBookingPaymentLink, sendBookingPaymentLink } from "./payment-provider";

export type ServiceTimePriceOutcome = "unchanged" | "amended" | "manual-settlement" | "review-required";

export type ServiceTimePriceDecision = {
  outcome: ServiceTimePriceOutcome;
  /** New payable total for an unpaid booking; null when the payable total stays as it is. */
  payableTotal: string | null;
  /** Re-priced difference against the original price snapshot (positive is more expensive); null when it cannot be compared. */
  difference: string | null;
};

export type ServiceTimeChangeResult =
  | {
    status: "changed";
    outcome: ServiceTimePriceOutcome;
    previousTotal: string | null;
    newTotal: string | null;
    priceDifference: string | null;
    paymentLinkResent: boolean;
  }
  | {
    status: "not-found" | "invalid-time" | "in-past" | "reason-required" | "same-time" | "not-changeable" | "no-price-snapshot" | "conflict";
  };

const PAID_PAYMENT_STATUSES = new Set(["paid", "refunded"]);
const HOUR_MS = 60 * 60_000;
const SCHEDULE_COLUMNS = `b.status, b.archived_at, b.live_status, b.service_date, b.service_time, b.service_timezone,
  b.service_schedule_revision, b.driver_id, b.payment_method, b.payment_status, b.payment_due_at,
  b.total_fare_amount, b.stripe_checkout_session_id, b.gocardless_billing_request_id`;

type ScheduleState = {
  status: string;
  archived_at: string | null;
  live_status: string | null;
  service_date: string;
  service_time: string | null;
  service_timezone: string | null;
  service_schedule_revision: number;
  driver_id: string | null;
  payment_method: string | null;
  payment_status: string;
  payment_due_at: string | null;
  total_fare_amount: string | number | null;
  stripe_checkout_session_id: string | null;
  gocardless_billing_request_id: string | null;
};

type BookingForChange = ScheduleState & {
  snapshot_status: "complete" | "incomplete" | null;
  snapshot_total: string | number | null;
  snapshot_inputs: BookingPricingInputs | null;
};

function formatTotal(value: string | number | null): string | null {
  return value === null ? null : Number(value).toFixed(2);
}

function toPennies(amount: string): number {
  return Math.round(Number(amount) * 100);
}

function fromPennies(value: number): string {
  return (value / 100).toFixed(2);
}

/**
 * Compares the re-priced ride with the original snapshot. The difference is applied to the current payable total,
 * so earlier dispatcher amendments are kept. Paid bookings never change their total.
 */
export function decideServiceTimePrice(input: {
  originalTotal: string | null;
  repricedTotal: string | null;
  currentTotal: string | null;
  paid: boolean;
}): ServiceTimePriceDecision {
  if (input.originalTotal === null || input.repricedTotal === null) {
    return { outcome: "review-required", payableTotal: null, difference: null };
  }
  const difference = toPennies(input.repricedTotal) - toPennies(input.originalTotal);
  if (difference === 0) return { outcome: "unchanged", payableTotal: null, difference: "0.00" };
  if (input.paid) return { outcome: "manual-settlement", payableTotal: null, difference: fromPennies(difference) };
  if (input.currentTotal === null) return { outcome: "review-required", payableTotal: null, difference: fromPennies(difference) };
  const payable = toPennies(input.currentTotal) + difference;
  if (payable <= 0) return { outcome: "review-required", payableTotal: null, difference: fromPennies(difference) };
  return { outcome: "amended", payableTotal: fromPennies(payable), difference: fromPennies(difference) };
}

function scheduleState(row: ScheduleState): string {
  return JSON.stringify([
    row.service_date, row.service_time, row.service_schedule_revision, row.status, row.live_status, row.archived_at,
    row.driver_id, row.payment_status, formatTotal(row.total_fare_amount), row.stripe_checkout_session_id,
    row.gocardless_billing_request_id
  ]);
}

/**
 * Moves a booking to a new pickup date and time. The route and price are recalculated for the new time through the
 * New Booking quote path. Unpaid bookings receive the price difference as a fare adjustment and a new payment link
 * when one is due. Paid bookings keep their total; the difference is recorded for manual settlement.
 */
export async function changeBookingServiceTime(input: {
  bookingId: string;
  serviceDate: string;
  serviceTime: string;
  reason: string;
  actorAccountId: string;
  now?: Date;
  dependencies?: { loadReferenceData?: () => Promise<PricingReferenceData>; computeRoute?: BookingRouteProvider };
}): Promise<ServiceTimeChangeResult> {
  const now = input.now ?? new Date();
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) return { status: "reason-required" };
  if (!validCalendarDate(input.serviceDate) || !isFiveMinuteTime(input.serviceTime)) return { status: "invalid-time" };

  const found = await query<BookingForChange>(
    `SELECT ${SCHEDULE_COLUMNS}, s.status AS snapshot_status, s.total_amount AS snapshot_total, s.inputs AS snapshot_inputs
       FROM customer_bookings b
       LEFT JOIN booking_price_snapshots s ON s.booking_id = b.id
      WHERE b.id = $1`,
    [input.bookingId]
  );
  const booking = found.rows[0];
  if (!booking) return { status: "not-found" };
  if (!isServiceTimeChangeable(booking)) return { status: "not-changeable" };
  if (booking.service_date === input.serviceDate && booking.service_time === input.serviceTime) return { status: "same-time" };
  const serviceAt = serviceLocalToUtc(input.serviceDate, input.serviceTime, booking.service_timezone || undefined);
  if (serviceAt.getTime() <= now.getTime()) return { status: "in-past" };
  if (!booking.snapshot_inputs) return { status: "no-price-snapshot" };

  const original = booking.snapshot_inputs;
  const journey: ValidatedJourney = {
    serviceDate: input.serviceDate,
    serviceTime: input.serviceTime,
    stops: original.stops,
    pricingInputs: { ...original, serviceDate: input.serviceDate, serviceTime: input.serviceTime }
  };
  const reference = await (input.dependencies?.loadReferenceData ?? loadPricingReferenceData)();
  const quote = await quoteJourney(journey, reference, input.dependencies?.computeRoute ?? createGoogleRoutesProvider());
  const previousTotal = formatTotal(booking.total_fare_amount);
  const decision = decideServiceTimePrice({
    originalTotal: booking.snapshot_status === "complete" ? formatTotal(booking.snapshot_total) : null,
    repricedTotal: quote.price.status === "complete" ? quote.price.total : null,
    currentTotal: previousTotal,
    paid: PAID_PAYMENT_STATUSES.has(booking.payment_status)
  });
  const amended = decision.outcome === "amended";

  if (amended && (booking.stripe_checkout_session_id || booking.gocardless_billing_request_id)) {
    const released = await releaseBookingPaymentLink({
      stripeSessionId: booking.stripe_checkout_session_id,
      gocardlessBillingRequestId: booking.gocardless_billing_request_id
    });
    if (!released) return { status: "conflict" };
  }

  const paymentLinkPending = booking.payment_due_at !== null && booking.payment_method === "payment-link" &&
    !PAID_PAYMENT_STATUSES.has(booking.payment_status);
  const schedule = computeInitialPaymentSchedule(serviceAt, now);
  const dueAt = schedule.linkSendAt;
  const deadlineAt = schedule.cancelAt;
  const payByAt = schedule.payByAt;
  const previousServiceText = formatEuropeanServiceDateTime(booking.service_date, booking.service_time);
  const newServiceText = formatEuropeanServiceDateTime(input.serviceDate, input.serviceTime);

  const revision = await withTransaction(async (client) => {
    const locked = await client.query<ScheduleState>(
      `SELECT ${SCHEDULE_COLUMNS} FROM customer_bookings b WHERE b.id = $1 FOR UPDATE`,
      [input.bookingId]
    );
    const current = locked.rows[0];
    if (!current || scheduleState(current) !== scheduleState(booking) || !isServiceTimeChangeable(current)) return null;

    const nextRevision = current.service_schedule_revision + 1;
    await client.query(
      `UPDATE customer_bookings
          SET service_date = $2, service_time = $3, service_schedule_revision = $4,
              total_fare_amount = CASE WHEN $5::boolean THEN $6::numeric ELSE total_fare_amount END,
              payment_checkout_revision = payment_checkout_revision + CASE WHEN $5::boolean THEN 1 ELSE 0 END,
              stripe_checkout_session_id = CASE WHEN $5::boolean THEN NULL ELSE stripe_checkout_session_id END,
              stripe_checkout_url = CASE WHEN $5::boolean THEN NULL ELSE stripe_checkout_url END,
              gocardless_billing_request_id = CASE WHEN $5::boolean THEN NULL ELSE gocardless_billing_request_id END,
              gocardless_flow_url = CASE WHEN $5::boolean THEN NULL ELSE gocardless_flow_url END,
              payment_due_at = CASE WHEN $7::boolean THEN $8::timestamptz ELSE payment_due_at END,
              payment_deadline_at = CASE WHEN $7::boolean THEN $9::timestamptz ELSE payment_deadline_at END,
              payment_pay_by_at = CASE WHEN $7::boolean THEN $10::timestamptz ELSE payment_pay_by_at END,
              payment_missed_notified_at = CASE WHEN $7::boolean THEN NULL ELSE payment_missed_notified_at END
        WHERE id = $1`,
      [input.bookingId, input.serviceDate, input.serviceTime, nextRevision, amended, decision.payableTotal,
        paymentLinkPending, dueAt.toISOString(), deadlineAt?.toISOString() ?? null, payByAt?.toISOString() ?? null]
    );
    if (amended) {
      await client.query(
        `INSERT INTO booking_fare_adjustments (booking_id, previous_total, new_total, reason,         actor_account_id, actor_user_id)
         VALUES ($1,$2,$3,$4,$5,$6)`,
        [input.bookingId, previousTotal, decision.payableTotal, `Pickup time changed to ${newServiceText}: ${reason}`.slice(0, 500),
                  input.actorAccountId, optionalActorUserId(input.actorAccountId)]
      );
    }
    await client.query(
      `INSERT INTO booking_service_time_changes
         (booking_id, previous_service_date, previous_service_time, new_service_date, new_service_time, schedule_revision,
                  price_outcome, previous_total, new_total, price_difference, reason, actor_account_id, actor_user_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [input.bookingId, booking.service_date, booking.service_time, input.serviceDate, input.serviceTime, nextRevision,
        decision.outcome, previousTotal, decision.payableTotal ?? previousTotal, decision.difference, reason,
                input.actorAccountId, optionalActorUserId(input.actorAccountId)]
    );
    await client.query(
      `UPDATE booking_delivery_outbox
          SET delivery_status = 'skipped'
        WHERE booking_id = $1 AND event_type = ANY($2::text[]) AND delivery_status IN ('pending', 'failed')`,
      [input.bookingId, [...SCHEDULE_DEPENDENT_EVENT_TYPES]]
    );

    const changes: BookingCustomerChange[] = [{ field: "Pickup date and time", from: previousServiceText, to: newServiceText }];
    if (amended) changes.push({ field: "Total fare", from: `£${previousTotal}`, to: `£${decision.payableTotal}` });
    await recordBookingCustomerChanges(client, {
      bookingId: input.bookingId,
      actorId: input.actorAccountId,
      source: "booking-service-time",
      changes
    });
    return nextRevision;
  });
  if (revision === null) return { status: "conflict" };

  let paymentLinkResent = false;
  if (amended && paymentLinkPending && dueAt.getTime() <= now.getTime()) {
    try {
      paymentLinkResent = (await sendBookingPaymentLink({ bookingId: input.bookingId, now })) === "sent";
    } catch (error) {
      await recordBookingIntegrationAlert({
        bookingId: input.bookingId,
        alertType: "payment-link-failed",
        details: { message: error instanceof Error ? error.message : "Unknown Stripe checkout failure." }
      });
    }
  }

  if (booking.driver_id) {
    try {
      await queueDriverIcs({ bookingId: input.bookingId, actorId: input.actorAccountId });
    } catch (error) {
      await recordBookingIntegrationAlert({
        bookingId: input.bookingId,
        alertType: "driver-ics-update-failed",
        details: {
          message: error instanceof DriverIcsError
            ? error.code
            : error instanceof Error ? error.message : "Unknown calendar file error."
        }
      });
    }
  }

  return {
    status: "changed",
    outcome: decision.outcome,
    previousTotal,
    newTotal: decision.payableTotal ?? previousTotal,
    priceDifference: decision.difference,
    paymentLinkResent
  };
}
