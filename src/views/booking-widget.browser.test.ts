import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import ejs from "ejs";
import { chromium } from "playwright-core";

const managedLocations = [
  {
    kind: "airport",
    id: "airport-t5",
    name: "Heathrow Terminal 5",
    category: "",
    sides: {
      pickup: { placeId: "t5-arrivals-place", label: "Arrivals" },
      dropoff: { placeId: "t5-departures-place", label: "Departures" }
    }
  },
  {
    kind: "poi",
    id: "poi-hilton",
    name: "Hilton Heathrow",
    category: "Hotel",
    sides: {
      pickup: { placeId: "hilton-place", label: "Main entrance" },
      dropoff: { placeId: "hilton-place", label: "Main entrance" }
    }
  }
];

test("booking widget offers managed locations before Google places and renders a server price estimate", async (t) => {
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
    const markup = await ejs.renderFile(path.join(process.cwd(), "src/views/partials/booking-widget-markup.ejs"), {
      mapsBrowserApiKey: "test-key",
      defaultServiceDate: "2030-01-01",
      defaultServiceTime: "15:00",
      timeHourOptions: Array.from({ length: 24 }, (_, hour) => String(hour).padStart(2, "0")),
      timeMinuteOptions: Array.from({ length: 12 }, (_, index) => String(index * 5).padStart(2, "0")),
      managedLocations,
      widgetAssetVersion: "test-version"
    });
    await page.setContent(`<!doctype html><html><body>${markup}</body></html>`);
    await page.evaluate(`(() => {
      class FakeSessionToken {}
      const place = (id, formattedAddress, houseNumber) => ({
        id,
        formattedAddress,
        addressComponents: [
          { types: ["country"], shortText: "GB", longText: "United Kingdom" },
          { types: ["street_number"], longText: houseNumber }
        ],
        fetchFields: () => Promise.resolve()
      });
      const prediction = (placeId, mainText, secondaryText, fullPlace) => ({
        placeId,
        mainText: { text: mainText },
        secondaryText: { text: secondaryText },
        text: { text: mainText + ", " + secondaryText },
        toPlace: () => fullPlace
      });
      window.RideMatrixMaps = { load: async () => true };
      window.google = {
        maps: {
          importLibrary: async () => {
            window.placesReady = true;
            return {
              AutocompleteSessionToken: FakeSessionToken,
              AutocompleteSuggestion: {
                fetchAutocompleteSuggestions: async (request) => {
                  window.lastAutocompleteRequest = request;
                  return {
                    suggestions: [
                      { placePrediction: prediction("t5-arrivals-place", "Heathrow Terminal 5", "Hounslow", place("t5-arrivals-place", "Heathrow Terminal 5, Hounslow", "1")) },
                      { placePrediction: prediction("google-place", "20 Main Road", "London", place("google-place", "20 Main Road, London, UK", "20")) }
                    ]
                  };
                }
              }
            };
          }
        }
      };
      window.fetch = async (_input, init) => {
        window.widgetRequestBody = String(init?.body ?? "");
        return new Response(JSON.stringify({
          ok: true, estimate: { minimum: "21.00", maximum: "38.00" }, token: "opaque-token"
        }), { status: 200, headers: { "content-type": "application/json" } });
      };
    })()`);
    await page.addScriptTag({ path: path.join(process.cwd(), "public/js/booking-widget.js") });
    await page.evaluate(() => (window as unknown as { RideMatrixBookingWidget: { mount: (root: Element | null, origin: string) => void } }).RideMatrixBookingWidget.mount(document.querySelector("[data-booking-widget]"), ""));
    await page.waitForFunction(() => (window as unknown as { placesReady?: boolean }).placesReady === true);
    assert.equal(await page.locator("#widget-date").inputValue(), "2030-01-01");
    assert.equal(await page.locator("#widget-hour").inputValue(), "15");
    assert.equal(await page.locator("#widget-minute").inputValue(), "00");

    await page.fill("#widget-pickup", "Heath");
    await page.waitForFunction(() => document.querySelectorAll('[data-place-options="pickup"] [role="option"]').length === 3);
    assert.deepEqual(
      await page.locator('[data-place-options="pickup"] .booking-widget__option-main').allTextContents(),
      ["Heathrow Terminal 5", "Hilton Heathrow", "20 Main Road"]
    );
    assert.deepEqual(await page.evaluate("window.lastAutocompleteRequest.includedRegionCodes"), ["gb"]);
    await page.locator('[data-place-options="pickup"] [role="option"]').first().click();
    assert.equal(await page.locator('[data-place-label="pickup"]').textContent(), "Heathrow Terminal 5 — Arrivals");

    await page.fill("#widget-dropoff", "20 Main");
    await page.waitForFunction(() => document.querySelectorAll('[data-place-options="dropoff"] [role="option"]').length === 2);
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("Enter");
    await page.waitForFunction(() => document.querySelector('[data-place-label="dropoff"]')?.textContent === "20 Main Road, London, UK");
    await page.waitForFunction(() => !(document.querySelector("[data-widget-estimate]") as HTMLElement).hidden);

    assert.equal(await page.locator("[data-estimate-value]").textContent(), "£21.00 – £38.00");
    assert.equal(await page.locator("[data-widget-token]").inputValue(), "opaque-token");
    assert.equal(await page.locator("[data-estimate-button]").textContent(), "Book Now");
    const requestBody = String(await page.evaluate("window.widgetRequestBody"));
    assert.match(requestBody, /"pickupKind":"airport","pickupManagedId":"airport-t5"/);
    assert.match(requestBody, /"dropoffKind":"address","dropoffManagedId":"","dropoffPlaceId":"google-place"/);
    assert.match(requestBody, /"dropoffHouseNameNumber":"20"/);
    assert.match(requestBody, /"serviceTime":"15:00"/);

    await page.fill("#widget-pickup", "Heath");
    await page.waitForFunction(() => document.querySelectorAll('[data-place-options="pickup"] [role="option"]').length === 3);
    await page.keyboard.press("Escape");
    assert.equal(await page.locator('[data-place-dropdown="pickup"]').isHidden(), true);
    assert.equal(await page.locator("[data-widget-estimate]").isHidden(), true);
    assert.equal(await page.locator("[data-widget-token]").inputValue(), "");
    assert.equal(await page.locator("[data-estimate-button]").textContent(), "Get indicative price");
    assert.deepEqual(pageErrors, []);
  } finally {
    await browser.close();
  }
});
