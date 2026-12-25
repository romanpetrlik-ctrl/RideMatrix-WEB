import { randomUUID } from "node:crypto";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { query, withTransaction } from "../database/connection";
import { recordAuditEvent } from "./audit-log";
import { BOOKING_LIVE_STATUSES, changeBookingStatus, type BookingLiveStatus } from "./booking-dashboard";
import { loadSendableWhatsAppSettings } from "./whatsapp-booking-notifications";
import { enqueueSmsLiveStatus } from "./firetext-sms";
import { queueGoogleReviewRequest } from "./google-review-request";
import { calculatePickupEta, etaClockText } from "./pickup-eta";

/**
 * Destination for a turn-by-turn app. Verified stops use their coordinates so the route ends at the exact place;
 * otherwise the address text is used.
 */
export function navigationUrl(stop: { label: string; latitude: number | null; longitude: number | null }): string {
  const destination = stop.latitude !== null && stop.longitude !== null
    ? `${stop.latitude},${stop.longitude}`
    : stop.label;
  return `https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=${encodeURIComponent(destination)}`;
}

export type DriverBooking = {
  id: string;
  reference: string;
  serviceDate: string;
  serviceTime: string | null;
  pickup: string;
  dropoff: string;
  pickupNavigationUrl: string;
  dropoffNavigationUrl: string;
  liveStatus: string | null;
  passengerName: string | null;
  passengerPhone: string | null;
  driverNotes: string | null;
  extrasDescription: string | null;
  extrasAmount: string | null;
  extrasPaidAt: string | null;
  airportWaitStartedAt: string | null;
  airportWaitAllowanceMinutes: number | null;
  passengers: { adults: number; children: number };
  luggage: { sportsEquipment: number; xlBaggage: number; lBaggage: number; cabinHandBags: number; backpacks: number };
  childSeatRequired: boolean;
  boosterRequired: boolean;
  flightNumber: string | null;
  dropoffFlightNumber: string | null;
  paymentLabel: string | null;
  paymentStatus: string;
};

const LIVE_TRANSITIONS: Record<string, BookingLiveStatus[]> = {
  "": ["En route"],
  "En route": ["Waiting near pickup", "Arrived at pickup"],
  "Waiting near pickup": ["Arrived at pickup"],
  "Arrived at pickup": ["Passenger on board"],
  "Passenger on board": ["Journey started"],
  "Journey started": ["On break", "Arrived at destination"],
  "On break": ["Resume journey"],
  "Resume journey": ["On break", "Arrived at destination"],
  "Arrived at destination": ["Extras payable", "Ride finished"],
  "Extras payable": ["Extras paid"],
  "Extras paid": ["Ride finished"],
  "Ride finished": []
};

export function isAllowedDriverStatusTransition(previousStatus: string | null, nextStatus: BookingLiveStatus): boolean {
  return Boolean(LIVE_TRANSITIONS[previousStatus ?? ""]?.includes(nextStatus));
}

/** Statuses the driver may move to from the current one, in journey order. */
export function allowedDriverStatuses(previousStatus: string | null): BookingLiveStatus[] {
  return [...(LIVE_TRANSITIONS[previousStatus ?? ""] ?? [])];
}

const DRIVER_PAYMENT_LABELS: Record<string, string> = {
  "card-online": "Online",
  card: "Card",
  "bank-transfer": "Bank transfer",
  "payment-link": "Payment link",
  "card-in-vehicle": "Pay by card in vehicle",
  invoice: "Invoice"
};

function driverPaymentLabel(method: string | null): string | null {
  return method ? (DRIVER_PAYMENT_LABELS[method] ?? method.replace(/-/g, " ")) : null;
}

