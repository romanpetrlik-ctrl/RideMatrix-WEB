import assert from "node:assert/strict";
import test, { after, before } from "node:test";
import { initializeDatabase, query, withTransaction } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, type TestDatabaseContext } from "../database/test-helper";
import { listAuditEntries, purgeExpiredAuditEntries, recordAuditEvent } from "./audit-log";

let context: TestDatabaseContext | undefined;

before(async () => {
  context = await createTestDatabaseContext("test_audit_log");
  await context.createAuthTables();
  await initializeDatabase();
});

after(async () => safeCleanupTestDatabase(context));

test("audit entries are append-only and retention removes only expired rows per category", async () => {
  const now = new Date("2027-06-01T00:00:00Z");
  const at = (iso: string) => new Date(iso);
  await withTransaction(async (client) => {
    await recordAuditEvent(client, { category: "system", eventType: "old_setting", summary: "old system", actorEmail: "o@example.test", occurredAt: at("2027-01-01T00:00:00Z") });
    await recordAuditEvent(client, { category: "system", eventType: "new_setting", summary: "new system", actorEmail: "o@example.test", occurredAt: at("2027-05-20T00:00:00Z") });
    await recordAuditEvent(client, { category: "booking", eventType: "old_booking", summary: "old booking", actorEmail: "d@example.test", occurredAt: at("2025-01-01T00:00:00Z") });
    await recordAuditEvent(client, { category: "booking", eventType: "recent_booking", summary: "recent booking", actorEmail: "d@example.test", occurredAt: at("2026-01-01T00:00:00Z") });
  });

  await assert.rejects(query("UPDATE audit_log SET summary = 'changed'"), /append-only/);
  await assert.rejects(query("DELETE FROM audit_log"), /append-only/);

  assert.equal(await purgeExpiredAuditEntries(now), 2);
  const left = (await listAuditEntries({ limit: 10 })).map((entry) => entry.eventType).sort();
  assert.deepEqual(left, ["new_setting", "recent_booking"]);
});
