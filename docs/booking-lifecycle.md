# Booking lifecycle

Booking workflow status, live journey status, driver availability, and payment status are separate:

- Workflow: `New` → `Under availability review` → `Accepted` → `Driver assigned` → `Completed`; cancellation and no-show are terminal. Assigning a driver records `Driver assigned`; removing the driver returns the booking to `Accepted`. When the driver records `Ride finished`, the booking is completed automatically in the same transaction, so it leaves Today, Upcoming and the dashboard's Next 10 and appears under Finished. The completion is audited in `booking_status_audit` as `Ride finished by the driver.`. Bookings that were already at `Ride finished` before this change stay `Driver assigned` until the dispatcher uses Complete booking.
- Live journey: the assigned driver updates progress in the mobile-friendly `/driver` workspace. The server validates each transition and records an append-only event in `booking_live_status_audit`.
- Availability: the driver board can set a five-minute online lease, renewed while the page remains open. This is separate from any booking's live status.
- Payment: `payment_status` and `payment_due_at` are independent of workflow and live status. `payment_due_at` is the moment the payment link is sent; see "Payment-link timeline" below.

At airport pickups, the `Arrived at pickup` event snapshots the configured deferred and fee-covered minutes into its audit details. The driver board shows that allowance and arrival time; it does not calculate or charge waiting-time fees.

Live-status recipients are written to `booking_status_notification_outbox`: the lead passenger receives the first three journey updates, and the booking manager receives updates only when selected on the booking form. The outbox remains `pending_provider`; this project does not send email or SMS. Likewise, payment-link delivery and payment capture require a separately selected provider and are not implemented here.

Dispatcher status changes and driver/vehicle assignment changes are recorded in the append-only `booking_customer_change_audit` table. When a passenger email is available, a `booking_changed` email containing the old and new customer-visible values is queued in `booking_delivery_outbox`; an opted-in booking-manager email is used instead of the passenger email. No-show transitions and the automatic completion after `Ride finished` are audited but do not generate a customer email. A pickup time change is recorded the same way as `Pickup date and time` (and `Total fare` when the total changes), with its pricing outcome in `booking_service_time_changes`; see `docs/new-booking.md`.

Superusers can edit the operational row tint and live-status right-side strip at `/bookings/status-colors`. Color changes are validated as six-digit hexadecimal values and recorded in `booking_status_color_audit`.

## Payment-link timeline

All values live in `src/services/booking-payment-timeline.ts`; offsets are measured from the pickup instant (DST-safe) and only customer-facing clock times are formatted in Europe/London.

| Moment | Long notice (pickup > 24 h away) | Short notice |
| --- | --- | --- |
| Link sent (`payment_due_at`) | `max(now, pickup − 36 h)` | immediately |
| Pay by (`payment_pay_by_at`) | pickup − 24 h: the link/checkout session expires, the payer gets a `payment_missed` e-mail and SMS naming the automatic cancellation time | none |
| Automatic cancellation (`payment_deadline_at`) | pickup − 3 h | `max(pickup − 3 h, link expiry)` |

- The link is valid for at least 30 minutes (Stripe's minimum Checkout lifetime) and at most 24 h minus 5 minutes (Stripe's maximum).
- The first link is sent 36 h before pickup so that it can live until 24 h before pickup, because Stripe sessions last at most 24 h.
- Between pay-by and cancellation the dispatcher can use **Send new payment link** (booking detail): the old session is released and a new one is valid until the cancellation time (minimum 30 minutes).
- The cancellation job sets status `Cancelled` and `payment_status = 'expired'`, stores the driver/vehicle in `payment_expiry_snapshot` and sets `payment_expiry_cancelled_at`.
- Bookings already scheduled before migration `0088` keep their stored `payment_due_at`/`payment_deadline_at`; those with a link already sent have no `payment_pay_by_at` and behave as before (no missed-payment notice), and unsent ones behave as short notice until the booking is re-saved or reassigned.
- Delivery: the `payment_missed` e-mail uses the editable template of the same name (seeded by `0088`, never overwriting customised templates) and the SMS goes through the existing outbox/Firetext path. The SMS is queued only when SMS is enabled and the payer has a UK mobile number; otherwise an integration alert is recorded.

## Pinned bookings, reinstate and dismiss

The dashboard's "Next 10 live bookings" shows pinned rows above the normal 10 (they are not counted and never duplicated):

- **Overdue:** status New, Under availability review, Accepted or Driver assigned whose pickup has passed, not archived.
- **Payment expired - cancelled:** cancelled by the payment job (`payment_status = 'expired'`) until the dispatcher reinstates it or presses **Handled / Dismiss** (`payment_expiry_dismissed_at/by/by_email`, audited).

Reinstate (`POST /bookings/:id/reinstate`) is allowed only for such bookings before pickup. It restores `Driver assigned` with the original driver and vehicle, resets payment, and sends a new link valid for 30 minutes; the normal expiry rules then apply again. If the driver or vehicle has a conflicting booking within 2 hours (or no snapshot exists), the booking is refused with an explanation rather than falling back to `Accepted`, because payment links require an assigned driver. It is audited in `booking_status_audit`, `booking_customer_change_audit` and the general audit log.

There is no automatic archiving job for bookings: `archived_at` is only set by the manual Archive action, so pinned bookings are not removed automatically.
