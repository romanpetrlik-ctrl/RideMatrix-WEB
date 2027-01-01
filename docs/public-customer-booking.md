# Public customer booking

The application is served from `https://app.ridematrix.uk`. Its root page is a
public hub linking to `/login`, `/booking`, `/helpdesk`, and `/main-website`.
The `/login` route sends signed-in users to their available workspace. The
`/booking` route starts email verification and then opens the full public
booking form; it does not send customers through the estimate widget. Legacy
`login.ridematrix.uk`, `booking.ridematrix.uk`, and
`bookings.ridematrix.uk` addresses redirect to the application host.
Set `APP_BASE_URL=https://app.ridematrix.uk` so sign-in, booking verification,
Stripe return, and calendar callback links remain on the canonical host.

The optional embeddable widget remains available at `/booking-widget`. It asks
for pickup, drop-off, date, and time and shows an indicative price range across
active vehicle categories. Pickup and drop-off suggestions list every managed
airport that is not archived and every managed POI that is not deleted, before
the Google address suggestions. Choosing a managed location applies its airport
or POI fee and location discounts, as New Booking does. It does not expose a
customer-specific discount before email ownership is confirmed.

Selecting **Book Now** opens the first-party email step. The customer enters an
email address and confirms it with a single-use link that expires after 20
minutes. The response is the same whether or not a matching customer exists.
After verification, an eligible active customer is matched by the verified
email and their contact details are prefilled. The public form does not update
that customer's stored profile. If there is no eligible match, the customer
continues as a guest.

The full form calculates a fresh server-side quote using the chosen vehicle
category and, when matched, the existing customer's discount. A guest customer
record is created only when the booking request is submitted; its verified
email is stored on the customer record for future recognition. Public
submissions do not create login accounts. A new customer with an email address
receives the `customer_welcome` email once, queued with their first booking
(see `docs/email-templates.md`). Booking
notifications use WEB's existing delivery outbox and require Email messaging
to be enabled and tested in Settings → Messaging → Email.

The booking starts in `New`, and the confirmation states that availability is
being checked. Customer identity is derived from the verified server-side flow,
never from a submitted customer ID or unverified email.
