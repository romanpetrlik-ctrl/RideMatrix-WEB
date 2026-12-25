import { randomUUID } from "node:crypto";
import { withTransaction } from "../database/connection";
import { BOOKING_LIVE_STATUSES, changeBookingStatus, type BookingLiveStatus } from "./booking-dashboard";
import { recordAuditEvent } from "./audit-log";
import { enqueueSmsStatusCorrection } from "./firetext-sms";
import { getOperatorBrandingSettings } from "./operator-branding";

export type LiveStatusOverrideResult =
  | "updated"
  | "not-found"
  | "not-changeable"
  | "reason-required"
  | "invalid-status";

/** Extras statuses need an amount or a payment record, so the dispatcher cannot set them by hand. */
const EXTRAS_STATUSES: readonly BookingLiveStatus[] = ["Extras payable", "Extras paid"];

/**
 * Statuses a dispatcher may set manually: every later step in the journey order. Moving backwards is not allowed,
 * because the driver's log would no longer match the timeline.
 */
export function liveStatusOverrideTargets(currentStatus: string | null): BookingLiveStatus[] {
  const currentIndex = currentStatus ? BOOKING_LIVE_STATUSES.indexOf(currentStatus as BookingLiveStatus) : -1;
  return BOOKING_LIVE_STATUSES.filter((status, index) => index > currentIndex && !EXTRAS_STATUSES.includes(status));
}

/**
 * Sets the journey status on behalf of the dispatcher when the driver cannot update it, for example a flat phone.
 * The change is audited with the reason. Setting "Ride finished" also completes the booking when nothing else
 * blocks it, mirroring the driver flow, without e-mailing the customer. Passenger SMS and review requests are not sent.
 */
/** A reset to "Not started" is allowed from any live step before the extras and completion steps. */
export function liveStatusResetAllowed(currentStatus: string | null): boolean {
  return currentStatus !== null && !EXTRAS_STATUSES.includes(currentStatus as BookingLiveStatus)
    && currentStatus !== "Ride finished";
}

/**
 * Returns the journey to "Not started" when the driver set a step by mistake. The change is audited with the reason.
 * The lead passenger gets an apology SMS asking them to ignore the earlier message, when SMS is enabled and they
 * have a mobile number. Extras and completed rides cannot be reset.
 */
export async function resetBookingLiveStatus(input: {
  bookingId: string;
  reason: string;
  actorId: string;
  actorEmail: string;
  now?: Date;
}): Promise<LiveStatusOverrideResult | "reset"> {
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) return "reason-required";
  const occurredAt = (input.now ?? new Date()).toISOString();

  return withTransaction(async (client) => {
    const found = await client.query<{
      status: string;
      archived_at: string | null;
      driver_id: string | null;
      live_status: string | null;
      passenger_name: string | null;
      passenger_phone: string | null;
    }>(
      `SELECT status, archived_at, driver_id, live_status, passenger_name, passenger_phone
         FROM customer_bookings WHERE id = $1 FOR UPDATE`,
      [input.bookingId]
    );
    const current = found.rows[0];
    if (!current) return "not-found";
    if (current.archived_at || current.status !== "Driver assigned" || !current.driver_id) return "not-changeable";
    if (!liveStatusResetAllowed(current.live_status)) return "not-changeable";

    const eventId = randomUUID();
    await client.query("UPDATE customer_bookings SET live_status = NULL WHERE id = $1", [input.bookingId]);
    await client.query(
      `INSERT INTO booking_live_status_audit
        (id, booking_id, previous_status, new_status, details, actor_user_id, actor_email, occurred_at)
       VALUES ($1,$2,$3,NULL,$4::jsonb,$5,$6,$7)`,
      [eventId, input.bookingId, current.live_status,
        JSON.stringify({ manualOverride: true, reset: true, reason }), input.actorId, input.actorEmail, occurredAt]
    );
    await recordAuditEvent(client, {
      category: "driver_ride",
      eventType: "live_status_reset",
      summary: `Dispatcher reset journey ${current.live_status ?? "Not started"} → Not started: ${reason}`,
      actorEmail: input.actorEmail,
      bookingId: input.bookingId,
      occurredAt: new Date(occurredAt)
    });
    const branding = await getOperatorBrandingSettings(client);
    await enqueueSmsStatusCorrection(client, {
      bookingId: input.bookingId,
      eventKey: `${eventId}:reset`,
      availableAt: occurredAt,
      phone: current.passenger_phone,
      customerName: (current.passenger_name ?? "").trim().split(/\s+/)[0] || "there",
      operatorName: branding?.operatorName || "RideMatrix"
    });
    return "reset";
  });
}

export async function overrideBookingLiveStatus(input: {
  bookingId: string;
  status: string;
  reason: string;
  actorId: string;
  actorEmail: string;
  now?: Date;
}): Promise<LiveStatusOverrideResult> {
  const reason = input.reason.trim();
  if (!reason || reason.length > 500) return "reason-required";
  if (!BOOKING_LIVE_STATUSES.includes(input.status as BookingLiveStatus)) return "invalid-status";
  const status = input.status as BookingLiveStatus;
  const occurredAt = (input.now ?? new Date()).toISOString();

  return withTransaction(async (client) => {
    const found = await client.query<{
      status: string;
      archived_at: string | null;
      driver_id: string | null;
      live_status: string | null;
      extras_amount: string | null;
      extras_paid_at: string | null;
    }>(
      `SELECT status, archived_at, driver_id, live_status, extras_amount, extras_paid_at
         FROM customer_bookings WHERE id = $1 FOR UPDATE`,
      [input.bookingId]
    );
    const current = found.rows[0];
    if (!current) return "not-found";
    if (current.archived_at || current.status !== "Driver assigned" || !current.driver_id) return "not-changeable";
    if (!liveStatusOverrideTargets(current.live_status).includes(status)) return "not-changeable";
    if (status === "Ride finished" && current.extras_amount !== null && !current.extras_paid_at) return "not-changeable";

    await client.query("UPDATE customer_bookings SET live_status = $2 WHERE id = $1", [input.bookingId, status]);
    await client.query(
      `INSERT INTO booking_live_status_audit
        (id, booking_id, previous_status, new_status, details, actor_user_id, actor_email, occurred_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)`,
      [randomUUID(), input.bookingId, current.live_status, status,
        JSON.stringify({ manualOverride: true, reason }), input.actorId, input.actorEmail, occurredAt]
    );
    await recordAuditEvent(client, {
      category: "driver_ride",
      eventType: "live_status_override",
      summary: `Dispatcher set journey ${current.live_status ?? "Not started"} → ${status}: ${reason}`,
      actorEmail: input.actorEmail,
      bookingId: input.bookingId,
      occurredAt: new Date(occurredAt)
    });
    if (status === "Ride finished") {
      await changeBookingStatus({
        bookingId: input.bookingId,
        status: "Completed",
        reason: `Ride finished by the dispatcher: ${reason}`.slice(0, 500),
        actorId: input.actorId,
        actorEmail: input.actorEmail,
        now: new Date(occurredAt),
        notifyCustomer: false
      }, client);
    }
    return "updated";
  });
}
