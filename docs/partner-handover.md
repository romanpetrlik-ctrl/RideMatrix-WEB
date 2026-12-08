# Partner handover (design draft)

Status: design, no code yet. Scope extended on 2026-12-08 to cover partner management, partner login and partner dashboard. Open points resolved (see section 12). Sign-in uses the same form as staff and customers (decided). Decisions below come from the product owner; open points are listed at the end.

## 1. Purpose

The operator hands a whole booking to another licensed operator (partner). The partner carries out the journey and the operator steps away from it. This is a transfer of the whole booking, not fulfilment by a subcontracted driver under the operator's responsibility.

The handover is agreed by phone before it is recorded. The system only records the agreed transfer.

## 2. Partner accounts

### Adding a partner (Settings → Partners, superuser only)

- Create, edit and deactivate a partner operator: name, operator licence number, contact phone, contact e-mail, active flag.
- Invite a partner user: the invitation creates or links a user with the `partner` role bound to that partner operator. The invitation is a magic link, as for customers.
- A partner user belongs to exactly one partner operator.
- Deactivating a partner ends its active handovers (status `returned`) and blocks sign-in for its users.
- Every change is written to an audit log (who, what, when).

- A partner is a record in `partner_operators`: name, operator licence number, contact phone, contact email, active flag.
- Partner users sign in with a magic link, as customers do. Their role is `partner` and each user is linked to one partner operator.
- A partner user sees only bookings with an active handover to their partner operator. History and future handed-over bookings are visible.

### Sign-in and landing page

- Partner users use the same sign-in form at `/access` as staff and customers. There is no separate partner tile.
- The magic link flow is unchanged. After verification, `getLandingRoute` (`src/routes/auth-callback.ts`) sends a user with the `partner` role to the partner portal (`/partner`).
- Role checks run before the existing customer fallback, so a partner user without a customer link still lands in the partner portal.
- A user with both `partner` and another role uses the existing role chooser (`/choose-role`).
- Partner pages reject users without the `partner` role, the same way customer pages reject users without the `customer` role.

## 3. Handover record

- New table `booking_handovers`: booking, partner operator, status (`active`, `returned`, `archived`), handed over by (staff account), handed over at, reason, note on the agreed call.
- A booking has at most one `active` handover.
- Every change writes to an audit table `booking_handover_events` (created, returned, archived, with actor and timestamp).

## 4. What the partner sees

Shown: booking reference, pickup and drop-off, service date and time, flight number, passenger name and phone, passenger and luggage counts, booking notes, and the amount payable to the partner (decided).

Not shown: driver name, vehicle details, operator's internal fees and fare breakdown, other bookings.

Passenger data is real data. Access is limited to partner users with an active handover.

## 5. Partner actions

- **Return to operator** with a reason: the handover ends, the booking returns to the operator with status `returned`, and the operator is notified.

The partner cannot change the booking, its price or its status. Handover is agreed by phone, so there is no acknowledge step in the system.

## 6. Operator view

- A handed-over booking is shown in light grey in every list (dashboard, bookings board, calendar), with the label "Handed over to <partner name>".
- Edit actions (amend fare, change service time, change payment method, resend messages, assign driver or vehicle) are blocked while the handover is active. Viewing and audit stay available.
- A returned booking regains its normal state and actions.

## 7. Customer notification

- The standard booking confirmation from the operator stays unchanged.
- At handover, the customer receives an e-mail template `booking_handover`: the journey is carried out by the named partner operator, their details were shared with them in line with GDPR, and the contact phone number for the partner.
- The text uses only real partner data. No placeholders in production.

## 8. Payment

- Payment is optional until handover. The operator can set an amount and send a payment link before handover, as today.
- At handover, the amount payable to the partner is fixed. It is stored on the handover record and shown to the partner.
- After handover, the fare, service time and payment method are locked. Payment collection and any settlement between operators are handled by the partner, as agreed.
- Before handover, the operator switches the payment method of the booking to **By card in vehicle** using the existing payment method change. Handover is always known in advance, so the open payment link is replaced before the booking is sent.
- The default payment method for handed-over bookings is **By card in vehicle** (decided).
- Open payment links are not expired by the system. The payment method change already expires the open Stripe session (existing behaviour).

## 9. Automatic archiving

- At the pickup time, a scheduled job archives the booking on the operator side and closes the active handover with status `archived` (decided: exactly at pickup time, no grace period).
- The partner keeps read-only history of archived handed-over bookings.
- Archiving uses the existing archive mechanism, so reports and the customer's archived view stay consistent.

## 10. Data protection

- The privacy notice must name partner operators as recipients of booking data for handed-over journeys.
- Each partner operator needs a written data-sharing agreement before its first handover.
- Access is logged (who viewed which booking, when).

## 11. Delivery phases

1. **Partner management:** partner operators, partner users, Settings → Partners, audit.
2. **Handover:** handover record and events, handover action on the booking, customer message, grey display, return and automatic archiving at pickup time.
3. **Partner dashboard:** `/partner` with the list and detail of handed-over bookings, amount payable, and return action.

Each phase has its own migration, permission checks on every route, and tests for permissions, validation and audit.

## 11. Out of scope

- Partner-run sub-tenants or a partner marketplace inside RideMatrix.
- Partner invoicing, commission and settlement.
- Partner-side driver and vehicle management.
- Partner-side messaging to the passenger.

## 12. Decisions taken

1. The partner sees the amount payable, and the default payment method is By card in vehicle.
2. A returned booking can be handed over again to another partner at the operator's decision.
3. The payment method is switched to By card in vehicle before handover, by the operator, using the existing payment method change. Open payment links are not expired by a separate rule.
4. Auto-archive happens exactly at the pickup time.
5. Handover is agreed by phone. There is no partner acknowledge step in the system.
