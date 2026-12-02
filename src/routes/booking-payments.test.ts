import assert from "node:assert/strict";
import express from "express";
import test from "node:test";
import { createBookingPaymentsRouter } from "./booking-payments";

async function withPaymentReturnPage(run: (baseUrl: string) => Promise<void>): Promise<void> {
  const app = express();
  app.set("view engine", "ejs");
  app.set("views", `${process.cwd()}/src/views`);
  app.use(createBookingPaymentsRouter({ appTitle: "RideMatrix Test" }));
  const server = app.listen(0, "127.0.0.1");
  await new Promise<void>((resolve) => server.once("listening", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Payment return test server did not start.");
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));
  }
}

test("payment return page uses RideMatrix styling and offers customer account navigation", async () => {
  await withPaymentReturnPage(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/payment/return?result=received`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /Payment received/);
    assert.match(html, /We are confirming your payment and updating your booking/);
    assert.match(html, /href="\/account">Return to customer account/);
    assert.match(html, /href="\/">Return to RideMatrix home/);
    assert.match(html, /\/css\/app\.css\?v=20261202-5/);
  });
});

test("cancelled payment return page explains how to retry and retains account navigation", async () => {
  await withPaymentReturnPage(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/payment/return?result=cancelled`);
    const html = await response.text();
    assert.equal(response.status, 200);
    assert.match(html, /Payment not completed/);
    assert.match(html, /reopen the original payment link from your email/);
    assert.match(html, /href="\/account">Return to customer account/);
  });
});
