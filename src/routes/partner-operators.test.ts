import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createCsrfProtection } from "../middleware/csrf";
import type { SessionAccount } from "../services/api";
import { createPartnerOperatorsRouter } from "./partner-operators";

const BASE = "/settings/partners";
const partners = [{
  id: "partner-1", name: "ABC Transfers", licenceNumber: "PHV-1234", contactPhone: null,
  contactEmail: "ops@abc.example.test", active: true, userCount: 1, updatedAt: "2026-12-08T10:00:00.000Z"
}];

function sessionFor(roles: string[]): SessionAccount {
  return { authenticated: true, user: { id: "superuser-1", email: "settings@example.test", roles, active_role: roles[0] } };
}

function createServer(session: SessionAccount, overrides: Record<string, unknown> = {}) {
  const app = express();
  app.set("views", path.join(process.cwd(), "src/views"));
  app.set("view engine", "ejs");
  app.use(express.urlencoded({ extended: true }));
  app.use(createCsrfProtection({ appTitle: "Partners Test", cookieSecure: false }));
  app.use(createPartnerOperatorsRouter({
    appTitle: "Partners Test",
    loadSession: async () => session,
    listPartners: async () => partners,
    ...overrides
  }));
  return app.listen(0);
}

async function withServer<T>(session: SessionAccount, run: (baseUrl: string) => Promise<T>, overrides: Record<string, unknown> = {}) {
  const server = createServer(session, overrides);
  const port = (server.address() as { port: number }).port;
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("partner management is restricted to superusers", async () => {
  await withServer(sessionFor(["admin"]), async (baseUrl) => {
    const response = await fetch(`${baseUrl}${BASE}`, { redirect: "manual" });
    assert.equal(response.status, 403);
  });
});

test("partners page lists partners with their active user count", async () => {
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const html = await (await fetch(`${baseUrl}${BASE}`)).text();
    assert.match(html, /ABC Transfers/);
    assert.match(html, /1 active user\./);
    assert.match(html, /Add partner user/);
  });
});

test("a notice from a redirected action is shown and unknown notices are ignored", async () => {
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const shown = await (await fetch(`${baseUrl}${BASE}?notice=invalid-email`)).text();
    assert.match(shown, /Enter a valid contact or user e-mail address/);
    const ignored = await (await fetch(`${baseUrl}${BASE}?notice=unknown-value`)).text();
    assert.doesNotMatch(ignored, /role="(alert|status)"/);
  });
});
