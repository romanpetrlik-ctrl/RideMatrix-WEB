import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import test, { after, before, mock } from "node:test";
import express from "express";
import { initializeDatabase, query } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, TestDatabaseContext } from "../database/test-helper";
import { createCsrfProtection } from "../middleware/csrf";
import { getOperationalBase, isOperationalBaseVerified } from "../services/dead-mileage";
import { bootstrapRealInstallerSuperuser, saveOperatorProfile } from "../services/system-setup";
import { createOperatorSettingsRouter } from "./operator-settings";

const actor = { userId: "11111111-1111-1111-1111-111111111111", email: "installer@example.com", roles: ["superuser"] };
const googlePlace = {
  formattedAddress: "10 Downing Street, London SW1A 2AA, UK",
  addressComponents: [
    { longText: "10", types: ["street_number"] },
    { longText: "Downing Street", types: ["route"] },
    { longText: "London", types: ["postal_town"] },
    { longText: "England", types: ["administrative_area_level_1"] },
    { longText: "SW1A 2AA", types: ["postal_code"] },
    { longText: "United Kingdom", shortText: "GB", types: ["country"] }
  ],
  location: { latitude: 51.5034, longitude: -0.1276 }
};

let db: TestDatabaseContext | undefined;
let server: http.Server | undefined;
let baseUrl: string;
const previousServerKey = process.env.GOOGLE_MAPS_SERVER_API_KEY;

before(async () => {
  process.env.GOOGLE_MAPS_SERVER_API_KEY = "test-server-key";
  const realFetch = globalThis.fetch;
  mock.method(globalThis, "fetch", async (input: string | URL | Request, init?: RequestInit) =>
    String(input).startsWith("https://places.googleapis.com/")
      ? Response.json(googlePlace)
      : realFetch(input, init));

  db = await createTestDatabaseContext("test_operator_settings");
  await db.createAuthTables();
  await initializeDatabase();
  await query(`INSERT INTO roles (id, key) VALUES (100, 'superuser') ON CONFLICT DO NOTHING`);
  await query(`INSERT INTO users (id, email, status) VALUES ($1, $2, 'Active')`, [actor.userId, actor.email]);
  await bootstrapRealInstallerSuperuser({ actor, installerEmail: actor.email, name: "Alex", surname: "Operator" });
  await saveOperatorProfile(actor, { legalName: "Test Ltd", tradingName: null, licenceHolderName: "Alex Operator" });
  await query(`UPDATE system_setup_state SET status = 'completed'`);

  const app = express();
  app.set("view engine", "ejs");
  app.set("views", `${process.cwd()}/src/views`);
  app.use(express.urlencoded({ extended: false }));
  app.use(createCsrfProtection({ cookieSecure: false }));
  app.use(createOperatorSettingsRouter({
    appTitle: "RideMatrix Test",
    loadSession: async () => ({
      authenticated: true,
      user: { id: actor.userId, email: actor.email, roles: actor.roles, active_role: "superuser" }
    })
  }));
  server = app.listen(0);
  await new Promise<void>((resolve) => server!.once("listening", resolve));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

after(async () => {
  if (server) await new Promise<void>((resolve) => server!.close(() => resolve()));
  await safeCleanupTestDatabase(db);
  mock.restoreAll();
  if (previousServerKey === undefined) delete process.env.GOOGLE_MAPS_SERVER_API_KEY;
  else process.env.GOOGLE_MAPS_SERVER_API_KEY = previousServerKey;
});

test("a corrected operational address stays verified for dead mileage and keeps only the corrected details", async () => {
  const page = await fetch(`${baseUrl}/settings/operator`);
  const token = (await page.text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
  assert.ok(token);
  const response = await fetch(`${baseUrl}/settings/operator`, {
    method: "POST",
    headers: {
      cookie: page.headers.get("set-cookie")!.split(";")[0],
      "content-type": "application/x-www-form-urlencoded"
    },
    body: new URLSearchParams({
      _csrf: token,
      section: "address",
      addressType: "operational",
      houseNameNumber: "10A",
      addressLine1: "Downing Street",
      cityTown: "Londýn",
      state: "Anglie",
      postcode: "SW1A 2AA",
      countryCode: "GB",
      countryName: "Spojené království",
      providerName: "google",
      providerPlaceId: "ChIJdowning",
      editedAddressDetails: "houseNameNumber"
    }),
    redirect: "manual"
  });
  assert.equal(response.status, 303);

  const saved = await query(
    `SELECT house_name_number, city_town, state, country_name, formatted_address
       FROM operator_addresses WHERE address_type = 'operational'`
  );
  assert.deepEqual(saved.rows[0], {
    house_name_number: "10A",
    city_town: "London",
    state: "England",
    country_name: "United Kingdom",
    formatted_address: "10A Downing Street, London, England, SW1A 2AA, United Kingdom"
  });
  const base = await getOperationalBase();
  assert.equal(isOperationalBaseVerified(base), true);
  assert.equal(base?.latitude, 51.5034);
});
