import assert from "node:assert/strict";
import { test } from "node:test";
import type { ReviewTerms } from "@orbit-web/contracts";
import type { ReviewRequest } from "../../today/domain/review-request.js";
import { fateOf, type Around } from "./fate.js";
import type { Review } from "./review.js";
import { beforeOf, notCovered, notYet, outlookOf } from "./take.js";

const NOW = Date.parse("2027-01-05T12:00:00Z");
const before = (hours: number): string => new Date(NOW - hours * 3_600_000).toISOString();
const HEAD = "a".repeat(40);
const NEXT = "b".repeat(40);
const REPO = "11111111-1111-4111-8111-111111111111";
const OTHER = "22222222-2222-4222-8222-222222222222";
const RULE = { id: "rule-1", revision: 3 };

const terms = (over: Partial<ReviewTerms> = {}): ReviewTerms => ({ repositoryIds: [REPO], waitHours: 4, baseBranches: [], drafts: false, forks: false, commands: false, run: { cpuMillis: 1000, memoryMiB: 2048, timeoutMinutes: 30 }, ...over });
const request = (over: Partial<ReviewRequest> = {}): ReviewRequest => ({
  itemId: "item", provider: "github", number: 12, label: "#12", title: "Pay in euros", url: "https://github.com/octo/one/pull/12", author: "rob", providerRepositoryId: "9",
  place: { connector: "github", owner: "octo", project: null, name: "one" }, standing: "waits", ending: null, round: 1, since: { at: before(5), basis: "observed" },
  baseRef: "main", headSha: HEAD, headSince: before(5), draft: false, fork: false, checkedAt: before(0), ...over,
});
const review = (over: Partial<Review> = {}): Review => ({
  id: "review", repositoryId: REPO, number: 12, headSha: HEAD, label: "#12", itemId: "item", round: 1, fork: false, baseRef: "main", baseSha: null, baseCheckedAt: null, mergeBase: null,
  ruleId: RULE.id, ruleRevision: RULE.revision, eventId: null, commands: false, state: "preparing", code: null, reason: null, againAt: null, missionId: null, handoffId: null, draftedAt: null,
  createdAt: before(1), updatedAt: before(1), version: 1, ...over,
});
const letGo = (over: Partial<Review>): Review => review({ state: "let_go", code: "not_fetched", reason: "It could not be fetched.", ...over });

test("a rule is about the repositories, branches and kinds of pull requests it names", () => {
  const no = (t: Partial<ReviewTerms>, r: Partial<ReviewRequest> = {}, repository: string | null = REPO) => notCovered(terms(t), request(r), repository);
  assert.equal(no({}), null);
  assert.match(String(no({}, {}, null)), /no repository the company registered/);
  assert.match(String(no({}, {}, OTHER)), /repository the rule does not name/);
  assert.match(String(no({}, { fork: true })), /from a fork/);
  assert.equal(no({ forks: true }, { fork: true }), null);
  assert.match(String(no({}, { draft: true })), /still calls it a draft/);
  assert.equal(no({ drafts: true }, { draft: true }), null);
  assert.equal(no({ baseBranches: ["main", "release/1"] }), null);
  assert.equal(no({ baseBranches: ["release/1"] }), "it goes into main, and the rule is about release/1");
  assert.equal(no({ baseBranches: ["1", "2", "3", "4", "5", "6", "7"] }, { baseRef: null }), "it goes into a branch that is not known, and the rule is about 1, 2, 3, 4, 5 and 2 more");
});

test("it waits its hours out, and a new commit is let settle", () => {
  const wait = (r: Partial<ReviewRequest>) => notYet({ waitHours: 4 }, request(r), NOW);
  assert.equal(wait({ since: { at: before(3.75), basis: "provider" } }), "it has waited 3 h 45 min of 4 h");
  assert.equal(wait({ since: { at: before(4), basis: "provider" } }), null, "four hours are enough");
  assert.equal(wait({ headSha: null }), "its last commit is not known yet");
  assert.equal(wait({ baseRef: null }), "the branch it goes into is not known yet");
  assert.equal(wait({ headSince: before(0.2) }), "its last commit is new to Orbit, and another may follow");
  assert.equal(wait({ headSince: before(0.25) }), null);
});

