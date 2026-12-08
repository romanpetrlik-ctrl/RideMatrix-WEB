import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { initializeDatabase, query } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, type TestDatabaseContext } from "../database/test-helper";
import {
  createPartnerOperator,
  invitePartnerUser,
  listPartnerOperators,
  PartnerOperatorError,
  setPartnerOperatorActive,
  updatePartnerOperator
} from "./partner-operators";

let context: TestDatabaseContext | undefined;
const actor = { accountId: "superuser-1", email: "settings@example.test" };
const partnerInput = { name: "ABC Transfers", licenceNumber: "PHV-1234", contactPhone: "+44 7700 900111", contactEmail: "ops@abc.example.test" };

async function expectCode(promise: Promise<unknown>, code: string) {
  await assert.rejects(promise, (error: unknown) => error instanceof PartnerOperatorError && error.code === code);
}

before(async () => {
  context = await createTestDatabaseContext("test_partner_operators");
  await context.createAuthTables();
  await initializeDatabase();
  await query(`INSERT INTO roles (id, key, description) VALUES (100, 'partner', 'Partner portal user') ON CONFLICT (key) DO NOTHING`);
  await query(`INSERT INTO roles (id, key, description) VALUES (101, 'customer', 'Customer portal user') ON CONFLICT (key) DO NOTHING`);
});

after(async () => safeCleanupTestDatabase(context));

test("a partner operator is created with normalised input and an audit event", async () => {
  const created = await createPartnerOperator({ ...partnerInput, contactEmail: " OPS@ABC.example.test " }, actor);
  assert.equal(created.contactEmail, "ops@abc.example.test");
  assert.equal(created.active, true);
  assert.equal(created.userCount, 0);
  const events = await query<{ action: string }>(`SELECT action FROM partner_operator_events WHERE partner_id = $1`, [created.id]);
  assert.deepEqual(events.rows.map((row) => row.action), ["created"]);
});

test("invalid partner details are rejected with a field-specific code", async () => {
  await expectCode(createPartnerOperator({ ...partnerInput, name: "   " }, actor), "invalid-name");
  await expectCode(createPartnerOperator({ ...partnerInput, licenceNumber: "" }, actor), "invalid-licence");
  await expectCode(createPartnerOperator({ ...partnerInput, contactEmail: "not-an-email" }, actor), "invalid-email");
});

test("inviting a user gives the partner role for one partner only and rejects staff accounts", async () => {
  const partner = await createPartnerOperator({ ...partnerInput, name: "Second Partner", contactEmail: "two@example.test" }, actor);
  const other = await createPartnerOperator({ ...partnerInput, name: "Third Partner", contactEmail: "three@example.test" }, actor);

  await invitePartnerUser(partner.id, "driver.partner@example.test", actor);
  const roles = await query<{ key: string }>(
    `SELECT r.key FROM user_roles ur JOIN users u ON u.id = ur.user_id JOIN roles r ON r.id = ur.role_id
      WHERE lower(u.email) = 'driver.partner@example.test'`
  );
  assert.deepEqual(roles.rows.map((row) => row.key), ["partner"]);
  await expectCode(invitePartnerUser(other.id, "driver.partner@example.test", actor), "user-already-linked");

  await query(`INSERT INTO users (email) VALUES ('staff.member@example.test')`);
  await query(`INSERT INTO user_roles (user_id, role_id) SELECT u.id, r.id FROM users u, roles r WHERE u.email = 'staff.member@example.test' AND r.key = 'admin'`);
  await expectCode(invitePartnerUser(partner.id, "staff.member@example.test", actor), "user-has-internal-role");

  const listed = (await listPartnerOperators()).find((entry) => entry.id === partner.id);
  assert.equal(listed?.userCount, 1);
});

test("deactivating a partner revokes its users and blocks new invitations", async () => {
  const partner = await createPartnerOperator({ ...partnerInput, name: "Fourth Partner", contactEmail: "four@example.test" }, actor);
  await invitePartnerUser(partner.id, "four.user@example.test", actor);

  await setPartnerOperatorActive(partner.id, false, actor);
  const links = await query<{ revoked_at: Date | null }>(
    `SELECT l.revoked_at FROM partner_user_links l JOIN users u ON u.id = l.user_id WHERE lower(u.email) = 'four.user@example.test'`
  );
  assert.ok(links.rows[0].revoked_at);
  await expectCode(invitePartnerUser(partner.id, "late.user@example.test", actor), "inactive");
});

test("updating a missing partner reports not-found and edits are audited", async () => {
  await expectCode(updatePartnerOperator("00000000-0000-4000-8000-000000000000", partnerInput, actor), "not-found");
  const partner = await createPartnerOperator({ ...partnerInput, name: "Fifth Partner", contactEmail: "five@example.test" }, actor);
  const updated = await updatePartnerOperator(partner.id, { ...partnerInput, name: "Fifth Partner Ltd", contactEmail: "five@example.test" }, actor);
  assert.equal(updated.name, "Fifth Partner Ltd");
  const events = await query<{ action: string }>(`SELECT action FROM partner_operator_events WHERE partner_id = $1 ORDER BY id`, [partner.id]);
  assert.deepEqual(events.rows.map((row) => row.action), ["created", "updated"]);
});
