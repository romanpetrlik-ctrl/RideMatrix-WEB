# CRM contacts and e-mail campaigns

Administration → Customers → **Contacts** (`/crm/contacts`, admin only; the Administration page is `/administration`, opened by the dashboard's **Administration** button).

- **Import:** CSV with `Name` (or `First name` and `Surname`), `Email` and optional `Phone`. E-mails are lower-cased; phones are stored in E.164 (default GB). Invalid rows are reported and skipped. Existing e-mails, including transferred or unsubscribed contacts, are never overwritten. Migration `0077_crm_contacts_and_campaigns`.
- **Transfer contact into registered customer:** creates a customer with the contact's name, e-mail and phone. If an active customer already has that e-mail, the contact is linked to that customer and no duplicate is created. A transferred contact cannot be transferred again.
- **Campaigns:** e-mail only, to selected active contacts (max 500 per send). Each message gets a greeting and a personal unsubscribe link (`/crm/unsubscribe/<token>`, public). Sends go directly through the configured SMTP, not through the booking delivery outbox, and each recipient's result is stored in `crm_campaign_recipients`.
- Requires `APP_BASE_URL` for unsubscribe links and e-mail delivery configured in Settings → Messaging → Email.
- Sending to contacts requires a documented marketing basis (consent or legitimate interest with an opt-out). Check it before sending.