export async function listDriverBookings(driverId: string): Promise<DriverBooking[]> {
  const result = await query<{
    id: string;
    reference: string;
    service_date: string;
    service_time: string | null;
    pickup: string;
    dropoff: string;
    live_status: string | null;
    passenger_name: string | null;
    passenger_phone: string | null;
    driver_notes: string | null;
    extras_description: string | null;
    extras_amount: string | null;
    extras_paid_at: string | null;
    airport_wait_started_at: string | null;
    airport_wait_allowance_minutes: number | null;
    adults: number | null;
    children: number | null;
    sports_equipment: number | null;
    xl_baggage: number | null;
    l_baggage: number | null;
    cabin_hand_bags: number | null;
    backpacks: number | null;
    child_seat_required: boolean | null;
    booster_required: boolean | null;
    flight_number: string | null;
    dropoff_flight_number: string | null;
    payment_method: string | null;
    payment_status: string | null;
    pickup_label: string;
    pickup_latitude: number | null;
    pickup_longitude: number | null;
    dropoff_label: string;
    dropoff_latitude: number | null;
    dropoff_longitude: number | null;
  }>(
    `SELECT b.id, b.reference, b.service_date, b.service_time, b.pickup, b.dropoff,
            pickup_stop.label AS pickup_label, pickup_stop.latitude AS pickup_latitude, pickup_stop.longitude AS pickup_longitude,
            dropoff_stop.label AS dropoff_label, dropoff_stop.latitude AS dropoff_latitude, dropoff_stop.longitude AS dropoff_longitude,
            b.live_status, b.passenger_name, b.passenger_phone, b.driver_notes,
            b.extras_description, b.extras_amount, b.extras_paid_at,
            arrival.occurred_at AS airport_wait_started_at,
            (arrival.details->>'airportWaitingAllowanceMinutes')::integer AS airport_wait_allowance_minutes,
            b.adults, b.children, b.sports_equipment, b.xl_baggage, b.l_baggage, b.cabin_hand_bags, b.backpacks,
            b.child_seat_required, b.booster_required, b.flight_number, b.dropoff_flight_number,
            b.payment_method, b.payment_status
       FROM customer_bookings b
       LEFT JOIN LATERAL (
         SELECT occurred_at, details
           FROM booking_live_status_audit
          WHERE booking_id = b.id AND new_status = 'Arrived at pickup'
          ORDER BY occurred_at DESC
          LIMIT 1
       ) arrival ON TRUE
       LEFT JOIN LATERAL (
         SELECT label, latitude, longitude FROM booking_journey_stops
          WHERE booking_id = b.id AND stop_type = 'pickup' ORDER BY position LIMIT 1
       ) pickup_stop ON TRUE
       LEFT JOIN LATERAL (
         SELECT label, latitude, longitude FROM booking_journey_stops
          WHERE booking_id = b.id AND stop_type = 'dropoff' ORDER BY position LIMIT 1
       ) dropoff_stop ON TRUE
      WHERE b.driver_id = $1
        AND b.status = 'Driver assigned'
        AND b.archived_at IS NULL
        AND (b.service_date >= (CURRENT_TIMESTAMP AT TIME ZONE 'Europe/London')::date::text
             OR (b.live_status IS NOT NULL AND b.live_status <> 'Ride finished'))
      ORDER BY b.service_date, b.service_time NULLS LAST
      LIMIT 100`,
    [driverId]
  );
  return result.rows.map((row) => ({
    id: row.id,
    reference: row.reference,
    serviceDate: row.service_date,
    serviceTime: row.service_time,
    pickup: row.pickup,
    dropoff: row.dropoff,
    pickupNavigationUrl: navigationUrl({
      label: row.pickup_label ?? row.pickup,
      latitude: row.pickup_latitude === null ? null : Number(row.pickup_latitude),
      longitude: row.pickup_longitude === null ? null : Number(row.pickup_longitude)
    }),
    dropoffNavigationUrl: navigationUrl({
      label: row.dropoff_label ?? row.dropoff,
      latitude: row.dropoff_latitude === null ? null : Number(row.dropoff_latitude),
      longitude: row.dropoff_longitude === null ? null : Number(row.dropoff_longitude)
    }),
    liveStatus: row.live_status,
    passengerName: row.passenger_name,
    passengerPhone: row.passenger_phone,
    driverNotes: row.driver_notes,
    extrasDescription: row.extras_description,
    extrasAmount: row.extras_amount === null ? null : Number(row.extras_amount).toFixed(2),
    extrasPaidAt: row.extras_paid_at,
    airportWaitStartedAt: row.airport_wait_started_at,
    airportWaitAllowanceMinutes: row.airport_wait_allowance_minutes,
    passengers: { adults: row.adults ?? 0, children: row.children ?? 0 },
    luggage: {
      sportsEquipment: row.sports_equipment ?? 0,
      xlBaggage: row.xl_baggage ?? 0,
      lBaggage: row.l_baggage ?? 0,
      cabinHandBags: row.cabin_hand_bags ?? 0,
      backpacks: row.backpacks ?? 0
    },
    childSeatRequired: row.child_seat_required === true,
    boosterRequired: row.booster_required === true,
    flightNumber: row.flight_number,
    dropoffFlightNumber: row.dropoff_flight_number,
    paymentLabel: driverPaymentLabel(row.payment_method),
    paymentStatus: row.payment_status ?? "scheduled"
  }));
}

