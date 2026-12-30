// WHOSE MOVE A RESULT OF THE FACTORY'S IS: its owner's, once there is something to decide on -- and until then that of
// whoever it waits for.
import assert from "node:assert/strict";
import { test } from "node:test";
import type { FactoryCheckProvider, FactoryDeliveryReviewView, FactoryNextView } from "@orbit-web/contracts";
import { aheadOf } from "./orbit-work.js";

const delivery = (next: FactoryNextView, { approvalId = null, provider = "github_actions" }: { approvalId?: string | null; provider?: FactoryCheckProvider } = {}): FactoryDeliveryReviewView =>
  ({ next, pullRequest: { approvalId }, checks: { required: [{ provider }] } }) as unknown as FactoryDeliveryReviewView;
const DECISION = "orbit:decision:00000000-0000-4000-8000-000000000001";

test("while its provider checks it, it is the provider's move; while Orbit Web opens its pull request or looks for it, Orbit Web's", () => {
  const checking = { whose: "provider", move: "checks" } as const;
  assert.deepEqual(aheadOf(delivery(checking), []), { turn: { id: null, name: "GitHub" }, needs: [] });
  assert.deepEqual(aheadOf(delivery(checking, { provider: "azure_pipelines" }), []), { turn: { id: null, name: "Azure DevOps" }, needs: [] });
  for (const move of ["open", "look"] as const) assert.deepEqual(aheadOf(delivery({ whose: "orbit", move }), []), { turn: { id: null, name: "Orbit Web" }, needs: [] });
});

test("where another decision of theirs comes first, it names that one", () => {
  assert.deepEqual(aheadOf(delivery({ whose: "you", move: "approve" }, { approvalId: "apr-1" }), []), { turn: null, needs: ["orbit:approval:apr-1"] });
  assert.deepEqual(aheadOf(delivery({ whose: "you", move: "settle" }), [DECISION]), { turn: null, needs: [DECISION] });
});

test("anything else is theirs to decide on now, and so is what is no work of the Factory's", () => {
  for (const move of ["accept", "revise", "configure", "trace", "restore", "release"] as const) assert.deepEqual(aheadOf(delivery({ whose: "you", move }, { approvalId: "apr-1" }), [DECISION]), { turn: null, needs: [] }, move);
  assert.deepEqual(aheadOf(undefined, [DECISION]), { turn: null, needs: [] });
});
