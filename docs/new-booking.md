# New Booking

`GET /bookings/new` (optionally `?customerId=<id>`, used by the customer **New booking** action) is a desktop-first dispatcher form. It requires the same `admin` role as `/customers`. All POSTs use the global CSRF protection; `POST /bookings/quote` returns JSON and `POST /bookings` saves. A saved booking opens at `GET /bookings/:id`.

## Blocks

1. **Booking reference** – the booking reference, creation time and signed-in staff member are assigned by the server on save. The default reference is `RMB-000001`; an operator may configure a custom prefix and sequence width in System Settings. Changing this option affects new bookings only. Before saving, the page shows "Assigned on save".
2. **Booking manager and passenger** – choose an active existing customer or create an individual customer as part of saving the booking. New customers require first name, surname and a valid phone; email is optional. Business customers must be registered separately. Existing-customer contact details remain editable. With **Passenger is booking manager** ticked, passenger name/phone follow the manager; otherwise they are validated separately.
3. **Journey details and map** – service dates are displayed as `DD-MM-YYYY`; times use the 24-hour `HH:mm` format in five-minute steps and are interpreted in `Europe/London`. Pickup, drop-off and up to two optional Via stops (hidden until **Add Via stop**) can each be a managed Airport (Airport Fees record), a managed POI, or an address. Every address stop requires a **House name / number**; Google fills it when available, otherwise the dispatcher enters it. The value is included in the saved stop label. Airport/POI stops store their internal RideMatrix ID and configured coordinates; addresses store the Google place ID, verified coordinates and structured postcode. An address without a verified place is kept but marked unverified, and the route is then unresolved. Select a required **Vehicle category** from the active vehicle-class catalogue before quoting. It is stored with the immutable price snapshot; only explicitly mapped categories are used to select tunnel rates. The route summary and map show the ordered route (pickup → via 1 → via 2 → drop-off) from Google Routes (`GOOGLE_MAPS_SERVER_API_KEY`): total miles, time on road, provider-reported tolls, detected London LEZ / ULEZ / Congestion Charge zone exposure (route polygon intersection), and identified Blackwall/Silvertown tunnel crossings. Without a usable route the summary says **Unresolved** and no distance, duration or toll status is shown.
- **Passengers and luggage** – Adults, Children, Sports items, XL bags, L bags, Cabin bags and Backpacks counts (0–7, default 0), child-seat and booster flags, and a live cargo summary. The summary lists only non-zero bag types (e.g. "4 bags (L 2, Cabin 2)") and omits the bag part when there are none; zero stays selectable in the form.
5. **Fare and itemized breakdown** – choose the required booking payment method separately from TfL Auto Pay. One row per charge shows **Applied**, **Configured £0.00**, **Not applicable** or **Unresolved**, its basis, and amount. **Total payable** appears last and only when no line is unresolved; otherwise it reads **Not confirmed**.

## Pricing (`src/services/booking-pricing.ts`)

Each line is separate and fees are never folded into the ride fare.

- **Ride fare** – standard Distance Slabs over the passenger route miles, or the slabs of an additional distance slabs set linked to the pick-up or drop-off airport or POI (both ends linked to different sets is unresolved) (progressive, start-inclusive slabs, open-ended final slab, prorated fractional miles, one final rounding). An enabled minimum-fare rule applies only when the pickup or drop-off is that exact managed Airport/POI ID: `ride fare = max(slabs fare, minimum)`; location, customer and return discounts never reduce the ride fare below that minimum. Via stops do not trigger minimums or fees. Additional distance slab sets are not used.
- **Location discount** – `resolveJourneyLocationDiscount`: an active operational-base radius rule for the endpoint's managed ID takes exclusive precedence (inside the radius only the radius discount, outside it no discount and no postcode fallback); otherwise postcode rules apply. One discount at most, applied to the ride fare only and limited so the ride fare does not fall below a matching minimum fare.
- **Airport pick-up fee / Airport drop-off fee** – from the exact selected Airport Fees record when it is the pickup or drop-off. A saved `0.00` is shown as **Configured £0.00**.
- **POI fees** – only fees configured for the exact selected POI ID. Automatic triggers apply when the POI is the pickup or drop-off; confirmation-triggered fees apply only when the dispatcher ticks them.
- **Road charges (LEZ, ULEZ, Congestion Charge, Blackwall/Silvertown)** – priced only from an **active** schedule (see `docs/london-fee-schedule-drafts.md`), using the service date/time in `Europe/London` and the route geometry. Every New Booking requires a vehicle category. Explicitly mapped passenger-car categories use the approved standard-car assumptions; categories without verified emissions or tunnel-class mapping leave the affected fee unresolved. Tunnel crossings always use the non-Auto Pay phone/online rate during charging hours, including weekends and bank holidays; Auto Pay and its lower off-peak rates are deliberately ignored for conservative quote totals. The unchanged default Blackwall/Silvertown schedule is activated by deployment migration `0037`; LEZ, ULEZ and CC remain inactive. Each fee is itemized, and an unresolved line means no confirmed total.
- **Booking payment method** – independently records Card / online payment, Bank transfer, Card, or Payment link. It does not affect road-charge pricing or imply anything about TfL Auto Pay.
- **Unresolved charge types** – the application has no reliable rate source for these, so they are never estimated:
  - tolls reported by the route that are not an identified tunnel crossing (no toll schedule; Dartford is not priced);
  - fixed fares that match the journey (their booking basis is not defined);
  - dead mileage (assessed on the booking assignment page).
  If one of these applies, or the route or required configuration is missing, the price is **incomplete**.

