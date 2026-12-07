import { createHash, randomBytes } from "node:crypto";
import nodemailer from "nodemailer";
import { query, withTransaction } from "../database/connection";
import { getEmailMessagingSettings, getStoredEmailDeliveryConfig } from "./email-templates";
import { getBookingManagerCandidateByEmail, type BookingManagerCandidate } from "./new-bookings";
import { getOperatorBrandingSettings } from "./operator-branding";
import type { AirportFeeRecord } from "./airport-fees";
import type { PoiRecord } from "./poi-management";

export type WidgetJourneyDraft = {
  serviceDate: string;
  serviceTime: string;
  stops: {
    pickup: { kind: string; managedId: string; placeId: string; label: string; houseNameNumber: string };
    dropoff: { kind: string; managedId: string; placeId: string; label: string; houseNameNumber: string };
  };
  estimate: { minimum: string; maximum: string };
};

/** A managed airport or POI offered in the public fare checker. Fees, notes and other internal fields are deliberately left out. */
export type PublicManagedLocation = {
  kind: "airport" | "poi";
  id: string;
  name: string;
  category: string;
  sides: Record<"pickup" | "dropoff", { placeId: string; label: string }>;
};

export function publicManagedLocations(reference: { airports: AirportFeeRecord[]; pois: PoiRecord[] }): PublicManagedLocation[] {
  return [
    ...reference.airports.map((airport): PublicManagedLocation => ({
      kind: "airport",
      id: airport.id,
      name: airport.displayName,
      category: "",
      sides: {
        pickup: { placeId: airport.pickupPlaceId, label: airport.pickupLocationLabel },
        dropoff: { placeId: airport.dropoffPlaceId, label: airport.dropoffLocationLabel }
      }
    })),
    ...reference.pois.map((poi): PublicManagedLocation => ({
      kind: "poi",
      id: poi.id,
      name: poi.displayName,
      category: poi.category,
      sides: {
        pickup: { placeId: poi.placeId, label: poi.locationLabel },
        dropoff: { placeId: poi.placeId, label: poi.locationLabel }
      }
    }))
  ];
}

export type PublicBookingFlow = {
  id: string;
  journey: WidgetJourneyDraft;
  email: string | null;
  customer: BookingManagerCandidate | null;
  /** The submitted booking form, held until the customer has confirmed their email and reviewed it. */
  pendingSubmission: Record<string, unknown> | null;
};

const hash = (token: string) => createHash("sha256").update(token).digest("hex");
const newToken = () => randomBytes(32).toString("base64url");
const normalizeEmail = (email: string) => email.trim().toLowerCase();
const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
})[character] ?? character);

function rowJourney(value: unknown): WidgetJourneyDraft {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object") throw new Error("Stored public booking journey is invalid.");
  return parsed as WidgetJourneyDraft;
}

export async function createPublicBookingWidgetDraft(
  journey: WidgetJourneyDraft,
  ipAddress: string
): Promise<string> {
  const token = newToken();
  await query(
    `DELETE FROM public_booking_email_verifications
      WHERE expires_at <= CURRENT_TIMESTAMP
         OR consumed_at < CURRENT_TIMESTAMP - INTERVAL '1 hour'`
  );
  await query(
    `DELETE FROM public_booking_widget_drafts
      WHERE expires_at <= CURRENT_TIMESTAMP`
  );
  await query(
    `INSERT INTO public_booking_widget_drafts (widget_token_hash, journey, created_ip, expires_at)
     VALUES ($1, $2::jsonb, $3, CURRENT_TIMESTAMP + INTERVAL '1 hour')`,
    [hash(token), JSON.stringify(journey), ipAddress.slice(0, 100)]
  );
  return token;
}

/** The widget token is single-use and short-lived; it is not bound to an IP because anonymous drafts hold no account data. */
export async function beginPublicBookingFlow(widgetToken: string): Promise<string | null> {
  const sessionToken = newToken();
  const result = await query(
    `UPDATE public_booking_widget_drafts
        SET flow_token_hash = $2, started_at = CURRENT_TIMESTAMP
      WHERE widget_token_hash = $1
        AND started_at IS NULL
        AND expires_at > CURRENT_TIMESTAMP
      RETURNING id`,
    [hash(widgetToken), hash(sessionToken)]
  );
  return result.rowCount ? sessionToken : null;
}

export async function getPublicBookingFlow(sessionToken: string): Promise<PublicBookingFlow | null> {
  const result = await query<{
    id: string;
    journey: unknown;
    email: string | null;
    pending_submission: unknown;
  }>(
    `SELECT id, journey, email, pending_submission
       FROM public_booking_widget_drafts
      WHERE flow_token_hash = $1
        AND expires_at > CURRENT_TIMESTAMP`,
    [hash(sessionToken)]
  );
  const row = result.rows[0];
  if (!row) return null;
  const email = row.email ? normalizeEmail(row.email) : null;
  const customer = email ? await getBookingManagerCandidateByEmail(email) : null;
  return {
    id: row.id,
    journey: rowJourney(row.journey),
    email,
    customer,
    pendingSubmission: row.pending_submission ? rowObject(row.pending_submission) : null
  };
}

function rowObject(value: unknown): Record<string, unknown> {
  const parsed = typeof value === "string" ? JSON.parse(value) : value;
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) throw new Error("Stored public booking submission is invalid.");
  return parsed as Record<string, unknown>;
}

/** Keeps the submitted form on the verified-later draft. Returns false when the flow has expired or is unknown. */
export async function storePublicBookingSubmission(sessionToken: string, submission: Record<string, unknown>): Promise<boolean> {
  const result = await query(
    `UPDATE public_booking_widget_drafts
        SET pending_submission = $2::jsonb
      WHERE flow_token_hash = $1
        AND expires_at > CURRENT_TIMESTAMP`,
    [hash(sessionToken), JSON.stringify(submission)]
  );
  return Boolean(result.rowCount);
}

