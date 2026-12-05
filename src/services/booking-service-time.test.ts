import assert from "node:assert/strict";
import test from "node:test";
import { decideServiceTimePrice } from "./booking-service-time";

test("a re-priced ride adds the difference to an unpaid payable total and keeps earlier dispatcher amendments", () => {
  assert.deepEqual(decideServiceTimePrice({ originalTotal: "27.00", repricedTotal: "31.00", currentTotal: "27.00", paid: false }), {
    outcome: "amended", payableTotal: "31.00", difference: "4.00"
  });
  assert.deepEqual(decideServiceTimePrice({ originalTotal: "27.00", repricedTotal: "31.00", currentTotal: "20.00", paid: false }), {
    outcome: "amended", payableTotal: "24.00", difference: "4.00"
  });
});

test("a paid booking keeps its total and records the price difference for manual settlement", () => {
  assert.deepEqual(decideServiceTimePrice({ originalTotal: "27.00", repricedTotal: "25.00", currentTotal: "27.00", paid: true }), {
    outcome: "manual-settlement", payableTotal: null, difference: "-2.00"
  });
});

test("an unchanged or incomplete re-price never changes the payable total", () => {
  assert.deepEqual(decideServiceTimePrice({ originalTotal: "27.00", repricedTotal: "27.00", currentTotal: "27.00", paid: false }), {
    outcome: "unchanged", payableTotal: null, difference: "0.00"
  });
  assert.deepEqual(decideServiceTimePrice({ originalTotal: "27.00", repricedTotal: null, currentTotal: "27.00", paid: false }), {
    outcome: "review-required", payableTotal: null, difference: null
  });
  assert.deepEqual(decideServiceTimePrice({ originalTotal: null, repricedTotal: "31.00", currentTotal: "27.00", paid: false }), {
    outcome: "review-required", payableTotal: null, difference: null
  });
});

test("a reduction that would leave no payable amount is flagged for review instead of being applied", () => {
  assert.deepEqual(decideServiceTimePrice({ originalTotal: "27.00", repricedTotal: "22.00", currentTotal: "4.00", paid: false }), {
    outcome: "review-required", payableTotal: null, difference: "-5.00"
  });
});
