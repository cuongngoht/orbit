// A responsibility in words: each word of its vocabulary has one, and a whole document says what will happen, whoever reads it.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  FINDING_FIELDS, noResources, ORBIT_REACHES, RESPONSIBILITY_ACTIONS, RESPONSIBILITY_EVENT_NAMES, RESPONSIBILITY_KINDS, STANDING_KINDS, THRESHOLD_MEASURES, WORK_TYPES,
  type ResponsibilityDocument, type StandingCondition, type TimeRule,
} from "./responsibilities.js";
import {
  conditionsInWords, daysInWords, EVIDENCE_TEXT, MEASURE_TEXT, ORBIT_REACH_TEXT, RESPONSIBILITY_ACTION_TEXT, RESPONSIBILITY_EVENT_TEXT, RESPONSIBILITY_KIND_TEXT, responsibilityInWords, standingInWords, timeInWords, WORK_TYPE_TEXT,
  type ResponsibilityPart,
} from "./responsibility-words.js";
import { EVIDENCE_KINDS } from "./verification.js";

test("every word of the vocabulary says something to a person", () => {
  for (const [names, text] of [
    [RESPONSIBILITY_KINDS, RESPONSIBILITY_KIND_TEXT], [WORK_TYPES, WORK_TYPE_TEXT], [RESPONSIBILITY_EVENT_NAMES, RESPONSIBILITY_EVENT_TEXT], [RESPONSIBILITY_ACTIONS, RESPONSIBILITY_ACTION_TEXT], [EVIDENCE_KINDS, EVIDENCE_TEXT],
    [ORBIT_REACHES, ORBIT_REACH_TEXT], [THRESHOLD_MEASURES, MEASURE_TEXT],
  ] as [readonly string[], Record<string, string>][]) {
    assert.deepEqual(Object.keys(text).sort(), [...names].sort());
    assert.equal(new Set(Object.values(text)).size, names.length, "no two are said the same");
  }
});

