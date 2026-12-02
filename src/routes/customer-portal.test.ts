import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before } from "node:test";
import express from "express";
import type { SessionAccount } from "../services/api";
import type { CustomerPortalAccount } from "../services/customer-portal";
import { createCustomerPortalRouter } from "./customer-portal";

let server: http.Server;
let baseUrl: string;
let session: SessionAccount;
let portalAccount: CustomerPortalAccount | null;

before(async () => {
  const app = express();
  app.set("view engine", "ejs");
  app.set("views", `${process.cwd()}/src/views`);
  app.use(createCustomerPortalRouter({
    appTitle: "RideMatrix Test",
    loadSession: async () => session,
    loadPortalAccount: async () => portalAccount
  }));
  server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));
});

test("customer role sees only the portal data returned for their authenticated user", async () => {
  session = {
    authenticated: true,
    user: { id: "customer-user", email: "test.c.private@ridematrix.uk", roles: ["customer"] }
  };
  portalAccount = {
    name: "Test Customer",
    bookings: [{
      reference: "RM-123",
      serviceDate: "2026-09-20",
      serviceTime: "22:45",
      pickup: "Heathrow Airport",
      dropoff: "BH25 0TD",
      status: "Accepted"
    }]
  };

  const response = await fetch(`${baseUrl}/account/bookings`);
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.equal(response.headers.get("cache-control"), "no-store, no-cache, must-revalidate, private");
  assert.match(body, /test\.c\.private@ridematrix\.uk/);
  assert.match(body, /RM-123/);
  assert.match(body, /Heathrow Airport/);
  assert.match(body, /BH25 0TD/);
});

test("customer users without an explicit CRM link see no booking data", async () => {
  session = {
    authenticated: true,
    user: { id: "unlinked-user", email: "test.customer@ridematrix.uk", roles: ["customer"] }
  };
  portalAccount = null;

  const response = await fetch(`${baseUrl}/account/bookings`);
  const body = await response.text();

  assert.equal(response.status, 200);
  assert.match(body, /Customer access is not available/);
  assert.doesNotMatch(body, /RM-123/);
});

test("non-customer roles cannot open the customer portal", async () => {
  session = {
    authenticated: true,
    user: { id: "staff-user", email: "staff@example.com", roles: ["staff"] }
  };
  portalAccount = {
    name: "Must not leak",
    bookings: [{
      reference: "RM-SECRET",
      serviceDate: "2026-09-20",
      serviceTime: null,
      pickup: "Secret pickup",
      dropoff: "Secret dropoff",
      status: "Accepted"
    }]
  };

  const response = await fetch(`${baseUrl}/account/bookings`);
  const body = await response.text();

  assert.equal(response.status, 403);
  assert.doesNotMatch(body, /RM-SECRET|Secret pickup|Secret dropoff/);
});
