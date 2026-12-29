import { query } from "../database/connection";
import { assertActorUserId } from "./actor-reference";
import {
  cancelGoCardlessBillingRequest,
  getGoCardlessBillingRequestStatus,
  gocardlessConfigured,
  sendGoCardlessPaymentLink
} from "./gocardless-bookings";
import {
  expireBookingCheckoutSession,
  retrieveBookingCheckoutSession,
  sendBookingPaymentLink as sendStripePaymentLink
} from "./stripe-bookings";
import { getStripeSettingsSummary } from "./stripe-settings";

export type PaymentProvider = "stripe" | "gocardless";

export async function getActivePaymentProvider(): Promise<PaymentProvider> {
  const result = await query<{ provider: string }>("SELECT provider FROM payment_provider_settings WHERE id = 1");
  return result.rows[0]?.provider === "gocardless" ? "gocardless" : "stripe";
}

export async function setActivePaymentProvider(provider: PaymentProvider, actorUserId: string): Promise<void> {
  if (provider !== "stripe" && provider !== "gocardless") throw new TypeError("Unknown payment provider.");
  await query(
    `UPDATE payment_provider_settings SET provider = $1, updated_by_user_id = $2, updated_at = CURRENT_TIMESTAMP WHERE id = 1`,
    [provider, assertActorUserId(actorUserId)]
  );
}

export async function paymentLinksAvailable(): Promise<boolean> {
  if ((await getActivePaymentProvider()) === "gocardless") return gocardlessConfigured();
  return (await getStripeSettingsSummary()).enabled;
}

export async function sendBookingPaymentLink(input: {
  bookingId: string;
  now?: Date;
}): Promise<"sent" | "not-due" | "not-payable"> {
  return (await getActivePaymentProvider()) === "gocardless"
    ? sendGoCardlessPaymentLink(input)
    : sendStripePaymentLink(input);
}

/**
 * Expires or cancels the payment link currently attached to a booking. Returns false when the customer has already
 * paid or authorised it, in which case the link must not be replaced.
 */
export async function releaseBookingPaymentLink(link: {
  stripeSessionId: string | null;
  gocardlessBillingRequestId: string | null;
}): Promise<boolean> {
  if (link.stripeSessionId) {
    const session = await retrieveBookingCheckoutSession(link.stripeSessionId);
    if (session.status === "complete" || session.payment_status === "paid") return false;
    if (session.status === "open") await expireBookingCheckoutSession(link.stripeSessionId);
  }
  if (link.gocardlessBillingRequestId) {
    const status = await getGoCardlessBillingRequestStatus(link.gocardlessBillingRequestId);
    if (status === "fulfilled") return false;
    if (status !== "cancelled") await cancelGoCardlessBillingRequest(link.gocardlessBillingRequestId);
  }
  return true;
}
