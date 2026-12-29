import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { initializeDatabase, query } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, type TestDatabaseContext } from "../database/test-helper";
import { createCustomer } from "./customers";
import {
  importCrmContacts,
  listCrmContacts,
  sendCrmCampaign,
  transferCrmContact,
  unsubscribeCrmContact
} from "./crm-contacts";

let context: TestDatabaseContext | undefined;
const actor = "user-1";

before(async () => {
  context = await createTestDatabaseContext("test_crm_contacts");
  await context.createAuthTables();
  await initializeDatabase();
});

after(async () => safeCleanupTestDatabase(context));

test("import stores e-mail and phone, skips duplicates in the file and in the database", async () => {
  const csv = "Name,Email,Phone\nJo Smith,jo@example.test,07911 123456\nJo Again,JO@example.test,\nAnn Lee,ann@example.test,";
  const first = await importCrmContacts({ csvContent: csv, filename: "list.csv", actorUserId: actor });
  assert.equal(first.imported, 2);
  assert.equal(first.duplicates, 1);
  const again = await importCrmContacts({ csvContent: "Name,Email\nJo,jo@example.test", filename: "again.csv", actorUserId: actor });
  assert.equal(again.imported, 0);
  assert.equal(again.duplicates, 1);
  const jo = (await listCrmContacts("jo@")).find((contact) => contact.email === "jo@example.test");
  assert.equal(jo?.phone, "+447911123456");
  const stored = await query<{ created_by_user_id: string | null; created_by_email: string | null }>(
    "SELECT created_by_user_id, created_by_email FROM crm_contacts WHERE email = 'jo@example.test'"
  );
  assert.deepEqual(stored.rows[0], { created_by_user_id: actor, created_by_email: null });
});

test("transfer creates a registered customer, and transferring again does not create a duplicate", async () => {
  const contact = (await listCrmContacts("ann@")).find((row) => row.email === "ann@example.test");
  assert.ok(contact);
  const transferred = await transferCrmContact({ contactId: contact.id, actorUserId: actor });
  assert.equal(transferred.status, "transferred");
  assert.equal(transferred.status === "transferred" && transferred.reusedExisting, false);
  const customers = await query<{ count: string }>("SELECT COUNT(*)::text AS count FROM customers WHERE lower(email) = 'ann@example.test'");
  assert.equal(customers.rows[0].count, "1");
  assert.equal(await transferCrmContact({ contactId: contact.id, actorUserId: actor }).then((r) => r.status), "already-transferred");
});

test("transfer links an existing active customer with the same e-mail instead of creating a second one", async () => {
  await createCustomer({ givenName: "Existing", surname: "Customer", email: "kim@example.test", phone: null } as Parameters<typeof createCustomer>[0]);
  await importCrmContacts({ csvContent: "Name,Email\nKim Test,kim@example.test", filename: "kim.csv", actorUserId: actor });
  const contact = (await listCrmContacts("kim@")).find((row) => row.email === "kim@example.test");
  assert.ok(contact);
  const result = await transferCrmContact({ contactId: contact.id, actorUserId: actor });
  assert.equal(result.status, "transferred");
  assert.equal(result.status === "transferred" && result.reusedExisting, true);
  const count = await query<{ count: string }>("SELECT COUNT(*)::text AS count FROM customers WHERE lower(email) = 'kim@example.test'");
  assert.equal(count.rows[0].count, "1");
});

test("unsubscribe keeps the contact out of campaigns and rejects unknown tokens", async () => {
  await importCrmContacts({ csvContent: "Name,Email\nLeo Stop,leo@example.test", filename: "leo.csv", actorUserId: actor });
  const row = await query<{ unsubscribe_token: string }>("SELECT unsubscribe_token FROM crm_contacts WHERE email = 'leo@example.test'");
  assert.equal(await unsubscribeCrmContact(row.rows[0].unsubscribe_token), true);
  assert.equal(await unsubscribeCrmContact("0".repeat(48)), false);
  assert.equal(await unsubscribeCrmContact("not-a-token"), false);
  const leo = (await listCrmContacts("leo@")).find((contact) => contact.email === "leo@example.test");
  assert.equal(leo?.status, "unsubscribed");
  assert.equal(await transferCrmContact({ contactId: leo!.id, actorUserId: actor }).then((r) => r.status), "unsubscribed");
});

test("a campaign is refused until mail is configured, and records nothing", async () => {
  const contact = (await listCrmContacts("ann@"))[0];
  const previousBase = process.env.APP_BASE_URL;
  process.env.APP_BASE_URL = "https://app.example.test";
  try {
    const result = await sendCrmCampaign({ subject: "Hi", body: "News", contactIds: [contact.id], actorUserId: actor });
    assert.equal(result.status, "mail-not-configured");
    const campaigns = await query<{ count: string }>("SELECT COUNT(*)::text AS count FROM crm_campaigns");
    assert.equal(campaigns.rows[0].count, "0");
  } finally {
    if (previousBase === undefined) delete process.env.APP_BASE_URL;
    else process.env.APP_BASE_URL = previousBase;
  }
});
