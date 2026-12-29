import { query, withTransaction } from "../database/connection";
import { formatEuropeanServiceDateTime } from "./date-time-format";
import { recordAuditEvent } from "./audit-log";
import { changeBookingStatus } from "./booking-dashboard";
import { formatFareTotal } from "./booking-pricing";
import { scheduleEventKey } from "./booking-schedule";
import {
  enqueueDelivery,
  recordBookingIntegrationAlert
} from "./booking-delivery";
import {
  expireBookingCheckoutSession,
  isStripeCheckoutPaymentValid,
  retrieveBookingCheckoutSession
} from "./stripe-bookings";
import { paymentLinksAvailable, releaseBookingPaymentLink, sendBookingPaymentLink } from "./payment-provider";
import { formatCancellationTime, PAYMENT_EXPIRED_CANCEL_REASON } from "./booking-payment-timeline";
import { smsRecipientNumber } from "./firetext-sms";
import { getOperatorBrandingSettings } from "./operator-branding";

import { loadSendableWhatsAppSettings } from "./whatsapp-booking-notifications";

type PaymentCandidate = { id: string };

export async function scheduleDueBookingPaymentLinks(limit = 100): Promise<number> {
  if (!(await paymentLinksAvailable())) return 0;
  const result = await query<PaymentCandidate>(
    `SELECT id
       FROM customer_bookings
      WHERE status = 'Driver assigned' AND archived_at IS NULL
        AND payment_method = 'payment-link' AND payment_status NOT IN ('paid', 'expired')
        AND payment_due_at <= CURRENT_TIMESTAMP
        AND NOT EXISTS (
          SELECT 1 FROM booking_delivery_outbox d
           WHERE d.booking_id = customer_bookings.id
             AND d.event_type = 'payment_link'
             AND d.recipient_type = 'payer' AND d.channel = 'email'
             AND d.recipient_contact = btrim(customer_bookings.payer_email)
        )
      ORDER BY payment_due_at, id
      LIMIT $1`,
    [limit]
  );
  let processed = 0;
  for (const booking of result.rows) {
    try {
      const state = await sendBookingPaymentLink({ bookingId: booking.id });
      if (state === "sent") processed += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown Stripe checkout failure.";
      await recordBookingIntegrationAlert({
        bookingId: booking.id,
        alertType: "payment-link-failed",
        details: { message }
      });
      console.error(`[booking-automation] Payment link failed for ${booking.id}: ${message}`);
    }
  }
  return processed;
}

