import assert from "node:assert/strict";
import test from "node:test";
import express from "express";
import { domainRoutingMiddleware } from "./domain-routing";

test("routes application entry points to their reserved domains", async () => {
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
    assert.equal(appRoot.status, 404);
    const appWidget = await request("app.ridematrix.uk", "/booking-widget");
    assert.equal(appWidget.status, 404);

    const loginRoot = await request("login.ridematrix.uk", "/");
    assert.equal(loginRoot.status, 302);
    assert.equal(loginRoot.headers.get("location"), "/access");
    const bookingFromLogin = await request("login.ridematrix.uk", "/booking-widget");
    assert.equal(bookingFromLogin.status, 308);
    assert.equal(bookingFromLogin.headers.get("location"), "https://booking.ridematrix.uk/booking-widget");

    const bookingRoot = await request("booking.ridematrix.uk", "/");
    assert.equal(bookingRoot.status, 302);
    assert.equal(bookingRoot.headers.get("location"), "/booking-widget");
    const loginFromBooking = await request("booking.ridematrix.uk", "/access");
    assert.equal(loginFromBooking.status, 308);
    assert.equal(loginFromBooking.headers.get("location"), "https://login.ridematrix.uk/access");
    const privateRouteOnBooking = await request("booking.ridematrix.uk", "/vehicles");
    assert.equal(privateRouteOnBooking.status, 404);
    const widgetOnBooking = await request("booking.ridematrix.uk", "/booking-widget");
    assert.equal(await widgetOnBooking.text(), "application route");
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});
