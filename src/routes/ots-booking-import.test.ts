import assert from "node:assert/strict";
import path from "node:path";
import test from "node:test";
import express from "express";
import { createCsrfProtection } from "../middleware/csrf";
import { CSRF_COOKIE_NAME } from "../services/csrf";
import type { SessionAccount } from "../services/api";
import type { BookingManagerCandidate, PricingReferenceData } from "../services/new-bookings";
import { EMPTY_FARE_SETTINGS } from "../services/fare-settings";
import { createOtsBookingImportRouter, type OtsBookingImportRouterOptions } from "./ots-booking-import";

const SUMMARY = `Journey OTS-29122026184839-28659-1

Desired Vehicle
Saloon Car (1 Persons)

Starting
Saturday 9th January 2027, 06:15 am

Route

 • Pick Up: 21, Church Leat, Downton, Salisbury, SP5 3PD
 • Drop Off: Bournemouth International Airport

Pick-Up Instructions (Given To Customer)
SECRETWORD

Head Passenger
Joe Williamson

Mobile Number
+447911123456

Fare Accepted
You have accepted this job for £48.00.
`;

const aggregator = { id: "agg-1", customerId: "cust-ots", name: "OTS", importFormat: "ots" as const, active: true, createdAt: "2026-01-01T00:00:00.000Z" };
const manager: BookingManagerCandidate = { customerId: "cust-ots", name: "OTS Accounts", phone: "+44 7911 123450", email: "accounts@ots.example", company: "OTS", isBusiness: true };

const reference = (): PricingReferenceData => ({
  fareSettings: { configuration: { ...EMPTY_FARE_SETTINGS }, currentVersion: 1, history: [], historyTotal: 0 },
  airports: [], pois: [], poiFees: [], operationalBase: null, roadChargeSchedules: {},
  vehicleClasses: [{ key: "standard_sedan_hatchback", label: "Standard Sedan / Hatchback" }]
});

async function withApp(
  roles: string[] | null,
  overrides: Partial<OtsBookingImportRouterOptions>,
  run: (baseUrl: string, saved: unknown[]) => Promise<void>
) {
  const saved: unknown[] = [];
  const session: SessionAccount = roles ? { authenticated: true, user: { id: "acct-7", email: "d@example.test", roles } } : { authenticated: false };
  const app = express();
  app.set("view engine", "ejs");
  app.set("views", path.join(process.cwd(), "src/views"));
  app.use(express.urlencoded({ extended: true }));
  app.use(createCsrfProtection({ appTitle: "Test" }));
  app.use(createOtsBookingImportRouter({
    appTitle: "Test",
    loadSession: async () => session,
    dependencies: {
      loadReferenceData: async () => reference(),
      verifyPlace: async () => ({ status: "unverified" }),
      computeRoute: async () => { throw new Error("The agreed fare must not need a route."); },
      now: () => new Date("2026-12-30T09:00:00Z")
    },
    listAggregators: async () => [aggregator],
    getAggregator: async (id) => id === aggregator.id ? aggregator : null,
    getAggregatorBusiness: async () => null,
    findDuplicate: async () => null,
    getManager: async () => manager,
    listEnabledPaymentMethods: async () => ["invoice"],
    createBooking: async (...args) => {
      saved.push(args);
      return { id: "booking-uuid", reference: "RMB-000001", customerId: "cust-ots" } as never;
    },
    ...overrides
  }));
  const server = app.listen(0);
  try {
    await run(`http://127.0.0.1:${(server.address() as { port: number }).port}`, saved);
  } finally {
    server.close();
  }
}

async function csrf(baseUrl: string) {
  const page = await fetch(`${baseUrl}/bookings/aggregator/agg-1/import`);
  const html = await page.text();
  const cookie = page.headers.getSetCookie().find((item) => item.startsWith(`${CSRF_COOKIE_NAME}=`))!;
  return { token: html.match(/name="_csrf" value="([^"]+)"/)![1], cookie: cookie.split(";")[0], page, html };
}

