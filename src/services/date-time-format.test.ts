import assert from "node:assert/strict";
import test from "node:test";
import {
  format24HourTime,
  formatEuropeanDate,
  formatEuropeanDateTime,
  formatEuropeanServiceDateTime
} from "./date-time-format";

test("formats ISO dates as day-month-year without timezone shifts", () => {
  assert.equal(formatEuropeanDate("2026-12-02"), "02-12-2026");
  assert.equal(formatEuropeanDate("2026-12-02T00:00:00.000Z"), "02-12-2026");
  assert.equal(formatEuropeanDate(""), "—");
});

test("formats timestamps in UK local time using a 24-hour clock", () => {
  assert.equal(formatEuropeanDateTime("2026-12-02T13:05:00.000Z"), "02-12-2026 13:05");
  assert.equal(formatEuropeanDateTime("2026-07-02T12:05:00.000Z"), "02-07-2026 13:05");
  assert.equal(formatEuropeanDateTime("not a date"), "—");
});

test("preserves times in 24-hour notation", () => {
  assert.equal(format24HourTime("22:45:00"), "22:45");
  assert.equal(format24HourTime("09:05"), "09:05");
  assert.equal(formatEuropeanServiceDateTime("2026-12-02", "22:45:00"), "02-12-2026 22:45");
  assert.equal(formatEuropeanServiceDateTime("2026-12-02T22:45:00.000Z", null), "02-12-2026 22:45");
});
