import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { selectAttemptRuntime, type RuntimeCandidate } from "./runtime-selection.js";

const cand = (over: Partial<RuntimeCandidate> & { runtime: "claude" | "codex" | "agy"; connectionId: string }): RuntimeCandidate => ({
  label: over.runtime,
  ready: true,
  readinessReason: null,
  models: [{ id: `${over.runtime}-model`, efforts: ["medium"] }],
  isolationSupported: true,
  costVisibility: "UNKNOWN",
  estimatedSpendUsd: null,
  ...over,
});

describe("factory attempt-boundary runtime selection", () => {
  test("respects owner preference order and falls back across claude -> codex -> agy under AUTO_AUTHORIZED", () => {
    const res = selectAttemptRuntime({
      mode: "AUTO_AUTHORIZED",
      preferredRuntime: "claude",
      preferenceOrder: ["claude", "codex", "agy"],
      allowedProviders: ["claude", "codex", "agy"],
      requireIsolation: true,
      mandatoryMaxSpendUsd: null,
      candidates: [
        cand({ runtime: "claude", connectionId: "c1", ready: false, readinessReason: "disconnected" }),
        cand({ runtime: "agy", connectionId: "c3", ready: true }),
        cand({ runtime: "codex", connectionId: "c2", ready: true }),
      ],
    });
    assert.equal(res.ok, true);
    if (res.ok) {
      assert.equal(res.selected.runtime, "codex");
      assert.equal(res.selected.costVisibility, "UNKNOWN");
    }
  });

  test("enforces project dataExportPolicy allowedProviders and blocks UNKNOWN cost under mandatory spend limit", () => {
    const filtered = selectAttemptRuntime({
      mode: "AUTO_AUTHORIZED",
      preferredRuntime: null,
      preferenceOrder: ["claude", "codex", "agy"],
      allowedProviders: ["agy"],
      requireIsolation: true,
      mandatoryMaxSpendUsd: null,
      candidates: [
        cand({ runtime: "claude", connectionId: "c1" }),
        cand({ runtime: "codex", connectionId: "c2" }),
        cand({ runtime: "agy", connectionId: "c3" }),
      ],
    });
    assert.equal(filtered.ok, true);
    if (filtered.ok) assert.equal(filtered.selected.runtime, "agy");

    const blocked = selectAttemptRuntime({
      mode: "AUTO_AUTHORIZED",
      preferredRuntime: null,
      preferenceOrder: ["claude", "codex", "agy"],
      allowedProviders: ["claude", "codex", "agy"],
      requireIsolation: true,
      mandatoryMaxSpendUsd: 5,
      candidates: [cand({ runtime: "claude", connectionId: "c1", costVisibility: "UNKNOWN" })],
    });
    assert.equal(blocked.ok, false);
    if (!blocked.ok) assert.equal(blocked.code, "mandatory_spend_unmeasurable");

    // Measurable fallback satisfies mandatory spend ceiling!
    const measurable = selectAttemptRuntime({
      mode: "AUTO_AUTHORIZED",
      preferredRuntime: null,
      preferenceOrder: ["claude", "codex", "agy"],
      allowedProviders: ["claude", "codex", "agy"],
      requireIsolation: true,
      mandatoryMaxSpendUsd: 5,
      candidates: [
        cand({ runtime: "claude", connectionId: "c1", costVisibility: "UNKNOWN" }),
        cand({ runtime: "codex", connectionId: "c2", costVisibility: "MEASURED", estimatedSpendUsd: 1.5 }),
      ],
    });
    assert.equal(measurable.ok, true);
    if (measurable.ok) assert.equal(measurable.selected.runtime, "codex");
  });
});
