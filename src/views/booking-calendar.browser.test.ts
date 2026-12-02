import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

test("calendar event opens a detail dialog with full journey and booking link", async (t) => {
  const executablePath = process.env.CHROMIUM_PATH
    ?? ["/usr/bin/chromium", "/usr/bin/google-chrome"].find((candidate) => fs.existsSync(candidate));
  if (!executablePath) {
    t.skip("Chromium executable not found");
    return;
  }
  const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    await page.setContent(`
      <button data-booking-id="booking-1" data-reference="RMB-000001" data-service-date="2027-03-10"
        data-service-time="14:30" data-pickup="10 High Street, London" data-dropoff="Airport Terminal 5"
        data-status="Accepted" data-live-status="" data-driver-name="Casey Driver" data-event-href="/bookings/booking-1">
        14:30 · LHR → BH25 0TD
      </button>
      <dialog data-calendar-dialog>
        <h2 data-dialog-reference></h2>
        <dd data-dialog-datetime></dd><dd data-dialog-pickup></dd><dd data-dialog-dropoff></dd>
        <dd data-dialog-status></dd><div data-dialog-live-row><dd data-dialog-live-status></dd></div>
        <div data-dialog-driver-row><dd data-dialog-driver></dd></div>
        <a data-dialog-open></a><button data-dialog-close>Close</button>
      </dialog>
    `);
    await page.addScriptTag({ path: path.join(process.cwd(), "public/js/booking-calendar.js") });
    await page.locator("[data-booking-id]").click();

    assert.equal(await page.locator("[data-calendar-dialog]").isVisible(), true);
    assert.equal(await page.locator("[data-dialog-reference]").textContent(), "RMB-000001");
    assert.equal(await page.locator("[data-dialog-pickup]").textContent(), "10 High Street, London");
    assert.equal(await page.locator("[data-dialog-dropoff]").textContent(), "Airport Terminal 5");
    assert.equal(await page.locator("[data-dialog-driver]").textContent(), "Casey Driver");
    assert.equal(await page.locator("[data-dialog-open]").getAttribute("href"), "/bookings/booking-1");

    await page.locator("[data-dialog-close]").click();
    assert.equal(await page.locator("[data-calendar-dialog]").isVisible(), false);
  } finally {
    await browser.close();
  }
});
