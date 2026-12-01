import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { domainRoutingMiddleware } from "./domain-routing";

test("redirects legacy subdomains to the app host and leaves app routes available", async () => {
  const app = express();
  app.set("trust proxy", true);
  app.use(domainRoutingMiddleware);
  app.use((_req, res) => res.status(200).send("application route"));
  const server = app.listen(0);
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const baseUrl = `http://127.0.0.1:${(server.address() as { port: number }).port}`;

  try {
    const request = (host: string, path: string) => fetch(`${baseUrl}${path}`, {
      headers: { "x-forwarded-host": host },
      redirect: "manual"
    });

    const appRoot = await request("app.ridematrix.uk", "/");
    assert.equal(appRoot.status, 200);
    const appBooking = await request("app.ridematrix.uk", "/booking");
    assert.equal(appBooking.status, 200);

    const loginRoot = await request("login.ridematrix.uk", "/");
    assert.equal(loginRoot.status, 308);
    assert.equal(loginRoot.headers.get("location"), "https://app.ridematrix.uk/login");
    const bookingFromLogin = await request("login.ridematrix.uk", "/booking-widget");
    assert.equal(bookingFromLogin.status, 308);
    assert.equal(bookingFromLogin.headers.get("location"), "https://app.ridematrix.uk/booking");

    const bookingRoot = await request("booking.ridematrix.uk", "/");
    assert.equal(bookingRoot.status, 308);
    assert.equal(bookingRoot.headers.get("location"), "https://app.ridematrix.uk/booking");
    const loginFromBooking = await request("booking.ridematrix.uk", "/access");
    assert.equal(loginFromBooking.status, 308);
    assert.equal(loginFromBooking.headers.get("location"), "https://app.ridematrix.uk/login");
    const legacyPluralBooking = await request("bookings.ridematrix.uk", "/public-booking/form?x=1");
    assert.equal(legacyPluralBooking.status, 308);
    assert.equal(legacyPluralBooking.headers.get("location"), "https://app.ridematrix.uk/public-booking/form?x=1");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
