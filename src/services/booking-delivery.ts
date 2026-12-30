import { parsePhoneNumberFromString } from "libphonenumber-js";
import nodemailer from "nodemailer";
import { randomUUID } from "node:crypto";
import { query, withTransaction } from "../database/connection";
import { optionalActorUserId } from "./actor-reference";
import {
  getStoredEmailDeliveryConfig,
  getEmailDeliveryConfigFingerprint,
  getEmailMessagingSettings,
  getEmailTemplate,
  renderEmailTemplate,
  EMAIL_TEMPLATE_SAMPLE_VALUES,
  type EmailTemplateEvent,
  type EmailDeliveryConfig,
  type EmailDeliveryMode
} from "./email-templates";
import {
  isWhatsAppBookingEventType,
  loadSendableWhatsAppSettings,
  whatsAppTemplateParams,
  type SendableWhatsAppEventSetting,
  type WhatsAppBookingEventType
} from "./whatsapp-booking-notifications";
import { getOperatorBrandingSettings } from "./operator-branding";
import { sendBookingSmsForStatus, sendBookingSmsPaymentMissed, sendBookingSmsStatusCorrection } from "./firetext-sms";
import { buildDriverIcs } from "./driver-ics";
import { googleReviewEmail } from "./google-review-request";
import { buildOnlineRequestAlertMessage, type OnlineBookingRequestAlert } from "./online-booking-alert";
import {
  createPaidBookingReceiptAttachment,
  type PaymentReceiptAttachment
} from "./payment-receipt-pdf";

type DeliveryEvent = "payment_link" | "payment_paid" | "payment_cancelled" | "payment_missed" | "customer_reminder_24h" | "driver_reminder_24h" | "live_status"
  | "customer_welcome" | "booking_changed" | "google_review_request" | "driver_ics" | "online_request_alert"
  | WhatsAppBookingEventType;
type DeliveryChannel = "email" | "whatsapp" | "sms";

type DeliveryRow = {
  id: string;
  booking_id: string;
  event_type: DeliveryEvent;
  recipient_type: string;
  channel: DeliveryChannel;
  recipient_name: string;
  recipient_contact: string;
  payload: Record<string, unknown>;
  attempts: number;
  email_delivery_mode: EmailDeliveryMode;
};

function messageText(row: DeliveryRow): string {
  const payload = row.payload;
  const reference = String(payload.reference ?? "booking");
  if (row.event_type === "payment_link") {
    return `Payment is due for booking ${reference}. Pay securely using this link: ${String(payload.paymentUrl ?? "")}`;
  }
  if (row.event_type === "payment_paid") {
    return `Payment of ${String(payload.currency ?? "GBP")} ${String(payload.amount ?? "")} was received for booking ${reference}.`;
  }
  if (row.event_type === "payment_cancelled") {
    return `Booking ${reference} has been cancelled because payment was not received before the payment deadline. Contact the booking team if you need help.`;
  }
  if (row.event_type === "payment_missed") {
    return `Booking ${reference} has been cancelled because payment was not received. Please contact the operator if you would like to keep your booking.`;
  }
  if (row.event_type === "driver_reminder_24h") {
    return `Reminder: you are assigned to booking ${reference} on ${String(payload.serviceDateTime ?? "")}. Pickup: ${String(payload.pickup ?? "")}.`;
  }
  if (row.event_type === "live_status") {
    return `Booking ${reference} update: ${String(payload.status ?? "")}.`;
  }
  if (row.event_type === "booking_received") {
    return `We have received booking ${reference} for ${String(payload.serviceDateTime ?? "")}.`;
  }
  if (row.event_type === "customer_welcome") {
    return `Welcome to RideMatrix, ${String(payload.customerName ?? "customer")}. Booking ${reference} has been received.`;
  }
  if (row.event_type === "booking_changed") {
    return `Booking ${reference} has been updated:\n${String(payload.changes ?? "")}`;
  }
  if (row.event_type === "driver_assignment") {
    return `A driver has been assigned to booking ${reference}: ${String(payload.driverName ?? "")}. Driver phone: ${String(payload.driverPhoneNumber ?? "Not provided")}.`;
  }
  return `Reminder: booking ${reference} is scheduled for ${String(payload.serviceDateTime ?? "")}. Pickup: ${String(payload.pickup ?? "")}. Destination: ${String(payload.dropoff ?? "")}.`;
}

