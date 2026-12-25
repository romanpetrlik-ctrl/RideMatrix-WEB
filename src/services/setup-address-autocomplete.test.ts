import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import vm from "node:vm";

function createField(initialValue = "") {
  const listeners: Record<string, Array<() => void>> = {};
  return {
    value: initialValue,
    hidden: false,
    textContent: "",
    addEventListener(type: string, listener: () => void) {
      listeners[type] = listeners[type] || [];
      listeners[type].push(listener);
    },
    trigger(type: string) {
      (listeners[type] || []).forEach((listener) => listener());
    }
  };
}

function loadScript() {
  const source = fs.readFileSync(path.join(process.cwd(), "public/js/setup-address-autocomplete.js"), "utf8");
  const sandbox: { window: Record<string, any> } = { window: {} };
  vm.runInNewContext(source, sandbox);
  return sandbox.window;
}

function flushPromises(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 0));
}

async function bindForm(initialValues: Record<string, string> = {}) {
  const window = loadScript();
  const handlers: Record<string, (event: any) => void> = {};
  let autocompleteInstance: PlaceAutocomplete | undefined;
  class PlaceAutocomplete {
    includedRegionCodes: string[] = [];
    constructor() {
      autocompleteInstance = this;
    }
    setAttribute() {}
    addEventListener(type: string, handler: (event: any) => void) {
      handlers[type] = handler;
    }
  }
  window.RideMatrixMaps = { load: async () => true };
  window.google = {
    maps: {
      importLibrary: async () => ({ PlaceAutocompleteElement: PlaceAutocomplete })
    }
  };

  const names = [
    "operationalPlaceSearch", "houseNameNumber", "addressLine1", "addressLine2",
    "addressLine3", "cityTown", "county", "state", "postcode", "countryCode", "countryName",
    "latitude", "longitude", "providerName", "providerPlaceId", "editedAddressDetails",
    "operational-formattedAddress"
  ];
  const fields: Record<string, ReturnType<typeof createField>> = {};
  names.forEach((name) => { fields[name] = createField(initialValues[name]); });
  const host = {
    hidden: true,
    replaceChildren() {}
  };
  const status = createField();
  const form = {
    dataset: { addressAutocompleteBrowserKey: "test-browser-key" },
    querySelector(selector: string) {
      if (selector === "[data-place-autocomplete-host]") return host;
      if (selector === "#operationalPlaceStatus") return status;
      return fields[selector.slice(1)] || null;
    }
  };

  window.RideMatrixSetupAddressAutocomplete.bind(form);
  await flushPromises();
  return {
    fields,
    status,
    regionCodes: () => Array.from(autocompleteInstance?.includedRegionCodes || []).join(","),
    edit(name: string, value: string) {
      fields[name].value = value;
      fields[name].trigger("input");
    },
    async select(place: Record<string, unknown> = {}) {
      const selected = { ...downingStreet, ...place };
      handlers["gmp-select"]({ placePrediction: { id: selected.id, toPlace: () => selected } });
      await flushPromises();
    }
  };
}

const country = { longText: "United Kingdom", types: ["country"], shortText: "GB" };
const downingStreet = {
  id: "ChIJtest-place",
  fetchFields: async () => {},
  formattedAddress: "10 Downing Street, London SW1A 2AA, UK",
  location: { lat: () => 51.5034, lng: () => -0.1276 },
  addressComponents: [
    { longText: "10", types: ["street_number"] },
    { longText: "Downing Street", types: ["route"] },
    { longText: "London", types: ["postal_town"] },
    { longText: "SW1A", types: ["postal_code"] },
    { longText: "2AA", types: ["postal_code_suffix"] },
    country
  ]
};

test("operational address selection stores the Google Place ID and its exact coordinates", async () => {
  const { fields, status, regionCodes, select } = await bindForm();
  assert.equal(regionCodes(), "gb");
  await select();

  assert.equal(fields.providerName.value, "google");
  assert.equal(fields.providerPlaceId.value, "ChIJtest-place");
  assert.equal(fields.latitude.value, "51.5034");
  assert.equal(fields.longitude.value, "-0.1276");
  assert.equal(fields.countryCode.value, "GB");
  assert.equal(fields.operationalPlaceSearch.value, "10 Downing Street, London SW1A 2AA, UK");
  assert.equal(fields["operational-formattedAddress"].value, "10 Downing Street, London SW1A 2AA, UK");
  assert.match(status.textContent || "", /server will verify the UK address and coordinates/);

  fields.operationalPlaceSearch.trigger("input");
  assert.equal(fields.providerPlaceId.value, "");
  assert.equal(fields.latitude.value, "");
  assert.equal(fields.longitude.value, "");
});

test("correcting address details keeps the selected place and reports only the corrected fields", async () => {
  const { fields, edit, select } = await bindForm();
  edit("county", "Typed before selecting");
  await select();
  assert.equal(fields.editedAddressDetails.value, "");
  edit("houseNameNumber", "10A");
  edit("houseNameNumber", "10B");
  assert.equal(fields.providerPlaceId.value, "ChIJtest-place");
  assert.equal(fields.latitude.value, "51.5034");
  assert.equal(fields.editedAddressDetails.value, "houseNameNumber");
});

test("changing the street, town, postcode or country drops the selected place and says so", async () => {
  for (const name of ["addressLine1", "cityTown", "postcode", "countryCode", "countryName"]) {
    const { fields, status, edit, select } = await bindForm();
    await select();
    edit(name, "Changed");
    assert.equal(fields.providerPlaceId.value, "", name);
    assert.equal(fields.latitude.value, "", name);
    assert.match(status.textContent, /no longer verified/, name);
  }
});

test("details stored with a verified place are kept when the form is saved again", async () => {
  const { fields } = await bindForm({ providerPlaceId: "ChIJstored", houseNameNumber: "10A" });
  assert.equal(fields.providerPlaceId.value, "ChIJstored");
  assert.equal(fields.editedAddressDetails.value, "houseNameNumber,addressLine2,addressLine3,county,state");
});

test("a place without a postal_code component uses the postcode in its formatted address", async () => {
  const { fields, select } = await bindForm();
  await select({
    formattedAddress: "Undershore Road, Lymington SO41 5SB, UK",
    addressComponents: [
      { longText: "Undershore Road", types: ["route"] },
      { longText: "Lymington", types: ["postal_town"] },
      country
    ]
  });
  assert.equal(fields.providerPlaceId.value, "ChIJtest-place");
  assert.equal(fields.postcode.value, "SO41 5SB");
});

test("a named place without a street uses its display name as address line 1", async () => {
  const { fields, select } = await bindForm();
  await select({
    displayName: "Lymington Yacht Haven",
    addressComponents: [
      { longText: "Lymington", types: ["postal_town"] },
      { longText: "SO41 3QD", types: ["postal_code"] },
      country
    ]
  });
  assert.equal(fields.providerPlaceId.value, "ChIJtest-place");
  assert.equal(fields.addressLine1.value, "Lymington Yacht Haven");
});

test("manual operational address can be entered when Google Places is unavailable", () => {
  const window = loadScript();
  const status = createField();
  const search = createField();
  window.RideMatrixSetupAddressAutocomplete.bind({
    dataset: { addressAutocompleteBrowserKey: "" },
    querySelector(selector: string) {
      if (selector === "#operationalPlaceSearch") return search;
      if (selector === "#operationalPlaceStatus") return status;
      return null;
    }
  });
  assert.match(status.textContent || "", /enter the address manually/);
  assert.match(status.textContent || "", /dead-mileage will remain unavailable/);
});