export async function setDriverOnline(driverId: string, now = new Date()): Promise<void> {
  await query(
    `INSERT INTO driver_presence (driver_id, online_until, updated_at)
     VALUES ($1, $2, $3)
     ON CONFLICT (driver_id) DO UPDATE
       SET online_until = EXCLUDED.online_until, updated_at = EXCLUDED.updated_at`,
    [driverId, new Date(now.getTime() + 5 * 60_000).toISOString(), now.toISOString()]
  );
}

export async function setDriverOffline(driverId: string, now = new Date()): Promise<void> {
  await query(
    `INSERT INTO driver_presence (driver_id, online_until, updated_at)
     VALUES ($1, $2, $2)
     ON CONFLICT (driver_id) DO UPDATE
       SET online_until = EXCLUDED.online_until, updated_at = EXCLUDED.updated_at`,
    [driverId, now.toISOString()]
  );
}

export async function isDriverOnline(driverId: string): Promise<boolean> {
  const result = await query<{ online: boolean }>(
    "SELECT COALESCE(online_until > CURRENT_TIMESTAMP, FALSE) AS online FROM driver_presence WHERE driver_id = $1",
    [driverId]
  );
  return result.rows[0]?.online ?? false;
}

export async function getDriverWhatsAppSettings(driverId: string): Promise<{ phone: string; optedIn: boolean }> {
  const result = await query<{ whatsapp_phone: string | null; whatsapp_opt_in: boolean }>(
    "SELECT whatsapp_phone, whatsapp_opt_in FROM driver_profiles WHERE driver_id = $1",
    [driverId]
  );
  const row = result.rows[0];
  if (!row) return { phone: "", optedIn: false };
  return { phone: row.whatsapp_phone ?? "", optedIn: row.whatsapp_opt_in };
}

export async function saveDriverWhatsAppSettings(input: {
  driverId: string;
  phone: string;
  optedIn: boolean;
}): Promise<void> {
  const rawPhone = input.phone.trim();
  const parsedPhone = rawPhone ? parsePhoneNumberFromString(rawPhone) : null;
  if (rawPhone && !parsedPhone?.isValid()) throw new TypeError("Enter a valid international WhatsApp number.");
  if (input.optedIn && !parsedPhone) throw new TypeError("Enter a WhatsApp number before opting in.");
  const updatedAt = new Date().toISOString();
  const result = await query(
    `INSERT INTO driver_profiles (driver_id, whatsapp_phone, whatsapp_opt_in, created_at, updated_at)
     VALUES ($1, $2, $3, $4, $4)
     ON CONFLICT (driver_id) DO UPDATE
       SET whatsapp_phone = EXCLUDED.whatsapp_phone, whatsapp_opt_in = EXCLUDED.whatsapp_opt_in,
           updated_at = EXCLUDED.updated_at`,
    [input.driverId, parsedPhone?.number ?? null, input.optedIn, updatedAt]
  );
  if (!result.rowCount) throw new Error(`Driver profile ${input.driverId} could not be saved.`);
}