export function createSmtpTransport(config: EmailDeliveryConfig) {
  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.auth ? { auth: config.auth } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000
  });
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
  })[character] ?? character);
}

export function renderBookingEmailHtml(text: string, logoHtml: string): string {
  return `<div style="font-family:-apple-system,BlinkMacSystemFont,'Segoe UI','Helvetica Neue',Arial,sans-serif;font-size:16px;line-height:1.5;color:#222">${logoHtml}<p>${escapeHtml(text).replace(/\n/g, "<br>")}</p></div>`;
}

function operatorLogoUrl(branding: Awaited<ReturnType<typeof getOperatorBrandingSettings>>): string {
  if (!branding?.logoMimeType) return "";
  let base: URL;
  try {
    base = new URL(String(process.env.APP_BASE_URL ?? "").trim());
  } catch {
    throw new Error("APP_BASE_URL must be a public HTTPS URL to include the operator logo in email.");
  }
  if (base.protocol !== "https:") {
    throw new Error("APP_BASE_URL must be a public HTTPS URL to include the operator logo in email.");
  }
  return new URL("/operator/logo", base).toString();
}

function renderEmailBody(
  body: string,
  branding: Awaited<ReturnType<typeof getOperatorBrandingSettings>>,
  logoUrl: string
): { text: string; html: string } {
  const signature = [
    branding?.operatorName,
    branding?.contactEmail ? `Email: ${branding.contactEmail}` : "",
    branding?.contactPhone ? `Phone: ${branding.contactPhone}` : "",
    branding?.websiteUrl ? `Website: ${branding.websiteUrl}` : ""
  ].filter((value): value is string => Boolean(value));
  const text = [body, ...signature].filter(Boolean).join("\n\n");
  const logoHtml = logoUrl
    ? `<p><img src="${escapeHtml(logoUrl)}" alt="${escapeHtml(branding?.operatorName ?? "Operator logo")}" style="max-width:180px;max-height:80px"></p>`
    : "";
  return { text, html: renderBookingEmailHtml(text, logoHtml) };
}

export class EmailTemplateTestConfigurationError extends Error {}

export async function sendEmailTemplateTest(input: {
  eventType: EmailTemplateEvent;
  recipient: string;
}): Promise<void> {
  const recipient = input.recipient.trim();
  if (recipient.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(recipient)) {
    throw new TypeError("Enter a valid recipient email address.");
  }
  const settings = await getEmailMessagingSettings();
  if (!settings.deliveryConfigured || !settings.deliveryTested ||
      settings.verifiedDeliveryMode !== settings.deliveryMode) {
    throw new EmailTemplateTestConfigurationError("Configure and test the selected email delivery connection before sending a template test.");
  }
  const config = await getStoredEmailDeliveryConfig(settings.deliveryMode);
  if (!config) throw new EmailTemplateTestConfigurationError("The selected email delivery connection is not configured.");
  const template = await getEmailTemplate(input.eventType);
  if (!template) throw new Error(`Email template ${input.eventType} was not found.`);
  const branding = await getOperatorBrandingSettings();
  const logoUrl = operatorLogoUrl(branding);
  const values = {
    ...EMAIL_TEMPLATE_SAMPLE_VALUES,
    operatorName: branding?.operatorName ?? "",
    operatorEmail: branding?.contactEmail ?? "",
    operatorPhone: branding?.contactPhone ?? "",
    operatorWebsite: branding?.websiteUrl ?? "",
    operatorLogoUrl: logoUrl
  };
  const subject = renderEmailTemplate(template.subjectTemplate, values)
    .replace(/[\r\n]+/g, " ")
    .slice(0, 180);
  const body = renderEmailTemplate(template.bodyTemplate, values);
  const content = renderEmailBody(body, branding, logoUrl);
  const transporter = createSmtpTransport(config);
  try {
    await transporter.sendMail({
      from: config.from,
      to: recipient,
      subject,
      text: content.text,
      html: content.html,
      messageId: `<${randomUUID()}@ridematrix.local>`
    });
  } finally {
    transporter.close();
  }
}

