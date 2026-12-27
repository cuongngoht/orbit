import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { standingOf, type ProposedPullRequest } from "./pull-request-standing.js";

const TREE = "a".repeat(40);
const OTHER = "b".repeat(40);
const HEAD = "c".repeat(40);
const BASE = "d".repeat(40);

type Proposal = ProposedPullRequest["proposal"];
type Intent = NonNullable<ProposedPullRequest["intent"]>;

const proposed = (o: { proposal?: Partial<Proposal>; intent?: Partial<Intent> | null; pull?: ProposedPullRequest["pull"]; tree?: string } = {}): ProposedPullRequest => ({
  proposal: { id: "p1", providerTarget: "octo/one", state: "approval_requested", approvalKey: "apr-1", automatic: false, endedReason: null, cancelledAt: null, ...o.proposal },
  title: "Add the export",
  headBranch: "feat/export",
  headCommit: HEAD,
  baseBranch: "main",
  baseCommit: BASE,
  tree: o.tree ?? TREE,
  draft: false,
  intent: o.intent === undefined || o.intent === null ? null : { id: "i1", state: "pending", branchAt: null, dueAt: null, errorDetail: null, ...o.intent },
  pull: o.pull ?? null,
});

const pull = { number: 7, url: "https://github.com/octo/one/pull/7", state: "open", draft: false } as const;
const of = (...list: ProposedPullRequest[]) => standingOf({ deliveryTarget: "PR_VERIFIED", tree: TREE, candidateRef: "feat/export", active: true, proposed: list });

