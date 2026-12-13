# Automated booking integrations

The application stores integration work durably in PostgreSQL. Run
`npm run bookings:integrations` from the application directory once per minute
with the production environment loaded. The job schedules payment links and
24-hour reminders, reconciles payment deadlines directly against Stripe,
synchronizes calendars, and delivers due outbox messages. It is safe to run on
more than one worker: Stripe requests use idempotency keys, outbox records are
unique, and message claims use PostgreSQL row locks.

## Stripe payments

Configure `APP_BASE_URL` as `https://app.ridematrix.uk` and
`STRIPE_CONFIG_ENCRYPTION_KEY` in the server environment.
All application, calendar callback, Stripe return and public booking
verification links use this single canonical origin. Generate the encryption
key with `openssl rand -base64 32` and keep it stable: Stripe credentials and
SMTP settings saved in Settings cannot be decrypted if this key is lost or
replaced. Enter test/live publishable keys, secret keys, and webhook signing
secrets at Settings → Payments → Stripe. In Stripe
Dashboard, create a webhook endpoint at
`https://<APP_BASE_URL>/webhooks/stripe` for
`checkout.session.completed`, `checkout.session.async_payment_succeeded`, and
`checkout.session.expired`, then paste its signing secret into the matching
mode in Settings. Test the connection before enabling payments; start in test
mode. Secret values are encrypted at rest and are never displayed again.
Disable Stripe and resolve outstanding payment sessions before changing mode or
credentials. Webhook signature verification uses the raw request body; do not
proxy this endpoint through a body-transforming middleware.

The payment link is generated from the saved GBP booking total after driver
assignment, due at pickup minus 24 hours (or immediately if that time has
passed). The payment deadline is pickup minus three hours. At the deadline the
job retrieves the Checkout Session from Stripe and expires an unpaid open
session before cancelling the booking. Bookings assigned less than three hours
before pickup have no automatic cancellation deadline.

## GoCardless Pay by Bank

Set `GOCARDLESS_ENVIRONMENT` (`sandbox` or `live`), `GOCARDLESS_ACCESS_TOKEN`
and `GOCARDLESS_WEBHOOK_SECRET` in the server environment. Create a webhook
endpoint at `https://<APP_BASE_URL>/webhooks/gocardless` in the matching
GoCardless dashboard and copy its signing secret into `GOCARDLESS_WEBHOOK_SECRET`.

The active provider for new payment links is stored in `payment_provider_settings`
(`stripe` by default). Bookings already linked to a provider keep routing by their
stored link columns, so switching provider never reroutes an open link. Fare
changes, payment method changes and service time changes release the current link
through `releaseBookingPaymentLink`; a GoCardless billing request that is already
authorised blocks the change.

The endpoint verifies the `Webhook-Signature` header (HMAC-SHA256 of the raw
body). For `payments` events with action `confirmed` or `failed`, the payment is
fetched from the GoCardless API and matched to the booking through
`metadata.booking_id`. Confirmed payments must equal the saved GBP booking
total; otherwise a `gocardless-payment-amount-mismatch` integration alert is
raised and the booking is left unchanged.

## Email and WhatsApp

Configure both production SES SMTP and sandbox Mailpit directly in Settings →
Messaging → Email. SMTP credentials are encrypted at rest with the existing
`STRIPE_CONFIG_ENCRYPTION_KEY`; secret values are never displayed again. Save
the selected provider settings and test the connection before switching email
on. The test only verifies the SMTP connection and does not send a message.
Mailpit must already be running and reachable from the web container, normally
on port `1025`. The sandbox accepts only an internal service hostname (single
label, `.local`, or `.internal`) or a private IP, and must only point to an
internal Mailpit instance.
No SES account is needed to test with Mailpit. Legacy `SES_SMTP_*` and
`MAILPIT_SMTP_*` environment values remain fallbacks for deployments that have
not yet saved settings in the admin UI.

Email delivery is switched on separately in Settings → Messaging → Email.
Booking confirmation, driver-assignment, payment link, payment confirmation,
and non-payment cancellation messages use editable plain-text templates at
Settings → Messaging → Email → Templates.
Email delivery remains queued while the global email switch is off.
Administrators and dispatchers can also manually queue a booking confirmation,
an active Stripe payment link, or a driver-assignment notice from the booking
detail. Confirmations and driver-assignment notices go to the lead passenger;
payment links go only to the payer. A resend uses a unique outbox key and records
the requesting staff account. Payment links are re-sent only while the existing
Stripe Checkout Session is open and unpaid; no replacement session is created.

