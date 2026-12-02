import assert from "node:assert/strict";
import test from "node:test";
import {
  buildBookingReference,
  DEFAULT_BOOKING_REFERENCE_SETTINGS,
  validateBookingReferenceSettings
} from "./booking-reference-settings";
import { SetupValidationError } from "./system-setup";

test("RideMatrix booking references retain the default format", () => {
  const settings = validateBookingReferenceSettings({ mode: "ridematrix", prefix: "", padding: "" });
  assert.deepEqual(settings, DEFAULT_BOOKING_REFERENCE_SETTINGS);
  assert.equal(buildBookingReference(1, settings), "RMB-000001");
});

test("custom booking references use the configured prefix and numeric width", () => {
  const settings = validateBookingReferenceSettings({ mode: "custom", prefix: "TAXI-UK", padding: "8" });
  assert.deepEqual(settings, { mode: "custom", prefix: "TAXI-UK", padding: 8 });
  assert.equal(buildBookingReference(42, settings), "TAXI-UK-00000042");
  assert.equal(buildBookingReference(123456789, settings), "TAXI-UK-123456789");
});

test("custom booking reference settings reject unsafe prefixes and invalid widths", () => {
  for (const prefix of ["", "-TAXI", "TAXI-", "TAXI/UK", "A".repeat(13)]) {
    assert.throws(
      () => validateBookingReferenceSettings({ mode: "custom", prefix, padding: 6 }),
      SetupValidationError
    );
  }
  for (const padding of ["0", "13", "1.5", "not-a-number"]) {
    assert.throws(
      () => validateBookingReferenceSettings({ mode: "custom", prefix: "TAXI", padding }),
      SetupValidationError
    );
  }
});
