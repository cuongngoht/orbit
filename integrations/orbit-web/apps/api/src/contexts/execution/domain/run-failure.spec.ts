import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { classifyCliFailure } from "./run-failure.js";

describe("CLI failure diagnostic classifier (execution domain)", () => {
  test("classifies RESOURCE_EXHAUSTED / 429 quota errors cleanly with reset window and Repin guidance without raw truncated JSON", () => {
    const res = classifyCliFailure({
      isError: true,
      subtype: "error",
      text: "Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 33h58m10s.",
      signal: null,
      exitCode: 1,
      stderrTail:
        'error: Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 33h58m10s. AGY_ERROR: {"short_error":"RESOURCE_EXHAUSTED (code 429): Individual quota reached","status":"RESOURCE_EXHAU',
    });
    assert.equal(res.kind, "provider_quota");
    assert.ok(res.detail.includes("resets in 33h58m10s"));
    assert.ok(res.detail.includes("Repin"));
    assert.ok(!res.detail.includes("AGY_ERROR"));

    const thirdParty = classifyCliFailure({
      isError: true,
      subtype: "error",
      text: "Third-party quota reached. Please switch to Gemini models or upgrade your subscription to increase your limits. Resets in 120h34m47s.",
      signal: null,
      exitCode: 1,
      stderrTail: "",
    });
    assert.equal(thirdParty.kind, "provider_quota");
    assert.ok(thirdParty.detail.includes("resets in 120h34m47s"));
  });

  test("classifies authentication failures cleanly", () => {
    const res = classifyCliFailure({
      isError: true,
      subtype: "error",
      text: "UNAUTHENTICATED: token expired",
      signal: null,
      exitCode: 1,
      stderrTail: "",
    });
    assert.equal(res.kind, "provider_auth");
    assert.ok(res.detail.includes("Settings → AI Connections"));
  });

  test("deduplicates stderrTail when it repeats result text on generic CLI errors", () => {
    const res = classifyCliFailure({
      isError: true,
      subtype: "error",
      text: "Tool execution timed out waiting for sandbox response",
      signal: null,
      exitCode: 1,
      stderrTail: "error: Tool execution timed out waiting for sandbox response (extra details)",
    });
    assert.equal(res.kind, "cli_error");
    assert.equal(res.detail, "the AI CLI reported an error (error): Tool execution timed out waiting for sandbox response.");
  });

  test("preserves non-redundant stderr tail and signal/exit code reporting", () => {
    const signaled = classifyCliFailure({
      isError: false,
      subtype: null,
      text: null,
      signal: "SIGKILL",
      exitCode: null,
      stderrTail: "OOM killer terminated child",
    });
    assert.equal(signaled.kind, "cli_error");
    assert.equal(signaled.detail, "the AI CLI was stopped by SIGKILL (OOM killer terminated child).");
  });
});