const post = (baseUrl: string, url: string, cookie: string, body: Record<string, string>) =>
  fetch(`${baseUrl}${url}`, {
    method: "POST", redirect: "manual",
    headers: { "content-type": "application/x-www-form-urlencoded", cookie },
    body: new URLSearchParams(body)
  });

test("OTS import is admin-only, no-store and keeps signed-out users out", async () => {
  await withApp(["driver"], {}, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/bookings/aggregator/agg-1/import`);
    assert.equal(response.status, 403);
  });
  await withApp(null, {}, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/bookings/aggregator/agg-1/import`, { redirect: "manual" });
    assert.equal(response.status, 302);
  });
  await withApp(["admin"], {}, async (baseUrl) => {
    const { page, html } = await csrf(baseUrl);
    assert.match(page.headers.get("cache-control") ?? "", /no-store/);
    assert.match(html, /Paste copied OTS booking details/);
  });
});

test("preview shows the parsed booking without creating it; instructions are not carried over", async () => {
  await withApp(["admin"], {}, async (baseUrl, saved) => {
    const { token, cookie } = await csrf(baseUrl);
    const rejected = await post(baseUrl, "/bookings/aggregator/agg-1/preview", cookie, { summary: SUMMARY });
    assert.equal(rejected.status, 403);
    const response = await post(baseUrl, "/bookings/aggregator/agg-1/preview", cookie, { _csrf: token, summary: SUMMARY });
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /OTS-29122026184839-28659-1/);
    assert.match(html, /Joe Williamson/);
    assert.match(html, /value="48\.00"/);
    assert.equal(html.includes("SECRETWORD"), false);
    assert.equal(saved.length, 0);
    const bad = await post(baseUrl, "/bookings/aggregator/agg-1/preview", cookie, { _csrf: token, summary: "nonsense" });
    assert.equal(bad.status, 422);
  });
});

const confirmBody = {
  externalReference: "OTS-29122026184839-28659-1", serviceDate: "2027-01-09", serviceTime: "06:15",
  pickup: "21, Church Leat, Downton, Salisbury, SP5 3PD", dropoff: "Bournemouth International Airport",
  passengerName: "Joe Williamson", passengerPhone: "+447911123456", passengers: "1", suitcases: "2",
  vehicleClassKey: "standard_sedan_hatchback", fare: "48.00"
};

test("confirm creates an invoice booking at the agreed fare and redirects", async () => {
  await withApp(["admin"], {}, async (baseUrl, saved) => {
    const { token, cookie } = await csrf(baseUrl);
    const missing = await post(baseUrl, "/bookings/aggregator/agg-1/confirm", cookie, { _csrf: token, ...confirmBody, suitcases: "" });
    assert.equal(missing.status, 422);
    assert.equal(saved.length, 0);
    const response = await post(baseUrl, "/bookings/aggregator/agg-1/confirm", cookie, { _csrf: token, ...confirmBody });
    assert.equal(response.status, 303, await response.clone().text());
    assert.equal(response.headers.get("location"), "/bookings/booking-uuid?notice=created");
    assert.equal(saved.length, 1);
    const [booking, quote] = saved[0] as [{ paymentMethod: string }, { price: { total: string } }];
    assert.equal(booking.paymentMethod, "invoice");
    assert.equal(quote.price.total, "48.00");
  });
});

test("a journey that was already imported is blocked", async () => {
  await withApp(["admin"], { findDuplicate: async () => ({ id: "old", reference: "RMB-000009" }) }, async (baseUrl, saved) => {
    const { token, cookie } = await csrf(baseUrl);
    const response = await post(baseUrl, "/bookings/aggregator/agg-1/confirm", cookie, { _csrf: token, ...confirmBody });
    assert.equal(response.status, 409);
    assert.match(await response.text(), /RMB-000009/);
    assert.equal(saved.length, 0);
  });
});
