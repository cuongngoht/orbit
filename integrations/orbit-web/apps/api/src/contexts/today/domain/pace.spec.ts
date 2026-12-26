import assert from "node:assert/strict";
import { test } from "node:test";
import { afterFailure, afterReading } from "./pace.js";

const NOW = Date.parse("2026-03-02T01:00:00.000Z");
const seconds = (at: string): number => (Date.parse(at) - NOW) / 1000;

test("a source is read a whole interval after its last reading began", () => {
  assert.equal(seconds(afterReading(NOW, 30)), 1800);
});

test("one that fails is tried again sooner, later each time, never later than its interval", () => {
  const middle = (failures: number): number => seconds(afterFailure(NOW, 30, failures, null, () => 0.5));
  assert.deepEqual([1, 2, 3, 4, 5, 6, 60].map(middle), [60, 120, 240, 480, 960, 1800, 1800]);
});

test("two that fail together are not tried again together", () => {
  assert.equal(seconds(afterFailure(NOW, 30, 1, null, () => 0)), 45);
  assert.equal(seconds(afterFailure(NOW, 30, 1, null, () => 1)), 75);
});

test("a pause the provider asked for is waited out", () => {
  assert.equal(seconds(afterFailure(NOW, 30, 1, 600_000, () => 0.5)), 600);
});