test("one version is prepared once, whichever rules are about it", () => {
  const at = (reviews: Review[], r: Partial<ReviewRequest> = {}, rule = RULE) => beforeOf(reviews, request(r), rule, NOW);
  assert.deepEqual(at([]), { is: "nothing" });
  for (const state of ["preparing", "asked", "working", "checking"] as const) assert.deepEqual(at([review({ state })]), { is: "known", outlook: "done", why: "its draft is being prepared" }, state);
  assert.deepEqual(at([review({ state: "working" })], { headSha: NEXT }), { is: "known", outlook: "later", why: "the work on its version before ends first" });
  assert.deepEqual(at([review({ state: "ready", draftedAt: before(1) })], {}, { id: "rule-2", revision: 1 }), { is: "known", outlook: "done", why: "this version has its draft" });
  assert.deepEqual(at([review({ state: "ready", draftedAt: before(1) })], { headSha: NEXT }), { is: "nothing" }, "another version is another review");
});

test("a draft of this very version is looked at again rather than written again -- unless the branch it goes into moved", () => {
  const closed = review({ state: "stopped", code: "closed", reason: "The pull request was closed.", draftedAt: before(2) });
  assert.deepEqual(beforeOf([closed], request({ round: 2 }), RULE, NOW), { is: "draft", review: closed });
  const older = review({ state: "outdated", code: "head_moved", draftedAt: before(2) });
  assert.deepEqual(beforeOf([older], request(), RULE, NOW), { is: "draft", review: older }, "a push taken back brings the version back");
  assert.deepEqual(beforeOf([review({ state: "outdated", code: "base_moved", draftedAt: before(2) })], request(), RULE, NOW), { is: "nothing" });
});

test("what came to nothing is not begun for ever, and a review asked again starts afresh", () => {
  const at = (reviews: Review[], r: Partial<ReviewRequest> = {}, rule = RULE) => beforeOf(reviews, request(r), rule, NOW);
  assert.deepEqual(at([letGo({ againAt: new Date(NOW + 60_000).toISOString() })]), { is: "known", outlook: "later", why: "it could not be fetched" });
  assert.deepEqual(at([letGo({ againAt: before(0.1) })]), { is: "nothing" });
  assert.deepEqual(at([letGo({ code: "change_too_large", reason: "The change touches 900 files." })]), { is: "known", outlook: "never", why: "the change touches 900 files" });
  const conditions = letGo({ code: "conditions_not_met", reason: "What the rule asks does not hold." });
  assert.equal(at([conditions]).is, "known");
  assert.equal(at([conditions], {}, { id: RULE.id, revision: 4 }).is, "nothing", "the rule changed since");
  assert.equal(at([conditions], {}, { id: "rule-2", revision: 3 }).is, "nothing", "another rule asks for something else");
  const stopped = (over: Partial<Review>) => review({ state: "stopped", missionId: "m", code: "rule_disabled", reason: "The rule was switched off.", ...over });
  assert.equal(at([stopped({}), stopped({})]).is, "nothing");
  assert.deepEqual(at([stopped({}), stopped({}), stopped({})]), { is: "known", outlook: "never", why: "work on this version was begun 3 times and came to nothing" });
  assert.deepEqual(at([stopped({ code: "work_ended", reason: "The work on it ended, and no draft came of it." })]), { is: "known", outlook: "never", why: "the work on it ended, and no draft came of it" });
  assert.equal(at([stopped({ code: "work_ended" }), stopped({}), stopped({})], { round: 2 }).is, "nothing");
});

test("a rule says what it does with each review that waits, and why", () => {
  const rule = { ...RULE, terms: terms() };
  const say = (r: Partial<ReviewRequest>, reviews: Review[] = [], repository: string | null = REPO) => {
    const o = outlookOf(rule, request(r), repository, reviews, NOW);
    return [o.outlook, o.why, o.draft?.id ?? null];
  };
  assert.deepEqual(say({}), ["prepare", "it has waited 5 h", null]);
  assert.deepEqual(say({ standing: "hidden" }), ["later", "its source has to be read again first", null]);
  assert.deepEqual(say({ since: { at: before(1), basis: "found" } }), ["later", "it has waited 1 h of 4 h", null]);
  assert.deepEqual(say({}, [], OTHER), ["never", "it is in a repository the rule does not name", null]);
  assert.deepEqual(say({}, [review({ state: "stopped", code: "closed", draftedAt: before(2) })]), ["prepare", "it has waited 5 h", "review"]);
  assert.deepEqual(say({}, [review({ state: "ready", draftedAt: before(2) })]), ["done", "this version has its draft", null]);
});

