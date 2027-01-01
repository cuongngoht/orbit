import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { classifyCliFailure, stillWaited, waitsFor } from "./run-failure.js";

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

  test("what a subscription says once it has no more is the same failure, whichever CLI says it", () => {
    for (const text of ["You've hit your usage limit.", "You've hit your limit · resets 3pm (UTC)", "Claude AI usage limit reached"]) {
      const res = classifyCliFailure({ isError: true, subtype: "error", text, signal: null, exitCode: 1, stderrTail: "" });
      assert.equal(res.kind, "provider_quota", text);
      assert.ok(res.detail.startsWith("AI model quota reached. Switch this employee's model or AI connection"), res.detail);
    }
    for (const text of ["The build hit its memory limit", "Too many files: the limit is 200"]) {
      assert.equal(classifyCliFailure({ isError: true, subtype: "error", text, signal: null, exitCode: 1, stderrTail: "" }).kind, "cli_error", text);
    }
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

// The lines are what the CLIs of the image printed behind a way out that refused every host (2026-12-29).
describe("what an AI CLI says it waits for while it goes on trying", () => {
  const after = (...lines: Record<string, unknown>[]): string | null => lines.reduce<string | null>(waitsFor, null);
  const offline = { type: "error", message: "Reconnecting... waiting for network (Connection failed: error sending request)" };

  test("codex-cli says it on a line of its own, and waits for the network without an end", () => {
    const fallsBack = { type: "item.completed", item: { id: "item_0", type: "error", message: "Falling back from WebSockets to HTTPS transport." } };
    const again = { type: "error", message: "Reconnecting... 2/5 (stream disconnected before completion: URL error)" };
    assert.equal(after({ type: "thread.started", thread_id: "t" }, { type: "turn.started" }), null);
    assert.equal(after({ type: "turn.started" }, again, fallsBack, offline), offline.message);
    assert.equal(stillWaited(offline.message), "It was still waiting for its AI provider when its time was over: Reconnecting... waiting for network (Connection failed: error sending request).");
  });

  test("Claude Code says each of its tries, and with which status one was refused", () => {
    const again = (attempt: number, error_status: number | null) => ({ type: "system", subtype: "api_retry", attempt, max_retries: 10, retry_delay_ms: 33019, error_status, error: "unknown" });
    assert.equal(after({ type: "system", subtype: "init", tools: [] }, again(6, null)), "6 of 10 tries failed");
    assert.equal(after(again(6, null), again(7, 529)), "7 of 10 tries failed (HTTP 529)");
    assert.equal(after(again(7, 529), { type: "system", subtype: "status" }), "7 of 10 tries failed (HTTP 529)", "another line about itself is no answer");
  });

  test("the next thing it does ends the wait, and nothing is said of one that is over", () => {
    assert.equal(after(offline, { type: "item.started", item: { id: "i", type: "agent_message" } }), null);
    assert.equal(after(offline, { type: "turn.failed", error: { message: "quota" } }), null);
    assert.equal(after({ type: "system", subtype: "api_retry", attempt: 1, max_retries: 10, error_status: null }, { type: "assistant", message: { content: [] } }), null);
    assert.equal(stillWaited(null), null);
  });

  test("it is one line, kept whole until secrets are out of it, and said no longer than a line", () => {
    const long = after({ type: "error", message: `Reconnecting...\n${"later ".repeat(100)}` });
    assert.equal(long, `Reconnecting... ${"later ".repeat(100).trim()}`);
    const said = stillWaited(long) ?? "";
    assert.ok(said.length < 400 && said.endsWith("later later\u2026"), said);
    assert.equal(after({ type: "error", message: " " }), null);
    assert.equal(after({ type: "error" }), null);
  });
});
