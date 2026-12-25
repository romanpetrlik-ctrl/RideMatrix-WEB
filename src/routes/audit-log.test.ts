import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import path from "node:path";
import type { AddressInfo } from "node:net";
import type { SessionAccount } from "../services/api";
import { createAuditLogRouter } from "./audit-log";

async function withAuditApp(roles: string[] | null, run: (baseUrl: string, filters: unknown[]) => Promise<void>) {
  const filters: unknown[] = [];
  const app = express();
  app.set("view engine", "ejs");
  app.set("views", path.join(process.cwd(), "src/views"));
  app.use(createAuditLogRouter({
    appTitle: "RideMatrix",
    loadSession: async () => (roles === null
      ? { authenticated: false, user: null } as unknown as SessionAccount
      : { authenticated: true, user: { id: "u1", email: "ops@example.test", roles } } as unknown as SessionAccount),
    listEntries: async (filter) => {
      filters.push(filter);
      return [];
    }
  }));
  const server = app.listen(0);
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`, filters);
  } finally {
    server.close();
  }
}

test("audit export is open to dispatchers and the owner, and refused to drivers", async () => {
  await withAuditApp(["superuser"], async (baseUrl) => {
    const res = await fetch(`${baseUrl}/settings/audits/export.txt`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get("content-disposition") ?? "", /attachment; filename="ridematrix-audit-/);
  });
  await withAuditApp(["dispatcher"], async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}/settings/audits`)).status, 200);
  });
  await withAuditApp(["driver"], async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}/settings/audits`)).status, 403);
  });
  await withAuditApp(null, async (baseUrl) => {
    const res = await fetch(`${baseUrl}/settings/audits`, { redirect: "manual" });
    assert.equal(res.status, 302);
  });
});

test("audit filters ignore unknown categories and invalid booking ids", async () => {
  await withAuditApp(["admin"], async (baseUrl, filters) => {
    await fetch(`${baseUrl}/settings/audits?category=bogus&bookingId=not-a-uuid`);
    await fetch(`${baseUrl}/settings/audits?category=system&bookingId=8f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f`);
    assert.deepEqual(filters[0], { category: null, bookingId: null, limit: 300 });
    assert.deepEqual(filters[1], { category: "system", bookingId: "8f1c2d3e-4b5a-4c6d-8e7f-9a0b1c2d3e4f", limit: 300 });
  });
});
