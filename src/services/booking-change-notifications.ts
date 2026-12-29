import { randomUUID } from "node:crypto";
import type { Pool, PoolClient } from "pg";
import { optionalActorUserId } from "./actor-reference";

/** Identifier the booking automation passes as actorId; it is a system actor, not a user, so no user ID is stored. */
export const BOOKING_AUTOMATION_ACTOR_ID = "booking-integrations";

export function auditUserIdForActor(actorId: string | null | undefined): string | null {
  return actorId === BOOKING_AUTOMATION_ACTOR_ID ? null : optionalActorUserId(actorId);
}

type Queryable = Pool | PoolClient;
export type BookingCustomerChange = {
  field: "Booking status" | "Driver" | "Vehicle" | "Pickup date and time" | "Total fare";
  from: string | null;
  to: string | null;
};

function displayValue(value: string | null): string {
  return value?.trim().replace(/\s+/g, " ").slice(0, 500) || "Not set";
}

export function formatBookingCustomerChanges(changes: BookingCustomerChange[]): string {
  return changes
    .filter((change) => displayValue(change.from) !== displayValue(change.to))
    .map((change) => `${change.field}:\nPrevious value: ${displayValue(change.from)}\nNew value: ${displayValue(change.to)}`)
    .join("\n\n");
}

export async function recordBookingCustomerChanges(
  client: Queryable,
  input: {
    bookingId: string;
    actorId: string;
    source: string;
    changes: BookingCustomerChange[];
    notifyCustomer?: boolean;
  }
): Promise<void> {
  const formattedChanges = formatBookingCustomerChanges(input.changes);
  if (!formattedChanges) return;

  const auditId = randomUUID();
  const changes = input.changes
    .filter((change) => displayValue(change.from) !== displayValue(change.to))
    .map((change) => ({
      field: change.field,
      from: change.from === null ? null : displayValue(change.from),
      to: change.to === null ? null : displayValue(change.to)
    }));
  await client.query(
    `INSERT INTO booking_customer_change_audit
       (id, booking_id, source, changes,        actor_account_id, actor_user_id)
     VALUES ($1,$2,$3,$4::jsonb,$5,$6)`,
           [auditId, input.bookingId, input.source, JSON.stringify(changes),            input.actorId, auditUserIdForActor(input.actorId)]
  );
  if (input.notifyCustomer === false) return;

  const booking = await client.query<{
    reference: string;
    passenger_name: string | null;
    passenger_email: string | null;
    booking_manager_name: string | null;
    booking_manager_email: string | null;
    notify_booking_manager: boolean;
  }>(
    `SELECT reference, passenger_name, passenger_email, booking_manager_name,
            booking_manager_email, notify_booking_manager
       FROM customer_bookings
      WHERE id = $1`,
    [input.bookingId]
  );
  const row = booking.rows[0];
  if (!row) return;

  const managerEmail = row.booking_manager_email?.trim() ?? "";
  const useBookingManager = row.notify_booking_manager && Boolean(managerEmail);
  const recipientContact = useBookingManager ? managerEmail : row.passenger_email?.trim() ?? "";
  if (!recipientContact) {
    await client.query(
      `INSERT INTO booking_integration_alerts (id, booking_id, alert_type, details)
       VALUES ($1,$2,'booking-change-email-recipient-missing',$3::jsonb)
       ON CONFLICT (booking_id, alert_type) DO NOTHING`,
      [randomUUID(), input.bookingId, JSON.stringify({
        message: "Booking changes were recorded, but no customer email address is available."
      })]
    );
    return;
  }
  const recipientName = useBookingManager
    ? row.booking_manager_name?.trim() || "Customer"
    : row.passenger_name?.trim() || "Customer";
  const recipientType = useBookingManager ? "booking_manager" : "lead_passenger";
  const payload = {
    reference: row.reference,
    passengerName: recipientName,
    changes: formattedChanges
  };
  await client.query(
    `INSERT INTO booking_delivery_outbox (
       id, booking_id, event_type, event_key, recipient_type, channel,
       recipient_name, recipient_contact, payload,        created_by_account_id, created_by_user_id
     ) VALUES ($1,$2,'booking_changed',$3,$4,'email',$5,$6,$7::jsonb,$8,$9)
     ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
    [randomUUID(), input.bookingId, auditId, recipientType, recipientName, recipientContact,
             JSON.stringify(payload),              input.actorId, auditUserIdForActor(input.actorId)]
  );
}
