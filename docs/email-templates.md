# Customer email templates

Templates are edited in Settings → Messaging → Email → Templates. Events: `booking_received`, `booking_changed`,
`customer_welcome`, `airport_info`, `payment_link`, `payment_paid`, `payment_cancelled`, `payment_missed`,
`driver_assignment`. Variables are listed in the editor; click one to copy it (and, once you have clicked into the
subject or body, insert it at the cursor).

## Markup

- `[[button:Label|https://example.com]]` renders a call-to-action button in the HTML email. The plain-text version
  shows `Label: https://example.com`. Use it in the body only. The URL must be `http(s)`; an empty URL (for example
  an unset `{{paymentUrl}}`) drops the button.
- Any other URL is turned into a clickable link; long URLs are shortened on display.
- Everything else is plain text with line breaks. All values are HTML-escaped; user data can never create links or
  buttons because the markup is parsed before variables are substituted.
- Every email is sent as multipart: a branded HTML card (logo, operator name, contact footer) plus a plain-text
  alternative with the raw links.

## Welcome email (`customer_welcome`)

Queued once per customer (`customers.welcome_email_queued_at`) when a booking is created for a customer that has an
email address (public booking, dispatcher New Booking, portal). The outbox is booking-scoped, so a customer created
without a booking, or without an email, receives it with the first booking created once an email exists. Customers that
existed before migration 0093 are treated as already welcomed. Aggregator imports never send it.

## Airport information email (`airport_info`)

Sent in addition to the booking confirmation when a booking's pick-up is an airport. It links the airport's
information page (`{{airportInfoUrl}}`, set per airport in Settings → Toll fees → Airports, falling back to
`https://romanairporttransfers.co.uk/at-the-airport/`). It is idempotent per booking and airport.

Existing operators that never customised a default template receive the new defaults through migrations 0092–0094;
customised templates are never overwritten.