export async function sendPublicBookingVerification(
  sessionToken: string,
  emailInput: string,
  ipAddress: string,
  userAgent: string
): Promise<void> {
  const email = normalizeEmail(emailInput);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || email.length > 254) {
    throw new TypeError("Enter a valid email address.");
  }
  const flow = await getPublicBookingFlow(sessionToken);
  if (!flow || flow.email) throw new TypeError("This booking link has expired. Start again from the booking widget.");
  const limits = await query<{ email_count: number; ip_count: number }>(
    `SELECT
       COUNT(*) FILTER (WHERE email = $1)::int AS email_count,
       COUNT(*) FILTER (WHERE created_ip = $2)::int AS ip_count
       FROM public_booking_email_verifications
      WHERE created_at > CURRENT_TIMESTAMP - INTERVAL '10 minutes'`,
    [email, ipAddress.slice(0, 100)]
  );
  if (Number(limits.rows[0]?.email_count ?? 0) >= 3 || Number(limits.rows[0]?.ip_count ?? 0) >= 10) {
    throw new TypeError("Too many verification requests. Wait a few minutes and try again.");
  }

  const settings = await getEmailMessagingSettings();
  if (!settings.enabled || !settings.deliveryConfigured || !settings.deliveryTested) {
    throw new Error("Email delivery is not enabled and tested. Contact the booking operator.");
  }
  const config = await getStoredEmailDeliveryConfig(settings.deliveryMode);
  if (!config) throw new Error("Email delivery is not configured. Contact the booking operator.");
  let baseUrl: URL;
  try {
    baseUrl = new URL(String(process.env.APP_BASE_URL ?? "").trim());
  } catch {
    throw new Error("APP_BASE_URL must be configured before email verification can be sent.");
  }
  if (baseUrl.protocol !== "https:" && baseUrl.hostname !== "localhost" && baseUrl.hostname !== "127.0.0.1") {
    throw new Error("APP_BASE_URL must use HTTPS before email verification can be sent.");
  }

  const token = newToken();
  await query(
    `INSERT INTO public_booking_email_verifications
       (email, token_hash, expires_at, created_ip, user_agent, draft_id)
     VALUES ($1, $2, CURRENT_TIMESTAMP + INTERVAL '20 minutes', $3, $4, $5)`,
    [email, hash(token), ipAddress.slice(0, 100), userAgent.slice(0, 500), flow.id]
  );

  const verificationUrl = new URL(`/public-booking/verify/${encodeURIComponent(token)}`, baseUrl).toString();
  const branding = await getOperatorBrandingSettings();
  const operatorName = (branding?.operatorName || "the booking team").replace(/[\r\n]+/g, " ").slice(0, 100);
  const transporter = nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    ...(config.auth ? { auth: config.auth } : {}),
    connectionTimeout: 10_000,
    greetingTimeout: 10_000,
    socketTimeout: 20_000
  });
  try {
    await transporter.sendMail({
      from: config.from,
      to: email,
      subject: `Confirm your email for ${operatorName}`,
      text: `To continue your booking with ${operatorName}, confirm this email address using the secure link below. The link expires in 20 minutes.\n\n${verificationUrl}\n\nIf you did not request this, you can ignore this email.`,
      html: `<p>To continue your booking with ${escapeHtml(operatorName)}, confirm this email address using the secure link below. The link expires in 20 minutes.</p><p><a href="${escapeHtml(verificationUrl)}">Confirm email and continue</a></p><p>If you did not request this, you can ignore this email.</p>`
    });
  } catch (error) {
    await query("DELETE FROM public_booking_email_verifications WHERE token_hash = $1 AND consumed_at IS NULL", [hash(token)]);
    throw error;
  } finally {
    transporter.close();
  }
}

export async function getPublicBookingVerification(token: string): Promise<boolean> {
  const result = await query(
    `SELECT 1
       FROM public_booking_email_verifications v
       JOIN public_booking_widget_drafts d ON d.id = v.draft_id
      WHERE v.token_hash = $1
        AND v.consumed_at IS NULL
        AND v.expires_at > CURRENT_TIMESTAMP
        AND d.expires_at > CURRENT_TIMESTAMP`,
    [hash(token)]
  );
  return Boolean(result.rowCount);
}

export async function completePublicBookingVerification(token: string): Promise<string | null> {
  const sessionToken = newToken();
  const verification = await withTransaction(async (client) => {
    const result = await query<{ draft_id: string; email: string }>(
      `UPDATE public_booking_email_verifications
          SET consumed_at = CURRENT_TIMESTAMP
        WHERE token_hash = $1
          AND consumed_at IS NULL
          AND expires_at > CURRENT_TIMESTAMP
        RETURNING draft_id, email`,
      [hash(token)],
      client
    );
    const row = result.rows[0];
    if (!row?.draft_id) return null;
    await query(
      `UPDATE public_booking_email_verifications
          SET consumed_at = COALESCE(consumed_at, CURRENT_TIMESTAMP)
        WHERE draft_id = $1`,
      [row.draft_id],
      client
    );
    const updated = await query(
      `UPDATE public_booking_widget_drafts
          SET email = $2, flow_token_hash = $3
        WHERE id = $1
          AND expires_at > CURRENT_TIMESTAMP`,
      [row.draft_id, normalizeEmail(row.email), hash(sessionToken)],
      client
    );
    return updated.rowCount ? row : null;
  });
  return verification ? sessionToken : null;
}
