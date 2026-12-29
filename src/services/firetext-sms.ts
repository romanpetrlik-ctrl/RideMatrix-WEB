import type { PoolClient } from "pg";
import { assertActorUserId, resolveActorLabel } from "./actor-reference";
import { randomUUID } from "node:crypto";
import { parsePhoneNumberFromString } from "libphonenumber-js";
import { query, withTransaction } from "../database/connection";
import { recordAuditEvent } from "./audit-log";
import { BOOKING_LIVE_STATUSES } from "./booking-dashboard";
import {
  decryptIntegrationConfig,
  encryptIntegrationConfig,
  integrationConfigEncryptionKey,
  type EncryptedConfiguration
} from "./integration-config-crypto";

export const SMS_MAX_LENGTH = 160;
export const SMS_TEMPLATE_PLACEHOLDERS = ["reference", "status", "pickup", "dropoff", "serviceDateTime", "eta"] as const;
const SMS_SAMPLE_VALUES: Record<(typeof SMS_TEMPLATE_PLACEHOLDERS)[number], string> = {
  reference: "RMB-000001",
  status: "Arrived at pickup",
  pickup: "Heathrow Airport T5",
  dropoff: "BH25 0TD",
  serviceDateTime: "20-09-2099 22:45",
  eta: "14:52"
};
const FIRETEXT_SEND_URL = "https://www.firetext.co.uk/api/sendsms";

export type SmsStatusSetting = { status: string; enabled: boolean; template: string };
export type SmsSettingsView = {
  enabled: boolean;
  sender: string;
  hasApiKey: boolean;
  statuses: SmsStatusSetting[];
  updatedAt: string | null;
  updatedByLabel: string | null;
};

/** Replaces {{placeholders}} with values. Unknown placeholders are rejected so typos never reach passengers. */
export function renderSmsTemplate(template: string, values: Record<string, string>): string {
  return template.replace(/{{(\w+)}}/g, (_match, name: string) => {
    if (!(name in values)) throw new TypeError(`Unknown SMS placeholder: {{${name}}}.`);
    return values[name];
  });
}

/** Validates a template with sample values; the rendered text must fit one 160-character SMS. */
export function validateSmsTemplate(template: string): string {
  const trimmed = template.trim();
  if (!trimmed) throw new TypeError("Enter a message template.");
  const rendered = renderSmsTemplate(trimmed, SMS_SAMPLE_VALUES);
  if (rendered.length > SMS_MAX_LENGTH) {
    throw new TypeError(`Message must be at most ${SMS_MAX_LENGTH} characters (currently ${rendered.length}).`);
  }
  return trimmed;
}

export const SMS_STATUS_CORRECTION_TEMPLATE = "{{operatorName}}: Hi {{customerName}}, we apologise for the SMS sent to you in previous booking status - it was sent by mistake. Please ignore it.";

