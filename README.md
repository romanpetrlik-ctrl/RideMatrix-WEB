# RideMatrix-WEB — Development Handover & Roadmap (updated 2026-12-07)

## 1) Project overview

RideMatrix-WEB is the server-rendered web application layer for RideMatrix operations.

- **Implemented:** Express + EJS web UI, customer/staff/vehicle pages, and server-side request handling in [`src/index.ts`](./src/index.ts) and [`src/views`](./src/views).
- **Implemented:** PostgreSQL-backed persistence for customer domain data and related operational tables via migrations in [`src/database/migrations.ts`](./src/database/migrations.ts).
- **Implemented:** Public guest booking at `/` and `/public-booking`: server-priced booking form, separate guest contact records, and queued booking-received email. Staff and explicitly enabled customer accounts sign in at `/access`; customers view bookings linked to their CRM profile at `/account/bookings`.
- **Relationship to RideMatrix-API:** WEB calls API auth/session endpoints through `API_BASE_URL` (see [`src/services/api.ts`](./src/services/api.ts)).
- **Relationship to RideMatrix-VPS:** VPS owns runtime/infrastructure concerns (container runtime, deployment wiring, environment injection). This repository contains application code, not VPS provisioning.

## 2) Current production/runtime context

- **Implemented:** Runtime configuration is environment-driven (see [`.env.example`](./.env.example)).
- **Implemented:** Key variables include:
  - `API_BASE_URL` (external auth/session API endpoint)
  - `DATABASE_URL` (PostgreSQL connection string)
  - `GOOGLE_MAPS_ENABLED`, `GOOGLE_MAPS_SERVER_API_KEY`, `GOOGLE_MAPS_BROWSER_API_KEY`, `GOOGLE_MAPS_MAP_ID`
- **Implemented:** Database migrations run during app startup before `listen()` (fail-fast) in [`src/index.ts`](./src/index.ts) and [`src/database/connection.ts`](./src/database/connection.ts).
- **Implemented:** Explicit migration job exists via [`npm run db:migrate`](./package.json) and [`src/jobs/db-migrate.ts`](./src/jobs/db-migrate.ts).
- **Implemented:** Google Maps server/browser key separation is documented and enforced in code paths (see [`docs/maps.md`](./docs/maps.md), [`src/services/maps.ts`](./src/services/maps.ts), [`public/js/google-map-preview.js`](./public/js/google-map-preview.js)).
- **Known boundary:** WEB repository does **not** define VPS container orchestration files; Docker/runtime topology is managed in RideMatrix-VPS.

> Security note: never place real API keys, passwords, or production connection strings in repository docs or source.

## 3) Development history / completed work

### UI shell + responsive layout

- **Implemented:** Full-width shell pattern and consistent page container geometry (`rm-page-shell`) across header/status/main/footer.
  - [`public/css/app.css`](./public/css/app.css)
  - [`src/views/partials/header.ejs`](./src/views/partials/header.ejs)
  - [`src/views/partials/system-status-bar.ejs`](./src/views/partials/system-status-bar.ejs)
  - [`src/views/layouts/base.ejs`](./src/views/layouts/base.ejs)
- **Implemented:** Responsive/overflow regression coverage.
  - [`src/views/layout-geometry.browser.test.ts`](./src/views/layout-geometry.browser.test.ts)
  - [`src/views/context-actions.test.ts`](./src/views/context-actions.test.ts)
  - [`src/views/customers-pagination.browser.test.ts`](./src/views/customers-pagination.browser.test.ts)

### Customers: register/edit/list/detail/pagination + structured address

- **Implemented:** Customer list/detail/register/edit routes and templates.
  - [`src/routes/customers.ts`](./src/routes/customers.ts)
  - [`src/views/pages/customers/index.ejs`](./src/views/pages/customers/index.ejs)
  - [`src/views/pages/customers/detail.ejs`](./src/views/pages/customers/detail.ejs)
  - [`src/views/pages/customers/register.ejs`](./src/views/pages/customers/register.ejs)
  - [`src/views/pages/customers/edit.ejs`](./src/views/pages/customers/edit.ejs)