async function sendGoogleReviewEmail(row: DeliveryRow): Promise<void> {
  const config = await getStoredEmailDeliveryConfig(row.email_delivery_mode);
  if (!config) throw new Error("E-mail delivery is not configured for the Google review request.");
  const { subject, text } = googleReviewEmail(String(row.payload.reference ?? ""), String(row.payload.reviewUrl ?? ""));
  const transporter = createSmtpTransport(config);
  try {
    await transporter.sendMail({ from: config.from, to: row.recipient_contact, subject, text, messageId: `<${row.id}@ridematrix.local>` });
  } finally {
    transporter.close();
  }
}

export async function sendBookingEmail(row: DeliveryRow): Promise<void> {
  const config = await getStoredEmailDeliveryConfig(row.email_delivery_mode);
  if (!config) {
    throw new Error(row.email_delivery_mode === "mailpit"
      ? "Mailpit SMTP is not configured. Configure its host and sender in Settings → Messaging → Email."
      : "SES SMTP is not configured. Configure its host, credentials, and sender in Settings → Messaging → Email.");
  }
  if (row.event_type === "online_request_alert") {
    const { subject, text } = buildOnlineRequestAlertMessage(row.payload as unknown as OnlineBookingRequestAlert);
    const transporter = createSmtpTransport(config);
    try {
      await transporter.sendMail({ from: config.from, to: row.recipient_contact, subject, text, messageId: `<${row.id}@ridematrix.local>` });
    } finally {
      transporter.close();
    }
    return;
  }
  const emailTemplate = row.event_type === "booking_received" || row.event_type === "booking_changed" ||
      row.event_type === "customer_welcome" || row.event_type === "payment_link" ||
      row.event_type === "payment_paid" || row.event_type === "payment_cancelled" || row.event_type === "payment_missed" ||
      row.event_type === "driver_assignment"
    ? await getEmailTemplate(row.event_type)
    : null;
  const branding = await getOperatorBrandingSettings();
  const logoUrl = operatorLogoUrl(branding);
  const templateValues = {
    payerName: row.recipient_name,
    ...row.payload,
    operatorName: branding?.operatorName ?? "",
    operatorEmail: branding?.contactEmail ?? "",
    operatorPhone: branding?.contactPhone ?? "",
    operatorWebsite: branding?.websiteUrl ?? "",
    operatorLogoUrl: logoUrl
  };
  const subject = emailTemplate
    ? renderEmailTemplate(emailTemplate.subjectTemplate, templateValues)
    : row.event_type === "payment_link"
      ? `Payment link for booking ${String(row.payload.reference ?? "")}`
      : row.event_type === "payment_paid"
        ? `Payment received for booking ${String(row.payload.reference ?? "")}`
        : row.event_type === "payment_cancelled"
          ? `Booking ${String(row.payload.reference ?? "")} cancelled`
        : row.event_type === "payment_missed"
          ? `Booking ${String(row.payload.reference ?? "")} cancelled - payment not received`
      : row.event_type === "driver_ics"
        ? `Journey calendar invitation: ${String(row.payload.reference ?? "")}`
      : row.event_type === "driver_reminder_24h"
        ? `Tomorrow's assigned journey: ${String(row.payload.reference ?? "")}`
        : row.event_type === "live_status"
          ? `Journey update: ${String(row.payload.reference ?? "")}`
          : `Journey reminder: ${String(row.payload.reference ?? "")}`;
  const renderedBody = emailTemplate
    ? renderEmailTemplate(emailTemplate.bodyTemplate, templateValues)
    : messageText(row);
  // Added after the template so that existing customised booking_received templates also carry the airport note.
  const airportNotice = row.event_type === "booking_received" && typeof row.payload.airportPickupNotice === "string"
    ? row.payload.airportPickupNotice
    : "";
  const body = airportNotice ? `${renderedBody}\n\n${airportNotice}` : renderedBody;
  const { text, html } = renderEmailBody(body, branding, logoUrl);
  const attachments = row.event_type === "driver_ics"
    ? [{
      filename: `${String(row.payload.reference ?? "journey")}.ics`,
      content: buildDriverIcs({
        reference: String(row.payload.reference ?? ""),
        serviceDate: String(row.payload.serviceDate ?? ""),
        serviceTime: String(row.payload.serviceTime ?? ""),
        pickup: String(row.payload.pickup ?? ""),
        dropoff: String(row.payload.dropoff ?? ""),
        passengerName: String(row.payload.passengerName ?? ""),
        flightNumber: typeof row.payload.flightNumber === "string" ? row.payload.flightNumber : null,
        dropoffFlightNumber: typeof row.payload.dropoffFlightNumber === "string" ? row.payload.dropoffFlightNumber : null,
        sequence: typeof row.payload.sequence === "number" ? row.payload.sequence : 0
      }),
      contentType: "text/calendar; charset=utf-8; method=PUBLISH"
    }]
    : await bookingEmailAttachments(row.event_type, row.booking_id);
  const transporter = createSmtpTransport(config);
  await transporter.sendMail({
    from: config.from,
    to: row.recipient_contact,
    subject: subject.replace(/[\r\n]+/g, " ").slice(0, 180),
    text,
    html,
    messageId: `<${row.id}@ridematrix.local>`,
    ...(attachments.length ? { attachments } : {})
  });
}