Set `WHATSAPP_ACCESS_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, and `WHATSAPP_API_VERSION`
in the server environment only; they are never shown in the UI or logs. Approved
Meta template names and languages are configured per event in Settings →
Messaging → WhatsApp → Booking Notifications. Each notification is disabled by
default, and a disabled or unconfigured event never sends. Template text is
managed in WhatsApp Manager. Template body parameters are passed in this order:

- Manual booking confirmation: booking reference, local service date/time,
  pickup, destination.
- Manual payment link: booking reference, payment URL, amount, currency.
- Manual driver assignment: booking reference, local service date/time, driver
  name, vehicle registration.
- Booking received, under availability review, accepted, customer reminder:
  booking reference, local service date/time, pickup, destination.
- Driver reminder: booking reference, local service date/time, pickup.
- Driver status update: booking reference, status.

Lifecycle WhatsApp messages go only to the lead passenger, and each status sends
at most once per booking. WhatsApp is only queued when the contact has explicitly
opted in. Missing consent or contact details create a booking integration alert
and do not block the booking or driver assignment. Email reminders go to the lead passenger and,
when requested, the booking manager unless the manager is also the lead
passenger.

## Calendars

Configure the shared dispatch calendar in System Settings → Booking
Integrations. Enter the Microsoft Entra tenant ID, application (client) ID,
client secret, mailbox user, and calendar ID. The client secret is encrypted
with `STRIPE_CONFIG_ENCRYPTION_KEY` and is never displayed after saving. Save
the credentials, test the application and calendar access, then explicitly
enable synchronization. The Entra app needs the Microsoft Graph application
permission `Calendars.ReadWrite` with admin consent and access to the selected
mailbox. The connection test verifies the app token and access to the selected
calendar; it does not create a test event.

Existing deployments may continue to use the server environment variables
`M365_TENANT_ID`, `M365_CLIENT_ID`, `M365_CLIENT_SECRET`,
`M365_CALENDAR_USER`, and `M365_CALENDAR_ID` until credentials are saved in
System Settings. Saved settings take precedence over these environment
fallbacks and remain disabled until successfully tested and enabled.

Google driver calendar is configured in System Settings → Booking Integrations →
**Google Calendar for drivers**: paste the OAuth client ID and secret, then turn it
on. The client secret is encrypted with `STRIPE_CONFIG_ENCRYPTION_KEY`, the same key
used for other saved credentials. Register the callback URL shown on that page
(`https://<APP_BASE_URL>/driver/calendar/callback/google`) in Google Cloud. Microsoft
driver OAuth still uses `M365_DRIVER_CLIENT_ID` / `M365_DRIVER_CLIENT_SECRET` and
`M365_TENANT_ID`, and the callback `https://<APP_BASE_URL>/driver/calendar/callback/microsoft`.
Drivers connect or disconnect their own account from the **Calendar** panel on their
profile page (`/driver`). Only providers that are enabled are offered. A revoked provider grant does
not block disconnecting; events that could not be removed are marked failed for
review. If a driver deletes an event in Google Calendar, the next sync recreates it.
OAuth tokens are encrypted at rest with `CALENDAR_TOKEN_ENCRYPTION_KEY` when it is set
(32 random bytes, base64), otherwise with `STRIPE_CONFIG_ENCRYPTION_KEY`.

Calendar events are refreshed by the scheduled job. The current event window
uses the local service time and a one-hour event duration. Assignment changes
move the driver event; cancellation, completion, no-show, and archiving remove
active external events. Admins can open the internal booking calendar from the
Bookings quick links or the Calendar link on the bookings page; drivers see
their own assigned journeys.

## Online booking advance notice

System Settings stores a 6-, 12-, or 24-hour minimum, defaulting to 12 hours.
The public booking widget and booking flow enforce this minimum for estimates
and booking submissions; dispatcher-created bookings are not restricted.

## Embedding the public booking widget

The full public booking form starts at `https://app.ridematrix.uk/booking`.
The optional responsive widget remains available at
`https://app.ridematrix.uk/booking-widget`. The embed code is available in
**System Settings → Web → Booking widget**. The loader script renders the widget
directly in your page (no iframe), so it follows your site's fonts and layout.
The parent container controls its width:

```html
<div id="ridematrix-booking-widget" style="width: 100%; max-width: 34rem"></div>
<script
  src="https://app.ridematrix.uk/js/booking-widget-embed.js"
  data-target="ridematrix-booking-widget"
></script>
```

Partner sites must be listed in `BOOKING_WIDGET_ALLOWED_ORIGINS` (comma-separated
`https://` origins) so the browser may call `/public-booking/widget/quote` and
`/booking-widget?fragment=1`. Requests from other origins are not allowed. The
widget asks for pickup, drop-off, date, and time, then displays an
indicative price range across active vehicle categories. Managed airports and
POIs are listed first in the suggestions, and their fees apply to the estimate.
Selecting **Book Now** opens the first-party email verification step. A customer is matched to an
active record only after confirming ownership of the email address; guest
records are created only when the booking request is submitted.

The loader requests the widget stylesheet and script with a version derived from
the markup it receives. After a deployment, an embedded copy therefore loads the
matching assets even if an older script is cached; partner sites need no change.
