# Audit actor policy (GDPR data minimisation)

Audit and history data must not contain staff e-mail addresses.

## Rules

- **New records** store only the acting staff user's ID in `actor_user_id`, `created_by_user_id`,
  `updated_by_user_id` (and equivalents such as `deleted_by_user_id`, `granted_by_user_id`). The ID comes from
  `actorUserId(session.user)` in `src/services/actor-reference.ts`, which throws if the value looks like an
  e-mail address. Migration `0088_audit_actor_user_ids` also adds a `CHECK` (`*_no_email`) to every new column that
  rejects values containing `@`.
- **The UI never shows an e-mail** for an actor. It shows a short name resolved at read time, so no name is
  stored in audit rows. Resolution order (`resolveActorLabels()`, one batched query per list, cached for 30 s):
  1. driver short name (`driver_profiles.short_name`, e.g. "Roman P"),
  2. staff display name (`staff_profiles.display_name`),
  3. a short name derived from the user's e-mail local part ("roman.petrlik@..." -> "Roman P"; done in memory only).
  - ID not found (deleted/anonymised user): **Former user**.
  - Legacy row with only an e-mail that matches no user: **Unknown user**.
  - No actor at all (system/automated action, legacy value `system`): **System**.
- **Existing rows** keep their old `*_email` values in the database but they are never displayed. For legacy rows the
  e-mail is only used as a lookup key (`legacyEmail`) to find the user's short name. Migration 0088 made the old
  `NOT NULL` e-mail columns nullable and back-filled the new ID columns where exactly one user owns the e-mail
  (best effort; append-only tables such as `audit_log` are resolved by e-mail at read time instead).
- **Login audit** (`staff_login_audit`): successful logins store `account_id` only. Failed attempts store
  `account_id` when the user is known; otherwise no e-mail at all, only the non-identifying `failure_category`.
  Login rate limiting is `express-rate-limit` keyed by IP, so it never depended on the e-mail and needs no hash.
- Customer/passenger e-mails and configured e-mail settings are customer/business data, not staff audit actors, and are
  unchanged.

## Adding audit code

1. Write `actorUserId(session.user)` into a `*_user_id` column; never add a new `*_email` actor column.
2. When reading, select the ID and (for legacy rows) the old e-mail column, call `resolveActorLabels()` once for the
   whole result and expose only the label.
3. `src/services/actor-reference.test.ts` fails if production code inserts/updates a legacy actor e-mail column or
   passes `.email` as an actor.

## Recommended follow-up

The legacy `*_email` columns still hold historic e-mail addresses. Once the read-time lookup of old rows is no longer
needed (or old rows are back-filled/retention-purged), add a separate migration that nulls and then drops those
columns. This change deliberately does not drop columns or delete data.
