import assert from "node:assert/strict";
import { test } from "node:test";
import type { ResponsibilityDocument } from "@orbit-web/contracts";
import { byTheClock, listensTo, nameOf, writtenAt } from "./listens.js";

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

test("when a source wrote something down, by the clock the days go by", () => {
  const now = { clock: "2038-09-02T02:00:00.000Z", computer: "2027-01-02T04:00:00.000Z" };
  assert.equal(byTheClock("event_source:s1", "2027-01-02T03:30:00.000Z", now), "2038-09-02T01:30:00.000Z", "half an hour ago is half an hour ago");
  assert.equal(byTheClock("today", "2038-09-01T10:00:00.000Z", now), "2038-09-01T10:00:00.000Z");
  for (const source of ["event_source:s1", "today", "orbit"]) assert.equal(byTheClock(source, writtenAt(source, now), now), now.clock);
});
