import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createCsrfProtection } from "../middleware/csrf";
import { listPluginCards, registerModule, resetModulesForTests } from "../modules/registry";
import { registerIntelliFlightModule } from "../modules/intelliflight";
import type { SessionAccount } from "../services/api";
import { createPluginsRouter } from "./plugins";

function sessionFor(roles: string[]): SessionAccount {
  return { authenticated: true, user: { id: "u-1", email: "plugins@example.test", roles } };
}

async function withServer<T>(
  roles: string[],
  state: { entitlements?: Map<string, boolean>; saved?: Record<string, unknown>[] },
  run: (baseUrl: string) => Promise<T>
): Promise<T> {
  const app = express();
  app.set("views", path.join(process.cwd(), "src/views"));
  app.set("view engine", "ejs");
  app.use(express.urlencoded({ extended: false }));
  app.use(createCsrfProtection({ appTitle: "Plugins Test", cookieSecure: false }));
  app.use(createPluginsRouter({
    appTitle: "Plugins Test",
    loadSession: async () => sessionFor(roles),
    getOperatorId: async () => "operator-1",
    getEntitlements: async () => state.entitlements ?? new Map(),
    isEnabled: async () => state.entitlements?.get("intelliflight") === true,
    setEnabled: async (input: Record<string, unknown>) => { state.saved?.push(input); }
  }));
  const server = app.listen(0);
  try {
    return await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("plugin catalogue derives state and filters from registry metadata", () => {
  resetModulesForTests();
  registerIntelliFlightModule();
  registerModule({
    key: "sample-free",
    meta: { name: "Sample free", description: "A free module.", tier: "free", settingsRoute: "/plugins/sample-free" }
  });
  registerModule({ key: "no-meta" });
  try {
    const state = (entitlements: Map<string, boolean>) =>
      Object.fromEntries(listPluginCards(entitlements).map((card) => [card.key, card.state]));
    assert.deepEqual(state(new Map()), { intelliflight: "requires-licence", "sample-free": "enabled" });
    assert.equal(state(new Map([["intelliflight", false]])).intelliflight, "disabled");
    assert.equal(state(new Map([["intelliflight", true]])).intelliflight, "enabled");
    assert.deepEqual(listPluginCards(new Map(), "premium").map((card) => card.key), ["intelliflight"]);
    assert.deepEqual(listPluginCards(new Map(), "free").map((card) => card.key), ["sample-free"]);
    assert.deepEqual(listPluginCards(new Map(), "enabled").map((card) => card.key), ["sample-free"]);
  } finally {
    resetModulesForTests();
  }
});

test("Plugins pages are superuser-only", async () => {
  await withServer(["admin"], {}, async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}/plugins`)).status, 403);
    assert.equal((await fetch(`${baseUrl}/plugins/intelliflight`)).status, 403);
  });
});

test("Plugins page lists premium plugins without a licence and filters", async () => {
  resetModulesForTests();
  registerIntelliFlightModule();
  try {
    await withServer(["superuser"], {}, async (baseUrl) => {
      const all = await (await fetch(`${baseUrl}/plugins`)).text();
      assert.match(all, /<h2>IntelliFlight<\/h2>/);
      assert.match(all, /Premium<\/span>/);
      assert.match(all, /Requires licence/);
      assert.match(all, /Activate the licence/);
      assert.match(all, /href="\/plugins\/intelliflight">Settings<\/a>/);
      assert.doesNotMatch(await (await fetch(`${baseUrl}/plugins?filter=free`)).text(), /<h2>IntelliFlight<\/h2>/);
      assert.doesNotMatch(await (await fetch(`${baseUrl}/plugins?filter=enabled`)).text(), /<h2>IntelliFlight<\/h2>/);
      assert.match(await (await fetch(`${baseUrl}/plugins?filter=premium`)).text(), /<h2>IntelliFlight<\/h2>/);
    });
    await withServer(["superuser"], { entitlements: new Map([["intelliflight", true]]) }, async (baseUrl) => {
      assert.match(await (await fetch(`${baseUrl}/plugins?filter=enabled`)).text(), /<h2>IntelliFlight<\/h2>/);
    });
  } finally {
    resetModulesForTests();
  }
});

test("IntelliFlight settings switch requires CSRF and saves the entitlement", async () => {
  const saved: Record<string, unknown>[] = [];
  await withServer(["superuser"], { saved }, async (baseUrl) => {
    const page = await fetch(`${baseUrl}/plugins/intelliflight`);
    const cookie = page.headers.get("set-cookie")?.split(";")[0] ?? "";
    const body = await page.text();
    const token = body.match(/name="_csrf" value="([^"]+)"/)?.[1] ?? "";
    assert.ok(cookie && token);
    assert.match(body, /Switch IntelliFlight on/);
    const post = (extra: Record<string, string>) => fetch(`${baseUrl}/plugins/intelliflight`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({ enabled: "yes", ...extra }),
      redirect: "manual"
    });
    assert.equal((await post({})).status, 403);
    assert.equal(saved.length, 0);
    const ok = await post({ _csrf: token });
    assert.equal(ok.status, 303);
    assert.equal(ok.headers.get("location"), "/plugins/intelliflight");
    assert.equal(saved[0]?.enabled, true);
    assert.equal(saved[0]?.moduleKey, "intelliflight");
    assert.equal(saved[0]?.actorEmail, "plugins@example.test");
  });
});