export async function updateDriverBookingStatus(input: {
  bookingId: string;
  driverId: string;
  actorEmail: string;
  status: BookingLiveStatus;
  extrasDescription?: string;
  extrasAmount?: string;
  driverNotes?: string;
  driverLocation?: { latitude: number; longitude: number } | null;
  now?: Date;
}): Promise<"updated" | "not-found" | "not-changeable"> {
  if (!BOOKING_LIVE_STATUSES.includes(input.status)) throw new TypeError("Choose a valid journey status.");
  const description = input.extrasDescription?.trim() ?? "";
  const amountText = input.extrasAmount?.trim() ?? "";
  const notes = input.driverNotes?.trim() ?? "";
  let amount: number | null = null;
  if (input.status === "Extras payable") {
    amount = Number(amountText);
    if (!description || description.length > 500 || !Number.isFinite(amount) || amount <= 0 || amount > 10000) {
      throw new TypeError("Enter an extras description and an amount between 0.01 and 10000.");
    }
    amount = Math.round(amount * 100) / 100;
  }
  if (input.status === "Ride finished" && notes.length > 2000) {
    throw new TypeError("Driver notes must be no more than 2000 characters.");
  }

  const pickupEta = input.status === "En route"
    ? await calculatePickupEta({ bookingId: input.bookingId, driverLocation: input.driverLocation ?? null, now: input.now ?? new Date() })
    : null;

  return withTransaction(async (client) => {
    const currentResult = await client.query<{
      live_status: string | null;
      reference: string;
      passenger_name: string | null;
      passenger_phone: string | null;
      passenger_email: string | null;
      passenger_whatsapp_opt_in: boolean;
      passenger_is_booking_manager: boolean | null;
      booking_manager_name: string | null;
      booking_manager_phone: string | null;
      booking_manager_email: string | null;
      booking_manager_whatsapp_opt_in: boolean;
      notify_booking_manager: boolean;
      extras_amount: string | null;
      extras_paid_at: string | null;
      pickup_location_kind: string | null;
      pickup_airport_id: string | null;
      pickup_deferred_enabled: boolean | null;
      pickup_deferred_minutes: number | null;
      pickup_fee_covered_minutes: number | null;
      google_review_requested: boolean;
    }>(
      `SELECT b.live_status, b.reference, b.passenger_name, b.passenger_phone, b.passenger_email,
              b.passenger_whatsapp_opt_in, b.passenger_is_booking_manager,
              b.booking_manager_name, b.booking_manager_phone, b.booking_manager_email,
              b.booking_manager_whatsapp_opt_in, b.notify_booking_manager, b.extras_amount, b.extras_paid_at,
              pickup.location_kind AS pickup_location_kind, pickup.managed_location_id AS pickup_airport_id,
              airport.pickup_deferred_enabled, airport.pickup_deferred_minutes, airport.pickup_fee_covered_minutes,
              b.google_review_requested
         FROM customer_bookings b
         LEFT JOIN booking_journey_stops pickup
           ON pickup.booking_id = b.id AND pickup.stop_type = 'pickup'
         LEFT JOIN airport_fee_configurations airport
           ON pickup.location_kind = 'airport' AND airport.id = pickup.managed_location_id
        WHERE b.id = $1 AND b.driver_id = $2 AND b.status = 'Driver assigned'
          AND b.archived_at IS NULL
        FOR UPDATE OF b`,
      [input.bookingId, input.driverId]
    );
    const current = currentResult.rows[0];
    if (!current) return "not-found";
    if (!isAllowedDriverStatusTransition(current.live_status, input.status)) return "not-changeable";
    if (input.status === "Ride finished" && current.extras_amount !== null && !current.extras_paid_at) {
      return "not-changeable";
    }
    const details: Record<string, unknown> = {};
    if (input.status === "Arrived at pickup" && current.pickup_location_kind === "airport") {
      const deferredMinutes = current.pickup_deferred_enabled ? current.pickup_deferred_minutes ?? 0 : 0;
      details.airportWaitingAllowanceMinutes = deferredMinutes + (current.pickup_fee_covered_minutes ?? 0);
      details.airportPolicy = {
        airportId: current.pickup_airport_id,
        deferredEnabled: current.pickup_deferred_enabled,
        deferredMinutes,
        feeCoveredMinutes: current.pickup_fee_covered_minutes ?? 0
      };
    }
    if (input.status === "Extras payable") {
      details.extrasDescription = description;
      details.extrasAmount = amount;
    }
    if ((input.status === "Ride finished" || input.status === "Passenger on board") && notes) details.driverNotes = notes;
    if (input.driverLocation) details.driverLocation = input.driverLocation;
    if (pickupEta) details.pickupEta = pickupEta;

    const occurredAt = (input.now ?? new Date()).toISOString();
    const eventId = randomUUID();
    await client.query(
      `INSERT INTO booking_live_status_audit
        (id, booking_id, previous_status, new_status, details, actor_user_id, actor_email, occurred_at)
       VALUES ($1,$2,$3,$4,$5::jsonb,$6,$7,$8)`,
      [eventId, input.bookingId, current.live_status, input.status, JSON.stringify(details), input.driverId, input.actorEmail, occurredAt]
    );
    await recordAuditEvent(client, {
      category: "driver_ride",
      eventType: "live_status",
      summary: `Journey ${current.live_status ?? "Not started"} → ${input.status}`,
      actorEmail: input.actorEmail,
      bookingId: input.bookingId,
      details,
      occurredAt: new Date(occurredAt)
    });
    await client.query(
      `UPDATE customer_bookings
          SET live_status = $2,
              extras_description = CASE WHEN $2 = 'Extras payable' THEN $3 ELSE extras_description END,
              extras_amount = CASE WHEN $2 = 'Extras payable' THEN $4 ELSE extras_amount END,
              extras_paid_at = CASE WHEN $2 = 'Extras paid' THEN $5 ELSE extras_paid_at END,
              driver_notes = CASE WHEN $2 IN ('Passenger on board', 'Ride finished') THEN COALESCE(NULLIF($6, ''), driver_notes) ELSE driver_notes END
        WHERE id = $1`,
      [input.bookingId, input.status, description || null, amount, occurredAt, notes]
    );

    if (input.status === "Ride finished") {
      // Best effort: if the booking cannot be completed here, it stays "Ride finished" for the dispatcher's
      // Complete booking action, so the driver's finish is never blocked.
      await changeBookingStatus({
        bookingId: input.bookingId,
        status: "Completed",
        reason: "Ride finished by the driver.",
        actorId: input.driverId,
        actorEmail: input.actorEmail,
        notifyCustomer: false
      }, client);
    }

    if (input.status === "Arrived at destination" && current.google_review_requested && current.passenger_email) {
      await queueGoogleReviewRequest(client, {
        bookingId: input.bookingId,
        reference: current.reference,
        passengerName: current.passenger_name ?? "",
        passengerEmail: current.passenger_email,
        droppedOffAt: occurredAt
      });
    }
    await enqueueSmsLiveStatus(client, {
      bookingId: input.bookingId,
      status: input.status,
      eventKey: `${eventId}:${input.status}`,
      availableAt: occurredAt,
      phone: current.passenger_phone,
      eta: pickupEta ? etaClockText(pickupEta.etaAt) : ""
    });

    const earlyStatus = ["En route", "Waiting near pickup", "Arrived at pickup"].includes(input.status);
    const recipients: Array<{ type: "lead_passenger" | "booking_manager"; name: string; email: string | null; phone: string | null }> = [];
    if (earlyStatus && (current.passenger_name || current.passenger_phone)) {
      recipients.push({
        type: "lead_passenger",
        name: current.passenger_name ?? "Lead passenger",
        email: null,
        phone: current.passenger_phone
      });
    }
    if (current.notify_booking_manager) {
      recipients.push({
        type: "booking_manager",
        name: current.booking_manager_name ?? "Booking manager",
        email: current.booking_manager_email,
        phone: current.booking_manager_phone
      });
    }
    for (const recipient of recipients) {
      if (!recipient.email && !recipient.phone) continue;
      await client.query(
        `INSERT INTO booking_status_notification_outbox
          (id, booking_id, live_event_id, recipient_type, recipient_name, recipient_email, recipient_phone)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [randomUUID(), input.bookingId, eventId, recipient.type, recipient.name, recipient.email, recipient.phone]
      );
    }

    const payload = JSON.stringify({ reference: current.reference, status: input.status });
    const eventKey = `${eventId}:${input.status}`;
    const queueStatusDelivery = async (
      recipientType: "lead_passenger" | "booking_manager",
      channel: "email" | "whatsapp",
      name: string,
      contact: string
    ) => {
      await client.query(
        `INSERT INTO booking_delivery_outbox (
           id, booking_id, event_type, event_key, recipient_type, channel,
           recipient_name, recipient_contact, payload, available_at
         ) VALUES ($1,$2,'live_status',$3,$4,$5,$6,$7,$8::jsonb,$9)
         ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
        [randomUUID(), input.bookingId, eventKey, recipientType, channel, name.slice(0, 200),
          contact.slice(0, 254), payload, occurredAt]
      );
    };
    const createAlert = async (alertType: string, message: string) => {
      await client.query(
        `INSERT INTO booking_integration_alerts (id, booking_id, alert_type, details)
         VALUES ($1,$2,$3,$4::jsonb)
         ON CONFLICT (booking_id, alert_type) DO NOTHING`,
        [randomUUID(), input.bookingId, alertType, JSON.stringify({ message, liveStatus: input.status })]
      );
    };
    const liveWhatsAppEnabled = (await loadSendableWhatsAppSettings(client)).has("live_status");
    if (earlyStatus) {
      const passengerName = current.passenger_name || "Lead passenger";
      if (current.passenger_email) {
        await queueStatusDelivery("lead_passenger", "email", passengerName, current.passenger_email);
      } else {
        await createAlert("live-status-passenger-email-missing", "Live status email skipped because the lead passenger has no email address.");
      }
      if (liveWhatsAppEnabled && current.passenger_whatsapp_opt_in && current.passenger_phone) {
        await queueStatusDelivery("lead_passenger", "whatsapp", passengerName, current.passenger_phone);
      } else if (liveWhatsAppEnabled) {
        await createAlert(current.passenger_whatsapp_opt_in
          ? "live-status-passenger-whatsapp-phone-missing"
          : "live-status-passenger-whatsapp-opt-in-missing",
        current.passenger_whatsapp_opt_in
          ? "Live status WhatsApp skipped because the lead passenger has no phone number."
          : "Live status WhatsApp skipped because explicit passenger opt-in is missing.");
      }
    }
    if (current.notify_booking_manager) {
      const managerName = current.booking_manager_name || "Booking manager";
      const passengerEmailQueued = earlyStatus && Boolean(current.passenger_email) &&
        current.passenger_email === current.booking_manager_email;
      const passengerWhatsAppQueued = earlyStatus && current.passenger_whatsapp_opt_in &&
        Boolean(current.passenger_phone) && current.passenger_phone === current.booking_manager_phone;
      if (!passengerEmailQueued) {
        if (current.booking_manager_email) {
          await queueStatusDelivery("booking_manager", "email", managerName, current.booking_manager_email);
        } else {
          await createAlert("live-status-booking-manager-email-missing", "Booking manager notifications are enabled but no email address is available.");
        }
      }
      if (!passengerWhatsAppQueued) {
        if (liveWhatsAppEnabled && current.booking_manager_whatsapp_opt_in && current.booking_manager_phone) {
          await queueStatusDelivery("booking_manager", "whatsapp", managerName, current.booking_manager_phone);
        } else if (liveWhatsAppEnabled) {
          await createAlert(current.booking_manager_whatsapp_opt_in
            ? "live-status-booking-manager-whatsapp-phone-missing"
            : "live-status-booking-manager-whatsapp-opt-in-missing",
          current.booking_manager_whatsapp_opt_in
            ? "Live status WhatsApp skipped because the booking manager has no phone number."
            : "Live status WhatsApp skipped because explicit booking manager opt-in is missing.");
        }
      }
    }
    return "updated";
  });
}

