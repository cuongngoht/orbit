import assert from "node:assert/strict";
import { test } from "node:test";
import { conversationClassOf, HELD_FOR_REVIEWS, RUN_PURPOSES, SCHEDULING_CLASSES, SCHEDULING_CLASS_TEXT, isRunPurpose, isSchedulingClass, schedulingClassOf, schedulingRank } from "./scheduling.js";

test("the classes come in the order admission takes them: recovery, a critical incident, reviews, what unblocks work, integration, work under way, new work, background", () => {
  assert.deepEqual([...SCHEDULING_CLASSES], ["SECURITY_RECOVERY", "CRITICAL_INCIDENT", "REVIEW", "REVISION_UNBLOCK", "FINALIZATION_PUBLICATION", "EXISTING_WORK_CONTINUATION", "NEW_WORK", "BACKGROUND"]);
  assert.ok(schedulingRank("REVIEW") < schedulingRank("NEW_WORK"));
  assert.ok(schedulingRank("SECURITY_RECOVERY") < schedulingRank("REVIEW"));
  assert.equal(schedulingRank("BACKGROUND"), SCHEDULING_CLASSES.length - 1);
  for (const c of SCHEDULING_CLASSES) assert.ok(SCHEDULING_CLASS_TEXT[c].length > 0);
});

test("every purpose has one class; work asked for again after an earlier attempt continues existing work", () => {
  const of = (purpose: (typeof RUN_PURPOSES)[number], attemptNo = 1) => schedulingClassOf({ purpose, attemptNo });
  assert.equal(of("recovery"), "SECURITY_RECOVERY");
  assert.equal(of("review"), "REVIEW");
  assert.equal(of("review", 4), "REVIEW", "a review stays a review whatever attempt it is");
  assert.equal(of("revision", 2), "REVISION_UNBLOCK");
  assert.equal(of("answer", 3), "REVISION_UNBLOCK");
  assert.equal(of("information", 2), "REVISION_UNBLOCK");
  assert.equal(of("integration", 5), "FINALIZATION_PUBLICATION");
  assert.equal(of("resume", 2), "EXISTING_WORK_CONTINUATION");
  assert.equal(of("retry", 2), "EXISTING_WORK_CONTINUATION");
  assert.equal(of("work"), "NEW_WORK");
  assert.equal(of("work", 2), "EXISTING_WORK_CONTINUATION");
  for (const p of RUN_PURPOSES) assert.ok(isSchedulingClass(of(p)));
  // What an employee began by itself comes after everything anybody gave; under way, or sent back, it is work like any other.
  const own = (purpose: (typeof RUN_PURPOSES)[number], attemptNo = 1) => schedulingClassOf({ purpose, attemptNo, own: true });
  assert.equal(own("work"), "BACKGROUND");
  for (const p of RUN_PURPOSES) assert.equal(own(p, 2), of(p, 2), p);
});

test("everything that is part of a critical incident comes before everything that is not, and waits for no review; what is brought back still goes first", () => {
  for (const p of RUN_PURPOSES) for (const attemptNo of [1, 3]) assert.equal(schedulingClassOf({ purpose: p, attemptNo, own: attemptNo === 1, critical: true }), p === "recovery" ? "SECURITY_RECOVERY" : "CRITICAL_INCIDENT", p);
  assert.equal(conversationClassOf("triage", true), "CRITICAL_INCIDENT");
  assert.ok(!HELD_FOR_REVIEWS.includes("CRITICAL_INCIDENT"));
  assert.ok(schedulingRank("CRITICAL_INCIDENT") < schedulingRank("REVIEW"));
});

test("only what is new waits for reviews: nothing under way, nothing a review or an answer unblocks", () => {
  assert.deepEqual([...HELD_FOR_REVIEWS], ["NEW_WORK", "BACKGROUND"]);
  assert.equal(isRunPurpose("review"), true);
  assert.equal(isRunPurpose("its team handed in: review"), false, "a sentence is never a purpose");
  assert.equal(isSchedulingClass("review"), false);
});

test("an answer a person waits for continues work under way; a plan nobody waits for comes last, after reviews", () => {
  assert.equal(conversationClassOf("answer"), "EXISTING_WORK_CONTINUATION");
  assert.equal(conversationClassOf("day_plan"), "BACKGROUND");
  assert.equal(conversationClassOf("triage"), "BACKGROUND", "what something is that was found waits for everything a person does");
  assert.ok(HELD_FOR_REVIEWS.includes(conversationClassOf("day_plan")) && !HELD_FOR_REVIEWS.includes(conversationClassOf("answer")));
});
