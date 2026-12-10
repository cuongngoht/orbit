import assert from "node:assert/strict";
import { test } from "node:test";
import { isPerformanceWindow, PERFORMANCE_WINDOWS, PERFORMANCE_WINDOW_TEXT, performanceWindowOf } from "./performance.js";

test("performance windows are closed and default to 30d", () => {
  for (const w of PERFORMANCE_WINDOWS) {
    assert.equal(isPerformanceWindow(w), true);
    assert.ok(PERFORMANCE_WINDOW_TEXT[w].length > 0);
    assert.equal(performanceWindowOf(w), w);
  }
  assert.equal(performanceWindowOf(undefined), "30d");
  assert.equal(performanceWindowOf(""), "30d");
  assert.equal(performanceWindowOf("14d"), null);
  assert.equal(isPerformanceWindow("1y"), false);
});
