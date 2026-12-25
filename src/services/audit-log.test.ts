import assert from "node:assert/strict";
import test from "node:test";
import { auditEntriesToText, type AuditEntry } from "./audit-log";

const entry = (overrides: Partial<AuditEntry>): AuditEntry => ({
  id: "1", occurredAt: "2026-12-22T09:00:00.000Z", category: "booking", eventType: "status_changed",
  bookingId: null, bookingReference: "RMB-000003", actorEmail: "dispatcher@example.test",
  summary: "Status Accepted → Cancelled", details: {}, ...overrides
});

test("audit text export lists entries oldest first with details on their own line", () => {
  const text = auditEntriesToText([
    entry({ summary: "newer", occurredAt: "2026-12-22T10:00:00.000Z" }),
    entry({ summary: "older", eventType: "payment_expired", details: { previousPaymentStatus: "link_sent" } })
  ]);
  assert.equal(text, [
    "[2026-12-22T09:00:00.000Z] [booking] payment_expired booking=RMB-000003 actor=dispatcher@example.test: older",
    "    details: {\"previousPaymentStatus\":\"link_sent\"}",
    "[2026-12-22T10:00:00.000Z] [booking] status_changed booking=RMB-000003 actor=dispatcher@example.test: newer",
    ""
  ].join("\n"));
});

test("an empty audit export is an empty file", () => {
  assert.equal(auditEntriesToText([]), "");
});
