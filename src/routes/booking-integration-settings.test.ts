import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createCsrfProtection } from "../middleware/csrf";
import type { SessionAccount } from "../services/api";
import type { MicrosoftDispatchCalendarSettings } from "../services/microsoft-dispatch-calendar-settings";
import { createBookingIntegrationSettingsRouter } from "./booking-integration-settings";

const BASE = "/settings/booking-integrations";
const dispatchCalendar: MicrosoftDispatchCalendarSettings = {
  tenantId: "tenant-id",
  clientId: "application-id",
  calendarUser: "dispatch@example.test",
  calendarId: "calendar-id",
  configured: true,
  clientSecretSaved: true,
  enabled: false,
  tested: true,
  encryptionAvailable: true,
  source: "database",
  updatedAt: "2030-01-01T00:00:00Z",
  updatedByEmail: null
};

function sessionFor(roles: string[]): SessionAccount {
  return { authenticated: true, user: { id: "superuser-1", email: "settings@example.test", roles } };
}

function createServer(session: SessionAccount, overrides: Record<string, unknown> = {}) {
  const app = express();
  app.set("views", path.join(process.cwd(), "src/views"));
  app.set("view engine", "ejs");
  app.use(express.urlencoded({ extended: false }));
  app.use(createCsrfProtection({ appTitle: "Integration Settings Test", cookieSecure: false }));
  app.use(createBookingIntegrationSettingsRouter({
    appTitle: "Integration Settings Test",
    loadSession: async () => session,
    getSmsSettings: async () => ({
      enabled: false, sender: "RideMatrix", hasApiKey: false, statuses: [], updatedAt: null, updatedByEmail: null
    }),
    getBookingSettings: async () => ({
      minimumOnlineNoticeHours: 12,
      onlineRequestAlertEmail: null,
      googleReviewUrl: null,
      updatedAt: "2030-01-01T00:00:00Z",
      updatedByEmail: null
    }),
    getStripeSummary: async () => ({
      enabled: false,
      mode: "test",
      testConfigured: false,
      liveConfigured: false,
      encryptionAvailable: true,
      publicUrlConfigured: false,
      verifiedMode: null,
      updatedAt: null,
      updatedByEmail: null
    }),
    getEmailSettings: async () => ({
      enabled: false,
      deliveryMode: "ses",
      sesConfig: { configured: false, host: "", port: 587, from: "" },
      mailpitConfig: { configured: false, host: "", port: 1025, from: "ridematrix@localhost" },
      deliveryConfigured: false,
      verifiedDeliveryMode: null,
      deliveryTested: false,
      updatedAt: "2030-01-01T00:00:00Z",
      updatedByEmail: null
    }),
    getDispatchCalendarSettings: async () => dispatchCalendar,
    getDriverGoogleSettings: async () => ({
      clientId: "", clientSecretSaved: false, configured: false, enabled: false,
      encryptionAvailable: true, updatedAt: null, updatedByEmail: null
    }),
    getCompaniesHouseSettings: async () => ({ hasApiKey: false, updatedAt: null, updatedByEmail: null }),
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

async function csrfFor(baseUrl: string): Promise<{ cookie: string; token: string }> {
  const page = await fetch(`${baseUrl}${BASE}/online-booking`);
  const cookie = page.headers.get("set-cookie")?.split(";")[0];
  const body = await page.text();
  const token = body.match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(cookie);
  assert.ok(token);
  return { cookie, token };
}

test("booking integration settings remain superuser-only", async () => {
  await withServer(sessionFor(["admin"]), async (baseUrl) => {
    const response = await fetch(`${baseUrl}${BASE}`);
    assert.equal(response.status, 403);
  });
});

test("booking integration settings show Microsoft calendar form without rendering its secret", async () => {
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const response = await fetch(`${baseUrl}${BASE}/ms365-calendar`);
    const body = await response.text();
    assert.equal(response.status, 200);
    assert.match(body, /Microsoft 365 dispatch calendar/);
    assert.match(body, /Test connection and calendar access/);
    assert.match(body, /Enable synchronization/);
    assert.match(body, /name="clientSecret" type="password"/);
    assert.match(body, /name="calendarId"[^>]+value="calendar-id"/);
  });
});

test("old Booking integrations URL redirects to the first sub-page", async () => {
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const response = await fetch(`${baseUrl}${BASE}`, { redirect: "manual" });
    assert.equal(response.status, 302);
    assert.equal(response.headers.get("location"), `${BASE}/online-booking`);
  });
  await withServer(sessionFor(["admin"]), async (baseUrl) => {
    const response = await fetch(`${baseUrl}${BASE}`, { redirect: "manual" });
    assert.equal(response.status, 403);
  });
});