async function markBookingPaid(bookingId: string, sessionId: string): Promise<void> {
  await withTransaction(async (client) => {
    const result = await client.query<{
      reference: string;
      payer_name: string | null;
      payer_email: string | null;
      total_fare_amount: string | number | null;
    }>(
      `UPDATE customer_bookings
          SET payment_status = 'paid', payment_paid_at = COALESCE(payment_paid_at, CURRENT_TIMESTAMP)
        WHERE id = $1 AND stripe_checkout_session_id = $2 AND payment_status <> 'paid'
        RETURNING reference, payer_name, payer_email, total_fare_amount`,
      [bookingId, sessionId]
    );
    if (!result.rowCount) return;
    await client.query(
      `UPDATE booking_delivery_outbox SET delivery_status = 'skipped'
        WHERE booking_id = $1 AND event_type = 'payment_link'
          AND delivery_status IN ('pending', 'failed')`,
      [bookingId]
    );
    const booking = result.rows[0];
    if (booking.payer_name && booking.payer_email) {
      await client.query(
        `INSERT INTO booking_delivery_outbox (
           id, booking_id, event_type, event_key, recipient_type, channel,
           recipient_name, recipient_contact, payload
         ) VALUES ($1,$2,'payment_paid',$3,'payer','email',$4,$5,$6::jsonb)
         ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
        [
          `stripe-paid-reconcile-${bookingId}`,
          bookingId,
          sessionId,
          booking.payer_name,
          booking.payer_email,
          JSON.stringify({
            reference: booking.reference,
            payerName: booking.payer_name,
            amount: formatFareTotal(Number(booking.total_fare_amount ?? 0).toFixed(2)),
            currency: "GBP"
          })
        ]
      );
    }
  });
}

async function cancelForUnpaidPayment(bookingId: string): Promise<boolean> {
  return withTransaction(async (client) => {
    const result = await client.query<{
      status: string;
      payment_status: string;
      archived_at: string | null;
      driver_id: string | null;
      vehicle_id: string | null;
      licensing_authority_id: string | null;
      vehicle_license_type: string | null;
    }>(
      `SELECT status, payment_status, archived_at, driver_id, vehicle_id, licensing_authority_id, vehicle_license_type
         FROM customer_bookings WHERE id = $1 FOR UPDATE`,
      [bookingId]
    );
    const booking = result.rows[0];
    if (!booking || booking.archived_at || booking.status !== "Driver assigned" ||
        booking.payment_status === "paid") return false;
    // Cancelling unassigns driver and vehicle, so keep them for a later reinstatement.
    const snapshot = booking.driver_id && booking.vehicle_id && booking.licensing_authority_id && booking.vehicle_license_type
      ? {
        driverId: booking.driver_id,
        vehicleId: booking.vehicle_id,
        licensingAuthorityId: booking.licensing_authority_id,
        vehicleLicenseType: booking.vehicle_license_type
      }
      : null;
    const changed = await changeBookingStatus({
      bookingId,
      status: "Cancelled",
      reason: PAYMENT_EXPIRED_CANCEL_REASON,
      actorId: "booking-integrations",
      actorEmail: "booking-integrations@system.invalid"
    }, client);
    if (changed !== "updated") return false;
    await client.query(
      `UPDATE customer_bookings
          SET payment_status = 'expired', payment_expiry_cancelled_at = CURRENT_TIMESTAMP,
              payment_expiry_snapshot = $2::jsonb,
              payment_expiry_dismissed_at = NULL, payment_expiry_dismissed_by = NULL,
              payment_expiry_dismissed_by_email = NULL
        WHERE id = $1 AND payment_status <> 'paid'`,
      [bookingId, snapshot ? JSON.stringify(snapshot) : null]
    );
    await client.query(
      `UPDATE booking_delivery_outbox SET delivery_status = 'skipped'
        WHERE booking_id = $1 AND event_type = 'payment_link'
          AND delivery_status IN ('pending', 'failed')`,
      [bookingId]
    );
    await recordAuditEvent(client, {
      category: "booking",
      eventType: "payment_expired",
      summary: `Payment link not paid by the payment deadline (previous payment status: ${booking.payment_status}); booking cancelled automatically.`,
      actorEmail: "booking-integrations@system.invalid",
      bookingId
    });
    return true;
  });
}

export async function reconcileBookingPaymentDeadlines(limit = 100): Promise<number> {
  const result = await query<PaymentCandidate>(
    `SELECT id
       FROM customer_bookings
      WHERE status = 'Driver assigned' AND archived_at IS NULL
        AND payment_method = 'payment-link'
        AND payment_status IN ('scheduled', 'link_sent', 'failed')
        AND payment_deadline_at IS NOT NULL AND payment_deadline_at <= CURRENT_TIMESTAMP
      ORDER BY payment_deadline_at, id
      LIMIT $1`,
    [limit]
  );
  let cancelled = 0;
  for (const candidate of result.rows) {
    const booking = await query<{
      stripe_checkout_session_id: string | null;
      gocardless_billing_request_id: string | null;
      payer_name: string | null;
      payer_email: string | null;
      reference: string;
      total_fare_amount: string | number | null;
    }>(
      `SELECT stripe_checkout_session_id, gocardless_billing_request_id, payer_name, payer_email, reference, total_fare_amount
         FROM customer_bookings WHERE id = $1`,
      [candidate.id]
    );
    const row = booking.rows[0];
    if (!row?.stripe_checkout_session_id && row?.gocardless_billing_request_id) {
      const released = await releaseBookingPaymentLink({
        stripeSessionId: null,
        gocardlessBillingRequestId: row.gocardless_billing_request_id
      });
      if (!released) {
        await recordBookingIntegrationAlert({
          bookingId: candidate.id,
          alertType: "payment-deadline-authorised-unconfirmed",
          details: { message: "The GoCardless payment was authorised but not confirmed by the payment deadline; dispatcher review is required." }
        });
        continue;
      }
      if (!await cancelForUnpaidPayment(candidate.id)) continue;
      cancelled += 1;
      if (row.payer_email && row.payer_name) {
        await enqueueDelivery({
          bookingId: candidate.id,
          eventType: "payment_cancelled",
          recipientType: "payer",
          channel: "email",
          recipientName: row.payer_name,
          recipientContact: row.payer_email,
          payload: { reference: row.reference }
        });
      } else {
        await recordBookingIntegrationAlert({
          bookingId: candidate.id,
          alertType: "payment-cancelled-payer-notification-failed",
          details: { message: "Booking was cancelled for non-payment, but payer contact details are missing." }
        });
      }
      continue;
    }
    if (!row?.stripe_checkout_session_id) {
      await recordBookingIntegrationAlert({
        bookingId: candidate.id,
        alertType: "payment-deadline-without-session",
        details: { message: "The payment deadline passed without a Stripe Checkout session; dispatcher review is required." }
      });
      continue;
    }
    try {
      let session = await retrieveBookingCheckoutSession(row.stripe_checkout_session_id);
      if (session.payment_status === "paid") {
        if (!isStripeCheckoutPaymentValid(session, row.total_fare_amount)) {
          await recordBookingIntegrationAlert({
            bookingId: candidate.id,
            alertType: "stripe-payment-amount-mismatch",
            details: {
              message: "Stripe reports a paid session whose amount or currency does not match the booking.",
              receivedAmountMinor: session.amount_total ?? null,
              receivedCurrency: session.currency ?? null
            }
          });
          continue;
        }
        await markBookingPaid(candidate.id, session.id);
        continue;
      }
      if (session.status === "open") {
        try {
          await expireBookingCheckoutSession(session.id);
        } catch (error) {
          session = await retrieveBookingCheckoutSession(session.id);
          if (session.payment_status !== "paid" && session.status === "open") throw error;
        }
        session = await retrieveBookingCheckoutSession(session.id);
      }
      if (session.payment_status === "paid") {
        if (!isStripeCheckoutPaymentValid(session, row.total_fare_amount)) {
          await recordBookingIntegrationAlert({
            bookingId: candidate.id,
            alertType: "stripe-payment-amount-mismatch",
            details: {
              message: "Stripe reports a paid session whose amount or currency does not match the booking.",
              receivedAmountMinor: session.amount_total ?? null,
              receivedCurrency: session.currency ?? null
            }
          });
          continue;
        }
        await markBookingPaid(candidate.id, session.id);
        continue;
      }
      if (session.status !== "expired") {
        throw new Error(`Stripe Checkout session ${session.id} is still ${session.status}; automatic cancellation was not applied.`);
      }
      if (!await cancelForUnpaidPayment(candidate.id)) continue;
      cancelled += 1;
      if (row.payer_email && row.payer_name) {
        await enqueueDelivery({
          bookingId: candidate.id,
          eventType: "payment_cancelled",
          recipientType: "payer",
          channel: "email",
          recipientName: row.payer_name,
          recipientContact: row.payer_email,
          payload: { reference: row.reference }
        });
      } else {
        await recordBookingIntegrationAlert({
          bookingId: candidate.id,
          alertType: "payment-cancelled-payer-notification-failed",
          details: { message: "Booking was cancelled for non-payment, but payer contact details are missing." }
        });
      }
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown payment reconciliation failure.";
      await recordBookingIntegrationAlert({
        bookingId: candidate.id,
        alertType: "payment-reconciliation-failed",
        details: { message }
      });
      console.error(`[booking-automation] Payment reconciliation failed for ${candidate.id}: ${message}`);
    }
  }
  return cancelled;
}

/**
 * At the "pay by" moment (24 h before pickup) the outstanding link is expired and the payer is told by email and SMS
 * that the booking will be cancelled automatically at the cancellation time. The session id is kept so the deadline
 * reconciliation can still look the session up.
 */
export async function notifyMissedBookingPayments(limit = 100): Promise<number> {
  const result = await query<PaymentCandidate>(
    `SELECT id
       FROM customer_bookings
      WHERE status = 'Driver assigned' AND archived_at IS NULL
        AND payment_method = 'payment-link'
        AND payment_status IN ('link_sent', 'failed')
        AND payment_pay_by_at IS NOT NULL AND payment_pay_by_at <= CURRENT_TIMESTAMP
        AND payment_missed_notified_at IS NULL
        AND payment_deadline_at IS NOT NULL AND payment_deadline_at > CURRENT_TIMESTAMP
      ORDER BY payment_pay_by_at, id
      LIMIT $1`,
    [limit]
  );
  let notified = 0;
  for (const candidate of result.rows) {
    try {
      if (await notifyMissedPayment(candidate.id)) notified += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown missed-payment failure.";
      await recordBookingIntegrationAlert({
        bookingId: candidate.id,
        alertType: "payment-missed-notification-failed",
        details: { message }
      });
      console.error(`[booking-automation] Missed-payment notice failed for ${candidate.id}: ${message}`);
    }
  }
  return notified;
}

async function notifyMissedPayment(bookingId: string): Promise<boolean> {
  const found = await query<{
    stripe_checkout_session_id: string | null;
    gocardless_billing_request_id: string | null;
  }>(
    `SELECT stripe_checkout_session_id, gocardless_billing_request_id FROM customer_bookings WHERE id = $1`,
    [bookingId]
  );
  const link = found.rows[0];
  if (!link) return false;
  if (link.stripe_checkout_session_id || link.gocardless_billing_request_id) {
    const released = await releaseBookingPaymentLink({
      stripeSessionId: link.stripe_checkout_session_id,
      gocardlessBillingRequestId: link.gocardless_billing_request_id
    });
    // The customer paid or authorised in the meantime; the payment confirmation path handles the booking.
    if (!released) return false;
  }
  const updated = await query<{
    reference: string;
    payer_name: string | null;
    payer_email: string | null;
    payer_phone: string | null;
    total_fare_amount: string | number | null;
    payment_deadline_at: string;
    service_timezone: string | null;
  }>(
    `UPDATE customer_bookings
        SET payment_missed_notified_at = CURRENT_TIMESTAMP,
            payment_status = CASE WHEN payment_status = 'link_sent' THEN 'failed' ELSE payment_status END
      WHERE id = $1 AND status = 'Driver assigned' AND archived_at IS NULL
        AND payment_status IN ('link_sent', 'failed') AND payment_missed_notified_at IS NULL
      RETURNING reference, payer_name, payer_email, payer_phone, total_fare_amount, payment_deadline_at, service_timezone`,
    [bookingId]
  );
  const booking = updated.rows[0];
  if (!booking) return false;
  const cancellationTime = formatCancellationTime(new Date(booking.payment_deadline_at), booking.service_timezone || undefined);
  const amount = formatFareTotal(Number(booking.total_fare_amount ?? 0).toFixed(2));
  if (booking.payer_email && booking.payer_name) {
    await enqueueDelivery({
      bookingId,
      eventType: "payment_missed",
      recipientType: "payer",
      channel: "email",
      recipientName: booking.payer_name,
      recipientContact: booking.payer_email,
      payload: { reference: booking.reference, amount, currency: "GBP", cancellationTime },
      eventKey: booking.payment_deadline_at
    });
  } else {
    await recordBookingIntegrationAlert({
      bookingId,
      alertType: "payment-missed-email-not-queued",
      details: { message: "The missed-payment email was not queued because payer email or name is missing." }
    });
  }
  const smsNumber = smsRecipientNumber(booking.payer_phone);
  const smsEnabled = (await query<{ enabled: boolean }>("SELECT enabled FROM sms_settings WHERE id = 1")).rows[0]?.enabled === true;
  if (smsNumber && smsEnabled) {
    const branding = await getOperatorBrandingSettings();
    await enqueueDelivery({
      bookingId,
      eventType: "payment_missed",
      recipientType: "payer",
      channel: "sms",
      recipientName: booking.payer_name ?? "Payer",
      recipientContact: smsNumber,
      payload: { reference: booking.reference, cancellationTime, operatorName: branding?.operatorName ?? "" },
      eventKey: booking.payment_deadline_at
    });
  } else {
    await recordBookingIntegrationAlert({
      bookingId,
      alertType: "payment-missed-sms-not-queued",
      details: {
        message: smsEnabled
          ? "The missed-payment SMS was not queued: the payer has no valid UK mobile number."
          : "The missed-payment SMS was not queued: SMS messaging is disabled."
      }
    });
  }
  return true;
}

type ReminderBooking = {
  id: string;
  reference: string;
  service_date: string;
  service_time: string | null;
  service_schedule_revision: number;
  pickup: string;
  dropoff: string;
  passenger_name: string | null;
  passenger_email: string | null;
  passenger_phone: string | null;
  passenger_is_booking_manager: boolean | null;
  passenger_whatsapp_opt_in: boolean;
  notify_booking_manager: boolean;
  booking_manager_name: string | null;
  booking_manager_email: string | null;
  booking_manager_phone: string | null;
  booking_manager_whatsapp_opt_in: boolean;
  driver_id: string | null;
  driver_name: string | null;
  driver_whatsapp_phone: string | null;
  driver_whatsapp_opt_in: boolean;
};

function reminderPayload(row: ReminderBooking): Record<string, unknown> {
  return {
    reference: row.reference,
    serviceDateTime: formatEuropeanServiceDateTime(row.service_date, row.service_time),
    pickup: row.pickup,
    dropoff: row.dropoff
  };
}

export async function scheduleBookingReminders(limit = 500): Promise<number> {
  const result = await query<ReminderBooking>(
    `SELECT b.id, b.reference, b.service_date, b.service_time, b.service_schedule_revision, b.pickup, b.dropoff,
            b.passenger_name, b.passenger_email, b.passenger_phone,
            b.passenger_is_booking_manager, b.passenger_whatsapp_opt_in,
            b.notify_booking_manager, b.booking_manager_name, b.booking_manager_email,
            b.booking_manager_phone, b.booking_manager_whatsapp_opt_in,
            b.driver_id, COALESCE(dp.short_name, u.email) AS driver_name,
            dp.whatsapp_phone AS driver_whatsapp_phone, COALESCE(dp.whatsapp_opt_in, FALSE) AS driver_whatsapp_opt_in
       FROM customer_bookings b
       LEFT JOIN users u ON u.id::text = b.driver_id
       LEFT JOIN driver_profiles dp ON dp.driver_id = b.driver_id::text
      WHERE b.archived_at IS NULL AND b.status NOT IN ('Cancelled', 'Completed', 'No Show')
        AND ((b.service_date::date + COALESCE(b.service_time, '00:00')::time)
              AT TIME ZONE COALESCE(b.service_timezone, 'Europe/London'))
            BETWEEN CURRENT_TIMESTAMP AND CURRENT_TIMESTAMP + INTERVAL '24 hours'
      ORDER BY b.service_date, b.service_time, b.id
      LIMIT $1`,
    [limit]
  );
  let enqueued = 0;
  const whatsappSettings = await loadSendableWhatsAppSettings();
  const customerWhatsAppEnabled = whatsappSettings.has("customer_reminder_24h");
  const driverWhatsAppEnabled = whatsappSettings.has("driver_reminder_24h");
  for (const row of result.rows) {
    const payload = reminderPayload(row);
    if (row.passenger_email) {
      await enqueueDelivery({
        bookingId: row.id,
        eventType: "customer_reminder_24h",
        recipientType: "lead_passenger",
        channel: "email",
        recipientName: row.passenger_name || "Passenger",
        recipientContact: row.passenger_email,
        payload,
        eventKey: scheduleEventKey(row.service_schedule_revision)
      });
      enqueued += 1;
    } else {
      await recordBookingIntegrationAlert({
        bookingId: row.id,
        alertType: "customer-reminder-email-missing",
        details: { message: "Lead passenger has no email address for the 24-hour reminder." }
      });
    }
    if (customerWhatsAppEnabled && row.passenger_whatsapp_opt_in && row.passenger_phone) {
      await enqueueDelivery({
        bookingId: row.id,
        eventType: "customer_reminder_24h",
        recipientType: "lead_passenger",
        channel: "whatsapp",
        recipientName: row.passenger_name || "Passenger",
        recipientContact: row.passenger_phone,
        payload,
        eventKey: scheduleEventKey(row.service_schedule_revision)
      });
      enqueued += 1;
    } else if (customerWhatsAppEnabled) {
      await recordBookingIntegrationAlert({
        bookingId: row.id,
        alertType: row.passenger_whatsapp_opt_in ? "passenger-whatsapp-phone-missing" : "passenger-whatsapp-opt-in-missing",
        details: { message: row.passenger_whatsapp_opt_in
          ? "Passenger WhatsApp reminder skipped because no phone number is available."
          : "Passenger 24-hour WhatsApp reminder skipped because explicit opt-in is missing." }
      });
    }
    if (row.notify_booking_manager && !row.passenger_is_booking_manager) {
      if (row.booking_manager_email) {
        await enqueueDelivery({
          bookingId: row.id,
          eventType: "customer_reminder_24h",
          recipientType: "booking_manager",
          channel: "email",
          recipientName: row.booking_manager_name || "Booking manager",
          recipientContact: row.booking_manager_email,
          payload,
          eventKey: scheduleEventKey(row.service_schedule_revision)
        });
        enqueued += 1;
      } else {
        await recordBookingIntegrationAlert({
          bookingId: row.id,
          alertType: "booking-manager-reminder-email-missing",
          details: { message: "Booking manager notification was requested but no email address is available." }
        });
      }
      if (customerWhatsAppEnabled && row.booking_manager_whatsapp_opt_in && row.booking_manager_phone) {
        await enqueueDelivery({
          bookingId: row.id,
          eventType: "customer_reminder_24h",
          recipientType: "booking_manager",
          channel: "whatsapp",
          recipientName: row.booking_manager_name || "Booking manager",
          recipientContact: row.booking_manager_phone,
          payload,
          eventKey: scheduleEventKey(row.service_schedule_revision)
        });
        enqueued += 1;
      } else if (customerWhatsAppEnabled) {
        await recordBookingIntegrationAlert({
          bookingId: row.id,
          alertType: row.booking_manager_whatsapp_opt_in ? "booking-manager-whatsapp-phone-missing" : "booking-manager-whatsapp-opt-in-missing",
          details: { message: row.booking_manager_whatsapp_opt_in
            ? "Booking manager WhatsApp reminder skipped because no phone number is available."
            : "Booking manager WhatsApp reminder skipped because explicit opt-in is missing." }
        });
      }
    }
    await query(
      `UPDATE booking_delivery_outbox
          SET delivery_status = 'skipped'
        WHERE booking_id = $1 AND event_type = 'driver_reminder_24h'
          AND recipient_type = 'driver' AND channel = 'whatsapp'
          AND delivery_status IN ('pending', 'failed')
          AND (NOT $2::boolean OR recipient_contact <> $3)`,
      [row.id, Boolean(row.driver_id && row.driver_whatsapp_opt_in && row.driver_whatsapp_phone), row.driver_whatsapp_phone || ""]
    );
    if (driverWhatsAppEnabled && row.driver_id && row.driver_whatsapp_opt_in && row.driver_whatsapp_phone) {
      await enqueueDelivery({
        bookingId: row.id,
        eventType: "driver_reminder_24h",
        recipientType: "driver",
        channel: "whatsapp",
        recipientName: row.driver_name || "Driver",
        recipientContact: row.driver_whatsapp_phone,
        payload,
        eventKey: scheduleEventKey(row.service_schedule_revision)
      });
      enqueued += 1;
    } else if (driverWhatsAppEnabled && row.driver_id && (!row.driver_whatsapp_opt_in || !row.driver_whatsapp_phone)) {
      await recordBookingIntegrationAlert({
        bookingId: row.id,
        alertType: row.driver_whatsapp_opt_in ? "driver-whatsapp-phone-missing" : "driver-whatsapp-opt-in-missing",
        details: { message: row.driver_whatsapp_opt_in
          ? "Driver 24-hour WhatsApp reminder skipped because no WhatsApp phone number is available."
          : "Driver 24-hour WhatsApp reminder skipped because explicit opt-in is missing." }
      });
    }
  }
  return enqueued;
}