describe("where a work order's pull request stands", () => {
  test("none is asked for, or none was proposed", () => {
    assert.equal(standingOf({ deliveryTarget: "LOCAL_VERIFIED", tree: TREE, candidateRef: "x", active: true, proposed: [] }).status, "not_applicable");
    const none = of();
    assert.deepEqual([none.status, none.headBranch, none.may], ["not_opened", "feat/export", []]);
  });

  test("it waits for a person, then is being opened, then stands out there", () => {
    const waits = of(proposed());
    assert.deepEqual([waits.status, waits.approvalId, waits.branchOut, waits.may], ["pending_approval", "apr-1", false, ["cancel"]]);
    const opening = of(proposed({ proposal: { state: "dispatched" }, intent: { state: "pending", dueAt: "2027-01-04T01:00:00.000Z" } }));
    assert.deepEqual([opening.status, opening.nextAt, opening.may], ["opening", "2027-01-04T01:00:00.000Z", ["cancel"]]);
    const half = of(proposed({ proposal: { state: "dispatched" }, intent: { state: "in_flight", branchAt: "2027-01-04T01:00:00.000Z" } }));
    assert.deepEqual([half.status, half.branchOut, half.url], ["opening", true, null], "its branch is out there, and it is not opened");
    const opened = of(proposed({ proposal: { state: "completed" }, intent: { state: "completed", branchAt: "2027-01-04T01:00:00.000Z" }, pull }));
    assert.deepEqual([opened.status, opened.url, opened.number, opened.state, opened.may], ["opened", pull.url, 7, "open", ["look"]]);
    const over = standingOf({ deliveryTarget: "PR_VERIFIED", tree: TREE, candidateRef: null, active: false, proposed: [proposed({ proposal: { state: "completed" }, intent: { state: "completed" }, pull })] });
    assert.deepEqual([over.status, over.may], ["opened", []], "that of work that is over is read no more");
  });

  test("what nobody knows of is looked up, and what nobody can settle is a person's", () => {
    const unknown = of(proposed({ proposal: { state: "reconciling" }, intent: { state: "unknown", errorDetail: "no answer came" } }));
    assert.deepEqual([unknown.status, unknown.reason, unknown.may], ["unknown", "no answer came", ["look", "cancel"]]);
    const cancelled = of(proposed({ proposal: { state: "reconciling", cancelledAt: "2027-01-04T01:00:00.000Z" }, intent: { state: "unknown" } }));
    assert.deepEqual(cancelled.may, ["look"], "one that was called off is only read");
    const needs = of(proposed({ proposal: { state: "reconciling" }, intent: { state: "needs_human_reconciliation" } }));
    assert.deepEqual([needs.status, needs.may], ["needs_you", ["look", "again", "stop"]]);
    const over = standingOf({ deliveryTarget: "PR_VERIFIED", tree: TREE, candidateRef: null, active: false, proposed: [proposed({ proposal: { state: "reconciling" }, intent: { state: "needs_human_reconciliation" } })] });
    assert.deepEqual(over.may, ["look", "stop"], "of work that is over nothing new is begun");
  });

  test("one of another candidate is an earlier one's, and what nobody knows of yet stays said", () => {
    const opened = of(proposed({ proposal: { state: "completed" }, intent: { state: "completed" }, pull, tree: OTHER }));
    assert.deepEqual([opened.status, opened.url], ["outdated", pull.url]);
    assert.match(opened.reason ?? "", /another verified candidate/);
    assert.equal(of(proposed({ tree: OTHER })).status, "outdated");
    assert.equal(of(proposed({ proposal: { state: "reconciling" }, intent: { state: "unknown" }, tree: OTHER })).status, "unknown");
    const superseded = of(proposed({ proposal: { state: "superseded", endedReason: "main moved" } }));
    assert.deepEqual([superseded.status, superseded.reason], ["outdated", "main moved"]);
  });

  test("what answers for the work is what is not settled yet, then what is open of the candidate it is at", () => {
    const first = proposed({ proposal: { id: "p1", state: "completed" }, intent: { state: "completed" }, pull });
    const off = proposed({ proposal: { id: "p2", state: "cancelled", endedReason: "Another way." }, tree: OTHER });
    // The work went on to another candidate, whose pull request was called off, and came back to the first one.
    const back = of(off, first);
    assert.deepEqual([back.status, back.proposalId, back.url, back.reason], ["opened", "p1", pull.url, null]);
    const there = standingOf({ deliveryTarget: "PR_VERIFIED", tree: OTHER, candidateRef: "feat/export", active: true, proposed: [off, first] });
    assert.deepEqual([there.status, there.proposalId, there.earlier.map((e) => e.number)], ["failed", "p2", [7]]);
    // What nobody knows the end of is said first, whatever candidate it is of.
    const lost = proposed({ proposal: { id: "p3", state: "reconciling" }, intent: { state: "unknown" }, tree: OTHER });
    assert.deepEqual([of(lost, first).status, of(lost, first).earlier.length], ["unknown", 1]);
    assert.equal(of(first, lost).status, "unknown", "and wherever it stands among them");
  });

  test("one that came to nothing may be proposed again while its change is the verified one and its branch is not out there", () => {
    const failed = of(proposed({ proposal: { state: "failed", endedReason: "refused" }, intent: { state: "failed" } }));
    assert.deepEqual([failed.status, failed.reason, failed.may], ["failed", "refused", ["propose"]]);
    assert.deepEqual(of(proposed({ proposal: { state: "cancelled" } })).may, ["propose"]);
    assert.deepEqual(of(proposed({ proposal: { state: "failed" }, intent: { state: "failed", branchAt: "2027-01-04T01:00:00.000Z" } })).may, []);
    assert.deepEqual(of(proposed({ proposal: { state: "failed" }, tree: OTHER })).may, []);
  });

  test("one let go by the policy names no approval, and the others of the work are listed", () => {
    const now = proposed({ proposal: { id: "p2", state: "dispatched", automatic: true, approvalKey: null }, intent: {} });
    const s = of(now, proposed({ proposal: { state: "completed" }, intent: { state: "completed" }, pull: { ...pull, state: "closed" } }));
    assert.deepEqual([s.automatic, s.approvalId, s.earlier], [true, null, [{ number: 7, url: pull.url, state: "closed" }]]);
  });
});
