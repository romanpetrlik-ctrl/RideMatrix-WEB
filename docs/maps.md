# Maps foundation

Google Maps Platform is the production provider. Access is isolated behind
`src/services/maps.ts` and `src/services/google-maps.ts`; callers consume
`GeoPoint`, `GeocodedAddress`, and `MapView`, never Google response objects.
The browser preview helper accepts a browser key explicitly and only loads the
Google Maps JavaScript API when a configured page opts into it.

## Configuration

Configure `GOOGLE_MAPS_ENABLED`, `GOOGLE_MAPS_SERVER_API_KEY`,
`GOOGLE_MAPS_BROWSER_API_KEY`, and `GOOGLE_MAPS_MAP_ID`. Browser settings also
accept `NEXT_PUBLIC_GOOGLE_MAPS_API_KEY` or
`NEXT_PUBLIC_GOOGLE_MAPS_BROWSER_API_KEY`, `NEXT_PUBLIC_GOOGLE_MAPS_MAP_ID`,
and `NEXT_PUBLIC_GOOGLE_MAPS_ENABLED`. The server key is used only by the
server-side Geocoding API adapter; the browser key is separate and may be used
by the JavaScript map component. Keys are never hard-coded or rendered as
server secrets.

The registration map preview is optional. It renders only when maps are enabled,
a browser key is configured, and a valid default center is provided through
`GOOGLE_MAPS_DEFAULT_LATITUDE` and `GOOGLE_MAPS_DEFAULT_LONGITUDE` (also
available with the `NEXT_PUBLIC_GOOGLE_MAPS_` prefix). Missing or invalid map
settings leave the form usable and show its non-blocking fallback.

Enable Maps JavaScript API, Geocoding API, Places API (New), and Routes API.
Restrict the server key to Geocoding API, Places API (New), and Routes API.
Restrict the browser key to Maps JavaScript API and Places API (New), and by
allowed HTTP referrers. Without Places API (New) on the server key the
operational address cannot be verified and dead mileage stays unavailable.
Configure billing, quotas, alerts, and budgets in Google Cloud; Google Maps is
pay-as-you-go.

## Behaviour and storage

Customer register/edit forms use the browser key for Google Places address
autocomplete and keep the server key on the server for canonical-address
geocoding on save. Geocoding never runs on page load or every keystroke. Normalized
addresses and coordinate pairs are cached in-process, successful and negative
results are reused, and concurrent equivalent requests share one in-flight
provider request. The adapter does not retry rate-limited or timed-out requests;
callers receive a safe unavailable result instead. A future persistent cache
should use the existing database migration conventions.

All browser Google Places autocomplete fields are restricted to UK suggestions
with `includedRegionCodes: ["gb"]`. This applies to customer addresses, New
Booking stops, airport operational points, POIs, and the setup wizard. This is a
suggestion restriction, not a server-side validation rule for arbitrary Place
IDs or manually submitted addresses.

The `customers` table stores nullable `latitude`, `longitude`, `geocoded_at`,
and `geocode_status` fields. Provider timeouts, rate limits, malformed responses, and no-result responses
are logged without exposing provider details and return `null`. Results are
classified as exact, partial, ambiguous, or no-result. UK postcode and full
formatted address data are retained where available; broad city/region results
are not treated as exact.

## Replacing the provider

Implement `MapProvider`, validate and normalize the provider response to the
internal types, then inject the adapter into `createMapService`. Future Places,
Address Validation, and Routes APIs can be added behind the same boundary.

New Booking computes its ordered passenger route with the Google Routes API
(`src/services/booking-routing.ts`, using `GOOGLE_MAPS_SERVER_API_KEY`) and draws
it on the booking map; without that key the route is reported as unresolved.
Navigation and live tracking remain out of scope.