/** Queues the apology sent when a dispatcher resets a journey status by mistake. Needs SMS enabled and a mobile number. */
export async function enqueueSmsStatusCorrection(client: PoolClient, input: {
  bookingId: string;
  eventKey: string;
  availableAt: string;
  phone: string | null;
  customerName: string;
  operatorName: string;
}): Promise<boolean> {
  const recipient = smsRecipientNumber(input.phone);
  if (!recipient) return false;
  const settings = await client.query<{ enabled: boolean }>(`SELECT enabled FROM sms_settings WHERE id = 1`);
  if (!settings.rows[0]?.enabled) return false;
  const inserted = await client.query(
    `INSERT INTO booking_delivery_outbox (
       id, booking_id, event_type, event_key, recipient_type, channel,
       recipient_name, recipient_contact, payload, available_at
     ) VALUES ($1,$2,'live_status',$3,'lead_passenger','sms','Lead passenger',$4,$5::jsonb,$6)
     ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
    [randomUUID(), input.bookingId, input.eventKey, recipient,
      JSON.stringify({ correction: true, customerName: input.customerName, operatorName: input.operatorName }), input.availableAt]
  );
  return (inserted.rowCount ?? 0) > 0;
}

/** Sends the status correction apology. Returns the same outcome shape as sendBookingSmsForStatus. */
export async function sendBookingSmsStatusCorrection(input: {
  recipient: string;
  customerName: string;
  operatorName: string;
}): Promise<{ state: "sent" } | { state: "skipped"; reason: string }> {
  const settings = await query<{ enabled: boolean; sender: string }>(`SELECT enabled, sender FROM sms_settings WHERE id = 1`);
  if (!settings.rows[0]?.enabled) return { state: "skipped", reason: "SMS is disabled." };
  const message = renderSmsTemplate(SMS_STATUS_CORRECTION_TEMPLATE, {
    operatorName: input.operatorName,
    customerName: input.customerName
  });
  if (message.length > SMS_MAX_LENGTH) throw new TypeError(`Status correction SMS is ${message.length} characters; the limit is ${SMS_MAX_LENGTH}.`);
  const apiKey = await getFiretextApiKey();
  if (!apiKey) throw new Error("SMS is enabled but no Firetext API key is saved.");
  await sendFiretextSms({ apiKey, from: settings.rows[0].sender, to: input.recipient, message });
  return { state: "sent" };
}

/** Builds the missed-payment SMS; the operator signature is dropped when it would push the text over one SMS. */
export function buildPaymentMissedSms(input: { reference: string; cancellationTime: string; operatorName: string }): string {
  const core = `Payment for booking ${input.reference} was missed. Per our T&Cs it will be cancelled automatically at ${input.cancellationTime} unless paid.`;
  const signed = input.operatorName.trim() ? `${input.operatorName.trim()}: ${core}` : core;
  return signed.length <= SMS_MAX_LENGTH ? signed : core;
}

/** Sends the missed-payment SMS queued in the outbox. Same outcome shape as sendBookingSmsForStatus. */
export async function sendBookingSmsPaymentMissed(input: {
  recipient: string;
  reference: string;
  cancellationTime: string;
  operatorName: string;
}): Promise<{ state: "sent" } | { state: "skipped"; reason: string }> {
  const settings = await query<{ enabled: boolean; sender: string }>(`SELECT enabled, sender FROM sms_settings WHERE id = 1`);
  if (!settings.rows[0]?.enabled) return { state: "skipped", reason: "SMS is disabled." };
  const message = buildPaymentMissedSms(input);
  if (message.length > SMS_MAX_LENGTH) throw new TypeError(`Missed-payment SMS is ${message.length} characters; the limit is ${SMS_MAX_LENGTH}.`);
  const apiKey = await getFiretextApiKey();
  if (!apiKey) throw new Error("SMS is enabled but no Firetext API key is saved.");
  await sendFiretextSms({ apiKey, from: settings.rows[0].sender, to: input.recipient, message });
  return { state: "sent" };
}

/** Returns an E.164 UK mobile number without the leading "+", as Firetext expects, or null when not a mobile. */
export function smsRecipientNumber(value: string | null | undefined): string | null {
  const text = String(value ?? "").trim();
  if (!text) return null;
  const parsed = parsePhoneNumberFromString(text, "GB");
  if (!parsed || !parsed.isValid() || parsed.getType() !== "MOBILE") return null;
  return parsed.number.replace(/^\+/, "");
}

export function validateSmsSender(value: string): string {
  const sender = value.trim();
  if (!/^[A-Za-z0-9 ]{1,11}$/.test(sender)) {
    throw new TypeError("Sender name must be 1–11 letters, digits or spaces.");
  }
  return sender;
}

export async function getSmsSettings(): Promise<SmsSettingsView> {
  const settings = await query<{
    enabled: boolean;
    sender: string;
    api_key_config: EncryptedConfiguration | null;
    updated_at: string;
    updated_by_user_id: string | null;
    updated_by_email: string | null;
  }>(`SELECT enabled, sender, api_key_config, updated_at, updated_by_user_id, updated_by_email FROM sms_settings WHERE id = 1`);
  const statuses = await query<{ status: string; enabled: boolean; message_template: string }>(
    `SELECT status, enabled, message_template FROM sms_live_status_settings`
  );
  const row = settings.rows[0];
  const byStatus = new Map(statuses.rows.map((item) => [item.status, item]));
  return {
    enabled: Boolean(row?.enabled),
    sender: row?.sender ?? "RideMatrix",
    hasApiKey: Boolean(row?.api_key_config),
    statuses: BOOKING_LIVE_STATUSES.map((status) => {
      const item = byStatus.get(status);
      return { status, enabled: Boolean(item?.enabled), template: item?.message_template ?? "" };
    }),
    updatedAt: row?.updated_at ?? null,
    updatedByLabel: row && (row.updated_by_user_id || row.updated_by_email)
      ? await resolveActorLabel({ userId: row.updated_by_user_id, legacyEmail: row.updated_by_email })
      : null
  };
}

export async function saveSmsSettings(input: {
  enabled: boolean;
  sender: string;
  apiKey: string;
  statuses: SmsStatusSetting[];
  actorId: string;
  actorUserId: string;
}): Promise<void> {
  const sender = validateSmsSender(input.sender);
  const statuses = input.statuses.map((item) => {
    if (!(BOOKING_LIVE_STATUSES as readonly string[]).includes(item.status)) {
      throw new TypeError(`Unknown journey status: ${item.status}.`);
    }
    return { status: item.status, enabled: item.enabled, template: validateSmsTemplate(item.template) };
  });
  const newKey = input.apiKey.trim();
  const existing = await query<{ api_key_config: EncryptedConfiguration | null }>(
    `SELECT api_key_config FROM sms_settings WHERE id = 1`
  );
  const keyConfig = newKey
    ? encryptIntegrationConfig(newKey, integrationConfigEncryptionKey())
    : existing.rows[0]?.api_key_config ?? null;
  if (input.enabled && !keyConfig) throw new TypeError("Enter the Firetext API key before enabling SMS.");

  await query(
    `UPDATE sms_settings
        SET enabled = $1, sender = $2, api_key_config = $3::jsonb,
            updated_at = CURRENT_TIMESTAMP, updated_by_account_id = $4, updated_by_user_id = $5
      WHERE id = 1`,
    [input.enabled, sender, keyConfig ? JSON.stringify(keyConfig) : null, input.actorId, assertActorUserId(input.actorUserId)]
  );
  for (const item of statuses) {
    await query(
      `UPDATE sms_live_status_settings SET enabled = $2, message_template = $3 WHERE status = $1`,
      [item.status, item.enabled, item.template]
    );
  }
  await withTransaction((client) => recordAuditEvent(client, {
    category: "system",
    eventType: "sms_settings_saved",
    summary: `SMS settings saved: ${input.enabled ? "enabled" : "disabled"}, sender ${sender}${newKey ? ", API key replaced" : ""}`,
    actorUserId: input.actorUserId
  }));
}

async function getFiretextApiKey(): Promise<string | null> {
  const result = await query<{ api_key_config: EncryptedConfiguration | null }>(
    `SELECT api_key_config FROM sms_settings WHERE id = 1`
  );
  const config = result.rows[0]?.api_key_config;
  return config ? decryptIntegrationConfig(config, integrationConfigEncryptionKey()) : null;
}

/** Sends one SMS through Firetext. Returns the Firetext message ID from the X-Message response header. */
export async function sendFiretextSms(
  input: { apiKey: string; from: string; to: string; message: string },
  fetchImpl: typeof fetch = fetch
): Promise<string> {
  if (input.message.length > SMS_MAX_LENGTH) throw new TypeError("SMS text exceeds 160 characters.");
  const response = await fetchImpl(FIRETEXT_SEND_URL, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ apiKey: input.apiKey, from: input.from, to: input.to, message: input.message }),
    signal: AbortSignal.timeout(15_000)
  });
  const messageId = response.headers.get("X-Message");
  if (!response.ok || !messageId) {
    // The response body can echo request data, so only the status code is reported.
    throw new Error(`Firetext did not accept the SMS (HTTP ${response.status}).`);
  }
  return messageId;
}

export async function sendTestSms(to: string): Promise<string> {
  const number = smsRecipientNumber(to);
  if (!number) throw new TypeError("Enter a valid UK mobile number for the test.");
  const apiKey = await getFiretextApiKey();
  if (!apiKey) throw new TypeError("Save the Firetext API key before sending a test.");
  const settings = await query<{ sender: string }>(`SELECT sender FROM sms_settings WHERE id = 1`);
  return sendFiretextSms({ apiKey, from: settings.rows[0]?.sender ?? "RideMatrix", to: number, message: "RideMatrix SMS test: the connection works." });
}

/** Queues a passenger SMS for a live status change inside the caller's transaction. */
export async function enqueueSmsLiveStatus(client: PoolClient, input: {
  bookingId: string;
  status: string;
  eventKey: string;
  availableAt: string;
  phone: string | null;
  eta?: string;
}): Promise<boolean> {
  const recipient = smsRecipientNumber(input.phone);
  if (!recipient) return false;
  const result = await client.query<{ sms_enabled: boolean; status_enabled: boolean }>(
    `SELECT s.enabled AS sms_enabled, l.enabled AS status_enabled
       FROM sms_settings s
       JOIN sms_live_status_settings l ON l.status = $1
      WHERE s.id = 1`,
    [input.status]
  );
  const row = result.rows[0];
  if (!row?.sms_enabled || !row.status_enabled) return false;
  const inserted = await client.query(
    `INSERT INTO booking_delivery_outbox (
       id, booking_id, event_type, event_key, recipient_type, channel,
       recipient_name, recipient_contact, payload, available_at
     ) VALUES ($1,$2,'live_status',$3,'lead_passenger','sms','Lead passenger',$4,$5::jsonb,$6)
     ON CONFLICT (booking_id, event_type, event_key, recipient_type, channel, recipient_contact) DO NOTHING`,
    [randomUUID(), input.bookingId, input.eventKey, recipient, JSON.stringify({ status: input.status, eta: input.eta ?? "" }), input.availableAt]
  );
  return (inserted.rowCount ?? 0) > 0;
}

/**
 * Builds and sends the SMS for one queued live-status row. Returns "skipped" with a reason when SMS or the status
 * is switched off by the time the worker runs. The text is never truncated: an over-long message throws instead.
 */
export async function sendBookingSmsForStatus(input: {
  bookingId: string;
  status: string;
  recipient: string;
  eta?: string;
}): Promise<{ state: "sent" } | { state: "skipped"; reason: string }> {
  const settings = await query<{ enabled: boolean; sender: string }>(`SELECT enabled, sender FROM sms_settings WHERE id = 1`);
  if (!settings.rows[0]?.enabled) return { state: "skipped", reason: "SMS is disabled." };
  const status = await query<{ enabled: boolean; message_template: string }>(
    `SELECT enabled, message_template FROM sms_live_status_settings WHERE status = $1`,
    [input.status]
  );
  if (!status.rows[0]?.enabled) return { state: "skipped", reason: "SMS for this journey status is disabled." };
  const booking = await query<{ reference: string; pickup: string; dropoff: string; service_date: string; service_time: string | null }>(
    `SELECT reference, pickup, dropoff, service_date, service_time FROM customer_bookings WHERE id = $1`,
    [input.bookingId]
  );
  const row = booking.rows[0];
  if (!row) return { state: "skipped", reason: "Booking no longer exists." };
  const message = renderSmsTemplate(status.rows[0].message_template, {
    reference: row.reference,
    status: input.status,
    pickup: row.pickup,
    dropoff: row.dropoff,
    serviceDateTime: `${row.service_date}${row.service_time ? ` ${row.service_time.slice(0, 5)}` : ""}`,
    eta: input.eta || "shortly"
  });
  if (message.length > SMS_MAX_LENGTH) throw new TypeError(`SMS for booking ${row.reference} is ${message.length} characters; the limit is ${SMS_MAX_LENGTH}.`);
  const apiKey = await getFiretextApiKey();
  if (!apiKey) throw new Error("SMS is enabled but no Firetext API key is saved.");
  await sendFiretextSms({ apiKey, from: settings.rows[0].sender, to: input.recipient, message });
  return { state: "sent" };
}
