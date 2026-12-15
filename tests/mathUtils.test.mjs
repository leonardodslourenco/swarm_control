import test from "node:test";
import assert from "node:assert/strict";
import { computeStats } from "../src/mathUtils.mjs";

test("computeStats handles empty array", () => {
  assert.deepEqual(computeStats([]), {
    count: 0,
    sum: 0,
    min: null,
    max: null,
    avg: 0,
  });
});

test("computeStats computes count, sum, min, max, and rounded avg", () => {
  assert.deepEqual(computeStats([10, 20, 25]), {
    count: 3,
    sum: 55,
    min: 10,
    max: 25,
    avg: 18.33,
  });
  assert.deepEqual(computeStats([-5, 0, 5]), {
    count: 3,
    sum: 0,
    min: -5,
    max: 5,
    avg: 0,
  });
});

test("computeStats throws TypeError on invalid input", () => {
  assert.throws(() => computeStats(null), TypeError);
  assert.throws(() => computeStats([1, NaN]), TypeError);
  assert.throws(() => computeStats([1, Infinity]), TypeError);
  assert.throws(() => computeStats(["1"]), TypeError);
});
