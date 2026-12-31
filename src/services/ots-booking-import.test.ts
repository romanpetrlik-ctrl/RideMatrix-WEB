import assert from "node:assert/strict";
import test from "node:test";
import {
  OtsSummaryError,
  buildOtsBookingDraft,
  mapOtsVehicleClass,
  parseOtsSummary,
  previewValuesFromSummary,
  validatePreviewValues
} from "./ots-booking-import";

const SAMPLE = `Journey OTS-29122026184839-28659-1

Desired Vehicle
Saloon Car (1 Persons)

Luggage
Suitcases

Starting
Saturday 9th January 2027, 06:15 am

Route

 • Pick Up: 21, Church Leat, Downton, Salisbury, SP5 3PD
 • Drop Off: Bournemouth International Airport

Pick-Up Instructions (Given To Customer)
Meet the passenger at the secret gate and call SECRETWORD.

Head Passenger
Joe Williamson

Mobile Number
+447841138579

Fare Accepted
You have accepted this job for £48.00.
`;

test("parseOtsSummary reads the copied OTS summary", () => {
  const summary = parseOtsSummary(SAMPLE);
  assert.equal(summary.externalReference, "OTS-29122026184839-28659-1");
  assert.equal(summary.passengers, 1);
  assert.equal(summary.serviceDate, "2027-01-09");
  assert.equal(summary.serviceTime, "06:15");
  assert.equal(summary.pickup, "21, Church Leat, Downton, Salisbury, SP5 3PD");
  assert.equal(summary.dropoff, "Bournemouth International Airport");
  assert.equal(summary.passengerName, "Joe Williamson");
  assert.equal(summary.passengerPhone, "+447841138579");
  assert.equal(summary.fare, "48.00");
  assert.equal(JSON.stringify(summary).includes("SECRETWORD"), false);
});

test("parseOtsSummary rejects incomplete text", () => {
  assert.throws(() => parseOtsSummary(""), OtsSummaryError);
  assert.throws(() => parseOtsSummary("Journey OTS-1-2-3\n\nHead Passenger\nJoe"), OtsSummaryError);
});

test("mapOtsVehicleClass picks an available class by passengers", () => {
  const classes = [{ key: "standard_sedan_hatchback" }, { key: "multi_seater" }, { key: "minibus" }];
  assert.equal(mapOtsVehicleClass("Saloon Car", 1, classes), "standard_sedan_hatchback");
  assert.equal(mapOtsVehicleClass("Saloon Car", 5, classes), "multi_seater");
  assert.equal(mapOtsVehicleClass("Saloon Car", 1, []), null);
});

test("preview values require suitcases and the draft is an invoice booking paid by the aggregator", () => {
  const values = previewValuesFromSummary(parseOtsSummary(SAMPLE), "standard_sedan_hatchback");
  assert.ok(validatePreviewValues(values).some((error) => error.field === "suitcases"));
  values.suitcases = "2";
  assert.deepEqual(validatePreviewValues(values), []);

  const draft = buildOtsBookingDraft(values, {
    aggregator: { id: "agg-1", name: "OTS", customerId: "cust-1" },
    manager: { id: "m1", name: "Manager" } as never,
    business: null
  });
  assert.equal(draft.paymentMethod, "invoice");
  assert.equal(draft.counts.adults, "1");
  assert.equal(draft.counts.lBaggage, "2");
  assert.equal(draft.aggregatorImport?.fare, "48.00");
  assert.equal(draft.aggregatorImport?.externalReference, "OTS-29122026184839-28659-1");
});
