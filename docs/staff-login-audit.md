# Staff login audit events

The web layer records internal-user authentication outcomes in `staff_login_audit`.
It uses the stable event names `staff_login_succeeded` and `staff_login_failed`.

Each event stores `occurred_at`, `account_id` when available, the normalized
`login_identifier` when submitted or known, `success`, and request
`ip_address` and `user_agent` when available. Failed events additionally store
one category: `invalid_credentials`, `disabled_account`, `unauthorized`,
`blocked`, or `system_failure`. Passwords, hashes, cookies, tokens, and CSRF
values are never persisted.

**No e-mail address is stored** (data minimisation). Successful sign-ins store
the user ID only. A failed attempt stores the user ID if the user is known;
otherwise it stores no identity at all and `failure_category` carries the
non-identifying reason. The legacy `login_identifier` column is no longer
written; rows recorded before this change keep their value, which is retained
only as a read-side lookup key (see below) and is never displayed.
Sign-in rate limiting is keyed by IP address, not e-mail, so it is unaffected.

## Which sign-ins are recorded

Events are written by the web layer only:

- `GET /auth/callback` (`src/routes/auth-callback.ts`) records
  `staff_login_succeeded` for an authenticated session with at least one role,
  and `staff_login_failed` (`unauthorized`) for a missing session or a session
  without roles.
- `GET /access` records `staff_login_failed` when the external session lookup
  itself fails.
- `/login` is the canonical sign-in URL and provides the same flow as the
  backwards-compatible `/access` route.

The sign-in link e-mailed by `POST /login` (or its `/access` alias) is generated
and verified by the external auth API (`API_BASE_URL`), so whether a successful
sign-in reaches `/auth/callback` depends on that API's post-verification
redirect. Sessions that land directly on `/entry`, `/access`, or a workspace
page are **not** recorded. To check whether successful events are being stored,
run:

```sql
SELECT occurred_at, event_name, account_id, success
FROM staff_login_audit
ORDER BY occurred_at DESC
LIMIT 20;
```

Historical sign-ins that never reached `/auth/callback` are not backfilled.

## Staff directory and login history

The staff directory (`GET /staff`) shows **Last login** as the most recent of:

1. the latest `staff_login_succeeded` event in `staff_login_audit` for the
   account — matched by `account_id`, or, only for events stored without an
   account id, by the legacy case-insensitive trimmed `login_identifier` of rows written
   before e-mails stopped being stored (lookup only, never returned); and
2. an optional last-login column on the externally owned `users` table
   (`last_login_at`, `last_login`, `last_sign_in_at`, or `last_signed_in_at`)
   when one exists.

Failed events never count as a login. Rows with malformed timestamps are
ignored. `Never` is shown only when neither source has a value. The external
`users` table is only read, never altered.

Each email address in the directory links to `GET /staff/:accountId/audit`,
which lists up to 200 of that account's newest events (UTC timestamp, outcome,
event name, failure category, IP address, user agent). The page uses the same
authorization as `/staff` (`canManageStaff`: `admin`/`superuser` or the
`manage_users` permission), redirects unauthenticated users to `/access`,
returns 403 to unauthorized users, and returns 404 for malformed ids, unknown
users, and accounts without an internal staff role. Only the selected
account's events are queried, and all values are HTML-escaped.

Login IP capture behind a reverse proxy is controlled by `TRUSTED_PROXY_IPS`;
see [Reverse proxy IP configuration](./reverse-proxy-ip.md). Historical IP
values cannot be corrected retroactively. Correct IPs are recorded only for new
events after the proxy and application are configured and verified.

### Desktop user-details dialog

Double-click a non-interactive part of a staff row, or single-click **View
details**, to open a native modal dialog. The focusable View details action
also supports Enter and Space. Email links remain standalone history links;
row double-click ignores links, buttons, and other controls.

The dialog embeds the same protected `GET /staff/:accountId/audit?dialog=1`
page, with the navigation shell omitted. It reuses the account lookup,
authorization, account-scoped history query, escaping, and no-store middleware
from the login-audit implementation (PR #121); no login persistence or Last
Login aggregation is duplicated. Without JavaScript, View details opens the
standalone page.

Focus starts on the visible Close button, stays within the native modal, and
returns to the selected row's View details action on dismissal. Escape closes
the dialog, including when focus is inside its detail frame. Closing unloads
the protected frame. This is a desktop interaction, not a mobile redesign.
