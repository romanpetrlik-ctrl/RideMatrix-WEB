import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createCsrfProtection } from "../middleware/csrf";
import type { SessionAccount } from "../services/api";
import type { BookingPaymentMethodSetting } from "../services/booking-payment-method-settings";
import { createBookingPaymentMethodSettingsRouter } from "./booking-payment-method-settings";

const BASE = "/settings/payments/methods";
const settings: BookingPaymentMethodSetting[] = [
  { value: "invoice", label: "Invoice", enabled: true },
  { value: "payment-link", label: "Payment link", enabled: true },
  { value: "card-in-vehicle", label: "By card in vehicle", enabled: true }
];

function sessionFor(roles: string[]): SessionAccount {
  return { authenticated: true, user: { id: "superuser-1", email: "settings@example.com", roles, active_role: roles[0] } };
}

function createServer(session: SessionAccount, overrides: Record<string, unknown> = {}) {
  const app = express();
  app.set("views", path.join(process.cwd(), "src/views"));
  app.set("view engine", "ejs");
  app.use(express.urlencoded({ extended: true }));
  app.use(createCsrfProtection({ appTitle: "Payment Methods Test", cookieSecure: false }));
  app.use(createBookingPaymentMethodSettingsRouter({
    appTitle: "Payment Methods Test",
    loadSession: async () => session,
    getSettings: async () => settings,
    saveSettings: async () => undefined,
    getProvider: async () => "stripe",
    setProvider: async () => undefined,
    stripeEnabled: async () => true,
    gocardlessEnabled: () => false,
    ...overrides
  }));
  return app.listen(0);
}

async function withServer<T>(
  session: SessionAccount,
  run: (baseUrl: string) => Promise<T>,
  overrides: Record<string, unknown> = {}
): Promise<T> {
  const server = createServer(session, overrides);
  const port = (server.address() as { port: number }).port;
  try {
    return await run(`http://127.0.0.1:${port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("payment method settings are restricted to superusers", async () => {
  await withServer(sessionFor(["admin"]), async (baseUrl) => {
    const response = await fetch(`${baseUrl}${BASE}`, { redirect: "manual" });
    assert.equal(response.status, 403);
  });
});

test("payment method settings render all configured methods and explain public booking behavior", async () => {
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const response = await fetch(`${baseUrl}${BASE}`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("cache-control") ?? "", /no-store/);
    const body = await response.text();
    assert.match(body, /Invoice/);
    assert.match(body, /Payment link/);
    assert.match(body, /By card in vehicle/);
    assert.match(body, /applies to payment links for both internal and public bookings/);
  });
});

test("saving enabled payment methods requires CSRF and records the selected methods", async () => {
  let saved: { enabledMethods: readonly string[]; actorId: string; actorEmail: string } | undefined;
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const page = await fetch(`${baseUrl}${BASE}`);
    const cookie = page.headers.get("set-cookie")?.split(";")[0];
    const body = await page.text();
    const token = body.match(/name="_csrf" value="([^"]+)"/)?.[1];
    assert.ok(cookie);
    assert.ok(token);

    const response = await fetch(`${baseUrl}${BASE}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams([
        ["_csrf", token],
        ["enabledMethods", "invoice"],
        ["enabledMethods", "card-in-vehicle"]
      ]),
      redirect: "manual"
    });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), `${BASE}?notice=saved`);
  }, {
    saveSettings: async (input: typeof saved) => { saved = input; }
  });
  assert.deepEqual(saved, {
    enabledMethods: ["invoice", "card-in-vehicle"],
    actorId: "superuser-1",
    actorEmail: "settings@example.com"
  });
});

test("payment provider can only be switched to a configured provider", async () => {
  const saved: string[] = [];
  const postProvider = async (baseUrl: string, cookie: string, token: string, paymentProvider: string) =>
    fetch(`${baseUrl}${BASE}/provider`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({ _csrf: token, paymentProvider }),
      redirect: "manual"
    });
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const page = await fetch(`${baseUrl}${BASE}`);
    const cookie = page.headers.get("set-cookie")?.split(";")[0] ?? "";
    const token = (await page.text()).match(/name="_csrf" value="([^"]+)"/)?.[1] ?? "";

    const unconfigured = await postProvider(baseUrl, cookie, token, "gocardless");
    assert.equal(unconfigured.headers.get("location"), `${BASE}?notice=provider-invalid`);
    assert.deepEqual(saved, []);

    const stripe = await postProvider(baseUrl, cookie, token, "stripe");
    assert.equal(stripe.headers.get("location"), `${BASE}?notice=provider-saved`);
    assert.deepEqual(saved, ["stripe"]);
  }, {
    gocardlessEnabled: () => false,
    stripeEnabled: async () => true,
    setProvider: async (provider: string) => { saved.push(provider); }
  });
});

test("payment method changes cannot be posted without CSRF", async () => {
  let saved = false;
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const response = await fetch(`${baseUrl}${BASE}`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ enabledMethods: "invoice" }),
      redirect: "manual"
    });
    assert.ok(response.status >= 400);
  }, {
    saveSettings: async () => { saved = true; }
  });
  assert.equal(saved, false);
});
