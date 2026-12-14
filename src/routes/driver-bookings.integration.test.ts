import assert from "node:assert/strict";
import path from "node:path";
import test, { after, before } from "node:test";
import express from "express";
import { createCsrfProtection } from "../middleware/csrf";
import { initializeDatabase, query } from "../database/connection";
import { createTestDatabaseContext, safeCleanupTestDatabase, type TestDatabaseContext } from "../database/test-helper";
import type { SessionAccount } from "../services/api";
import { createDriverBookingsRouter } from "./driver-bookings";

let context: TestDatabaseContext | undefined;
let driverId: string;

before(async () => {
  context = await createTestDatabaseContext("test_driver_without_profile");
  await context.createAuthTables();
  await initializeDatabase();
  const inserted = await query<{ id: string }>(
    "INSERT INTO users (email, status) VALUES ('driver-no-profile@example.com', 'Active') RETURNING id"
  );
  driverId = inserted.rows[0].id;
});
after(async () => safeCleanupTestDatabase(context));

test("a driver without a driver_profiles row can open the profile, go online and save WhatsApp settings", async () => {
  const session = {
    authenticated: true,
    user: { id: driverId, email: "driver-no-profile@example.com", roles: ["driver"] }
  } as SessionAccount;
  const app = express();
  app.set("views", path.join(process.cwd(), "src/views"));
  app.set("view engine", "ejs");
  app.use(express.urlencoded({ extended: false }));
  app.use(createCsrfProtection({ appTitle: "Driver test", cookieSecure: false }));
  app.use(createDriverBookingsRouter({ appTitle: "Driver test", loadSession: async () => session }));
  const server = app.listen(0);
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
  try {
    const page = await fetch(`${baseUrl}/driver`);
    assert.equal(page.status, 200);
    const cookie = page.headers.get("set-cookie")?.split(";")[0];
    const token = (await page.text()).match(/name="_csrf" value="([^"]+)"/)?.[1];
    assert.ok(cookie && token);

    const headers = { "content-type": "application/x-www-form-urlencoded", cookie };
    const online = await fetch(`${baseUrl}/driver/presence`, {
      method: "POST", redirect: "manual", headers,
      body: new URLSearchParams({ _csrf: token, action: "online" })
    });
    assert.equal(online.status, 303);
    assert.equal(online.headers.get("location"), "/driver?notice=online");

    const afterRedirect = await fetch(`${baseUrl}/driver?notice=online`);
    assert.equal(afterRedirect.status, 200);

    const whatsapp = await fetch(`${baseUrl}/driver/whatsapp`, {
      method: "POST", redirect: "manual", headers,
      body: new URLSearchParams({ _csrf: token, whatsappPhone: "+420724982564", whatsappOptIn: "yes" })
    });
    assert.equal(whatsapp.status, 303);
    assert.equal(whatsapp.headers.get("location"), "/driver?notice=whatsapp-saved");
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
});