const around = (over: Partial<Around> = {}): Around => ({ request: request(), rule: { state: "enabled", source: "active", grant: "active", template: "active", terms: terms() }, mission: null, barred: null, ...over });
const rule = (over: Partial<Around["rule"]>): Partial<Around> => ({ rule: { ...around().rule, ...over } });

test("a review stands while its rule, its right and its version do", () => {
  for (const state of ["preparing", "asked"] as const) assert.deepEqual(fateOf(review({ state }), around()), { is: "stands" }, state);
  assert.deepEqual(fateOf(review({ state: "working", missionId: "m" }), around({ mission: "open" })), { is: "stands" });
  assert.deepEqual(fateOf(review({ state: "working", missionId: "m" }), around({ mission: "open", request: request({ round: 2 }) })), { is: "stands" }, "asked again at the same version, it is the same work");
});

test("what makes a draft idle ends a review wherever it stands", () => {
  const how = (r: Partial<Review>, over: Partial<Around>) => {
    const f = fateOf(review(r), around(over));
    return f.is === "ends" ? [f.as, f.why.code] : [f.is];
  };
  const ready: Partial<Review> = { state: "ready", missionId: "m", draftedAt: before(1) };
  const moved = { request: request({ headSha: NEXT }) };
  assert.deepEqual(how({}, moved), ["let_go", "head_moved"]);
  assert.deepEqual(how({ state: "working", missionId: "m" }, { ...moved, mission: "open" }), ["stopped", "head_moved"]);
  assert.deepEqual(how(ready, moved), ["outdated", "head_moved"]);
  for (const ending of ["closed", "reviewed", "request_withdrawn", "moved"] as const) assert.deepEqual(how(ready, { request: request({ standing: "over", ending }) }), ["stopped", ending], ending);
  assert.deepEqual(how(ready, { request: null }), ["stopped", "connection_ended"]);
  assert.deepEqual(how(ready, { request: request({ standing: "gone", ending: "connection_ended" }) }), ["stopped", "connection_ended"]);
});

test("what only says that Orbit may not go on ends the work, and leaves a draft that is ready", () => {
  const asks: [Partial<Around>, string][] = [
    [rule({ state: "disabled" }), "rule_disabled"],
    [rule({ state: "retired" }), "rule_retired"],
    [rule({ source: "paused" }), "source_paused"],
    [rule({ grant: "revoked" }), "automation_grant_revoked"],
    [rule({ grant: "expired" }), "automation_grant_expired"],
    [rule({ template: "retired" }), "template_retired"],
    [rule({ terms: null }), "rule_changed"],
    [rule({ terms: terms({ repositoryIds: [OTHER] }) }), "not_covered"],
    [rule({ terms: terms({ baseBranches: ["release/1"] }) }), "not_covered"],
    [{ barred: "Engineering may not read octo/one." }, "repository_not_readable"],
    [{ request: request({ standing: "barred" }) }, "access_lost"],
  ];
  for (const [over, code] of asks) {
    const working = fateOf(review({ state: "working", missionId: "m" }), around({ mission: "open", ...over }));
    assert.deepEqual([working.is, working.is === "ends" ? [working.as, working.why.code] : null], ["ends", ["stopped", code]], code);
    assert.deepEqual(fateOf(review({ state: "ready", missionId: "m", draftedAt: before(1) }), around({ mission: "open", ...over })), { is: "stands" }, `${code}, ready`);
  }
  const run = fateOf(review({ state: "working", missionId: "m", commands: true }), around({ mission: "open" }));
  assert.ok(run.is === "ends" && run.why.code === "rule_changed", "the rule does not let commands run any more");
});

test("work that ended without a draft is over, and what cannot be told now ends nothing and publishes nothing", () => {
  const over = fateOf(review({ state: "working", missionId: "m" }), around({ mission: "cancelled" }));
  assert.ok(over.is === "ends" && over.as === "stopped" && over.why.code === "work_ended");
  const hidden = around({ mission: "open", request: request({ standing: "hidden" }) });
  assert.equal(fateOf(review({ state: "checking", missionId: "m", draftedAt: before(1) }), hidden).is, "waits");
  assert.equal(fateOf(review({ state: "ready", missionId: "m", draftedAt: before(1) }), hidden).is, "stands");
});
