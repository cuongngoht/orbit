// AUTOMATION GRANTS AND TRIGGER RULES (0.8.2), end to end through HTTP on PostgreSQL: a person's; what a grant or a rule
// names is held to be the account's and to fit together -- when it is made, when what it says changes, and when a rule is
// to take events again; both kept as revisions that never change, a new one only when what they say changed; a grant
// revoked and a rule retired for ever; at most so many of each; a simulation that writes, records and decides nothing;
// nothing of one account seen, changed or simulated from another.
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { after, before, describe, test } from "node:test";
import {
  AUTOMATION_LIMITS,
  type AutomationGrantRevisionView,
  type AutomationGrantView,
  type Department,
  type EventSourceView,
  type EventSourceWithSecret,
  type HookAnswer,
  type MissionTemplateView,
  type RevisionView,
  type RuleSimulation,
  type TriggerRuleDocument,
  type TriggerRuleRevisionView,
  type TriggerRuleView,
} from "@orbit-web/contracts";
import type { Constitution } from "@orbit-web/governance-core";
import { startHarness, type Browser, type Harness } from "../../src/testing/harness.js";

const ifMatch = (v: number) => ({ "if-match": `"${v}"` });
const GRANTS = "/api/automation/grants";
const RULES = "/api/automation/rules";
const NOBODY = "00000000-0000-4000-8000-0000000000aa";
const DAY_MS = 86_400_000;
const code = (r: { body: unknown }): string => (r.body as { error?: { code?: string } }).error?.code ?? "";
const details = <T>(r: { body: unknown }): T => (r.body as { error: { details: T } }).error.details;
const hmac = (key: string, text: string): string => createHmac("sha256", key).update(text).digest("hex");
// What a generic webhook signs: its time, then what its headers say the event is (nothing when not sent), then its body.
const signedText = (t: number, said: Record<string, string>, body: string): string =>
  [t, said["orbit-event-id"] ?? "", said["orbit-event-type"] ?? "", said["orbit-causal-depth"] ?? "", said["orbit-correlation-id"] ?? "", body].join("\n");

// The ticket template's input: a ticket's text (required) and its severity.
const TICKET_INPUT = {
  type: "object",
  properties: { ticket: { type: "string", maxLength: 500 }, severity: { type: "integer", minimum: 1, maximum: 5 } },
  required: ["ticket"],
  additionalProperties: false,
};