test("IntelliFlight is no longer in the submenu and its old URL redirects to Plugins", async () => {
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const body = await (await fetch(`${baseUrl}${BASE}/online-booking`)).text();
    assert.doesNotMatch(body, /booking-integrations\/intelliflight/);
    const get = await fetch(`${baseUrl}${BASE}/intelliflight`, { redirect: "manual" });
    assert.equal(get.status, 302);
    assert.equal(get.headers.get("location"), "/plugins/intelliflight");
    const { cookie, token } = await csrfFor(baseUrl);
    const post = await fetch(`${baseUrl}${BASE}/intelliflight`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({ _csrf: token, enabled: "yes" }),
      redirect: "manual"
    });
    assert.equal(post.status, 307);
    assert.equal(post.headers.get("location"), "/plugins/intelliflight");
  });
  await withServer(sessionFor(["admin"]), async (baseUrl) => {
    assert.equal((await fetch(`${baseUrl}${BASE}/intelliflight`, { redirect: "manual" })).status, 403);
  });
});

test("every sub-page is superuser-only and shows the submenu in order", async () => {
  const keys = [
    "online-booking", "email", "reviews", "new-booking-notifications", "companies-house",
    "sms", "whatsapp", "ms365-calendar", "google-driver-calendar"
  ];
  await withServer(sessionFor(["admin"]), async (baseUrl) => {
    for (const key of keys) assert.equal((await fetch(`${baseUrl}${BASE}/${key}`)).status, 403, key);
  });
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    for (const key of keys) {
      const body = await (await fetch(`${baseUrl}${BASE}/${key}`)).text();
      const positions = keys.map((entry) => body.indexOf(`href="${BASE}/${entry}"`));
      assert.ok(positions.every((position, index) => position > 0 && (index === 0 || position > positions[index - 1])), key);
    }
  });
});

test("each sub-page renders only its own settings form", async () => {
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const page = async (key: string) => (await fetch(`${baseUrl}${BASE}/${key}`)).text();
    const email = await page("email");
    assert.match(email, /Delivery status:<\/strong> Not configured/);
    assert.doesNotMatch(email, /online-alert|google-review|name="smsSender"/);
    assert.match(await page("new-booking-notifications"), /action="\/settings\/booking-integrations\/online-alert"/);
    const reviews = await page("reviews");
    assert.match(reviews, /action="\/settings\/booking-integrations\/google-review"/);
    assert.doesNotMatch(reviews, /online-alert/);
    assert.match(await page("sms"), /name="smsSender"/);
    assert.match(await page("whatsapp"), /WhatsApp \(On\/Off\)/);
    assert.match(await page("online-booking"), /name="minimumOnlineNoticeHours"/);
    assert.match(await page("google-driver-calendar"), /driver-google\/credentials/);
    assert.match(await page("companies-house"), /companiesHouseApiKey/);
  });
});
test("Microsoft dispatch calendar credentials require CSRF and are passed to the save service", async () => {
  let saved: Record<string, unknown> | undefined;
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const { cookie, token } = await csrfFor(baseUrl);
    const response = await fetch(`${baseUrl}${BASE}/calendar/credentials`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({
        _csrf: token,
        tenantId: "tenant-a",
        clientId: "client-a",
        clientSecret: "secret-a",
        calendarUser: "dispatch@example.test",
        calendarId: "calendar-a"
      }),
      redirect: "manual"
    });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), `${BASE}/ms365-calendar?notice=calendar-saved`);
  }, {
    saveDispatchCalendarCredentials: async (input: Record<string, unknown>) => {
      saved = input;
      return dispatchCalendar;
    }
  });
  assert.equal(saved?.tenantId, "tenant-a");
  assert.equal(saved?.calendarId, "calendar-a");
  assert.equal(saved?.actorEmail, "settings@example.test");
});

test("Microsoft calendar connection test and enable actions are CSRF protected", async () => {
  let tested = false;
  let enabled: boolean | undefined;
  await withServer(sessionFor(["superuser"]), async (baseUrl) => {
    const { cookie, token } = await csrfFor(baseUrl);
    const testResponse = await fetch(`${baseUrl}${BASE}/calendar/test`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({ _csrf: token }),
      redirect: "manual"
    });
    assert.equal(testResponse.status, 303);
    assert.equal(testResponse.headers.get("location"), `${BASE}/ms365-calendar?notice=calendar-tested`);
    const enableResponse = await fetch(`${baseUrl}${BASE}/calendar/switch`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded", cookie },
      body: new URLSearchParams({ _csrf: token, enabled: "on" }),
      redirect: "manual"
    });
    assert.equal(enableResponse.status, 303);
    assert.equal(enableResponse.headers.get("location"), `${BASE}/ms365-calendar?notice=calendar-enabled`);
  }, {
    testDispatchCalendarConnection: async () => { tested = true; },
    setDispatchCalendarEnabled: async ({ enabled: value }: { enabled: boolean }) => { enabled = value; }
  });
  assert.equal(tested, true);
  assert.equal(enabled, true);
});