describe("when", () => {
  test("days of the week", () => {
    assert.deepEqual([[1, 2, 3, 4, 5], [7, 1], [1, 3, 5], [2], [1, 2, 3, 4, 5, 6, 7]].map(daysInWords), ["Monday to Friday", "Monday and Sunday", "Monday, Wednesday and Friday", "Tuesday", "every day"]);
  });
  test("every kind of time", () => {
    const says: [TimeRule, string][] = [
      [{ kind: "once", on: "2027-02-01", at: "08:00" }, "once, on 2027-02-01 at 08:00"],
      [{ kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" }, days: [1, 2, 3, 4, 5] }, "every 30 minutes, 08:00 to 17:00, Monday to Friday"],
      [{ kind: "every", minutes: 60 }, "every hour"],
      [{ kind: "every", minutes: 120, days: [6, 7] }, "every 2 hours, Saturday and Sunday"],
      [{ kind: "hourly", minute: 5 }, "every hour at 05 past"],
      [{ kind: "daily", at: "09:30" }, "every day at 09:30"],
      [{ kind: "working_days", at: "09:30" }, "every working day at 09:30"],
      [{ kind: "weekdays", days: [1, 5], at: "16:00" }, "Monday and Friday at 16:00"],
      [{ kind: "monthly", day: 1, at: "08:00" }, "on day 1 of every month at 08:00"],
      [{ kind: "quarterly", day: 5, at: "08:00" }, "on day 5 of every quarter at 08:00"],
      [{ kind: "day_begins", after: 0 }, "when its working day begins"],
      [{ kind: "day_begins", after: 60 }, "1 hour after its working day begins"],
      [{ kind: "day_ends", before: 45 }, "45 minutes before its working day ends"],
    ];
    for (const [rule, words] of says) assert.equal(timeInWords(rule), words);
  });
  test("every condition", () => {
    const of = (over: Partial<Record<string, unknown>>): StandingCondition => ({ hours: 1, workingDays: 2, times: 3, measure: "results_waiting", above: 3, ...over }) as unknown as StandingCondition;
    assert.equal(standingInWords(of({ kind: "unresolved", hours: 24 })), "something is still open 24 hours after it was opened");
    assert.equal(standingInWords(of({ kind: "failing_repeatedly" })), "the same check has failed 3 times within 1 hour");
    assert.equal(standingInWords(of({ kind: "threshold" })), "more than 3 results wait for you");
    assert.equal(new Set(STANDING_KINDS.map((kind) => standingInWords(of({ kind })))).size, STANDING_KINDS.length);
  });
});

test("what it asks of what it finds, however it is put together", () => {
  const says = (...all: Parameters<typeof conditionsInWords>[0][]): string => conditionsInWords({ all });
  assert.equal(says(), "nothing more");
  assert.equal(says({ field: "open", op: "eq", value: true }, { field: "labels", op: "contains", value: "ưu tiên" }), 'it is still open and its labels include "ưu tiên"');
  assert.equal(says({ any: [{ field: "severity", op: "in", value: ["1 - Critical", "2 - High"] }, { field: "priority", op: "lt", value: 2 }] }), '(its severity is "1 - Critical" or "2 - High" or its priority is less than 2)');
  assert.equal(says({ field: "draft", op: "neq", value: true }, { field: "event.order.id", op: "exists", value: true }), 'not that it is a draft and something says "order.id" of what was sent');
  for (const field of Object.keys(FINDING_FIELDS)) assert.doesNotMatch(says({ field, op: "neq", value: "x" }), /undefined/);
});

describe("a whole document", () => {
  const [TOOLS, HOOKS, VY, MAIL] = ["t", "h", "v", "m"];
  const document = (over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument => ({
    name: "Look into new bugs", description: "", objective: "No bug waits a day.", kind: "investigate",
    trigger: { kind: "time", rule: { kind: "every", minutes: 30, hours: { from: "08:00", until: "17:00" } }, timezone: null, missed: "skip", catchUp: 1 },
    sources: [{ kind: "today", repositories: [TOOLS] }, { kind: "event_source", sourceId: HOOKS, repositories: ["gone"] }], workTypes: ["bug"], conditions: { all: [] }, triage: { ai: false, question: "" },
    work: { instructions: "Tìm nguyên nhân.", deliverables: [{ name: "analysis.md", required: true }, { name: "fix.patch", required: false }], acceptanceCriteria: ["The cause is named."] },
    actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [TOOLS] }, verification: { by: "employee", reviewerId: VY, evidence: ["deliverables", "commands"] },
    limits: { startsPerDay: 3, minutesPerAttempt: 60, openResults: 3 }, askBeforeStart: false, escalation: { to: "owner", afterHours: 24 }, notify: { findings: true, problems: true }, priority: 5, critical: false, independent: false,
    expiry: { at: null, afterStarts: null }, ...over,
  });
  const names = { employee: "David", timezone: "Asia/Ho_Chi_Minh", of: { [TOOLS]: "acme/tools", [HOOKS]: "Acme on GitHub", [VY]: "Vy", [MAIL]: "support@acme.example", "teams:chat:c:1": "Release" } };
  const says = (over: Partial<ResponsibilityDocument>, part: ResponsibilityPart): string => responsibilityInWords(document(over), names).find((x) => x.part === part)?.words ?? "";

  test("says every part of it once, each in its own words, and what a person wrote as they wrote it", () => {
    const all = responsibilityInWords(document(), names);
    assert.deepEqual(all.map((x) => x.part).sort(), Object.keys(document()).sort());
    assert.ok(all.every((x) => !/undefined|null|\[object/.test(x.words)), JSON.stringify(all));
    assert.equal(says({}, "trigger"), "It begins every 30 minutes, 08:00 to 17:00 (Asia/Ho_Chi_Minh). A time nobody was there for is passed over.");
    assert.equal(says({}, "sources"), "It watches what is yours on your Orbit Today, in acme/tools and what Acme on GitHub hears of something that is gone.");
    assert.equal(says({}, "workTypes"), "It is about bugs only.");
    assert.equal(says({}, "work"), "Tìm nguyên nhân.\nIt hands in analysis.md and fix.patch (if there is one).\nIt is done when The cause is named.");
    assert.equal(says({}, "verification"), "Orbit Web sees to it that every file it had to hand in can be opened and says something and what it ran to try its result ended well. Vy checks it next. What is wrong goes back to David as often as their limits allow, and then to you with what was found. You accept a result, or do not: nothing is accepted for you.");
    assert.equal(says({ verification: { by: "nobody", reviewerId: null, evidence: [] } }, "verification"), "Nobody looks at a result before you do. You accept a result, or do not: nothing is accepted for you.");
    assert.equal(says({}, "limits"), "At most 3 pieces of work a day, 60 minutes an attempt. While 3 results wait for you it begins nothing new.");
  });
  test("other triggers, and what it may use and write to", () => {
    assert.equal(says({ trigger: { kind: "event", events: ["github.issue_opened", "github.check_failed"] } }, "trigger"), "It acts when an issue is opened on GitHub or a check fails on GitHub, in David's working time.");
    assert.equal(says({ trigger: { kind: "condition", condition: { kind: "no_progress", workingDays: 1 }, everyMinutes: 60 } }, "trigger"), "It looks every hour, in David's working time, whether a mission has not moved for 1 working day.");
    assert.match(says({ trigger: { kind: "time", rule: { kind: "every", minutes: 60 }, timezone: "Europe/Paris", missed: "catch_up", catchUp: 3 } }, "trigger"), /^It begins every hour, in David's working time \(Europe\/Paris\)\. Of times nobody was there for, the last 3 are made up for\.$/);
    assert.equal(says({ resources: noResources() }, "resources"), "It uses nothing beside its own sandbox.");
    assert.equal(says({ resources: { ...noResources(), repositories: [TOOLS], mailboxes: [MAIL], recipients: ["lan@acme.example", "teams:chat:c:1"] } }, "resources"), "It uses the repository acme/tools and the mailbox support@acme.example. It may write to lan@acme.example and Release, and to nobody else.");
  });
  test("when it ends, as its employee's clock says it", () => {
    assert.equal(says({}, "expiry"), "It goes on until somebody ends it.");
    assert.equal(says({ expiry: { at: "2027-03-31T17:00:00.000Z", afterStarts: 1 } }, "expiry"), "It ends on 2027-04-01 00:00 (Asia/Ho_Chi_Minh) or once 1 piece of work was begun.");
  });
});