describe("automation grants and trigger rules", () => {
  let h: Harness;
  let b: Browser;
  let accountId: string;
  let support: string;
  let legal: string;
  let ticket: MissionTemplateView;
  let legalQuestion: MissionTemplateView;
  let ceoBrief: MissionTemplateView;
  let tickets: EventSourceWithSecret;
  let ours: EventSourceView;
  let grant: AutomationGrantView;
  // A source no rule takes, and a grant that covers it: its recorded events start nothing whatever runs meanwhile.
  let sims: EventSourceWithSecret;
  let simGrant: AutomationGrantView;

  const ok = <T>(r: { status: number; body: unknown }, status = 200): T => {
    assert.equal(r.status, status, JSON.stringify(r.body));
    return r.body as T;
  };
  const department = async (name: string, as: Browser = b): Promise<string> => ok<Department>(await as.send("POST", "/api/office/departments", { name }), 201).id;
  const template = async (name: string, target: Record<string, unknown>, inputSchema?: Record<string, unknown>, as: Browser = b): Promise<MissionTemplateView> =>
    ok<MissionTemplateView>(await as.send("POST", "/api/automation/templates", { name, document: { title: `${name} (from automation)`, goal: "Answer it.", target, deliverables: [{ name: "report.md", required: true }], ...(inputSchema !== undefined ? { inputSchema } : {}) } }), 201);
  const source = async (body: Record<string, unknown>, as: Browser = b): Promise<EventSourceWithSecret> => ok<EventSourceWithSecret>(await as.send("POST", "/api/automation/sources", body), 201);
  const scopeOf = (o: Partial<AutomationGrantView["scope"]> = {}) => ({ sourceIds: [tickets.source.id, ours.id], templateIds: [ticket.id], departmentIds: [support], limits: { missionsPerHour: null, missionsPerDay: null, openMissions: null }, ...o });
  const newGrant = async (name: string, o: { scope?: Partial<AutomationGrantView["scope"]>; expiresInDays?: number | null } = {}): Promise<AutomationGrantView> =>
    ok<AutomationGrantView>(await b.send("POST", GRANTS, { name, description: "Tickets start support work.", scope: scopeOf(o.scope), expiresInDays: o.expiresInDays ?? null }), 201);
  const documentOf = (o: Partial<TriggerRuleDocument> = {}): TriggerRuleDocument => ({
    sourceId: tickets.source.id,
    eventTypes: ["ticket.opened"],
    conditions: { all: [{ field: "ticket.severity", op: "gt", value: 2 }] },
    templateId: ticket.id,
    templateRevision: ticket.revision,
    input: { ticket: { from: "ticket.title" }, severity: { from: "ticket.severity" } },
    grantId: grant.id,
    cooldownSeconds: 0,
    review: null,
    ...o,
  });
  const newRule = (name: string, o: Partial<TriggerRuleDocument> = {}, state: "enabled" | "disabled" = "enabled") => b.send("POST", RULES, { name, description: "Severe tickets.", state, document: documentOf(o) });
  const patchTemplate = async (t: MissionTemplateView, body: Record<string, unknown>): Promise<MissionTemplateView> => {
    const now = ok<MissionTemplateView>(await b.get(`/api/automation/templates/${t.id}`));
    return ok<MissionTemplateView>(await b.send("PATCH", `/api/automation/templates/${t.id}`, body, ifMatch(now.version)));
  };
  const patchSource = async (id: string, body: Record<string, unknown>): Promise<EventSourceView> => {
    const now = ok<EventSourceView>(await b.get(`/api/automation/sources/${id}`));
    return ok<EventSourceView>(await b.send("PATCH", `/api/automation/sources/${id}`, body, ifMatch(now.version)));
  };
  const revoke = async (id: string, reason = "No longer wanted."): Promise<AutomationGrantView> => ok<AutomationGrantView>(await b.send("POST", `${GRANTS}/${id}/revoke`, { reason }));
  // A generic webhook's event, signed as Orbit Web asks.
  const hook = async (s: EventSourceWithSecret, id: string, type: string, payload: Record<string, unknown>): Promise<string> => {
    const body = JSON.stringify(payload);
    const t = Math.floor(Date.now() / 1000);
    const said = { "orbit-event-id": id, "orbit-event-type": type };
    const r = await fetch(`${h.url}${s.source.hookPath as string}`, { method: "POST", headers: { "content-type": "application/json", "orbit-signature": `t=${t},v1=${hmac(s.secret as string, signedText(t, said, body))}`, ...said }, body });
    const answer = (await r.json()) as HookAnswer;
    assert.equal(r.status, 202, JSON.stringify(answer));
    return answer.eventId;
  };
  // Everything a simulation could write: rows of the account's records, and the audit chain's length.
  const written = async (): Promise<string> =>
    JSON.stringify(
      await h.sql(
        `SELECT (SELECT count(*) FROM governance.audit_events WHERE account_id = $1) AS audit,
                (SELECT count(*) FROM governance.approvals WHERE account_id = $1) AS approvals,
                (SELECT count(*) FROM automation.trigger_executions WHERE account_id = $1) AS executions,
                (SELECT count(*) FROM automation.incoming_events WHERE account_id = $1) AS events,
                (SELECT count(*) FROM workforce.missions WHERE account_id = $1) AS missions,
                (SELECT count(*) FROM workforce.jobs WHERE account_id = $1 AND kind = 'trigger.dispatch') AS dispatches,
                (SELECT coalesce(sum(version), 0) FROM automation.grants WHERE account_id = $1) AS grants,
                (SELECT coalesce(sum(version), 0) FROM automation.trigger_rules WHERE account_id = $1) AS rules,
                (SELECT count(*) FROM workforce.events WHERE account_id = $1) AS office_events`,
        [accountId],
      ),
    );
  const simulate = (document: TriggerRuleDocument, event: Record<string, unknown>, as: Browser = b) => as.send("POST", `${RULES}/simulate`, { document, event });
  // A revision drafted from the policy in effect, with automation.execute given `effect`, validated and published with
  // the owner's confirmation.
  const publish = async (effect: "allow" | "require_approval" | "deny"): Promise<void> => {
    const drafted = await b.send("POST", "/api/governance/revisions", {});
    assert.ok(drafted.status === 200 || drafted.status === 201, JSON.stringify(drafted.body));
    const draft = drafted.body as RevisionView;
    const document = draft.document as Constitution;
    const edited: Constitution = { ...document, rules: document.rules.map((r) => (r.action === "automation.execute" ? { ...r, effect } : r)) };
    ok<RevisionView>(await b.send("PUT", `/api/governance/revisions/${draft.id}`, { document: edited, expectedDigest: draft.digest }));
    const read = ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/validate`));
    ok<RevisionView>(await b.send("POST", `/api/governance/revisions/${draft.id}/publish`, { digest: read.digest, base: read.base, acknowledgedRisk: read.impact?.risk ?? null }));
  };

  before(async () => {
    h = await startHarness({ env: { ORBIT_WEB_API_FAILURES_PER_MINUTE: "1000" } });
    b = h.owner as Browser;
    accountId = h.accountId as string;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Automation office" })).status, 200);
    support = await department("Support");
    legal = await department("Legal");
    ticket = await template("Support ticket", { kind: "department", departmentId: support }, TICKET_INPUT);
    legalQuestion = await template("Legal question", { kind: "department", departmentId: legal });
    ceoBrief = await template("CEO brief", { kind: "ceo" });
    tickets = await source({ name: "Ticketing", kind: "generic_webhook" });
    ours = (await source({ name: "Our own work", kind: "internal" })).source;
    grant = await newGrant("Support tickets", { scope: { limits: { missionsPerHour: 5, missionsPerDay: null, openMissions: 3 } }, expiresInDays: 30 });
    sims = await source({ name: "Simulated ticketing", kind: "generic_webhook" });
    simGrant = await newGrant("Simulations", { scope: { sourceIds: [sims.source.id] } });
  });
  after(async () => h?.close());

  test("a grant is the owner's, its scope kept as revisions that never change: a new one only when the scope changed", async () => {
    assert.deepEqual([grant.state, grant.revision, grant.version, grant.revokedAt, grant.revokedBy, grant.revokeReason], ["active", 1, 1, null, null, null]);
    assert.deepEqual(grant.scope, { sourceIds: [tickets.source.id, ours.id].sort(), templateIds: [ticket.id], departmentIds: [support], limits: { missionsPerHour: 5, missionsPerDay: null, openMissions: 3 } });
    assert.deepEqual(grant.usage, { lastHour: 0, lastDay: 0, open: 0 });
    const expiresIn = Date.parse(grant.expiresAt as string) - Date.now();
    assert.ok(expiresIn > 29.9 * DAY_MS && expiresIn <= 30 * DAY_MS, grant.expiresAt ?? "no expiry");
    assert.ok(ok<AutomationGrantView[]>(await b.get(GRANTS)).some((g) => g.id === grant.id));

    const g = await newGrant("Revisions");
    assert.equal(g.expiresAt, null);
    // The same scope said another way (ids in another order, written twice) is not a new revision.
    const renamed = ok<AutomationGrantView>(await b.send("PATCH", `${GRANTS}/${g.id}`, { name: "Revisions, renamed", scope: { ...g.scope, sourceIds: [...g.scope.sourceIds].reverse(), templateIds: [ticket.id, ticket.id] } }, ifMatch(g.version)));
    assert.deepEqual([renamed.name, renamed.revision, renamed.version], ["Revisions, renamed", 1, 2]);
    const wider = ok<AutomationGrantView>(await b.send("PATCH", `${GRANTS}/${g.id}`, { scope: scopeOf({ departmentIds: [support, legal], templateIds: [ticket.id, legalQuestion.id] }), expiresInDays: 7 }, ifMatch(renamed.version)));
    assert.deepEqual([wider.revision, wider.version, wider.scope.departmentIds], [2, 3, [support, legal].sort()]);
    assert.ok(wider.expiresAt !== null && Date.parse(wider.expiresAt) - Date.now() <= 7 * DAY_MS);
    // An expiry said again only as null: it no longer expires; one not said is kept.
    const kept = ok<AutomationGrantView>(await b.send("PATCH", `${GRANTS}/${g.id}`, { description: "Kept." }, ifMatch(wider.version)));
    assert.equal(kept.expiresAt, wider.expiresAt);
    const forever = ok<AutomationGrantView>(await b.send("PATCH", `${GRANTS}/${g.id}`, { expiresInDays: null }, ifMatch(kept.version)));
    assert.equal(forever.expiresAt, null);
    const revisions = ok<AutomationGrantRevisionView[]>(await b.get(`${GRANTS}/${g.id}/revisions`));
    assert.deepEqual(revisions.map((r) => [r.revision, r.scope.departmentIds.length]), [[2, 2], [1, 1]]);
    const stale = await b.send("PATCH", `${GRANTS}/${g.id}`, { name: "Late" }, ifMatch(renamed.version));
    assert.deepEqual([stale.status, code(stale)], [412, "stale_version"]);
    await assert.rejects(h.sql("UPDATE automation.grant_revisions SET limits = '{}'::jsonb WHERE grant_id = $1", [g.id]), /an automation revision never changes/);
    await assert.rejects(h.sql("DELETE FROM automation.grant_revisions WHERE grant_id = $1", [g.id]), /an automation revision never changes/);
    const audit = await h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1 AND data->>'aggregateId' = $2 AND event_type = 'office.command' ORDER BY seq", [accountId, g.id]);
    assert.deepEqual(audit.map((r) => (r.data as { command: string }).command), ["automation_grant.create", "automation_grant.update", "automation_grant.update", "automation_grant.update", "automation_grant.update"]);
    const bad = await b.send("POST", GRANTS, { name: "Empty", scope: { ...scopeOf(), sourceIds: [] }, expiresInDays: null });
    assert.deepEqual([bad.status, code(bad)], [400, "invalid_request"]);
  });

  test("a grant names only what is the account's: a source that still takes events, a template, a department that takes work", async () => {
    const unknownSource = await b.send("POST", GRANTS, { name: "Unknown source", scope: scopeOf({ sourceIds: [NOBODY] }) });
    assert.deepEqual([unknownSource.status, code(unknownSource), details<{ sourceIds: string[] }>(unknownSource).sourceIds], [422, "event_source_unknown", [NOBODY]]);
    const retired = await source({ name: "Old ticketing", kind: "generic_webhook" });
    await patchSource(retired.source.id, { state: "retired" });
    const retiredSource = await b.send("POST", GRANTS, { name: "Retired source", scope: scopeOf({ sourceIds: [retired.source.id] }) });
    assert.deepEqual([retiredSource.status, code(retiredSource)], [422, "event_source_retired"]);
    const unknownTemplate = await b.send("POST", GRANTS, { name: "Unknown template", scope: scopeOf({ templateIds: [NOBODY] }) });
    assert.deepEqual([unknownTemplate.status, code(unknownTemplate)], [422, "template_unknown"]);
    const made = ok<Department>(await b.send("POST", "/api/office/departments", { name: "Closed" }), 201);
    ok<Department>(await b.send("POST", `/api/office/departments/${made.id}/archive`, {}, ifMatch(made.version)));
    const archived = await b.send("POST", GRANTS, { name: "Archived department", scope: scopeOf({ departmentIds: [made.id] }) });
    assert.deepEqual([archived.status, code(archived), details<{ departmentIds: string[] }>(archived).departmentIds], [422, "department_unknown", [made.id]]);
    // A change of scope is held to the same.
    const g = await newGrant("Held when changed");
    const changed = await b.send("PATCH", `${GRANTS}/${g.id}`, { scope: scopeOf({ departmentIds: [made.id] }) }, ifMatch(g.version));
    assert.deepEqual([changed.status, code(changed)], [422, "department_unknown"]);
    assert.equal(ok<AutomationGrantView>(await b.get(`${GRANTS}/${g.id}`)).revision, 1);
    // A refusal is audited as one, citing its cause.
    const refusals = await h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1 AND event_type = 'office.refused' AND data->>'aggregateId' = $2", [accountId, g.id]);
    assert.deepEqual(refusals.map((r) => (r.data as { cause: string }).cause), ["department_unknown"]);
  });

  test("a revoked grant is revoked for ever; one past its time is expired", async () => {
    const g = await newGrant("Revoked");
    const revoked = await revoke(g.id, "The ticketing system is replaced.");
    assert.deepEqual([revoked.state, revoked.revokeReason, revoked.revokedBy !== null, revoked.revokedAt !== null, revoked.version], ["revoked", "The ticketing system is replaced.", true, true, 2]);
    const again = await b.send("POST", `${GRANTS}/${g.id}/revoke`, { reason: "Twice." });
    assert.deepEqual([again.status, code(again)], [409, "automation_grant_revoked"]);
    const changed = await b.send("PATCH", `${GRANTS}/${g.id}`, { name: "Back" }, ifMatch(revoked.version));
    assert.deepEqual([changed.status, code(changed)], [409, "automation_grant_revoked"]);
    const noReason = await b.send("POST", `${GRANTS}/${grant.id}/revoke`, {});
    assert.deepEqual([noReason.status, code(noReason)], [400, "invalid_request"]);
    const late = await newGrant("Late", { expiresInDays: 1 });
    await h.sql("UPDATE automation.grants SET expires_at = now() - interval '1 minute' WHERE id = $1", [late.id]);
    assert.equal(ok<AutomationGrantView>(await b.get(`${GRANTS}/${late.id}`)).state, "expired");
    // Given a new expiry, it is in force again.
    const renewed = ok<AutomationGrantView>(await b.send("PATCH", `${GRANTS}/${late.id}`, { expiresInDays: 3 }, ifMatch(late.version)));
    assert.equal(renewed.state, "active");
  });

  test("a rule is held to what it names: its source, the types it takes, its template revision and input, its grant and what that covers", async () => {
    const rule = ok<TriggerRuleView>(await newRule("Severe tickets"), 201);
    assert.deepEqual([rule.state, rule.revision, rule.version, rule.lastStartedAt], ["enabled", 1, 1, null]);
    assert.deepEqual(rule.document, documentOf());
    assert.ok(ok<TriggerRuleView[]>(await b.get(RULES)).some((r) => r.id === rule.id));

    const refusal = async (o: Partial<TriggerRuleDocument>): Promise<[number, string]> => {
      const r = await newRule("Refused", o);
      return [r.status, code(r)];
    };
    assert.deepEqual(await refusal({ sourceId: NOBODY }), [404, "not_found"]);
    const retired = await source({ name: "Retired ticketing", kind: "generic_webhook" });
    await patchSource(retired.source.id, { state: "retired" });
    assert.deepEqual(await refusal({ sourceId: retired.source.id }), [409, "event_source_retired"]);
    // An internal source takes only its own facts.
    assert.deepEqual(await refusal({ sourceId: ours.id, eventTypes: ["ticket.opened"] }), [422, "event_type_unknown"]);
    assert.deepEqual(await refusal({ templateId: NOBODY }), [404, "not_found"]);
    assert.deepEqual(await refusal({ templateRevision: 99 }), [404, "not_found"]);
    const unknownField = await newRule("Refused", { input: { ticket: { from: "ticket.title" }, priority: { value: "high" } } });
    assert.deepEqual([unknownField.status, code(unknownField)], [422, "input_mapping_invalid"]);
    assert.match(details<{ errors: string[] }>(unknownField).errors.join("; "), /takes no priority/);
    const required = await newRule("Refused", { input: { severity: { from: "ticket.severity" } } });
    assert.match(details<{ errors: string[] }>(required).errors.join("; "), /required ticket/);
    const constant = await newRule("Refused", { input: { ticket: { from: "ticket.title" }, severity: { value: 9 } } });
    assert.deepEqual([constant.status, code(constant)], [422, "input_mapping_invalid"]);
    assert.ok(!details<{ errors: string[] }>(constant).errors.join(" ").includes("9"), "an error repeats the value");
    assert.deepEqual(await refusal({ grantId: NOBODY }), [404, "not_found"]);
    const revoked = await newGrant("Revoked for rules");
    await revoke(revoked.id);
    assert.deepEqual(await refusal({ grantId: revoked.id }), [409, "automation_grant_revoked"]);
    const expired = await newGrant("Expired for rules", { expiresInDays: 1 });
    await h.sql("UPDATE automation.grants SET expires_at = now() - interval '1 minute' WHERE id = $1", [expired.id]);
    assert.deepEqual(await refusal({ grantId: expired.id }), [409, "automation_grant_expired"]);
    // Automation starts work in departments only: never for the CEO.
    const toCeo = await newGrant("CEO", { scope: { templateIds: [ceoBrief.id] } });
    assert.deepEqual(await refusal({ grantId: toCeo.id, templateId: ceoBrief.id, templateRevision: ceoBrief.revision, input: {} }), [422, "department_not_granted"]);
    // What the grant does not cover, named.
    const narrow = await newGrant("Narrow", { scope: { sourceIds: [ours.id] } });
    const gap = await newRule("Refused", { grantId: narrow.id, templateId: legalQuestion.id, templateRevision: legalQuestion.revision, input: {} });
    assert.deepEqual([gap.status, code(gap), details<{ gaps: string[] }>(gap).gaps], [422, "grant_scope", ["source", "template", "department"]]);
    const shape = await b.send("POST", RULES, { name: "Bad", document: documentOf({ conditions: { all: [{ field: "ticket.title", op: "matches", value: ".*" }] } as unknown as TriggerRuleDocument["conditions"] }) });
    assert.deepEqual([shape.status, code(shape)], [400, "invalid_request"]);
    // Conditions the contract takes are conditions the database keeps: more bytes of them than a rule keeps, or numbers
    // written with an exponent (the database writes each out in full), are refused -- never a failure of the database.
    const many = (value: (i: number, j: number) => string | number, lists: number, values: number) => ({ all: Array.from({ length: lists }, (_, i) => ({ field: `ticket.f${i}`, op: "in", value: Array.from({ length: values }, (_, j) => value(i, j)) })) });
    const wide = await b.send("POST", RULES, { name: "Refused", document: documentOf({ conditions: many((i, j) => `${i}-${j}-`.padEnd(500, "x"), 2, 40) as TriggerRuleDocument["conditions"] }) });
    assert.deepEqual([wide.status, code(wide)], [400, "invalid_request"]);
    assert.match(details<{ errors: string[] }>(wide).errors.join("; "), /at most 16384 bytes/);
    const written = await b.send("POST", RULES, { name: "Refused", document: documentOf({ conditions: many((_, j) => (j + 1) * 1e300, 20, 50) as TriggerRuleDocument["conditions"] }) });
    assert.deepEqual([written.status, code(written)], [400, "invalid_request"]);
    assert.match(details<{ errors: string[] }>(written).errors.join("; "), /without an exponent/);
    // As many as a rule keeps are kept.
    const most = ok<TriggerRuleView>(await b.send("POST", RULES, { name: "Most conditions", document: documentOf({ conditions: many((i, j) => `${i}-${j}-`.padEnd(500, "é"), 1, 15) as TriggerRuleDocument["conditions"] }) }), 201);
    assert.equal((most.document.conditions as { all: unknown[] }).all.length, 1);
    // A template retired since is refused too -- and nothing of any refusal was kept.
    const retiring = await template("Retiring", { kind: "department", departmentId: support });
    const covers = await newGrant("Retiring template", { scope: { templateIds: [retiring.id] } });
    await patchTemplate(retiring, { state: "retired" });
    assert.deepEqual(await refusal({ grantId: covers.id, templateId: retiring.id, templateRevision: retiring.revision, input: {} }), [409, "template_retired"]);
    assert.deepEqual((await h.sql("SELECT count(*)::int AS n FROM automation.trigger_rules WHERE account_id = $1 AND name = 'Refused'", [accountId]))[0]?.n, 0);
  });

  test("a rule's document is kept as revisions that never change, a new one only when it says something new; checked again before it takes events; retired for ever", async () => {
    const g = await newGrant("For the rule's life");
    const rule = ok<TriggerRuleView>(await newRule("Lifecycle", { grantId: g.id, eventTypes: ["ticket.opened", "ticket.reopened"] }, "disabled"), 201);
    assert.deepEqual([rule.state, rule.document.eventTypes], ["disabled", ["ticket.opened", "ticket.reopened"]]);
    // The same document said another way (types in another order, written twice) is not a new revision.
    const same = ok<TriggerRuleView>(await b.send("PATCH", `${RULES}/${rule.id}`, { name: "Lifecycle, renamed", document: { ...rule.document, eventTypes: ["ticket.reopened", "ticket.opened", "ticket.opened"] } }, ifMatch(rule.version)));
    assert.deepEqual([same.name, same.revision, same.version], ["Lifecycle, renamed", 1, 2]);
    const cooled = ok<TriggerRuleView>(await b.send("PATCH", `${RULES}/${rule.id}`, { document: { ...rule.document, cooldownSeconds: 600 } }, ifMatch(same.version)));
    assert.deepEqual([cooled.revision, cooled.version, cooled.document.cooldownSeconds], [2, 3, 600]);
    const revisions = ok<TriggerRuleRevisionView[]>(await b.get(`${RULES}/${rule.id}/revisions`));
    assert.deepEqual(revisions.map((r) => [r.revision, r.document.cooldownSeconds]), [[2, 600], [1, 0]]);
    const stale = await b.send("PATCH", `${RULES}/${rule.id}`, { name: "Late" }, ifMatch(same.version));
    assert.deepEqual([stale.status, code(stale)], [412, "stale_version"]);
    await assert.rejects(h.sql("UPDATE automation.trigger_rule_revisions SET cooldown_seconds = 1 WHERE rule_id = $1", [rule.id]), /an automation revision never changes/);
    await assert.rejects(h.sql("DELETE FROM automation.trigger_rule_revisions WHERE rule_id = $1", [rule.id]), /an automation revision never changes/);

    // Its grant revoked meanwhile: a disabled rule still takes a new name, and is refused when it is to take events again.
    await revoke(g.id);
    const named = ok<TriggerRuleView>(await b.send("PATCH", `${RULES}/${rule.id}`, { description: "Waiting for a new grant." }, ifMatch(cooled.version)));
    const enabling = await b.send("PATCH", `${RULES}/${rule.id}`, { state: "enabled" }, ifMatch(named.version));
    assert.deepEqual([enabling.status, code(enabling)], [409, "automation_grant_revoked"]);
    const moved = ok<TriggerRuleView>(await b.send("PATCH", `${RULES}/${rule.id}`, { state: "enabled", document: { ...cooled.document, grantId: grant.id } }, ifMatch(named.version)));
    assert.deepEqual([moved.state, moved.revision, moved.document.grantId], ["enabled", 3, grant.id]);

    const retired = ok<TriggerRuleView>(await b.send("PATCH", `${RULES}/${rule.id}`, { state: "retired" }, ifMatch(moved.version)));
    assert.equal(retired.state, "retired");
    const back = await b.send("PATCH", `${RULES}/${rule.id}`, { state: "enabled" }, ifMatch(retired.version));
    assert.deepEqual([back.status, code(back)], [409, "trigger_rule_retired"]);
    const audit = await h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1 AND data->>'aggregateId' = $2 AND event_type = 'office.command' ORDER BY seq", [accountId, rule.id]);
    assert.deepEqual(audit.map((r) => (r.data as { command: string }).command), ["trigger_rule.create", ...Array(5).fill("trigger_rule.update")]);
    assert.equal((await b.get(`${RULES}/${NOBODY}`)).status, 404);
    assert.equal((await b.get(`${RULES}/not-an-id`)).status, 404);
  });

  test("a simulation says what a rule would do with an event, and writes, records and decides nothing", async () => {
    const before = await written();
    const severe = ok<RuleSimulation>(await simulate(documentOf({ conditions: { all: [{ field: "ticket.severity", op: "gt", value: 2 }, { field: "labels", op: "contains", value: "urgent" }] } }), { type: "ticket.opened", payload: { ticket: { title: "Printer down", severity: 4 }, labels: ["urgent", "hardware"] } }));
    assert.deepEqual([severe.event.id, severe.event.type, severe.typeMatched, severe.conditionsHold, severe.matched], [null, "ticket.opened", true, true, true]);
    assert.deepEqual(severe.trace.map((c) => [c.field, c.actual, c.present, c.holds]), [["ticket.severity", 4, true, true], ["labels", ["urgent", "hardware"], true, true]]);
    assert.deepEqual(severe.input, { ok: true, value: { ticket: "Printer down", severity: 4 } });
    // The mission is the template's: its title, never a word of the event's.
    assert.deepEqual(severe.mission, { title: "Support ticket (from automation)", templateId: ticket.id, templateRevision: ticket.revision, target: { kind: "department", departmentId: support }, departmentId: support });
    assert.equal(severe.policy?.verdict, "allow");
    assert.deepEqual(severe.blockers, []);

    // A mild ticket matches the type and not the conditions; every condition is said, whatever an earlier one decided.
    const mild = ok<RuleSimulation>(await simulate(documentOf({ conditions: { any: [{ field: "ticket.severity", op: "gt", value: 2 }, { field: "ticket.vip", op: "exists", value: true }] } }), { type: "ticket.opened", payload: { ticket: { title: "Mouse", severity: 1 } } }));
    assert.deepEqual([mild.typeMatched, mild.conditionsHold, mild.matched], [true, false, false]);
    assert.deepEqual(mild.trace.map((c) => [c.field, c.present, c.holds]), [["ticket.severity", true, false], ["ticket.vip", false, false]]);
    const otherType = ok<RuleSimulation>(await simulate(documentOf(), { type: "ticket.closed", payload: { ticket: { title: "Done", severity: 5 } } }));
    assert.deepEqual([otherType.typeMatched, otherType.conditionsHold, otherType.matched], [false, true, false]);
    // An event whose fields make no input the template takes: the field is named, its value never.
    const unfit = ok<RuleSimulation>(await simulate(documentOf(), { type: "ticket.opened", payload: { ticket: { title: "Disk", severity: 4.5 } } }));
    assert.equal(unfit.input.ok, false);
    assert.match(JSON.stringify(unfit.input), /severity/);
    assert.ok(!JSON.stringify(unfit.input).includes("4.5"), JSON.stringify(unfit.input));
    assert.ok(unfit.blockers.some((x) => x.includes("do not make an input")), JSON.stringify(unfit.blockers));
    const missing = ok<RuleSimulation>(await simulate(documentOf(), { type: "ticket.opened", payload: { ticket: { severity: 4 } } }));
    assert.equal(missing.input.ok, false);
    assert.equal(await written(), before, "a simulation wrote something");

    // A recorded event, read as it was kept.
    const onSims = documentOf({ sourceId: sims.source.id, grantId: simGrant.id });
    const eventId = await hook(sims, "TCK-1", "ticket.opened", { ticket: { title: "Printer down", severity: 3 } });
    // One too deep to start anything, and one whose fields were cleared since.
    const deep = await hook(sims, "TCK-DEEP", "ticket.opened", { ticket: { title: "Echo", severity: 4 } });
    await h.sql("UPDATE automation.incoming_events SET causal_depth = $2 WHERE id = $1", [deep, AUTOMATION_LIMITS.maxCausalDepth + 1]);
    const cleared = await hook(sims, "TCK-CLEARED", "ticket.opened", { ticket: { title: "Gone", severity: 4 } });
    await h.sql("UPDATE automation.incoming_events SET projection = NULL WHERE id = $1", [cleared]);
    const kept = await written();
    const recorded = ok<RuleSimulation>(await simulate(onSims, { id: eventId }));
    assert.deepEqual([recorded.event.id, recorded.event.type, recorded.matched, recorded.input], [eventId, "ticket.opened", true, { ok: true, value: { ticket: "Printer down", severity: 3 } }]);
    assert.deepEqual(recorded.blockers, []);
    const elsewhere = ok<RuleSimulation>(await simulate(documentOf({ sourceId: ours.id, eventTypes: ["MissionCompleted"], grantId: simGrant.id }), { id: eventId }));
    assert.ok(elsewhere.blockers.includes("the event came from another source than the rule's"), JSON.stringify(elsewhere.blockers));
    const gone = await simulate(onSims, { id: NOBODY });
    assert.deepEqual([gone.status, code(gone)], [404, "not_found"]);
    const tooDeep = ok<RuleSimulation>(await simulate(onSims, { id: deep }));
    assert.ok(tooDeep.blockers.some((x) => x.includes("automated steps deep")), JSON.stringify(tooDeep.blockers));
    const unread = await simulate(onSims, { id: cleared });
    assert.deepEqual([unread.status, code(unread)], [409, "event_fields_unavailable"]);
    assert.equal(await written(), kept, "a simulation of a recorded event wrote something");
    // Nothing was ever decided as automation.
    assert.deepEqual((await h.sql("SELECT count(*)::int AS n FROM governance.audit_events WHERE account_id = $1 AND principal_id LIKE 'automation:%'", [accountId]))[0]?.n, 0);
    const bad = await b.send("POST", `${RULES}/simulate`, { document: documentOf(), event: { type: "ticket.opened" } });
    assert.deepEqual([bad.status, code(bad)], [400, "invalid_request"]);
  });

  test("a simulation names what would stop the rule now: its source, template, grant, the grant's limits and the account's policy", async () => {
    const sample = { type: "ticket.opened", payload: { ticket: { title: "Printer down", severity: 4 } } };
    const s = await source({ name: "Paused ticketing", kind: "generic_webhook" });
    const g = await newGrant("Blocked", { scope: { sourceIds: [s.source.id], limits: { missionsPerHour: null, missionsPerDay: null, openMissions: null } } });
    const doc = documentOf({ sourceId: s.source.id, grantId: g.id });
    assert.deepEqual(ok<RuleSimulation>(await simulate(doc, sample)).blockers, []);
    await patchSource(s.source.id, { state: "paused" });
    assert.deepEqual(ok<RuleSimulation>(await simulate(doc, sample)).blockers, ["the event source is paused"]);
    await patchSource(s.source.id, { state: "active" });
    // What the grant does not cover, and how much it has let start.
    const narrow = await newGrant("Narrow simulation", { scope: { sourceIds: [ours.id] } });
    assert.deepEqual(ok<RuleSimulation>(await simulate({ ...doc, grantId: narrow.id }, sample)).blockers, ["the automation grant does not cover its event source"]);
    await revoke(g.id);
    assert.deepEqual(ok<RuleSimulation>(await simulate(doc, sample)).blockers, ["the automation grant is revoked"]);
    const foreign = ok<RuleSimulation>(await simulate({ ...doc, grantId: NOBODY }, sample));
    assert.deepEqual([foreign.blockers, foreign.policy], [["the automation grant is not this account's"], null]);
    // The CEO's template: no department, so nothing to ask the policy.
    const toCeo = await newGrant("CEO simulation", { scope: { templateIds: [ceoBrief.id] } });
    const ceo = ok<RuleSimulation>(await simulate(documentOf({ grantId: toCeo.id, templateId: ceoBrief.id, templateRevision: ceoBrief.revision, input: {} }), sample));
    assert.equal(ceo.policy, null);
    assert.ok(ceo.blockers.some((x) => x.includes("automation starts work in departments only")), JSON.stringify(ceo.blockers));
    // The policy in effect, asked as the dispatch would ask it -- recording nothing.
    await publish("deny");
    let before = await written();
    const denied = ok<RuleSimulation>(await simulate(documentOf(), sample));
    assert.equal(denied.policy?.verdict, "deny");
    assert.ok(denied.blockers.some((x) => x.startsWith("the account's policy does not allow automation.execute")), JSON.stringify(denied.blockers));
    assert.equal(await written(), before, "a simulation's policy preview recorded something");
    await publish("require_approval");
    before = await written();
    const asked = ok<RuleSimulation>(await simulate(documentOf(), sample));
    assert.deepEqual([asked.policy?.verdict, asked.blockers], ["require_approval", []]);
    assert.equal(await written(), before, "a simulation's policy preview recorded something");
    assert.deepEqual((await h.sql("SELECT count(*)::int AS n FROM governance.audit_events WHERE account_id = $1 AND principal_id LIKE 'automation:%'", [accountId]))[0]?.n, 0);
    await publish("allow");
    // A template retired since its revision was named.
    const retiring = await template("Retiring for simulation", { kind: "department", departmentId: support });
    const covers = await newGrant("Retiring simulation", { scope: { templateIds: [retiring.id] } });
    await patchTemplate(retiring, { state: "retired" });
    assert.deepEqual(ok<RuleSimulation>(await simulate(documentOf({ grantId: covers.id, templateId: retiring.id, templateRevision: retiring.revision, input: {} }), sample)).blockers, ["the mission template is retired"]);
  });

  test("what a grant started counts against its limits for the hour, the day and while open; a simulation names the limit reached", async () => {
    const g = await newGrant("Counted", { scope: { sourceIds: [sims.source.id], limits: { missionsPerHour: 2, missionsPerDay: null, openMissions: 1 } } });
    const rule = ok<TriggerRuleView>(await newRule("Counted", { sourceId: sims.source.id, grantId: g.id }, "disabled"), 201);
    const eventId = await hook(sims, "TCK-COUNT", "ticket.opened", { ticket: { title: "Counted", severity: 4 } });
    const doc = documentOf({ sourceId: sims.source.id, grantId: g.id });
    assert.deepEqual(ok<RuleSimulation>(await simulate(doc, { id: eventId })).blockers, []);
    // What it started: an execution waiting for the owner's approval -- in the hour and the day, and open while it waits.
    await h.sql(
      `INSERT INTO governance.approvals (id, account_id, action, environment, fingerprint, params, summary, state, requested_at, requested_by, requested_by_type, expires_at)
       VALUES ('apr_counted', $1, 'automation.execute', 'local', 'fp-counted', '{}'::jsonb, 'Counted', 'pending', now(), 'system:automation', 'system', now() + interval '1 day')`,
      [accountId],
    );
    await h.sql(
      `INSERT INTO automation.trigger_executions (id, account_id, rule_id, rule_revision, incoming_event_id, grant_id, template_id, template_revision, department_id, causal_depth, input, state, approval_id, decided_at, created_at, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 1, $3, $4, $5, $6, $7, 0, '{"ticket":"Counted"}'::jsonb, 'awaiting_approval', 'apr_counted', now(), now(), now())`,
      [accountId, rule.id, eventId, g.id, ticket.id, ticket.revision, support],
    );
    assert.deepEqual(ok<AutomationGrantView>(await b.get(`${GRANTS}/${g.id}`)).usage, { lastHour: 1, lastDay: 1, open: 1 });
    assert.ok(ok<AutomationGrantView[]>(await b.get(GRANTS)).some((x) => x.id === g.id && x.usage.open === 1));
    assert.deepEqual(ok<RuleSimulation>(await simulate(doc, { id: eventId })).blockers, ["the grant's 1 mission is open at once"]);
    assert.ok(ok<TriggerRuleView>(await b.get(`${RULES}/${rule.id}`)).lastStartedAt !== null);
    // Another grant's usage is its own.
    assert.deepEqual(ok<AutomationGrantView>(await b.get(`${GRANTS}/${simGrant.id}`)).usage, { lastHour: 0, lastDay: 0, open: 0 });
    // Started more than a day ago: it counts against neither the hour nor the day, and is open while it waits.
    await h.sql("UPDATE automation.trigger_executions SET decided_at = now() - interval '25 hours' WHERE rule_id = $1", [rule.id]);
    assert.deepEqual(ok<AutomationGrantView>(await b.get(`${GRANTS}/${g.id}`)).usage, { lastHour: 0, lastDay: 0, open: 1 });
  });

  test("another account sees none of them, and can change or simulate with none of them", async () => {
    const rule = ok<TriggerRuleView>(await newRule("Mine"), 201);
    const eventId = await hook(sims, "TCK-MINE", "ticket.opened", { ticket: { title: "Mine", severity: 4 } });
    const other = await h.as("someone-else");
    assert.equal((await other.send("POST", "/api/office/setup", { name: "Another office" })).status, 200);
    assert.deepEqual((await other.get(GRANTS)).body, []);
    assert.deepEqual((await other.get(RULES)).body, []);
    for (const path of [`${GRANTS}/${grant.id}`, `${GRANTS}/${grant.id}/revisions`, `${RULES}/${rule.id}`, `${RULES}/${rule.id}/revisions`]) assert.equal((await other.get(path)).status, 404, path);
    assert.equal((await other.send("PATCH", `${GRANTS}/${grant.id}`, { name: "Taken" }, ifMatch(grant.version))).status, 404);
    assert.equal((await other.send("POST", `${GRANTS}/${grant.id}/revoke`, { reason: "Taken." })).status, 404);
    assert.equal((await other.send("PATCH", `${RULES}/${rule.id}`, { state: "disabled" }, ifMatch(rule.version))).status, 404);
    // What another account names of this one's is not there for it.
    const otherDepartment = await department("Theirs", other);
    const otherTemplate = await template("Theirs", { kind: "department", departmentId: otherDepartment }, undefined, other);
    const otherSource = await source({ name: "Theirs", kind: "generic_webhook" }, other);
    const borrowed = await other.send("POST", GRANTS, { name: "Borrowed", scope: { sourceIds: [tickets.source.id], templateIds: [otherTemplate.id], departmentIds: [otherDepartment], limits: {} } });
    assert.deepEqual([borrowed.status, code(borrowed)], [422, "event_source_unknown"]);
    const theirs = ok<AutomationGrantView>(await other.send("POST", GRANTS, { name: "Theirs", scope: { sourceIds: [otherSource.source.id], templateIds: [otherTemplate.id], departmentIds: [otherDepartment] } }), 201);
    const crossed = await other.send("POST", RULES, { name: "Crossed", document: { ...documentOf(), grantId: theirs.id } });
    assert.deepEqual([crossed.status, code(crossed)], [404, "not_found"]);
    const peek = await simulate(documentOf({ sourceId: otherSource.source.id, templateId: otherTemplate.id, templateRevision: otherTemplate.revision, grantId: theirs.id, input: {} }), { id: eventId }, other);
    assert.deepEqual([peek.status, code(peek)], [404, "not_found"]);
    // A simulation of this account's document from there finds none of what it names.
    const blind = ok<RuleSimulation>(await simulate(documentOf(), { type: "ticket.opened", payload: { ticket: { title: "x", severity: 4 } } }, other));
    assert.deepEqual([blind.mission, blind.policy], [null, null]);
    assert.ok(blind.blockers.includes("the event source is not this account's") && blind.blockers.includes("the automation grant is not this account's"), JSON.stringify(blind.blockers));
    assert.equal((await h.anonymous.get(GRANTS)).status, 401);
    assert.equal((await h.anonymous.get(RULES)).status, 401);
  });

  test("an account has at most so many grants in force and rules not retired", async () => {
    const live = Number((await h.sql("SELECT count(*) AS n FROM automation.grants WHERE account_id = $1 AND state <> 'revoked'", [accountId]))[0]?.n);
    await h.sql(
      `WITH made AS (
         INSERT INTO automation.grants (id, account_id, name, state, revision, created_by, created_at, updated_at)
         SELECT gen_random_uuid(), $1, 'Filler ' || i, 'active', 1, 'test', now(), now() FROM generate_series(1, $2::int) AS i RETURNING id)
       INSERT INTO automation.grant_revisions (account_id, grant_id, revision, source_ids, template_ids, department_ids, limits, created_by, created_at)
       SELECT $1, id, 1, ARRAY[$3::uuid], ARRAY[$4::uuid], ARRAY[$5::uuid], '{}'::jsonb, 'test', now() FROM made`,
      [accountId, AUTOMATION_LIMITS.grants - live, tickets.source.id, ticket.id, support],
    );
    const over = await b.send("POST", GRANTS, { name: "One too many", scope: scopeOf() });
    assert.deepEqual([over.status, code(over)], [409, "automation_grant_limit"]);
    const [filler] = await h.sql("SELECT id FROM automation.grants WHERE account_id = $1 AND name = 'Filler 1'", [accountId]);
    await revoke(String(filler?.id));
    await newGrant("In its place");

    const rules = Number((await h.sql("SELECT count(*) AS n FROM automation.trigger_rules WHERE account_id = $1 AND state <> 'retired'", [accountId]))[0]?.n);
    await h.sql(
      `WITH made AS (
         INSERT INTO automation.trigger_rules (id, account_id, name, state, revision, created_by, created_at, updated_at)
         SELECT gen_random_uuid(), $1, 'Filler rule ' || i, 'disabled', 1, 'test', now(), now() FROM generate_series(1, $2::int) AS i RETURNING id)
       INSERT INTO automation.trigger_rule_revisions (account_id, rule_id, revision, source_id, event_types, conditions, input_mapping, template_id, template_revision, grant_id, cooldown_seconds, created_by, created_at)
       SELECT $1, id, 1, $3, ARRAY['ticket.opened'], '{"all":[]}'::jsonb, '{"ticket":{"from":"ticket.title"}}'::jsonb, $4, $5, $6, 0, 'test', now() FROM made`,
      [accountId, AUTOMATION_LIMITS.rules - rules, tickets.source.id, ticket.id, ticket.revision, grant.id],
    );
    const tooMany = await newRule("One too many");
    assert.deepEqual([tooMany.status, code(tooMany)], [409, "trigger_rule_limit"]);
    await h.sql("UPDATE automation.trigger_rules SET state = 'retired' WHERE account_id = $1 AND name = 'Filler rule 1'", [accountId]);
    ok<TriggerRuleView>(await newRule("In its place"), 201);
  });
});
