import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import test from "node:test";
import express from "express";
import type { SessionAccount } from "../services/api";
import { createCrmContactsRouter } from "./crm-contacts";

async function withServer(session: SessionAccount, run: (baseUrl: string) => Promise<void>) {
  const app = express();
  app.set("view engine", "ejs");
  app.set("views", `${process.cwd()}/src/views`);
  app.use(express.urlencoded({ extended: true }));
  app.use(createCrmContactsRouter({ appTitle: "Test", loadSession: async () => session }));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  try {
    await run(`http://127.0.0.1:${(server.address() as AddressInfo).port}`);
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

test("CRM contacts are admin-only: dispatchers are refused and signed-out users go to sign-in", async () => {
  await withServer({ authenticated: true, user: { id: "acct-1", email: "d@example.test", roles: ["dispatcher"] } }, async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}/crm/contacts`)).status, 403);
    assert.equal((await fetch(`${baseUrl}/crm/campaigns`, { method: "POST", body: new URLSearchParams({}) })).status, 403);
  });
  await withServer({ authenticated: false }, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/crm/contacts`, { redirect: "manual" });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), "/access");
  });
});
