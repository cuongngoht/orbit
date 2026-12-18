// AN UPGRADED ACCOUNT'S POLICY (0.8.2), end to end on PostgreSQL: a policy in effect that names none of the actions a
// release added keeps refusing them -- nothing is published behind the owner's back -- and the account is offered ONE
// draft: the policy in effect, unchanged, plus the recommended rules for those actions. Asked again, it is the same
// draft; once the policy in effect moves past it, it is discarded (said so on the chain) and made again from the new
// one; published by the owner through the usual confirmation, nothing is missing and the auditor sees no unauthorized
// change.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import type { FindingList, PolicyOverview, RevisionView } from "@orbit-web/contracts";
import { UPGRADE_ACTIONS, upgradeMissing, type Constitution } from "@orbit-web/governance-core";
import { contextOf } from "../../src/modules/auth/principal.js";
import { PolicyService } from "../../src/modules/governance/policy.service.js";
import { startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

describe("an upgraded account's policy: the new actions refused until its owner publishes the one draft offered", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;

  const overview = async (): Promise<PolicyOverview> => (await b.get("/api/governance/policy")).body as PolicyOverview;
  const publish = async (change: (c: Constitution) => Constitution): Promise<RevisionView> => {
    const current = (await overview()).effective as RevisionView;
    const draft = await b.send("POST", "/api/governance/revisions", { document: change(current.document as Constitution) });
    assert.equal(draft.status, 201, JSON.stringify(draft.body));
    return publishDraft((draft.body as RevisionView).id, current.id);
  };
  const publishDraft = async (id: string, base: string): Promise<RevisionView> => {
    assert.equal((await b.send("POST", `/api/governance/revisions/${id}/validate`, {})).status, 200);
    const read = (await b.get(`/api/governance/revisions/${id}`)).body as RevisionView;
    const published = await b.send("POST", `/api/governance/revisions/${id}/publish`, { digest: read.digest, base, acknowledgedRisk: read.impact?.risk ?? "high" });
    assert.equal(published.status, 200, JSON.stringify(published.body));
    return published.body as RevisionView;
  };
  const prepare = async (): Promise<RevisionView | null> => {
    const r = await b.send("POST", "/api/governance/policy/upgrade", {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (r.body as { draft: RevisionView | null }).draft;
  };
  const owner = () => contextOf({ kind: "owner", accountId, userId: "u", sessionId: "s", username: "octo", fullName: "Octo", email: "o@x", csrfToken: "c", expiresAt: new Date(Date.now() + 60_000).toISOString() });

  before(async () => {
    h = await startHarness();
    b = h.owner as Browser;
    accountId = h.accountId as string;
    // The policy an account published before this release: none of its new actions named.
    await publish((c) => ({ ...c, rules: c.rules.filter((r) => !UPGRADE_ACTIONS.includes(r.action)) }));
  });

  after(async () => {
    await h?.close();
  });

  test("the policy in effect says nothing of the new actions: each is refused by default, and the overview names them", async () => {
    assert.deepEqual((await overview()).upgrade, { missing: [...UPGRADE_ACTIONS], draftId: null });
    const decision = await h.app.get(PolicyService).decide(owner(), { action: "objective.manage", resource: "obj-1", scope: "ACCOUNT" });
    assert.notEqual(decision.verdict, "allow");
    assert.ok(decision.reasonCodes.includes("DEFAULT_DECISION"), decision.reasonCodes.join(","));
  });

  test("one draft is offered -- the policy in effect plus the recommended rules -- and asked again it is the same", async () => {
    const effective = (await overview()).effective as RevisionView;
    const draft = (await prepare()) as RevisionView;
    assert.deepEqual([draft.source, draft.state, draft.basedOn], ["upgrade", "DRAFT", effective.id]);
    const before = (effective.document as Constitution).rules;
    const rules = (draft.document as Constitution).rules;
    assert.deepEqual(rules.slice(0, before.length), before, "the policy in effect, unchanged");
    assert.deepEqual(upgradeMissing(draft.document as Constitution), []);
    assert.equal((await prepare())?.id, draft.id);
    assert.equal((await overview()).upgrade?.draftId, draft.id);
    const made = await h.sql("SELECT data->>'revisionId' AS id FROM audit_events WHERE account_id = $1 AND event_type = 'policy.draft.created' AND data->>'source' = 'upgrade'", [accountId]);
    assert.deepEqual(made.map((r) => r.id), [draft.id], "made once");
  });

  test("a draft the policy in effect moved past is discarded -- said so on the chain -- and made again from the new one", async () => {
    const old = (await overview()).upgrade?.draftId as string;
    const moved = await publish((c) => ({ ...c, rules: [...c.rules, { id: "no-paste", action: "network.egress", resource: "pastebin.com:443", effect: "deny" }] }));
    assert.deepEqual((await overview()).upgrade?.draftId, null, "the old draft is no longer offered");
    const again = (await prepare()) as RevisionView;
    assert.notEqual(again.id, old);
    assert.equal(again.basedOn, moved.id);
    assert.ok((again.document as Constitution).rules.some((r) => r.id === "no-paste"), "made from the policy now in effect");
    assert.equal(((await b.get(`/api/governance/revisions/${old}`)).body as RevisionView).state, "DISCARDED");
    const said = await h.sql("SELECT data->>'cause' AS cause FROM audit_events WHERE account_id = $1 AND event_type = 'policy.discarded' AND data->>'revisionId' = $2", [accountId, old]);
    assert.deepEqual(said.map((r) => r.cause), ["stale_base"]);
  });

  test("published by its owner, nothing is missing, the new actions are decided by their rules, and no change is unauthorized", async () => {
    const effective = (await overview()).effective as RevisionView;
    const draft = (await prepare()) as RevisionView;
    await publishDraft(draft.id, effective.id);
    assert.equal((await overview()).upgrade, null);
    assert.equal(await prepare(), null, "nothing left to add");
    const decision = await h.app.get(PolicyService).decide(owner(), { action: "objective.manage", resource: "obj-1", scope: "ACCOUNT" });
    assert.equal(decision.verdict, "allow");
    const findings = ((await b.get("/api/governance/findings")).body as FindingList).findings.filter((f) => f.kind === "UNAUTHORIZED_POLICY_CHANGE");
    assert.deepEqual(findings, []);
  });
});
