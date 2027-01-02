// WHAT A RESPONSIBILITY MAY SAY: closed words and plain values, each where it belongs, in one form -- and never code, a
// credential, or an action that work of its own may not do.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import {
  checkChangeResponsibility,
  checkCreateResponsibility,
  checkDuplicateResponsibility,
  checkEnableResponsibility,
  checkHandOverResponsibility,
  checkPreviewResponsibility,
  checkResponsibilityDocument,
  checkRunResponsibility,
  checkStandingCondition,
  checkTimeRule,
  checkTrigger,
  heardFrom,
  isMailRecipient,
  isTeamsRecipient,
  noResources,
  OUTSIDE_ACTIONS,
  RESPONSIBILITY_ACTIONS,
  RESPONSIBILITY_EVENT_NAMES,
  RESPONSIBILITY_KINDS,
  STANDING_FROM,
  STANDING_KINDS,
  usualResponsibility,
  type ResponsibilityDocument,
} from "./index.js";

const ID = "3f0b6a52-6f3e-4b51-9d0c-2f6d0a8a1c11";
const OTHER = "9c1f2f6e-7f0a-4a53-8a0e-6a2b8f1b2d22";

const document = (over: Partial<Record<keyof ResponsibilityDocument, unknown>> = {}): Record<string, unknown> => ({
  name: "Look into new bugs",
  description: "",
  objective: "No bug waits a day for somebody to look at it.",
  kind: "investigate",
  trigger: { kind: "event", events: ["github.issue_assigned"] },
  sources: [{ kind: "event_source", sourceId: ID, repositories: [OTHER] }],
  workTypes: ["bug"],
  conditions: { all: [{ field: "labels", op: "contains", value: "bug" }] },
  triage: { ai: false, question: "" },
  work: { instructions: "Find what causes it, and say what would put it right.", deliverables: [{ name: "analysis.md", required: true }], acceptanceCriteria: ["The cause is named, with the code it is in"] },
  actions: ["workspace.execute", "repository.read"],
  resources: { ...noResources(), repositories: [OTHER] },
  verification: { by: "evidence", reviewerId: null, evidence: ["deliverables", "sources"] },
  limits: { startsPerDay: 5, minutesPerAttempt: 60, openResults: 3 },
  askBeforeStart: false,
  escalation: { to: "owner", afterHours: 24 },
  notify: { findings: true, problems: true },
  priority: 5,
  critical: false,
  independent: false,
  expiry: { at: null, afterStarts: null },
  ...over,
});
const errorsOf = (over: Partial<Record<keyof ResponsibilityDocument, unknown>>): string[] => {
  const c = checkResponsibilityDocument(document(over));
  return c.ok ? [] : c.errors;
};
const refused = (over: Partial<Record<keyof ResponsibilityDocument, unknown>>, what: RegExp): void => assert.ok(errorsOf(over).some((e) => what.test(e)), `${JSON.stringify(over)}: ${errorsOf(over).join("; ") || "accepted"}`);
const taken = (over: Partial<Record<keyof ResponsibilityDocument, unknown>>): ResponsibilityDocument => {
  const c = checkResponsibilityDocument(document(over));
  assert.ok(c.ok, c.ok ? "" : c.errors.join("; "));
  return c.value;
};

