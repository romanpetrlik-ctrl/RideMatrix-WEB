import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import { chromium } from "playwright-core";

test("booking widget selects verified UK places and renders a server price estimate", async (t) => {
  const executablePath = process.env.CHROMIUM_PATH
    ?? ["/usr/bin/chromium", "/usr/bin/google-chrome"].find((candidate) => fs.existsSync(candidate));
  if (!executablePath) {
    t.skip("Chromium executable not found");
    return;
  }
  const browser = await chromium.launch({ executablePath, headless: true, args: ["--no-sandbox"] });
  try {
    const page = await browser.newPage();
    const pageErrors: string[] = [];
    page.on("pageerror", (error) => pageErrors.push(error.message));
    await page.setContent(`
      <main data-booking-widget data-maps-key="test-key">
        <form data-widget-form>
          <div data-place-host="pickup"></div>
          <p data-place-label="pickup"></p>
          <div data-place-host="dropoff"></div>
          <p data-place-label="dropoff"></p>
          <input id="widget-date" type="date" value="2030-01-01">
          <select id="widget-hour"><option value="14">14</option><option value="15" selected>15</option></select>
          <select id="widget-minute"><option value="30">30</option><option value="00" selected>00</option></select>
          <button type="submit" data-estimate-button>Get indicative price</button>
          <p data-widget-status></p>
        </form>
        <section data-widget-estimate hidden>
          <span data-estimate-value></span>
          <form data-widget-start><input data-widget-token></form>
        </section>
      </main>
    `);
    await page.evaluate(`(() => {
      class FakeAutocomplete extends HTMLElement {}
      customElements.define("gmp-place-autocomplete", FakeAutocomplete);
      window.FakeAutocomplete = FakeAutocomplete;
      window.RideMatrixMaps = { load: async () => true };
      window.google = {
        maps: {
          importLibrary: async () => ({
            PlaceAutocompleteElement: FakeAutocomplete
          })
        }
      };
      let requestBody = "";
      window.fetch = async (_input, init) => {
        requestBody = String(init?.body ?? "");
        window.widgetRequestBody = requestBody;
        return new Response(JSON.stringify({
          ok: true, estimate: { minimum: "21.00", maximum: "38.00" }, token: "opaque-token"
        }), { status: 200, headers: { "content-type": "application/json" } });
      };
    })()`);
    await page.addScriptTag({ path: path.join(process.cwd(), "public/js/booking-widget.js") });
    await page.evaluate(() => (window as unknown as { RideMatrixBookingWidget: { mount: (root: Element | null, origin: string) => void } }).RideMatrixBookingWidget.mount(document.querySelector("[data-booking-widget]"), ""));
    await page.waitForFunction(() => document.querySelectorAll("gmp-place-autocomplete").length === 2);
    assert.equal(await page.locator("#widget-date").inputValue(), "2030-01-01");
    assert.equal(await page.locator("#widget-hour").inputValue(), "15");
    assert.equal(await page.locator("#widget-minute").inputValue(), "00");

    const selectPlacesScript = [
      "['pickup','dropoff'].forEach(function (key) {",
      "  var element = document.querySelector('[data-place-host=\"' + key + '\"] gmp-place-autocomplete');",
      "  var place = {",
      "    id: key + '-place',",
      "    formattedAddress: key === 'pickup' ? '10 High Street, London' : '20 Main Road, London',",
      "    addressComponents: [",
      "      { types: ['country'], shortText: 'GB', longText: 'United Kingdom' },",
      "      { types: ['street_number'], longText: key === 'pickup' ? '10' : '20' }",
      "    ],",
      "    fetchFields: function () { return Promise.resolve(); }",
      "  };",
      "  var event = new Event('gmp-select');",
      "  event.placePrediction = { toPlace: function () { return place; } };",
      "  element.dispatchEvent(event);",
      "});"
    ].join("\n");
    await page.evaluate(selectPlacesScript);
    await page.waitForFunction(() => document.querySelector('[data-place-label="pickup"]')?.textContent?.includes("High Street"));
    await page.locator("#widget-date").fill("2030-01-01");
    await page.selectOption("#widget-hour", "14");
    await page.selectOption("#widget-minute", "30");
    await page.waitForFunction(() => !(document.querySelector("[data-widget-estimate]") as HTMLElement).hidden);

    assert.equal(await page.locator("[data-estimate-value]").textContent(), "£21.00 – £38.00");
    assert.equal(await page.locator("[data-widget-token]").inputValue(), "opaque-token");
    const requestBody = String(await page.evaluate("window.widgetRequestBody"));
    assert.match(requestBody, /"pickupPlaceId":"pickup-place"/);
    assert.match(requestBody, /"dropoffHouseNameNumber":"20"/);
    assert.match(requestBody, /"serviceTime":"14:30"/);
    await page.selectOption("#widget-hour", "15");
    await page.selectOption("#widget-minute", "00");
    assert.equal(await page.locator("[data-widget-estimate]").isHidden(), true);
    assert.equal(await page.locator("[data-widget-token]").inputValue(), "");
    await page.waitForFunction(() => !(document.querySelector("[data-widget-estimate]") as HTMLElement).hidden);
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
  }
});
