# Public customer booking

The anonymous public booking widget is available at
`https://booking.ridematrix.uk/` and `https://booking.ridematrix.uk/booking-widget`.
Staff and customer sign-in starts at `https://login.ridematrix.uk/` or
`https://login.ridematrix.uk/access`. The reserved `app.ridematrix.uk` host does
not serve RideMatrix application pages. The widget asks for pickup, drop-off,
date, and time, verifies the selected UK addresses, and shows an indicative
price range across active vehicle categories. It does not expose a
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
submissions do not create login accounts or send welcome emails. Booking
notifications use WEB's existing delivery outbox and require Email messaging
to be enabled and tested in Settings → Messaging → Email.

The booking starts in `New`, and the confirmation states that availability is
being checked. Customer identity is derived from the verified server-side flow,
never from a submitted customer ID or unverified email.