describe("a responsibility's document", () => {
  test("a whole one is taken, and what says the same is the same", () => {
    const a = taken({ actions: ["repository.read", "workspace.execute", "repository.read"], workTypes: ["bug", "bug"] });
    assert.deepEqual(a, taken({ actions: ["workspace.execute", "repository.read"] }));
    assert.deepEqual(a.trigger, { kind: "event", events: ["github.issue_assigned"] });
    for (const kind of RESPONSIBILITY_KINDS) taken({ kind });
  });

  test("the usual one leaves only what a person has to say, and may do nothing outside its sandbox", () => {
    const c = checkResponsibilityDocument(usualResponsibility());
    assert.deepEqual(c.ok ? [] : c.errors.map((e) => e.split(" ")[0]).sort(), ["name", "objective", "work.acceptanceCriteria", "work.instructions"]);
    const { name, objective, work } = document() as unknown as ResponsibilityDocument;
    const whole = checkResponsibilityDocument({ ...usualResponsibility(), name, objective, work });
    assert.ok(whole.ok && whole.value.trigger.kind === "manual" && whole.value.actions.join() === "workspace.execute" && !whole.value.critical);
  });

  test("every part is named; a part nobody knows is refused, a credential or a command with it", () => {
    for (const f of Object.keys(document()).filter((k) => !["description", "workTypes", "conditions"].includes(k)) as (keyof ResponsibilityDocument)[]) assert.ok(errorsOf({ [f]: undefined }).length > 0, f);
    for (const f of ["token", "password", "script", "sql", "command", "enabled", "state"]) assert.deepEqual(checkResponsibilityDocument({ ...document(), [f]: "x" }), { ok: false, errors: [`${f} is not a field of document`] });
  });

  test("what its work may never do is no action of it", () => {
    for (const action of ["deployment.production", "repository.merge", "repository.pull_request", "database.external.write", "data.production.destroy", "employee.hire_assistant", "autonomy.configure", "credential.read_raw"]) {
      assert.ok(!(RESPONSIBILITY_ACTIONS as readonly string[]).includes(action), action);
      refused({ actions: [action] }, /^actions must be/);
    }
    for (const a of OUTSIDE_ACTIONS) assert.ok(RESPONSIBILITY_ACTIONS.includes(a));
  });

  test("an action names what it is done with", () => {
    refused({ resources: noResources() }, /resources\.repositories must name a repository for repository\.read/);
    refused({ actions: ["email.send"], resources: { ...noResources(), mailboxes: [ID] } }, /a mail address in resources\.recipients/);
    refused({ actions: ["teams.send"], resources: { ...noResources(), teamsAccounts: [ID], recipients: ["lan@example.com"] } }, /a chat in resources\.recipients/);
    const chat = "teams:chat:3f2504e0-4f89-41d3-9a0c-0305e82c3301:19:abc@thread.v2";
    assert.deepEqual(taken({ actions: ["teams.send"], resources: { ...noResources(), teamsAccounts: [ID], recipients: [chat] } }).resources.recipients, [chat], "a chat is called as Orbit Web calls it");
    taken({ actions: ["email.send"], resources: { ...noResources(), mailboxes: [ID], recipients: ["Lan@Example.com", "lan@example.com"] } });
    refused({ actions: ["work.delegate"], resources: noResources() }, /resources\.departments must name a department for work\.delegate/);
    refused({ actions: ["work.delegate"], resources: { ...noResources(), departments: ["Operations"] } }, /^resources\.departments must be at most 50 ids/);
    assert.deepEqual(taken({ actions: ["work.delegate"], resources: { ...noResources(), departments: [ID, ID] } }).resources.departments, [ID]);
  });

  test("it can only react to what one of its sources can tell", () => {
    refused({ sources: [] }, /^sources must name where it looks/);
    refused({ sources: [{ kind: "orbit", reach: "own" }] }, /none of its sources can tell github\.issue_assigned/);
    taken({ sources: [{ kind: "today", repositories: [OTHER] }] });
    refused({ sources: [{ kind: "today", repositories: [OTHER] }], trigger: { kind: "event", events: ["github.check_failed"] } }, /none of its sources can tell github\.check_failed/);
    refused({ sources: [{ kind: "today", repositories: [OTHER] }], trigger: { kind: "condition", condition: { kind: "no_progress", workingDays: 2 }, everyMinutes: 60 } }, /can tell no_progress/);
    taken({ sources: [], trigger: { kind: "time", rule: { kind: "daily", at: "08:00" }, timezone: null, missed: "run_once" } });
    for (const e of RESPONSIBILITY_EVENT_NAMES) assert.ok(heardFrom(e).length > 0);
    for (const k of STANDING_KINDS) assert.ok(STANDING_FROM[k].length > 0);
  });

  test("its employee's AI is asked only of what is found: what comes by the hour or by hand is asked about nothing first", () => {
    assert.deepEqual(taken({ triage: { ai: true, question: "Is it about parcels?" } }).triage, { ai: true, question: "Is it about parcels?" });
    taken({ triage: { ai: true, question: "" }, trigger: { kind: "condition", condition: { kind: "unresolved", hours: 24 }, everyMinutes: 60 } });
    for (const trigger of [{ kind: "time", rule: { kind: "daily", at: "08:00" }, timezone: null, missed: "run_once" }, { kind: "manual" }]) refused({ triage: { ai: true, question: "" }, trigger }, /^triage\.ai is only for what is found/);
    for (const triage of [undefined, null, { ai: "yes", question: "" }, { ai: true, question: "x".repeat(1001) }, { ai: true, question: "", model: "best" }]) refused({ triage }, /^triage must/);
  });

  test("its sources are the account's, each once; the owner's own day names its repositories", () => {
    refused({ sources: [{ kind: "today", repositories: [] }] }, /must name at least one of the company's repositories/);
    refused({ sources: [{ kind: "event_source", sourceId: ID, repositories: [] }, { kind: "event_source", sourceId: ID, repositories: [OTHER] }] }, /the same source twice/);
    refused({ sources: [{ kind: "rss", url: "https://example.com" }] }, /kind must be one of/);
    refused({ sources: [{ kind: "orbit", reach: "everybody" }] }, /reach must be one of/);
    refused({ sources: [{ kind: "event_source", sourceId: "github", repositories: [] }] }, /must be the id of an event source/);
  });

  test("a condition is on a field that what it finds has, with an operator that is one", () => {
    refused({ conditions: { all: [{ field: "body", op: "contains", value: "x" }] } }, /body is not a field of what it finds/);
    refused({ conditions: { all: [{ any: [{ field: "secret.token", op: "exists", value: true }] }] } }, /secret\.token is not a field/);
    refused({ conditions: { all: [{ field: "title", op: "matches", value: ".*" }] } }, /op must be one of/);
    refused({ conditions: "labels == 'bug'" }, /conditions/);
    taken({ conditions: { any: [{ field: "event.order.total", op: "gt", value: 100 }, { field: "priority", op: "lt", value: 3 }] } });
  });

  test("who checks its results: nobody, the evidence, or somebody who is named", () => {
    refused({ verification: { by: "evidence", reviewerId: null, evidence: [] } }, /at least one thing to check/);
    refused({ verification: { by: "employee", reviewerId: null, evidence: [] } }, /must be the employee who checks it/);
    refused({ verification: { by: "nobody", reviewerId: ID, evidence: [] } }, /only for verification by an employee/);
    taken({ verification: { by: "employee", reviewerId: ID, evidence: ["criteria"] } });
  });

  test("its limits are within bounds, and it hands in something that is named", () => {
    for (const limits of [{ startsPerDay: 0, minutesPerAttempt: 60, openResults: 3 }, { startsPerDay: 5, minutesPerAttempt: 1, openResults: 3 }, { startsPerDay: 5, minutesPerAttempt: 60, openResults: 1000 }]) refused({ limits }, /^limits\./);
    refused({ work: { instructions: "x", deliverables: [], acceptanceCriteria: ["y"] } }, /work\.deliverables must be/);
    refused({ work: { instructions: "x", deliverables: [{ name: "../up.md" }], acceptanceCriteria: ["y"] } }, /work\.deliverables must be/);
    refused({ work: { instructions: "x", deliverables: [{ name: "a.md" }, { name: "A.md" }], acceptanceCriteria: ["y"] } }, /share a name/);
    refused({ work: { instructions: "", deliverables: [{ name: "a.md" }], acceptanceCriteria: [] } }, /acceptanceCriteria must be/);
    refused({ expiry: { at: "someday", afterStarts: null } }, /^expiry must be/);
    refused({ priority: 10 }, /^priority/);
  });
});

describe("when it looks", () => {
  test("every kind of time has exactly its own fields", () => {
    for (const rule of [{ kind: "once", on: "2027-02-01", at: "08:00" }, { kind: "every", minutes: 15 }, { kind: "hourly", minute: 5 }, { kind: "daily", at: "23:59" }, { kind: "working_days", at: "08:00" }, { kind: "weekdays", days: [5], at: "16:00" }, { kind: "monthly", day: 28, at: "08:00" }, { kind: "quarterly", day: 1, at: "08:00" }, { kind: "day_begins", after: 0 }, { kind: "day_ends", before: 30 }]) assert.ok(checkTimeRule(rule).ok, JSON.stringify(rule));
    for (const rule of [{ kind: "once", on: "2027-02-30", at: "08:00" }, { kind: "every", minutes: 1 }, { kind: "every", minutes: 15, at: "08:00" }, { kind: "hourly", minute: 60 }, { kind: "daily" }, { kind: "weekdays", days: [], at: "08:00" }, { kind: "monthly", day: 31, at: "08:00" }, { kind: "cron", expression: "* * * * *" }, { kind: "constructor" }, null]) assert.ok(!checkTimeRule(rule).ok, JSON.stringify(rule));
    assert.deepEqual(checkTimeRule({ kind: "weekdays", days: [5, 1], at: "08:00" }), { ok: true, value: { kind: "weekdays", days: [1, 5], at: "08:00" } });
  });

  test("what comes again and again may keep to days and hours of its own, and says nothing where it does not", () => {
    const hours = { from: "08:00", until: "17:00" };
    assert.deepEqual(checkTimeRule({ kind: "every", minutes: 30, days: [5, 1, 3], hours }), { ok: true, value: { kind: "every", minutes: 30, days: [1, 3, 5], hours } });
    assert.deepEqual(checkTimeRule({ kind: "hourly", minute: 0, hours: { from: "22:00", until: "06:00" } }), { ok: true, value: { kind: "hourly", minute: 0, hours: { from: "22:00", until: "06:00" } } });
    const turned = checkTimeRule({ kind: "every", minutes: 30, hours: { until: "17:00", from: "08:00" } });
    assert.equal(JSON.stringify(turned.ok && turned.value), JSON.stringify({ kind: "every", minutes: 30, hours }), "in one order");
    for (const nothing of [{}, { days: [], hours: null }, { days: null }]) assert.deepEqual(checkTimeRule({ kind: "every", minutes: 30, ...nothing }), { ok: true, value: { kind: "every", minutes: 30 } }, "one form for what says the same");
    for (const over of [{ days: [0] }, { days: [1, 1] }, { days: "1" }, { hours: "08:00" }, { hours: { from: "08:00" } }, { hours: { from: "08:00", until: "08:00" } }, { hours: { ...hours, at: "09:00" } }]) assert.ok(!checkTimeRule({ kind: "every", minutes: 30, ...over }).ok, JSON.stringify(over));
    assert.ok(!checkTimeRule({ kind: "daily", at: "09:00", hours }).ok, "one time of a day is one time");
  });

  test("missed times are bounded: never more than the last few", () => {
    const time = (over: object): Record<string, unknown> => ({ kind: "time", rule: { kind: "every", minutes: 5 }, timezone: null, missed: "catch_up", catchUp: 7, ...over });
    assert.ok(checkTrigger(time({})).ok);
    for (const over of [{ catchUp: 8 }, { catchUp: 0 }, { missed: "all" }, { timezone: "Mars/Olympus" }, { until: "x" }]) assert.ok(!checkTrigger(time(over)).ok, JSON.stringify(over));
  });

  test("a standing condition is one of the closed list, with its numbers", () => {
    for (const c of [{ kind: "unresolved", hours: 24 }, { kind: "review_waiting", hours: 4 }, { kind: "no_progress", workingDays: 2 }, { kind: "failing_repeatedly", times: 3, hours: 24 }, { kind: "due_soon", workingDays: 1 }, { kind: "deliverable_missing" }, { kind: "threshold", measure: "results_waiting", above: 10 }]) assert.ok(checkStandingCondition(c).ok, JSON.stringify(c));
    for (const c of [{ kind: "unresolved" }, { kind: "unresolved", hours: 0 }, { kind: "failing_repeatedly", times: 1, hours: 24 }, { kind: "threshold", measure: "SELECT count(*)", above: 1 }, { kind: "sql", query: "SELECT 1" }, { kind: "toString" }]) assert.ok(!checkStandingCondition(c).ok, JSON.stringify(c));
  });
});

test("who may be written to is a mail address or a Teams chat, and nothing else", () => {
  for (const v of ["lan@example.com", "ke.toan+bao-cao@example.com.vn"]) assert.ok(isMailRecipient(v), v);
  for (const v of ["lan", "@example.com", "lan@", "lan@example", "lan @example.com", "lan@example.com,bao@example.com", "https://example.com"]) assert.ok(!isMailRecipient(v), v);
  assert.ok(isTeamsRecipient("teams:chat:3f2504e0-4f89-41d3-9a0c-0305e82c3301:19:abc@thread.v2"));
  for (const v of ["19:abc@thread.v2", "chat:19:abc@thread.v2", "teams:chat:", "teams:chat:a b", "teams:channel:3f2504e0-4f89-41d3-9a0c-0305e82c3301:t:19:abc@thread.tacv2"]) assert.ok(!isTeamsRecipient(v), v);
});

test("saying yes names what it says yes to, by its digest; nothing else says yes", () => {
  const digest = "a".repeat(64);
  assert.deepEqual(checkEnableResponsibility({ digest }), { ok: true, value: { digest, expiresInDays: null } });
  for (const body of [{}, { digest: "yes" }, { digest, expiresInDays: 0 }, { digest, expiresInDays: 400 }, { digest, actions: ["email.send"] }]) assert.ok(!checkEnableResponsibility(body).ok, JSON.stringify(body));
  assert.ok(checkCreateResponsibility({ document: document() }).ok);
  assert.ok(!checkCreateResponsibility({ document: document(), state: "enabled" }).ok, "a new one is never on");
  assert.ok(!checkCreateResponsibility({ document: document(), template: "../etc" }).ok);
  assert.deepEqual(checkChangeResponsibility({ document: document() }), { ok: true, value: { document: taken({}), authorize: null } });
  assert.ok(!checkChangeResponsibility({ document: document(), authorize: true }).ok);
  assert.deepEqual(checkDuplicateResponsibility(undefined), { ok: true, value: { employeeId: null, name: null } });
  assert.ok(!checkDuplicateResponsibility({ enable: true }).ok);
  assert.deepEqual(checkHandOverResponsibility({ employeeId: ID }), { ok: true, value: { employeeId: ID, reason: "" } });
  assert.ok(!checkHandOverResponsibility({ employeeId: "David" }).ok);
});

test("one is run once by the digest of what it says, as it was read", () => {
  const digest = "b".repeat(64);
  assert.deepEqual(checkRunResponsibility({ digest }), { ok: true, value: { digest } });
  for (const body of [undefined, {}, [], { digest: "B".repeat(64) }, { digest: null }, { digest, document: document() }, { digest, actions: ["email.send"] }]) assert.ok(!checkRunResponsibility(body).ok, JSON.stringify(body));
});

test("what one would do is asked of what is kept, or of a whole document", () => {
  for (const body of [undefined, null, {}, { document: null }]) assert.deepEqual(checkPreviewResponsibility(body), { ok: true, value: { document: null } });
  assert.deepEqual(checkPreviewResponsibility({ document: document() }), { ok: true, value: { document: taken({}) } });
  for (const body of [[], "x", { document: {} }, { document: document({ kind: "anything" }) }, { document: document(), enable: true }]) assert.ok(!checkPreviewResponsibility(body).ok, JSON.stringify(body).slice(0, 60));
});
