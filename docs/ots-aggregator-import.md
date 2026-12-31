# OTS / aggregator bookings

Aggregators (currently OTS) are created under **Settings → TOS** with a business-details form. Each one is a business customer that pays by invoice; RideMatrix issues no invoice (the aggregator invoices on the operator's behalf).

**Import:** Dashboard button bar (next to *New booking*) or `/bookings` top bar → *TOS Booking* dropdown (lists active aggregators; always ends with *New TOS*, which opens the new-TOS form; TOS are also managed under *Administration → TOS* and *System settings → Operations → TOS*) → pick the aggregator (`/bookings/aggregator/:id/import`) → paste the text from OTS's *Copy Summary To Clipboard* → check/edit the preview → *Create booking*. Nothing is saved before confirmation.

- The `Journey OTS-…` number is stored as `customer_bookings.external_reference` and is unique per aggregator among non-cancelled bookings; a repeat import is blocked.
- Desired Vehicle is mapped heuristically (keyword + passenger count) to a vehicle class; editable in the preview.
- Passengers come from the number in brackets; suitcases are entered by the dispatcher and saved as L bags.
- Date/time is read as Europe/London.
- Pick-up and drop-off are saved as free text (no airport/POI matching).
- "Fare Accepted" replaces RideMatrix pricing (price line `aggregator-agreed-fare`). It is visible to dispatchers and hidden from passengers (`price_hidden_from_passenger`).
- Pick-Up Instructions and the OTS link/token are never stored.
- The normal accept → driver assignment flow follows.