- **Implemented:** Pagination UI and route-state propagation.
  - [`src/views/partials/customers-pagination.ejs`](./src/views/partials/customers-pagination.ejs)
  - [`src/routes/customers.ts`](./src/routes/customers.ts)
- **Implemented:** Structured address fields + fallback address composition.
  - [`src/services/customer-addresses.ts`](./src/services/customer-addresses.ts)

### Google Places autocomplete migration (new component)

- **Implemented:** Browser autocomplete uses `PlaceAutocompleteElement` + `gmp-select`, not legacy `google.maps.places.Autocomplete`.
  - [`public/js/customer-address-autocomplete.js`](./public/js/customer-address-autocomplete.js)
  - [`src/services/customer-address-autocomplete.test.ts`](./src/services/customer-address-autocomplete.test.ts)
- **Implemented:** Existing server form contracts are preserved (hidden `address`, `latitude`, `longitude`, structured fields).
- **Implemented:** Manual entry fallback is preserved when suggestions fail or return insufficient structure.

### Google Maps key separation + runtime wiring

- **Implemented:** Browser key is exposed to client forms/map preview; server key remains server-side geocoding adapter input.
  - [`src/services/maps.ts`](./src/services/maps.ts)
  - [`src/services/google-maps.ts`](./src/services/google-maps.ts)
  - [`docs/maps.md`](./docs/maps.md)

### Persistence, migrations, import/readiness, authorization, CSRF, safety

- **Implemented:** PostgreSQL persistence and migration framework (including advisory lock).
  - [`src/database/migrations.ts`](./src/database/migrations.ts)
  - [`src/database/connection.ts`](./src/database/connection.ts)
  - [`docs/customer-persistence.md`](./docs/customer-persistence.md)
- **Implemented:** Cabcher import + readiness audit tooling.
  - [`src/routes/customers.ts`](./src/routes/customers.ts)
  - [`src/jobs/db-audit.ts`](./src/jobs/db-audit.ts)
  - [`docs/database-readiness-audit.md`](./docs/database-readiness-audit.md)
- **Implemented:** Session-based authorization checks for protected routes.
  - [`src/services/api.ts`](./src/services/api.ts)
  - [`src/routes/customers.ts`](./src/routes/customers.ts)
- **Implemented:** CSRF protection middleware and multipart-safe validation path.
  - [`src/middleware/csrf.ts`](./src/middleware/csrf.ts)
  - [`docs/csrf-protection.md`](./docs/csrf-protection.md)
- **Implemented:** Initial setup wizard and setup gate (`/setup/*`) for superuser bootstrap, operator setup state, PHO licence document upload, and one-time completion lock.
  - [`src/routes/setup.ts`](./src/routes/setup.ts)
  - [`src/services/system-setup.ts`](./src/services/system-setup.ts)
- **Implemented:** Production-safe test-account registry (`system_test_accounts`) and test-booking safety fields (`customer_bookings.is_test_booking`, `test_account_user_id`, `test_reason`) with server-side/DB enforcement.
  - [`src/database/migrations.ts`](./src/database/migrations.ts)
  - [`src/services/system-setup.ts`](./src/services/system-setup.ts)

### Existing test/typecheck/build expectations

- **Implemented:** Unit tests, integration tests, typecheck, and build scripts are defined in [`package.json`](./package.json).
- **Implemented:** Test split and safety expectations are documented in [`docs/test-configuration.md`](./docs/test-configuration.md).

## 4) Current known state and limitations