export type DriverNoShowResult = "updated" | "not-found" | "not-changeable" | "note-required";

/**
 * The driver reports that the passenger did not turn up. Allowed only at "Arrived at pickup" and only with a note.
 * The booking becomes No Show in the same transaction, so the driver is unassigned and the dispatcher sees it.
 */
export async function reportDriverNoShow(input: {
  bookingId: string;
  driverId: string;
  actorEmail: string;
  note: string;
  now?: Date;
}): Promise<DriverNoShowResult> {
  const note = input.note.trim();
  if (!note || note.length > 2000) return "note-required";
  const occurredAt = (input.now ?? new Date()).toISOString();
  return withTransaction(async (client) => {
    const found = await client.query<{ live_status: string | null }>(
      `SELECT live_status FROM customer_bookings
        WHERE id = $1 AND driver_id = $2 AND status = 'Driver assigned' AND archived_at IS NULL
        FOR UPDATE`,
      [input.bookingId, input.driverId]
    );
    const current = found.rows[0];
    if (!current) return "not-found";
    if (current.live_status !== "Arrived at pickup") return "not-changeable";
    const result = await changeBookingStatus({
      bookingId: input.bookingId,
      status: "No Show",
      reason: `Driver reported no show: ${note}`.slice(0, 500),
      actorId: input.driverId,
      actorEmail: input.actorEmail,
      now: new Date(occurredAt)
    }, client);
    if (result !== "updated") return "not-changeable";
    await client.query(
      `INSERT INTO booking_live_status_audit
        (id, booking_id, previous_status, new_status, details, actor_user_id, actor_email, occurred_at)
       VALUES ($1,$2,$3,'No Show',$4::jsonb,$5,$6,$7)`,
      [randomUUID(), input.bookingId, current.live_status, JSON.stringify({ driverNotes: note }),
        input.driverId, input.actorEmail, occurredAt]
    );
    await client.query("UPDATE customer_bookings SET driver_notes = $2 WHERE id = $1", [input.bookingId, note]);
    return "updated";
  });
}

