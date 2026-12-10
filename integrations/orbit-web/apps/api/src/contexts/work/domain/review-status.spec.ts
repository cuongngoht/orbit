import assert from "node:assert/strict";
import { test } from "node:test";
import { REVIEW_STATUS_CODES } from "@orbit-web/contracts";
import { REVIEW_STATUS_ORDER, leadRunOf, reviewStatusOf, type LeadRun, type ReviewFacts } from "./review-status.js";

const LEAD: NonNullable<ReviewFacts["lead"]> = { name: "Mai", employment: "active", expired: false, state: "WAITING_FOR_SUBORDINATES", reason: null };
const facts = (over: Partial<ReviewFacts> = {}, lead: Partial<NonNullable<ReviewFacts["lead"]>> = {}): ReviewFacts => ({ reviewer: "lead", lead: { ...LEAD, ...lead }, run: null, leadBusyElsewhere: false, ...over });
const code = (f: ReviewFacts) => reviewStatusOf(f).code;

test("the rows are tried in the order the contract names", () => {
  assert.deepEqual([...REVIEW_STATUS_ORDER], [...REVIEW_STATUS_CODES]);
});

test("a mission's result is the person's to review, whatever else is true", () => {
  const s = reviewStatusOf({ reviewer: "owner", lead: null, run: null, leadBusyElsewhere: true });
  assert.equal(s.code, "owner_review");
  assert.match(s.text, /your review/);
});

test("a lead that cannot work reviews nothing: suspended, archived, or an engagement that ended -- before its own state", () => {
  assert.equal(code(facts({}, { employment: "suspended", state: "PAUSED" })), "lead_unavailable");
  assert.match(reviewStatusOf(facts({}, { employment: "archived" })).text, /Mai cannot work now \(archived\)/);
  assert.match(reviewStatusOf(facts({}, { expired: true })).text, /its engagement ended/);
  assert.equal(code(facts({}, { employment: "probation" })), "not_requested", "probation works");
});

test("a lead whose own work ended, or is gone, reviews nothing", () => {
  assert.equal(code(facts({}, { state: "CANCELLED" })), "lead_ended");
  assert.match(reviewStatusOf(facts({}, { state: "FAILED_FINAL" })).text, /ended \(failed final\)/);
  assert.match(reviewStatusOf(facts({}, { state: "CANCELLING" })).text, /is being cancelled/);
  assert.equal(code({ reviewer: "lead", lead: null, run: null, leadBusyElsewhere: false }), "lead_ended");
});

test("a paused or blocked lead waits for a person, even with a run waiting -- said with its reason", () => {
  const waiting = { state: "waiting_for_resources" as const, purpose: "review" as const, waitingReason: "The account's budget is spent.", stopping: false };
  const paused = reviewStatusOf(facts({ run: waiting }, { state: "PAUSED", reason: "Paused by the owner." }));
  assert.equal(paused.code, "lead_paused");
  assert.equal(paused.text, "Mai's work is paused: Paused by the owner. Its review starts once a person resumes it.");
  const blocked = reviewStatusOf(facts({ run: waiting }, { state: "BLOCKED", reason: "It needs the invoice export" }));
  assert.equal(blocked.code, "lead_blocked");
  assert.equal(blocked.text, "Mai is blocked: It needs the invoice export. Its review starts once that is settled.");
  assert.equal(reviewStatusOf(facts({}, { state: "BLOCKED" })).text, "Mai is blocked. Its review starts once that is settled.");
});

test("a review run that can never start as configured is said, before anything that waits", () => {
  const s = reviewStatusOf(facts({ run: { state: "unschedulable", purpose: "review", waitingReason: "It needs 8 CPUs; the account may use 4.", stopping: false }, leadBusyElsewhere: true }));
  assert.equal(s.code, "unschedulable");
  assert.equal(s.text, "Mai's review can never start as configured: It needs 8 CPUs; the account may use 4. Needs me says what would let it.");
});

test("a lead running its review is reviewing; running anything else first is said as what it does", () => {
  assert.equal(code(facts({ run: { state: "running", purpose: "review", waitingReason: null, stopping: false } }, { state: "REVIEWING" })), "reviewing");
  assert.equal(code(facts({ run: { state: "starting", purpose: "review", waitingReason: null, stopping: false } })), "reviewing");
  const answering = reviewStatusOf(facts({ run: { state: "running", purpose: "answer", waitingReason: null, stopping: false } }, { state: "ANSWERING" }));
  assert.equal(answering.code, "lead_working");
  assert.equal(answering.text, "Mai is answering its team's questions first: the review follows once that attempt ends.");
});

test("admission's own words say why a review run waits, with no second full stop", () => {
  const s = reviewStatusOf(facts({ run: { state: "waiting_for_resources", purpose: "review", waitingReason: "The account runs 2 attempts, its most at once.", stopping: false } }));
  assert.equal(s.code, "waiting_for_resources");
  assert.equal(s.text, "Its review waits for resources: The account runs 2 attempts, its most at once.");
  assert.equal(reviewStatusOf(facts({ run: { state: "waiting_for_resources", purpose: "review", waitingReason: null, stopping: false } })).text, "Its review waits for resources.");
  assert.equal(code(facts({ run: { state: "requested", purpose: "review", waitingReason: null, stopping: false } })), "requested");
});

test("with no run of its own: a lead busy elsewhere, else a review not asked for yet", () => {
  assert.equal(code(facts({ leadBusyElsewhere: true })), "lead_busy");
  assert.match(reviewStatusOf(facts({ leadBusyElsewhere: true })).text, /Mai is finishing other work/);
  assert.equal(code(facts()), "not_requested");
});

test("a run a stop was asked of does nothing more for the review: never 'reviewing' nor 'working first'", () => {
  assert.equal(code(facts({ run: { state: "running", purpose: "review", waitingReason: null, stopping: true } })), "not_requested");
  assert.equal(code(facts({ run: { state: "running", purpose: "answer", waitingReason: null, stopping: true }, leadBusyElsewhere: true })), "lead_busy");
});

test("of the two runs a lead can hold at once, the review rests on what it does now unless that is being stopped, else on what it waits with", () => {
  const run = (id: string, state: LeadRun["state"], stopping = false): LeadRun => ({ id, state, purpose: "review", waitingCode: null, waitingReason: null, waitingSince: null, stopping });
  assert.equal(leadRunOf([]), null);
  assert.equal(leadRunOf([run("p", "waiting_for_resources")])?.id, "p");
  assert.equal(leadRunOf([run("s", "running")])?.id, "s");
  assert.equal(leadRunOf([run("p", "requested"), run("s", "running")])?.id, "s", "the started one goes on: it is what the lead does now");
  assert.equal(leadRunOf([run("p", "unschedulable"), run("s", "unknown", true)])?.id, "p", "the started one is being stopped: what it waits with");
  assert.equal(leadRunOf([run("s", "starting", true)])?.id, "s", "only the one being stopped");
});
