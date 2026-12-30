// AN EVENT SOURCE, AND WHAT ITS EVENTS ARE CALLED; A TRIGGER RULE; AN AUTOMATION GRANT (0.8.2): the shapes the owner's
// routes accept -- closed to any other field, bounded, and said back in one canonical form, so documents that say the same
// are the same revision.
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  AUTOMATION_LIMITS,
  checkAutomationGrantScope,
  checkConditions,
  checkCreateAutomationGrant,
  checkCreateEventSource,
  checkCreateTriggerRule,
  checkRevokeAutomationGrant,
  checkRotateSourceSecret,
  checkSimulateRule,
  checkSourceSettings,
  checkTriggerRuleDocument,
  checkUpdateAutomationGrant,
  checkUpdateEventSource,
  checkUpdateTriggerRule,
  defaultSourceSettings,
  inputMappingProblems,
  isExternalEventId,
  isFieldPath,
  isSourceEventType,
} from "./automation.js";
import type { TemplateInputSchema } from "./workforce.js";
import type { Checked } from "./validate.js";

const ok = <T>(c: Checked<T>): T => {
  assert.equal(c.ok, true, c.ok ? "" : c.errors.join("; "));
  return (c as { ok: true; value: T }).value;
};
const refused = <T>(c: Checked<T>, ...words: RegExp[]): string[] => {
  assert.equal(c.ok, false, "it was accepted");
  const errors = (c as { ok: false; errors: string[] }).errors;
  for (const w of words) assert.ok(errors.some((e) => w.test(e)), `no error says ${w}: ${errors.join("; ")}`);
  return errors;
};

test("a source is named, of one kind, and its settings are filled with the defaults in one canonical form", () => {
  const s = ok(checkCreateEventSource({ name: "  Billing   events ", kind: "generic_webhook" }));
  assert.deepEqual(s, { name: "Billing events", description: "", kind: "generic_webhook", settings: defaultSourceSettings("generic_webhook") });
  assert.deepEqual(s.settings, { maxBodyBytes: 262_144, toleranceSeconds: 300, matchesPerEvent: 3, eventTypes: [] });
  const internal = ok(checkCreateEventSource({ name: "Our own work", kind: "internal", settings: { eventTypes: ["MissionCompleted", "MissionCompleted"] } }));
  assert.deepEqual(internal.settings.eventTypes, ["MissionCompleted"]);
  assert.deepEqual(ok(checkSourceSettings("github", { maxBodyBytes: 1024, matchesPerEvent: 20 })), { maxBodyBytes: 1024, toleranceSeconds: 300, matchesPerEvent: 20, eventTypes: [] });
});

