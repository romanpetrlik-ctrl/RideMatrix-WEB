import { query } from "../database/connection";
import { enqueueDelivery } from "./booking-delivery";
import { scheduleEventKey } from "./booking-schedule";

export class DriverIcsError extends Error {
  constructor(readonly code: "not-found" | "not-assigned" | "booking-not-sendable" | "driver-email-missing") {
    super(code);
    this.name = "DriverIcsError";
  }
}

/**
 * Queues the calendar file for the assigned driver's e-mail. Re-sends for the same schedule reuse one event key;
 * a service time change queues a new file with a higher SEQUENCE so the driver's calendar entry is replaced.
 */
export async function queueDriverIcs(input: { bookingId: string; actorId: string; actorEmail: string }): Promise<void> {
  const result = await query<{
    id: string; reference: string; status: string; archived_at: string | null; service_date: string;
    service_time: string | null; pickup: string; dropoff: string; passenger_name: string | null;
    flight_number: string | null; dropoff_flight_number: string | null; driver_id: string | null;
    driver_name: string | null; driver_email: string | null; service_schedule_revision: number;
  }>(
    `SELECT b.id, b.reference, b.status, b.archived_at, b.service_date::text AS service_date, b.service_time,
            b.pickup, b.dropoff, b.passenger_name, b.flight_number, b.dropoff_flight_number, b.driver_id,
            b.service_schedule_revision,
            NULLIF(btrim(dp.short_name), '') AS driver_name, du.email AS driver_email
       FROM customer_bookings b
       LEFT JOIN driver_profiles dp ON dp.driver_id = b.driver_id::text
       LEFT JOIN users du ON du.id::text = b.driver_id
      WHERE b.id = $1`,
    [input.bookingId]
  );
  const booking = result.rows[0];
  if (!booking) throw new DriverIcsError("not-found");
  if (booking.archived_at || ["Cancelled", "Completed", "No Show"].includes(booking.status)) {
    throw new DriverIcsError("booking-not-sendable");
  }
  if (!booking.driver_id) throw new DriverIcsError("not-assigned");
  if (!booking.driver_email) throw new DriverIcsError("driver-email-missing");

  await enqueueDelivery({
    bookingId: booking.id,
    eventType: "driver_ics",
    recipientType: "driver",
    channel: "email",
    recipientName: booking.driver_name ?? "Driver",
    recipientContact: booking.driver_email,
    payload: {
      reference: booking.reference,
      serviceDate: booking.service_date,
      serviceTime: booking.service_time ?? "",
      pickup: booking.pickup,
      dropoff: booking.dropoff,
      passengerName: booking.passenger_name ?? "",
      flightNumber: booking.flight_number,
      dropoffFlightNumber: booking.dropoff_flight_number,
      sequence: booking.service_schedule_revision
    },
    eventKey: scheduleEventKey(booking.service_schedule_revision),
    actorId: input.actorId,
    actorEmail: input.actorEmail
  });
}
