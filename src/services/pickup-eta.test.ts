import assert from "node:assert/strict";
import test from "node:test";
import { etaClockText, etaFromRoute } from "./pickup-eta";
import { renderSmsTemplate, validateSmsTemplate } from "./firetext-sms";

test("ETA at pickup is the En route time plus the drive time from the driver's position", () => {
  const now = new Date("2099-09-20T13:30:00Z");
  assert.equal(etaFromRoute(now, 15 * 60), "2099-09-20T13:45:00.000Z");
  assert.equal(etaFromRoute(now, -5), now.toISOString(), "negative durations never move the ETA backwards");
});

test("ETA shows the London clock time in summer (BST) and winter (GMT)", () => {
  assert.equal(etaClockText("2099-07-01T13:52:00Z"), "14:52");
  assert.equal(etaClockText("2099-12-01T13:52:00Z"), "13:52");
});

test("En route SMS carries the ETA and still fits 160 characters", () => {
  const template = "RideMatrix: driver en route to pickup for {{reference}}. ETA {{eta}}.";
  assert.equal(validateSmsTemplate(template), template);
  assert.equal(renderSmsTemplate(template, { reference: "RMB-000123", eta: "14:52" }), "RideMatrix: driver en route to pickup for RMB-000123. ETA 14:52.");
});
