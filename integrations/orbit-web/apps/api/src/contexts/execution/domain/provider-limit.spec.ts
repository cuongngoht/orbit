import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { limitMet, limitTold, overAt, type RunOnProvider } from "./provider-limit.js";

const NOW = Date.parse("2027-01-04T04:00:00Z");
const MINUTE = 60_000;
const run = (o: Partial<RunOnProvider> = {}): RunOnProvider => ({ began: "2027-01-04T03:59:00Z", answered: false, said: "", told: null, ...o });

describe("what a run says of its provider's limit", () => {
  test("a line that says there is no more, and until when", () => {
    const line = (info: Record<string, unknown>): Record<string, unknown> => ({ type: "rate_limit_event", rate_limit_info: info });
    assert.deepEqual(limitTold(line({ status: "rejected", rateLimitType: "five_hour", resetsAt: NOW / 1000 + 600 })), { until: NOW + 10 * MINUTE });
    assert.deepEqual(limitTold(line({ status: "rejected" })), { until: null });
    assert.equal(limitTold(line({ status: "allowed_warning", resetsAt: 1 })), null, "a warning is no limit");
    assert.equal(limitTold(line({ status: "allowed" })), null);
    assert.equal(limitTold({ type: "rate_limit_event" }), null);
    assert.equal(limitTold({ type: "assistant", rate_limit_info: { status: "rejected" } }), null);
  });

  test("what its CLI failed with", () => {
    assert.deepEqual(limitMet(run({ said: "RESOURCE_EXHAUSTED (code 429): quota reached. Resets in 3h25m." }), NOW), { until: NOW + 205 * MINUTE });
    assert.deepEqual(limitMet(run({ said: "429 Too Many Requests: rate limit exceeded" }), NOW), { until: null });
    assert.equal(limitMet(run({ said: "the AI CLI exited with code 1" }), NOW), null);
    assert.equal(limitMet(run({ said: "the pipeline of commit 4290 failed" }), NOW), null);
  });

  test("what it said on the way counts before the words it ended with", () => {
    assert.deepEqual(limitMet(run({ said: "quota reached, resets in 1h", told: { until: NOW + 5 * MINUTE } }), NOW), { until: NOW + 5 * MINUTE });
    assert.deepEqual(limitMet(run({ said: "You've hit your limit", told: { until: null } }), NOW), { until: null }, "whatever words it ended with");
  });

  test("one that was given what it asked for met none, and neither did one that never started", () => {
    assert.equal(limitMet(run({ answered: true, told: { until: NOW + MINUTE }, said: "rate limit exceeded" }), NOW), null);
    assert.equal(limitMet(run({ began: null, said: "rate limit exceeded" }), NOW), null);
  });
});

describe("when it is asked again", () => {
  test("when the provider said, and never later than a week and a day", () => {
    assert.equal(overAt({ until: NOW + 42 * MINUTE }, 1, NOW), NOW + 42 * MINUTE);
    assert.equal(overAt({ until: NOW + 400 * 24 * 60 * MINUTE }, 1, NOW), NOW + 8 * 24 * 60 * MINUTE);
  });
  test("where it did not say, or said a time that is over: later and later, up to four hours", () => {
    assert.deepEqual([1, 2, 3, 4, 5, 6, 40].map((met) => (overAt({ until: null }, met, NOW) - NOW) / MINUTE), [15, 30, 60, 120, 240, 240, 240]);
    assert.equal(overAt({ until: NOW - MINUTE }, 1, NOW), NOW + 15 * MINUTE);
  });
});