- **Implemented:** Google Places autocomplete is technically working with the new component flow.
- **Implemented:** Google Places autocomplete suggestions are restricted to the United Kingdom (`gb`) across customer, booking, airport, POI, and setup forms.
- **Implemented:** Initial System Setup wizard for operator profile, both addresses, PHO licence, document upload, and one-time completion state.
- **Implemented:** Setup bootstrap grants `superuser` only to the currently authenticated installer email and logs setup audit events.
  - The first `/setup/bootstrap-superuser` step requires **Name** and **Surname** for a new bootstrap. Each is trimmed and validated using the staff-name rules; their combined name (including the separating space) must fit the 100-character display-name limit and contain no control characters.
  - Names are joined as `Name Surname` and saved through `updateStaffDisplayName` into RideMatrix-owned `staff_profiles`, keyed by the verified authenticated account ID, in the same transaction as the superuser grant, bootstrap state, and audit. Auth tables receive no name columns or name writes.
  - Validation re-renders entered values safely. Repeated/concurrent bootstrap requests do not overwrite profiles or duplicate audit events. An account ID/email mismatch is rejected atomically; sign in with an auth account whose ID is present in the shared auth database before retrying.
  - Existing completed bootstraps do not require names or backfill them; missing profiles continue to show **Name not provided** and can be maintained through Staff → **Edit name**. Other staff invitation names remain optional.
  - This setup extension builds on [PR #125](https://github.com/romanpetrlik-ctrl/RideMatrix-WEB/pull/125), now merged into `main`; it reuses the single `0011_staff_profiles` migration, not a duplicate migration.
- **Implemented:** Setup completion provisions selected production test accounts and deactivates legacy `test.superuser` / `test.admin` access roles.
- **Constraint:** WEB can enforce test-account sink policy checks before requesting access codes, but actual e-mail and magic-link transport delivery remains owned by external auth/API infrastructure.
- **Known behavior:** `House number / name` may be legitimately empty when Google does not provide it; future UX should support explicit confirmation to continue without it, rather than fabricating values.
- **Implemented:** Anonymous public booking flow: the form is validated and held on the draft; the customer confirms their email by magic link, reviews the booking with a fresh server price, and only "Send booking" saves it and creates the customer (migration `0075_public_booking_pending_submission`).
- **Implemented:** Signed-in portal customers book from `/account/bookings/new` without email verification. The booking manager is read-only from the CRM profile; the passenger is editable. The dashboard "Create new booking" tile points there. The confirmation page links back to the account.
- **Implemented:** Online booking request alert e-mail is queued in `booking_delivery_outbox` in the same transaction as the booking and delivered by the delivery worker with retry (migration `0074_online_request_alert_outbox`). The alert address is set in Settings → Booking integrations → New booking notifications.
- **Known limitation (open, must be solved):** Only the driver app changes a booking's live status. If the driver cannot update it (for example, a flat phone), the dispatcher cannot set or correct it, and cannot complete the booking, because `Completed` requires `Ride finished`. Dispatchers need a manual, audited status change. See [`Progress.md`](./Progress.md), 2026-12-08.
- **Implemented:** Fare checker has one action button: "Get indicative price", then "Book Now" once a price is shown. The indicative price includes all applicable fees.
- **Implemented:** Booking integrations is a submenu with separate pages (`/settings/booking-integrations/<section>`: online-booking, email, reviews, new-booking-notifications, companies-house, sms, whatsapp, ms365-calendar, google-driver-calendar, intelliflight), each with its own save. `/settings/booking-integrations` redirects to the first page. Configuration of e-mail and WhatsApp stays in Messaging settings.
- **Implemented:** Customer how-to guide in [`howto.md`](./howto.md).
- **Known diagnostic note:** An unrelated `favicon` 404 must not be treated as a Google Maps root cause.
- **Not yet implemented:** Operator setup database model/UI should not be assumed to exist.

## 5) Google Maps region configuration

- **Current configuration:** Google Places autocomplete suggestions are restricted to the United Kingdom (`gb`) throughout the application.
- **Future multi-country support:** If the product expands to another country, make the allowed region configurable from the persisted operator installation profile rather than hardcoding one city, fixed coordinates, or a radius.

**Future configuration considerations:**

1. Derive country code from operator operational address.
2. Apply country-level restriction via `includedRegionCodes`.
3. Optionally apply `locationBias` from operator operational coordinates.
4. Do **not** use admin browser/IP geolocation as the primary source.

## 6) Planned Initial System Setup roadmap

> This section is a **plan**, not implemented functionality.

- **Planned:** Setup viewport/flow in the existing RideMatrix-WEB visual language and shell.
- **Planned:** Capture operator/license-holder identity.
- **Planned:** Capture PHO licence number.
- **Planned:** Capture PHO licence valid-from / valid-to dates.
- **Planned:** Secure PHO licence document upload with metadata/audit traceability.
- **Planned:** Capture two distinct operator addresses:
  - `registered_pho`
  - `operational`
- **Planned:** Structured address fields per address, including country code/name and optional latitude/longitude.
- **Planned:** Setup completion state, completed-by identity, and completion timestamp.
- **Planned:** Authorization limited to superuser/system-control-level access.
- **Planned:** Review/confirmation step before final save.

**Product decision recorded:** Operator addresses are **not** licence-style validity records and should not use `valid_from`/`valid_to` by default. Licence validity dates belong to licence metadata/history. If address history is required later, use explicit archival/versioning design.

## 7) Proposed data-model direction (not yet implemented)

> Direction only; not current schema.

- **Planned:** `operators` table for operator identity and PHO licence metadata.
- **Planned:** `operator_addresses` table with first-version semantic types exactly:
  - `registered_pho`
  - `operational`
- **Planned:** Optional/separate `operator_license_documents` (or equivalent secure document metadata model).
- **Planned:** `system_setup` (or equivalent) for setup-state tracking.

**Pre-implementation check required:** Validate design against existing licensing schema and `operator_id` assumptions already present in current migrations/services.
- [`src/database/migrations.ts`](./src/database/migrations.ts)
- [`src/services/licensing.ts`](./src/services/licensing.ts)
- [`docs/licensing-authorities.md`](./docs/licensing-authorities.md)

## 8) Recommended implementation order

1. Keep README/handover documentation current.
2. Confirm existing database/licensing assumptions.
3. Finalize the data model.
4. Add migrations and tests.
5. Build the Initial System Setup viewport and route.
6. Add secure PHO licence upload handling.
7. Enter and verify the real operator installation data.
8. Return to Google Maps localization and connect autocomplete to the operational address.
9. Test at least a UK deployment and a German deployment.

## 9) Return checklist / next task

After Initial System Setup is implemented and real operator data exists, revisit:

- [ ] `includedRegionCodes` driven by persisted operator country.
- [ ] `locationBias` driven by persisted operational coordinates.
- [ ] Fallback behavior (operational -> registered PHO) if product-approved.
- [ ] Explicit user confirmation UX when house number/name is empty.
- [ ] Live map preview integration during address selection (if still incomplete in create/edit flows).
- [ ] UK deployment verification.
- [ ] Germany deployment verification.

## 10) Development commands and validation

Commands defined in [`package.json`](./package.json):

```bash
npm install
npm run typecheck
npm run build
npm test
npm run test:integration
npm run test:all
npm run db:migrate
npm run audit:db
npm run cleanup:demo
npm run customers:retention
npm run cleanup:inactive
```

Notes:
- `npm test` runs unit test discovery (`tsx src/test-run.ts --unit`) after test tsconfig type-check.
- Integration/all suites require appropriate test DB configuration (see [`docs/test-configuration.md`](./docs/test-configuration.md)).
- `npm run audit:db` is read-only readiness tooling.

---

## Scope of this handover update

This document intentionally updates project status/roadmap only. It does **not** introduce application behavior changes.