## Saving

The server re-validates every field and recalculates the price. The save is rejected (409) when the result differs from the quote the dispatcher last saw. An incomplete price can only be saved when **Save with price unresolved** is ticked; the booking then has no total (`price_status = 'incomplete'`).

Migration `0033_new_booking_price_snapshots` adds booking-manager, passenger, service-time, cargo and creator columns to `customer_bookings`, plus `booking_journey_stops`, `booking_price_snapshots` and `booking_price_line_items`. Migration `0038_new_booking_vehicle_class_payment_method` adds the selected vehicle category and booking payment method. New individual customers, their booking, stops, price snapshot and line items are created in one transaction. The snapshot stores the selected vehicle category, pricing inputs, route result, Fare Settings version and each line's basis and source rule/record IDs, so later settings edits do not change a saved booking. Database triggers reject updates and deletes on snapshots and line items. Existing bookings are not modified.

## Customer quote preview (`src/services/customer-quote.ts`)

The booking detail page (`GET /bookings/:id`, `admin` only) shows **6. Customer quote preview** below the dispatcher breakdown. It is built only from the saved price snapshot — never recalculated from current settings — so later Fare Settings, Airport Fee or POI fee edits do not change it.

- Shows each payable line separately: ride fare, location discount (negative, own line), airport pick-up/drop-off fees, POI fees ("Location fee — …"), tolls, road/zone charges, time-based surcharges and any **Fare adjustment** from an amendment, followed by **Total payable**. The total is the sum of the lines rounded **down to whole pounds** (for example £170.64 becomes £170). The individual lines keep their pence. Customer quotes and saved totals use the same rule.
- Omits not-applicable lines; shows a configured £0.00 for the ride fare, airport and POI fees. Dead mileage and fixed-fare lines are never shown.
- Never shows line statuses, calculation basis, rule names or IDs, source records or Fare Settings versions.
- **Total payable** is shown only when the snapshot is complete, no line is unresolved and the saved total equals the sum of the displayed lines. Otherwise the preview is marked **Quote not yet confirmed**, shows no total and must not be sent.

## Amending a booking fare (`src/services/booking-fare-amendment.ts`)

Admins can use **Amend booking** on the detail page to replace the payable total of an unpaid booking with a complete price (`POST /bookings/:id/amend-fare`, `admin` only). Rules:

- The new total must be a positive whole-pound amount, matching the whole-pound totals produced by fare pricing, and a reason is required.
- The price snapshot is never modified (it is immutable). The difference is recorded in `booking_fare_adjustments` and shown as a **Fare adjustment** line; the booking total becomes the amended value.
- Paid, refunded, completed, cancelled and no-show bookings cannot be amended.
- An open Stripe Checkout session is expired before the change is committed. If the payment window has opened, a new session for the amended total is created and its link is emailed. Each revision uses a new idempotency key and email event key, so the scheduler does not resend the old link.

## Changing a pickup date and time (`src/services/booking-service-time.ts`)

Admins can use **Change pickup time** in the detail page's Journey section (`POST /bookings/:id/service-time`, `admin` only). Rules:

- The date must exist and the time must be in 5-minute steps in the service timezone, the new time must be in the future, and a reason is required.
- Completed, cancelled, no-show and archived bookings cannot be moved. Nor can a booking whose driver has started the journey (any live status, from **En route**).
- The route is recalculated for the new departure time and the price is quoted through the same path as New Booking. The difference against the original price snapshot is applied to the current payable total:
  - Unpaid bookings: the total changes as a **Fare adjustment** and an open Stripe session is expired first, as for **Amend booking**. A payment link that is due is sent again.
  - Paid or refunded bookings: the total is kept. The difference is recorded in `booking_service_time_changes` as `manual-settlement` and must be settled outside the app.
  - If either price is incomplete, or the amended total would not be positive, the total is kept and the change is recorded as `review-required`.
- For a payment-link booking that already has a payment window, the link is due 24 hours before the new pickup (or now, if that has passed) and the deadline is 3 hours before it.
- `service_schedule_revision` increases. Pending 24-hour reminders and driver calendar files for the old schedule are marked `skipped`. The scheduler queues new reminders with a `schedule-<revision>` event key, so the old rows do not block them.
- The customer receives a `booking_changed` e-mail with the old and new pickup time, and the new total when it changed. An assigned driver receives a new calendar file with the same UID and a higher `SEQUENCE`, so the calendar entry is replaced. Connected calendars are updated by the calendar sync.
- Driver and vehicle availability for the new time is not checked. Reassign if needed. Each leg of a return journey is changed separately.
