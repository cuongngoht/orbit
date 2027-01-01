import assert from "node:assert/strict";
import { test } from "node:test";
import type { ResponsibilityDocument } from "@orbit-web/contracts";
import { listensTo, nameOf } from "./listens.js";

const source = { kind: "event_source", sourceId: "s1", repositories: [] } as const;
const of = (trigger: ResponsibilityDocument["trigger"], sources: ResponsibilityDocument["sources"]): string[] => listensTo({ trigger, sources });

test("only what waits for an event listens, and only to what could tell it", () => {
  const all: ResponsibilityDocument["sources"] = [{ ...source, repositories: [] }, { kind: "today", repositories: [] }, { kind: "orbit", reach: "own" }];
  assert.deepEqual(of({ kind: "event", events: ["github.issue_assigned", "orbit.work_blocked", "orbit.question_asked"] }, all), ["event_source:s1", "today", "orbit.work_blocked", "orbit.question_asked"]);
  assert.deepEqual(of({ kind: "event", events: ["orbit.work_blocked"] }, all), ["orbit.work_blocked"], "nothing outside tells of what happens in the office");
  assert.deepEqual(of({ kind: "event", events: ["webhook.received"] }, [{ kind: "orbit", reach: "own" }]), []);
  for (const trigger of [{ kind: "manual" }, { kind: "time", rule: { kind: "daily", at: "09:00" }, timezone: null, missed: "skip", catchUp: 1 }, { kind: "condition", condition: { kind: "no_progress", workingDays: 2 }, everyMinutes: 60 }] as const) assert.deepEqual(of(trigger, all), [], trigger.kind);
});

test("each of its sources has one name, wherever something is kept of it", () => {
  assert.deepEqual([nameOf({ ...source, repositories: [] }), nameOf({ kind: "today", repositories: [] }), nameOf({ kind: "orbit", reach: "company" })], ["event_source:s1", "today", "orbit"]);
});
