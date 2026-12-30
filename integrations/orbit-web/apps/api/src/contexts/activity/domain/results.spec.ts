import assert from "node:assert/strict";
import { test } from "node:test";
import { ACTIVITY_ENTRY_KINDS, ACTIVITY_RESULTS, DELIVERY_STATES, EMAIL_OUTBOUND_STATES, PULL_REVIEW_STATES, TEAMS_OUTBOUND_STATES, TODAY_SYNC_STATES, TRIGGER_EXECUTION_STATES } from "@orbit-web/contracts";
import { COMES_TO, statesOf } from "./results.js";

test("every state an owner keeps comes to one of the log's words", () => {
  const owned = { reading: TODAY_SYNC_STATES, event: TRIGGER_EXECUTION_STATES, review: PULL_REVIEW_STATES, mail: EMAIL_OUTBOUND_STATES, message: TEAMS_OUTBOUND_STATES, result: DELIVERY_STATES } as const;
  for (const [kind, states] of Object.entries(owned)) assert.deepEqual(Object.keys(COMES_TO[kind as keyof typeof owned]).sort(), [...states].sort(), kind);
  for (const kind of ACTIVITY_ENTRY_KINDS) for (const word of Object.values(COMES_TO[kind])) assert.ok(ACTIVITY_RESULTS.includes(word), `${kind}: ${word}`);
});

test("a word finds the states that come to it, and no word finds them all", () => {
  assert.deepEqual(statesOf("message", "unknown"), ["unknown"]);
  assert.deepEqual(statesOf("mail", "unknown"), ["unknown", "needs_reconciliation"]);
  assert.deepEqual(statesOf("briefing", "failed"), [], "a briefing is there or it is not");
  assert.equal(statesOf("event", null).length, TRIGGER_EXECUTION_STATES.length);
});

test("what was handed over and never heard of again is not said to have failed, nor to be done", () => {
  assert.deepEqual([COMES_TO.step.unknown, COMES_TO.step.ambiguous, COMES_TO.message.unknown, COMES_TO.result.NEEDS_RECONCILIATION], ["unknown", "unknown", "unknown", "unknown"]);
});
