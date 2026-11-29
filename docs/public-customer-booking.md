# Public guest booking

The public booking flow starts at `/` or `/public-booking` and does not require
an account, staff login, or email verification. Staff sign-in remains available
at `/access`. The person arranging the journey enters their contact details and
can identify themselves as the passenger or provide separate passenger details.
They then submit after reviewing a server-calculated price.
Public requests never look up customer records by the supplied email and never
reuse a customer or account based on that unverified address.

The WEB application stores a separate customer contact record for each guest
booking with no email address on that customer profile. The email entered in
the form is stored only as the booking contact and used for its booking
confirmation. This avoids attaching an unverified email to an existing account
or customer profile. Guest submissions do not create login accounts or send
welcome emails. Booking-received notifications use WEB's existing delivery
outbox and require Email messaging to be enabled and tested in Settings →
Messaging → Email.

The booking starts in `New`, and the confirmation states that availability is
being checked. An authenticated customer-account booking should be a separate
entry point which derives the customer identity from the server session; it
must not trust a submitted email or customer ID. Account linking for an
existing guest booking is a later explicit workflow.