test("a source refuses what it does not take: another field, another kind, settings out of bounds, an internal fact a webhook cannot carry", () => {
  refused(checkCreateEventSource({ name: "x", kind: "smtp" }), /kind must be one of generic_webhook, github, azure_devops, internal/);
  refused(checkCreateEventSource({ name: "", kind: "github" }), /name must be 1-80/);
  refused(checkCreateEventSource({ name: "x\u0007", kind: "github" }), /name/);
  refused(checkCreateEventSource({ name: "x", kind: "github", secret: "mine" }), /secret is not a field/);
  refused(checkCreateEventSource({ name: "x", kind: "github", settings: { maxBodyBytes: AUTOMATION_LIMITS.maxBodyBytesMax + 1 } }), /maxBodyBytes must be 1024-1048576/);
  refused(checkCreateEventSource({ name: "x", kind: "generic_webhook", settings: { toleranceSeconds: 5 } }), /toleranceSeconds must be 30-900/);
  refused(checkCreateEventSource({ name: "x", kind: "github", settings: { eventTypes: ["push"] } }), /eventTypes is not a webhook source's/);
  refused(checkCreateEventSource({ name: "x", kind: "internal", settings: { eventTypes: [] } }), /eventTypes must be one or more of MissionCompleted/);
  refused(checkCreateEventSource({ name: "x", kind: "internal", settings: { eventTypes: ["AssignmentAccepted"] } }), /eventTypes/);
  refused(checkCreateEventSource([]), /JSON object/);
});

test("an email source watches one folder of one mailbox connection, named when it is made, and takes mail received in it", () => {
  const connectionId = "4b0d5f8e-6c1a-4f3e-9b8a-1d2c3e4f5a6b";
  const s = ok(checkCreateEventSource({ name: "Support inbox", kind: "email", mailbox: { connectionId, folderId: "AAMkAGInbox=" } }));
  assert.deepEqual(s, { name: "Support inbox", description: "", kind: "email", settings: defaultSourceSettings("email"), mailbox: { connectionId, folderId: "AAMkAGInbox=" } });
  assert.deepEqual(s.settings.eventTypes, ["MailReceived"]);
  assert.deepEqual(ok(checkCreateEventSource({ name: "Labelled", kind: "email", settings: { eventTypes: ["MailReceived"] }, mailbox: { connectionId, folderId: "Label_12" } })).mailbox, { connectionId, folderId: "Label_12" });
  refused(checkCreateEventSource({ name: "x", kind: "email" }), /mailbox must say which mailbox connection/);
  refused(checkCreateEventSource({ name: "x", kind: "email", mailbox: { connectionId: "nope", folderId: "INBOX" } }), /mailbox.connectionId must be/);
  refused(checkCreateEventSource({ name: "x", kind: "email", mailbox: { connectionId, folderId: "../INBOX" } }), /mailbox.folderId must be/);
  refused(checkCreateEventSource({ name: "x", kind: "email", mailbox: { connectionId, folderId: "INBOX", query: "is:unread" } }), /mailbox: query is not a field/);
  refused(checkCreateEventSource({ name: "x", kind: "email", mailbox: { connectionId, folderId: "INBOX" }, settings: { eventTypes: ["MissionCompleted"] } }), /eventTypes must be one or more of MailReceived/);
  refused(checkCreateEventSource({ name: "x", kind: "github", mailbox: { connectionId, folderId: "INBOX" } }), /mailbox is an email source's/);
  refused(checkCreateEventSource({ name: "x", kind: "internal", settings: { eventTypes: ["MailReceived"] } }), /eventTypes must be one or more of MissionCompleted/);
  // Its folder is fixed when it is made: a change names none.
  refused(checkUpdateEventSource({ mailbox: { connectionId, folderId: "INBOX" } }, "email"), /mailbox is not a field/);
  assert.deepEqual(ok(checkUpdateEventSource({ settings: { matchesPerEvent: 5 } }, "email")).settings?.eventTypes, ["MailReceived"]);
});

test("a Teams source listens to one conversation of one account, named when it is made, and takes what others write in it", () => {
  const connectionId = "3d0c2b1a-0000-4000-8000-000000000001";
  const tenant = "7c1d0f7e-0000-4000-8000-00000000000a";
  const key = `teams:chat:${tenant}:19:sales@thread.v2`;
  const channel = `teams:channel:${tenant}:7c1d0f7e-0000-4000-8000-00000000000b:19:general@thread.tacv2`;
  const s = ok(checkCreateEventSource({ name: "Sales chat", kind: "microsoft_teams", conversation: { connectionId, key } }));
  assert.deepEqual(s, { name: "Sales chat", description: "", kind: "microsoft_teams", settings: defaultSourceSettings("microsoft_teams"), conversation: { connectionId, key } });
  assert.deepEqual(s.settings.eventTypes, ["TeamsMessageReceived"]);
  assert.equal(ok(checkCreateEventSource({ name: "Support", kind: "microsoft_teams", conversation: { connectionId, key: channel } })).conversation?.key, channel);
  refused(checkCreateEventSource({ name: "x", kind: "microsoft_teams" }), /conversation must say which Teams account/);
  refused(checkCreateEventSource({ name: "x", kind: "microsoft_teams", conversation: { connectionId: "nope", key } }), /conversation.connectionId must be/);
  refused(checkCreateEventSource({ name: "x", kind: "microsoft_teams", conversation: { connectionId, key: `teams:chats:${tenant}:${tenant}` } }), /conversation.key must be/);
  refused(checkCreateEventSource({ name: "x", kind: "microsoft_teams", conversation: { connectionId, key, from: "Lan" } }), /conversation: from is not a field/);
  refused(checkCreateEventSource({ name: "x", kind: "email", mailbox: { connectionId, folderId: "INBOX" }, conversation: { connectionId, key } }), /conversation is a Teams source's/);
  refused(checkCreateEventSource({ name: "x", kind: "microsoft_teams", conversation: { connectionId, key }, settings: { eventTypes: ["MailReceived"] } }), /eventTypes must be one or more of TeamsMessageReceived/);
  // What it listens to never changes: another conversation is another source.
  refused(checkUpdateEventSource({ conversation: { connectionId, key } }, "microsoft_teams"), /conversation is not a field/);
});

test("a change names what it changes -- a source's kind is never one of them -- and its settings are held to the kind it is", () => {
  assert.deepEqual(ok(checkUpdateEventSource({ state: "paused" }, "github")), { state: "paused" });
  assert.deepEqual(ok(checkUpdateEventSource({ description: "" }, "github")), { description: "" });
  assert.deepEqual(ok(checkUpdateEventSource({ settings: { toleranceSeconds: 60 } }, "generic_webhook")).settings, { maxBodyBytes: 262_144, toleranceSeconds: 60, matchesPerEvent: 3, eventTypes: [] });
  refused(checkUpdateEventSource({}, "github"), /send a name, a description, a state or settings/);
  refused(checkUpdateEventSource({ kind: "internal" }, "github"), /kind is not a field/);
  refused(checkUpdateEventSource({ state: "deleted" }, "github"), /state must be one of active, paused, retired/);
  refused(checkUpdateEventSource({ settings: { eventTypes: ["MissionCompleted"] } }, "github"), /eventTypes is not a webhook source's/);
});

test("a new secret keeps the one it replaces for at most a week, and nothing else is asked", () => {
  assert.deepEqual(ok(checkRotateSourceSecret({})), { keepPreviousHours: 0 });
  assert.deepEqual(ok(checkRotateSourceSecret(undefined)), { keepPreviousHours: 0 });
  assert.deepEqual(ok(checkRotateSourceSecret({ keepPreviousHours: 168 })), { keepPreviousHours: 168 });
  refused(checkRotateSourceSecret({ keepPreviousHours: 169 }), /keepPreviousHours must be 0-168/);
  refused(checkRotateSourceSecret({ keepPreviousHours: 1.5 }), /keepPreviousHours/);
  refused(checkRotateSourceSecret({ secret: "mine" }), /secret is not a field/);
});

test("an event's type and its own id are what senders call them, never a line of text", () => {
  for (const t of ["pull_request", "workitem.created", "git.push", "MissionCompleted", "order:paid/v2", "9"]) assert.equal(isSourceEventType(t), true, t);
  for (const t of ["", ".push", "push event", "a".repeat(101), "push\n", 7]) assert.equal(isSourceEventType(t), false, String(t));
  for (const id of ["72d3162e-cc78-11e3-81ab-4c9367dc0958", "evt_1", "a".repeat(200)]) assert.equal(isExternalEventId(id), true, id);
  for (const id of ["", "a b", "a".repeat(201), "é", "a\tb", null]) assert.equal(isExternalEventId(id), false, String(id));
});

const SOURCE = "00000000-0000-4000-8000-00000000000a";
const TEMPLATE = "00000000-0000-4000-8000-00000000000b";
const GRANT = "00000000-0000-4000-8000-00000000000c";
const DEPT = "00000000-0000-4000-8000-00000000000d";
const doc = (over: Record<string, unknown> = {}): Record<string, unknown> => ({ sourceId: SOURCE, eventTypes: ["issues"], templateId: TEMPLATE, templateRevision: 2, grantId: GRANT, ...over });

test("a field of an event is named as its projection keeps it: one to six keys, never an object's own machinery", () => {
  for (const p of ["action", "issue.labels.name", "a.b.c.d.e.f", "pull_request.head.sha", "$id", "@type", "x-y"]) assert.equal(isFieldPath(p), true, p);
  for (const p of ["", "a..b", ".a", "a.", "a.b.c.d.e.f.g", "a b", "issue.__proto__", "constructor", "a.prototype", "é", "k".repeat(65), 7]) assert.equal(isFieldPath(p), false, String(p));
  assert.equal(isFieldPath(["k".repeat(64)].concat(Array(5).fill("k".repeat(64))).join(".")), true, "six keys of 64 are the longest path");
});

test("conditions: all or any, each value one its operator takes, in one form; null is never a value (exists: false is)", () => {
  assert.deepEqual(ok(checkConditions(undefined)), { all: [] });
  const c = ok(
    checkConditions({
      all: [
        { field: "action", op: "eq", value: "opened" },
        { field: "issue.labels.name", op: "in", value: ["bug", "bug", "urgent"] },
        { field: "issue.assignee", op: "exists" },
        { any: [{ field: "issue.comments", op: "gt", value: 3 }, { field: "issue.title", op: "startsWith", value: "[ops]" }] },
      ],
    }),
  );
  assert.deepEqual(c, {
    all: [
      { field: "action", op: "eq", value: "opened" },
      { field: "issue.labels.name", op: "in", value: ["bug", "urgent"] },
      { field: "issue.assignee", op: "exists", value: true },
      { any: [{ field: "issue.comments", op: "gt", value: 3 }, { field: "issue.title", op: "startsWith", value: "[ops]" }] },
    ],
  });
  refused(checkConditions({ all: [{ field: "issue.assignee", op: "eq", value: null }] }), /null is not a value.*exists: false/);
  refused(checkConditions({ all: [{ field: "x", op: "in", value: ["a", null] }] }), /null is not a value|list of 1-50/);
  refused(checkConditions({ all: [{ field: "x", op: "in", value: [] }] }), /list of 1-50 values/);
  refused(checkConditions({ all: [{ field: "x", op: "gt", value: "3" }] }), /must be a number for gt/);
  refused(checkConditions({ all: [{ field: "x", op: "startsWith", value: "" }] }), /startsWith/);
  refused(checkConditions({ all: [{ field: "x", op: "exists", value: "yes" }] }), /true or false for exists/);
  refused(checkConditions({ all: [{ field: "x", op: "matches", value: ".*" }] }), /op must be one of/);
  refused(checkConditions({ all: [{ field: "x", op: "eq", value: "a".repeat(501) }] }), /at most 500/);
  refused(checkConditions({ all: [{ field: "x", op: "eq", value: "a", regex: true }] }), /regex is not a field/);
  refused(checkConditions({ all: [], any: [] }), /\{ all: \[\.\.\.\] \} or \{ any/);
  refused(checkConditions({ none: [] }), /\{ all/);
  refused(checkConditions({ all: ["x"] }), /a condition \{ field, op, value \} or a group/);
  refused(checkConditions({ all: [{ any: [{ all: [{ any: [] }] }] }] }), /nest at most 3 deep/);
  refused(checkConditions({ all: Array.from({ length: 21 }, () => ({ field: "x", op: "exists" })) }), /at most 20 conditions and groups/);
});

test("conditions are what the database keeps of them: numbers JSON writes without an exponent, and all of them in at most AUTOMATION_LIMITS.conditionsBytes", () => {
  const L = AUTOMATION_LIMITS;
  assert.equal(L.conditionsBytes, 16_384);
  const lists = (value: (i: number, j: number) => string | number, n: number, values: number) => ({ all: Array.from({ length: n }, (_, i) => ({ field: `f${i}`, op: "in", value: Array.from({ length: values }, (_, j) => value(i, j)) })) });
  // As many conditions as a rule holds, each value as long as a value is: more bytes than a rule keeps.
  refused(checkConditions(lists((i, j) => `${i}.${j}.`.padEnd(L.conditionValueLength, "x"), L.conditions, L.conditionValues)), /at most 16384 bytes as JSON/);
  // Bytes, not characters: what fits in one alphabet does not in another.
  const eq = (c: string) => ({ all: Array.from({ length: L.conditions }, (_, i) => ({ field: `f${i}`, op: "eq", value: `${i}`.padEnd(L.conditionValueLength, c) })) });
  ok(checkConditions(eq("x")));
  refused(checkConditions(eq("é")), /at most 16384 bytes as JSON/);
  ok(checkConditions(lists((i, j) => `${i}.${j}.`.padEnd(L.conditionValueLength, "é"), 1, 15)));
  // A number is one JSON writes out as the database does: never with an exponent (1e300 would be 301 digits there).
  for (const n of [1e21, -1e21, 1e300, 5e-324, 1e-7, 1.5e-7]) refused(checkConditions({ all: [{ field: "x", op: "gt", value: n }] }), /without an exponent/);
  refused(checkConditions({ all: [{ field: "x", op: "in", value: [1, 2e300] }] }), /without an exponent/);
  for (const n of [0, -0, 3, -2.5, 0.000001, 123456789012345680000, Number.MAX_SAFE_INTEGER]) ok(checkConditions({ all: [{ field: "x", op: "lt", value: n }] }));
});

test("a rule's document: a source, event types (sorted, once each), conditions, a template revision, its input, a grant, a cooldown", () => {
  const d = ok(checkTriggerRuleDocument(doc({ eventTypes: ["pull_request", "issues", "issues"], input: { title: { from: "issue.title" }, priority: { value: 2 }, area: { value: "ops" } } })));
  assert.deepEqual(d, {
    sourceId: SOURCE,
    eventTypes: ["issues", "pull_request"],
    conditions: { all: [] },
    templateId: TEMPLATE,
    templateRevision: 2,
    input: { area: { value: "ops" }, priority: { value: 2 }, title: { from: "issue.title" } },
    grantId: GRANT,
    cooldownSeconds: 0,
    review: null,
  });
  assert.deepEqual(Object.keys(d.input), ["area", "priority", "title"], "the input in one order");
  refused(checkTriggerRuleDocument(doc({ eventTypes: [] })), /eventTypes must be 1-20/);
  refused(checkTriggerRuleDocument(doc({ eventTypes: ["a b"] })), /eventTypes/);
  refused(checkTriggerRuleDocument(doc({ sourceId: "github" })), /sourceId/);
  refused(checkTriggerRuleDocument(doc({ templateRevision: 0 })), /templateRevision/);
  refused(checkTriggerRuleDocument(doc({ grantId: undefined })), /grantId/);
  refused(checkTriggerRuleDocument(doc({ cooldownSeconds: 604_801 })), /cooldownSeconds must be 0-604800/);
  refused(checkTriggerRuleDocument(doc({ input: { title: { from: "issue..title" } } })), /input\.title must be/);
  refused(checkTriggerRuleDocument(doc({ input: { title: { from: "issue.title", value: "x" } } })), /input\.title must be/);
  refused(checkTriggerRuleDocument(doc({ input: { title: { value: null } } })), /input\.title must be/);
  refused(checkTriggerRuleDocument(doc({ input: { title: { value: "x".repeat(AUTOMATION_LIMITS.constantLength + 1) } } })), /input\.title must be/);
  refused(checkTriggerRuleDocument(doc({ input: { "1st": { value: "x" } } })), /a field's name is a letter/);
  refused(checkTriggerRuleDocument(doc({ target: "ceo" })), /target is not a field/);
});

test("a rule's input against its template revision: fields it takes, every required one given, a written value one its field takes -- never repeated", () => {
  const schema: TemplateInputSchema = {
    type: "object",
    properties: { title: { type: "string", maxLength: 20 }, priority: { type: "integer", minimum: 1, maximum: 3 }, area: { type: "string", enum: ["ops", "sales"] } },
    required: ["title", "priority"],
    additionalProperties: false,
  };
  assert.deepEqual(inputMappingProblems(schema, { title: { from: "issue.title" }, priority: { value: 2 } }), []);
  const missing = inputMappingProblems(schema, { priority: { value: 2 } });
  assert.ok(missing.some((e) => /required title/.test(e)), missing.join("; "));
  const unknown = inputMappingProblems(schema, { title: { from: "t" }, priority: { value: 1 }, owner: { from: "o" } });
  assert.ok(unknown.some((e) => /takes no owner/.test(e)), unknown.join("; "));
  const misfit = inputMappingProblems(schema, { title: { from: "t" }, priority: { value: 9 }, area: { value: "s3cr3t-value" } });
  assert.ok(misfit.some((e) => /priority must be at most 3/.test(e)) && misfit.some((e) => /area must be one of/.test(e)), misfit.join("; "));
  assert.equal(misfit.join(" ").includes("s3cr3t-value"), false, "a written value is never repeated");
});

test("a new rule is disabled unless it says enabled; a change names what it changes; a simulation names an event or brings one", () => {
  assert.equal(ok(checkCreateTriggerRule({ name: "Bugs to support", document: doc() })).state, "disabled");
  assert.equal(ok(checkCreateTriggerRule({ name: "Bugs to support", state: "enabled", document: doc() })).state, "enabled");
  refused(checkCreateTriggerRule({ name: "x", state: "retired", document: doc() }), /state must be enabled or disabled/);
  refused(checkCreateTriggerRule({ name: "x" }), /document must be a JSON object/);
  assert.deepEqual(ok(checkUpdateTriggerRule({ state: "retired" })), { state: "retired" });
  refused(checkUpdateTriggerRule({}), /send a name, a description, a state or a document/);
  refused(checkUpdateTriggerRule({ revision: 3 }), /revision is not a field/);
  assert.deepEqual(ok(checkSimulateRule({ document: doc(), event: { id: SOURCE } })).event, { id: SOURCE });
  assert.deepEqual(ok(checkSimulateRule({ document: doc(), event: { type: "issues", payload: { action: "opened" } } })).event, { type: "issues", payload: { action: "opened" } });
  refused(checkSimulateRule({ document: doc(), event: { type: "issues" } }), /event must be/);
  refused(checkSimulateRule({ document: doc(), event: { id: SOURCE, type: "issues" } }), /event must be/);
});

test("a grant: sources, templates and departments (sorted, once each), limits each 1-max or none, an expiry of 1-365 days or none", () => {
  const g = ok(checkCreateAutomationGrant({ name: "Support intake", scope: { sourceIds: [SOURCE, SOURCE], templateIds: [TEMPLATE], departmentIds: [DEPT], limits: { missionsPerHour: 5 } }, expiresInDays: 30 }));
  assert.deepEqual(g, { name: "Support intake", description: "", scope: { sourceIds: [SOURCE], templateIds: [TEMPLATE], departmentIds: [DEPT], limits: { missionsPerHour: 5, missionsPerDay: null, openMissions: null } }, expiresInDays: 30 });
  assert.equal(ok(checkCreateAutomationGrant({ name: "x", scope: { sourceIds: [SOURCE], templateIds: [TEMPLATE], departmentIds: [DEPT] } })).expiresInDays, null);
  refused(checkAutomationGrantScope({ sourceIds: [], templateIds: [TEMPLATE], departmentIds: [DEPT] }), /sourceIds must be 1-100/);
  refused(checkAutomationGrantScope({ sourceIds: [SOURCE], templateIds: [TEMPLATE], departmentIds: ["sales"] }), /departmentIds/);
  refused(checkAutomationGrantScope({ sourceIds: [SOURCE], templateIds: [TEMPLATE], departmentIds: [DEPT], limits: { missionsPerHour: 0 } }), /missionsPerHour must be 1-10000, or null/);
  refused(checkAutomationGrantScope({ sourceIds: [SOURCE], templateIds: [TEMPLATE], departmentIds: [DEPT], limits: { perMinute: 1 } }), /perMinute is not a field/);
  refused(checkAutomationGrantScope({ sourceIds: [SOURCE], templateIds: [TEMPLATE], departmentIds: [DEPT], ruleIds: [] }), /ruleIds is not a field/);
  refused(checkCreateAutomationGrant({ name: "x", scope: { sourceIds: [SOURCE], templateIds: [TEMPLATE], departmentIds: [DEPT] }, expiresInDays: 366 }), /expiresInDays must be 1-365/);
  assert.deepEqual(ok(checkUpdateAutomationGrant({ expiresInDays: null })), { expiresInDays: null });
  refused(checkUpdateAutomationGrant({}), /send a name, a description, a scope or expiresInDays/);
  refused(checkUpdateAutomationGrant({ state: "active" }), /state is not a field/);
  assert.deepEqual(ok(checkRevokeAutomationGrant({ reason: "  no longer needed " })), { reason: "no longer needed" });
  refused(checkRevokeAutomationGrant({}), /reason must be 1-300/);
});