export async function bookingEmailAttachments(
  eventType: DeliveryEvent,
  bookingId: string,
  createReceipt: (id: string) => Promise<PaymentReceiptAttachment> = createPaidBookingReceiptAttachment
): Promise<PaymentReceiptAttachment[]> {
  return eventType === "payment_paid" ? [await createReceipt(bookingId)] : [];
}

export async function testEmailDeliveryConnection(mode: EmailDeliveryMode): Promise<string> {
  const config = await getStoredEmailDeliveryConfig(mode);
  if (!config) {
    throw new TypeError("Configure the selected SMTP connection before testing it.");
  }
  const transporter = createSmtpTransport(config);
  try {
    await transporter.verify();
  } finally {
    transporter.close();
  }
  return getEmailDeliveryConfigFingerprint(config);
}

export async function sendBookingWhatsApp(row: DeliveryRow, setting: SendableWhatsAppEventSetting): Promise<void> {
  const accessToken = String(process.env.WHATSAPP_ACCESS_TOKEN ?? "").trim();
  const phoneNumberId = String(process.env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  const apiVersion = String(process.env.WHATSAPP_API_VERSION ?? "").trim();
  if (!accessToken || !phoneNumberId || !apiVersion) {
    throw new Error("WhatsApp Business API is not configured. Set WHATSAPP_ACCESS_TOKEN, WHATSAPP_PHONE_NUMBER_ID, and WHATSAPP_API_VERSION.");
  }
  const phone = parsePhoneNumberFromString(row.recipient_contact);
  if (!phone?.isValid()) throw new TypeError("WhatsApp recipient must be a valid international phone number.");
  const branding = setting.includeOperatorDetails ? await getOperatorBrandingSettings() : null;
  const templateParams = whatsAppTemplateParams(setting.eventType, {
    ...row.payload,
    operatorName: branding?.operatorName,
    operatorEmail: branding?.contactEmail,
    operatorPhone: branding?.contactPhone,
    operatorWebsite: branding?.websiteUrl
  }, setting.includeOperatorDetails);
  const response = await fetch(`https://graph.facebook.com/${encodeURIComponent(apiVersion)}/${encodeURIComponent(phoneNumberId)}/messages`, {
    method: "POST",
    headers: {
      authorization: `Bearer ${accessToken}`,
      "content-type": "application/json"
    },
    body: JSON.stringify({
      messaging_product: "whatsapp",
      to: phone.number.replace("+", ""),
      type: "template",
      template: {
        name: setting.templateName,
        language: { code: setting.templateLanguage },
        ...(templateParams.length ? {
          components: [{
            type: "body",
            parameters: templateParams.map((text) => ({ type: "text", text }))
          }]
        } : {})
      }
    }),
    signal: AbortSignal.timeout(15_000)
  });
  if (!response.ok) {
    const body = await response.text();
    throw new Error(`WhatsApp API returned ${response.status}: ${body.slice(0, 1000)}`);
  }
}

export async function enqueueDelivery(input: {
  bookingId: string;
  eventType: DeliveryEvent;
  recipientType: "payer" | "lead_passenger" | "booking_manager" | "driver";
  channel: DeliveryChannel;
  recipientName: string;
  recipientContact: string;
  payload: Record<string, unknown>;
  availableAt?: Date;
  eventKey?: string;
  actorId?: string;
}): Promise<void> {
  if (!input.recipientContact.trim()) throw new TypeError("A delivery recipient contact is required.");
  await query(
    `INSERT INTO booking_delivery_outbox (
       id, booking_id, event_type, event_key, recipient_type, channel, recipient_name, recipient_contact,
       payload, available_at, created_by_account_id, created_by_user_id
     ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb,$10,$11,$12)
     ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
    [randomUUID(), input.bookingId, input.eventType, input.eventKey ?? "", input.recipientType, input.channel,
      input.recipientName.trim().slice(0, 200), input.recipientContact.trim().slice(0, 254),
      JSON.stringify(input.payload), (input.availableAt ?? new Date()).toISOString(),
      input.actorId ?? null, optionalActorUserId(input.actorId)]
  );
}

export async function recordBookingIntegrationAlert(input: {
  bookingId: string;
  alertType: string;
  details: Record<string, unknown>;
}): Promise<void> {
  await query(
    `INSERT INTO booking_integration_alerts (id, booking_id, alert_type, details)
     VALUES ($1,$2,$3,$4::jsonb)
     ON CONFLICT (booking_id, alert_type) DO NOTHING`,
    [randomUUID(), input.bookingId, input.alertType, JSON.stringify(input.details)]
  );
}

async function claimPendingMessages(limit: number): Promise<DeliveryRow[]> {
  return withTransaction(async (client) => {
    const result = await client.query<DeliveryRow>(
      `SELECT id, booking_id, event_type, recipient_type, channel, recipient_name,
              recipient_contact, payload, attempts,
              (SELECT delivery_mode FROM email_messaging_settings WHERE id = 1) AS email_delivery_mode
         FROM booking_delivery_outbox
        WHERE delivery_status IN ('pending', 'failed', 'sending')
          AND available_at <= CURRENT_TIMESTAMP
          AND (
            channel = 'whatsapp'
            OR (channel = 'sms' AND EXISTS (SELECT 1 FROM sms_settings WHERE id = 1 AND enabled = TRUE))
            OR (channel = 'email' AND EXISTS (
              SELECT 1 FROM email_messaging_settings WHERE id = 1 AND enabled = TRUE
            ))
          )
        ORDER BY available_at, created_at
        FOR UPDATE SKIP LOCKED
        LIMIT $1`,
      [limit]
    );
    if (!result.rows.length) return [];
    await client.query(
      `UPDATE booking_delivery_outbox
          SET delivery_status = 'sending', attempts = attempts + 1,
              available_at = CURRENT_TIMESTAMP + INTERVAL '2 minutes'
        WHERE id = ANY($1::text[])`,
      [result.rows.map((row) => row.id)]
    );
    return result.rows;
  });
}

function resolveWhatsAppSkipReason(
  row: DeliveryRow,
  settings: Map<WhatsAppBookingEventType, SendableWhatsAppEventSetting>
): string | null {
  if (!isWhatsAppBookingEventType(row.event_type)) return "Event has no WhatsApp notification configuration.";
  if (!settings.has(row.event_type)) return "WhatsApp notification is disabled or has no approved template configured.";
  return null;
}

export async function deliverPendingBookingMessages(limit = 50): Promise<number> {
  const rows = await claimPendingMessages(limit);
  const whatsappSettings = await loadSendableWhatsAppSettings();
  let delivered = 0;
  for (const row of rows) {
    try {
      if (row.channel === "email" && row.event_type === "google_review_request") {
        const reviewStatus = await query<{ status: string; archived_at: string | null }>(
          `SELECT status, archived_at FROM customer_bookings WHERE id = $1`,
          [row.booking_id]
        );
        const current = reviewStatus.rows[0];
        if (!current || current.archived_at || current.status === "Cancelled") {
          await query(
            `UPDATE booking_delivery_outbox
                SET delivery_status = 'skipped', last_error = 'Booking was cancelled or archived before the review request.'
              WHERE id = $1 AND delivery_status = 'sending'`,
            [row.id]
          );
          continue;
        }
        await sendGoogleReviewEmail(row);
      } else if (row.channel === "email") {
        await sendBookingEmail(row);
      } else if (row.channel === "sms") {
        const outcome = row.event_type === "payment_missed"
          ? await sendBookingSmsPaymentMissed({
            recipient: row.recipient_contact,
            reference: String(row.payload.reference ?? ""),
            operatorName: String(row.payload.operatorName ?? "")
          })
          : row.payload.correction === true
          ? await sendBookingSmsStatusCorrection({
            recipient: row.recipient_contact,
            customerName: String(row.payload.customerName ?? "there"),
            operatorName: String(row.payload.operatorName ?? "RideMatrix")
          })
          : await sendBookingSmsForStatus({
            bookingId: row.booking_id,
            status: String(row.payload.status ?? ""),
            recipient: row.recipient_contact,
            eta: String(row.payload.eta ?? "")
          });
        if (outcome.state === "skipped") {
          await query(
            `UPDATE booking_delivery_outbox
                SET delivery_status = 'skipped', last_error = $2
              WHERE id = $1 AND delivery_status = 'sending'`,
            [row.id, outcome.reason]
          );
          continue;
        }
      } else {
        const skipReason = resolveWhatsAppSkipReason(row, whatsappSettings);
        if (skipReason) {
          await query(
            `UPDATE booking_delivery_outbox
                SET delivery_status = 'skipped', last_error = $2
              WHERE id = $1 AND delivery_status = 'sending'`,
            [row.id, skipReason]
          );
          continue;
        }
        await sendBookingWhatsApp(row, whatsappSettings.get(row.event_type as WhatsAppBookingEventType)!);
      }
      await query(
        `UPDATE booking_delivery_outbox
            SET delivery_status = 'sent', sent_at = CURRENT_TIMESTAMP, last_error = NULL
          WHERE id = $1 AND delivery_status = 'sending'`,
        [row.id]
      );
      delivered += 1;
    } catch (error) {
      const message = error instanceof Error ? error.message : "Unknown delivery failure.";
      const retryMinutes = Math.min(60, 2 ** Math.min(row.attempts, 6));
      await query(
        `UPDATE booking_delivery_outbox
            SET delivery_status = 'failed', last_error = $2,
                available_at = CURRENT_TIMESTAMP + ($3 * INTERVAL '1 minute')
          WHERE id = $1 AND delivery_status = 'sending'`,
        [row.id, message.slice(0, 1000), retryMinutes]
      );
      await recordBookingIntegrationAlert({
        bookingId: row.booking_id,
        alertType: `${row.event_type}-${row.channel}-delivery-failed`,
        details: { message: message.slice(0, 1000), recipientType: row.recipient_type }
      });
      console.error(`[booking-delivery] Failed ${row.channel} delivery ${row.id}: ${message}`);
    }
  }
  return delivered;
}
