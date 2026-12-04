import assert from "node:assert/strict";
import test from "node:test";
import { parseFareTotal } from "./booking-fare-amendment";

test("fare amendment accepts only positive totals in £0.10 steps, normalised to two decimals", () => {
  assert.equal(parseFareTotal("44.2"), "44.20");
  assert.equal(parseFareTotal(" 44.20 "), "44.20");
  assert.equal(parseFareTotal("45"), "45.00");
  assert.equal(parseFareTotal("44.25"), null);
  assert.equal(parseFareTotal("0"), null);
  assert.equal(parseFareTotal("-10.00"), null);
  assert.equal(parseFareTotal("1e3"), null);
});
