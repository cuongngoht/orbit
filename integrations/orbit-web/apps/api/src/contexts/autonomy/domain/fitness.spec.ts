// What a responsibility is fit for, as things are: each thing that is missing named once, where it is said, and with what a
// person does about it -- and nothing else said with it.
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { noResources, usualAutonomySettings, type ResponsibilityDocument, type ResponsibilityProblem } from "@orbit-web/contracts";
import { fitnessOf, isOfWork, type Fitness, type Held, type HeldRepository, type LedDepartment, type Surroundings, type Watched } from "./fitness.js";

// Friday, 09:00 in Hanoi.
const NOW = Date.parse("2027-01-01T02:00:00Z");
const id = (n: number): string => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const [TAM, MAI, VY, TOOLS, WEB, HOOKS, MAIL, TEAMS, MCP, DATABASE, OPERATIONS] = Array.from({ length: 11 }, (_, i) => id(i + 1)) as [string, string, string, string, string, string, string, string, string, string, string];

const held = (i: string, name: string, over: Partial<Held> = {}): Held => ({ id: i, name, reads: true, writes: false, ...over });
const repository = (i: string, name: string, over: Partial<HeldRepository> = {}): HeldRepository => ({ ...held(i, name), source: "github", ...over });
const source = (over: Partial<Watched> = {}): Watched => ({ id: HOOKS, name: "Acme on GitHub", kind: "github", state: "active", unread: null, ...over });

const department = (over: Partial<LedDepartment> = {}): LedDepartment => ({ id: OPERATIONS, name: "Operations", factory: false, theirs: true, through: false, people: 2, unread: [], ...over });
// A document that gives parts of its work away, there.
const gives = { actions: ["workspace.execute", "work.delegate"] as ResponsibilityDocument["actions"], resources: { ...noResources(), departments: [OPERATIONS] } };

const document = (over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument => ({
  name: "Look into new bugs", description: "", objective: "No bug waits a day.", kind: "investigate",
  trigger: { kind: "event", events: ["github.issue_assigned"] }, sources: [{ kind: "event_source", sourceId: HOOKS, repositories: [TOOLS] }], workTypes: [], conditions: { all: [] }, triage: { ai: false, question: "" },
  work: { instructions: "Find the cause.", deliverables: [{ name: "analysis.md", required: true }], acceptanceCriteria: [] },
  actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [TOOLS] }, verification: { by: "nobody", reviewerId: null, evidence: [] },
  limits: { startsPerDay: 5, minutesPerAttempt: 60, openResults: 3 }, askBeforeStart: false, escalation: { to: "owner", afterHours: 24 }, notify: { findings: true, problems: true },
  priority: 5, critical: false, independent: false, expiry: { at: null, afterStarts: null }, ...over,
});
const settings = { ...usualAutonomySettings("Asia/Ho_Chi_Minh"), mode: "internal" as const };
const around = (over: Partial<Surroundings> = {}): Surroundings => ({
  employee: { id: TAM, name: "Tam", role: null }, above: { id: MAI, name: "Mai" }, on: true, settings,
  held: {
    repositories: [repository(TOOLS, "acme/tools", { writes: true }), repository(WEB, "Fabrikam/Fiber/web", { source: "azure" })],
    mcpServers: [held(MCP, "Docs")], databases: [held(DATABASE, "Orders")], mailboxes: [held(MAIL, "support@acme.example", { writes: true })], teamsAccounts: [held(TEAMS, "an@acme.example")],
  },
  sources: [source()], departments: [], reviewer: null, policy: { begins: "allow", actions: new Map() }, neverStarts: null, started: 0, now: NOW, ...over,
});
const heldBy = (over: Partial<Surroundings["held"]>): Partial<Surroundings> => ({ held: { ...around().held, ...over } });
const said = (of: ResponsibilityProblem[]): string[] => of.map((p) => `${p.at} ${p.code}`);
const read = (d: Partial<ResponsibilityDocument> = {}, s: Partial<Surroundings> = {}): Fitness => fitnessOf(document(d), around(s));
const usesOf = (f: Fitness): string[] => f.uses.map((u) => `${u.kind} ${u.name}: ${u.state}`);

test("one that has everything it needs has no problem, and says what it rests on", () => {
  const f = read();
  assert.deepEqual([said(f.problems), said(f.warnings), f.next], [[], [], []]);
  assert.deepEqual(usesOf(f), ["employee Tam: ready", "repository acme/tools: ready", "event_source Acme on GitHub: ready", "policy The account's policy: ready"]);
  assert.ok(f.uses.every((u) => u.words !== ""));
});

describe("what it cannot be switched on with", () => {
  const orbit = { kind: "orbit", reach: "own" } as const;
  const time = { kind: "time", rule: { kind: "daily", at: "09:30" }, timezone: null, missed: "skip", catchUp: 1 } as const;
  const six = Array.from({ length: 6 }, (_, i) => id(100 + i));
  const cases: [string, Partial<ResponsibilityDocument>, Partial<Surroundings>, string[]][] = [
    ["a repository that is not the company's any more", {}, heldBy({ repositories: [] }), ["sources[0].repositories repository_gone", "resources.repositories repository_gone"]],
    ["a repository its employee may not read", {}, heldBy({ repositories: [repository(TOOLS, "acme/tools", { reads: false })] }), ["sources[0].repositories repository_not_readable", "resources.repositories repository_not_readable"]],
    ["a repository its source hears nothing of", { sources: [{ kind: "event_source", sourceId: HOOKS, repositories: [WEB] }] }, {}, ["sources[0].repositories repository_elsewhere"]],
    ["an event source that is gone", {}, { sources: [] }, ["sources[0] source_gone", "trigger.events never_heard"]],
    ["an event source that was retired", {}, { sources: [source({ state: "retired" })] }, ["sources[0] source_gone", "trigger.events never_heard"]],
    ["Orbit Web's own event source", { trigger: { kind: "event", events: ["orbit.work_blocked"] } }, { sources: [source({ kind: "internal" })] }, ["sources[0] source_is_orbits", "trigger.events never_heard"]],
    ["a provider's source with no repository named", { sources: [{ kind: "event_source", sourceId: HOOKS, repositories: [] }] }, {}, ["sources[0] no_repository_named"]],
    ["a mailbox nobody lets it read", { trigger: { kind: "event", events: ["email.mail_received"] }, sources: [{ kind: "event_source", sourceId: HOOKS, repositories: [] }] }, { sources: [source({ kind: "email", unread: "nobody gave it that mailbox" })] }, ["sources[0] source_not_readable"]],
    ["an event none of its sources tells", { trigger: { kind: "event", events: ["github.issue_assigned", "azure.build_failed"] } }, {}, ["trigger.events never_heard"]],
    ["a condition none of its sources tells", { trigger: { kind: "condition", condition: { kind: "no_progress", workingDays: 2 }, everyMinutes: 60 } }, {}, ["trigger.condition never_heard"]],
    ["the owner's Orbit Today, where its employee may not read it", { sources: [{ kind: "today", repositories: [TOOLS] }] }, {}, ["sources[0] today_not_read"]],
    ["the work of a team nobody gave it", { trigger: { kind: "event", events: ["orbit.work_blocked"] }, sources: [{ kind: "orbit", reach: "team" }] }, {}, ["sources[0] reach_too_wide"]],
    ["an MCP server that is gone", { actions: ["workspace.execute", "tool.connector"], resources: { ...noResources(), mcpServers: [id(99)] } }, {}, ["resources.mcpServers mcp_server_gone"]],
    ["a database it was not given", { resources: { ...noResources(), databases: [DATABASE] } }, heldBy({ databases: [held(DATABASE, "Orders", { reads: false })] }), ["resources.databases database_not_held"]],
    ["a mailbox it was not given", { actions: ["workspace.execute", "email.read"], resources: { ...noResources(), mailboxes: [MAIL] } }, heldBy({ mailboxes: [held(MAIL, "support@acme.example", { reads: false })] }), ["resources.mailboxes mailbox_not_held"]],
    ["Teams conversations it was not given", { actions: ["workspace.execute", "teams.read"], resources: { ...noResources(), teamsAccounts: [TEAMS] } }, heldBy({ teamsAccounts: [] }), ["resources.teamsAccounts teams_account_gone"]],
    ["more repositories than one piece of work brings", { trigger: time, sources: [], resources: { ...noResources(), repositories: six } }, heldBy({ repositories: six.map((r, i) => repository(r, `acme/r${i}`)) }), ["resources.repositories too_many_repositories"]],
    ["a policy that lets nothing begin", {}, { policy: { begins: "deny", actions: new Map() } }, ["actions policy_denies_start"]],
    ["a policy that lets its employee do nothing", {}, { policy: { begins: "allow", actions: new Map([["workspace.execute", "deny"]]) } }, ["actions policy_denies_work"]],
    ["no sandbox to work in", { actions: ["repository.read"] }, {}, ["actions no_workspace"]],
    ["no room that anything it begins could ever have", {}, { neverStarts: "An answer to you takes what is left." }, ["employee never_starts"]],
    ["nothing it may write to, where it is to write", { actions: ["workspace.execute", "connector.write"], resources: { ...noResources(), repositories: [WEB] } }, { settings: { ...settings, mode: "governed_external" } }, ["resources.repositories nothing_to_write_to"]],
    ["a department for parts of its work that is gone", gives, {}, ["resources.departments department_gone"]],
    ["the Software Factory for a part of its work", gives, { departments: [department({ factory: true })] }, ["resources.departments department_is_factory"]],
    ["a department its employee gives no work to", gives, { departments: [department({ theirs: false })] }, ["resources.departments department_not_theirs"]],
    ["its own employee to check its results", { verification: { by: "employee", reviewerId: TAM, evidence: [] } }, {}, ["verification.reviewerId reviews_itself"]],
    ["nobody any more to check its results", { verification: { by: "employee", reviewerId: VY, evidence: [] } }, {}, ["verification.reviewerId reviewer_gone"]],
    ["a temporary assistant to check its results", { verification: { by: "employee", reviewerId: VY, evidence: [] } }, { reviewer: { id: VY, name: "Vy", cannot: "assistant", works: true } }, ["verification.reviewerId reviewer_cannot"]],
    ["an end that is past", { expiry: { at: "2026-12-31T00:00:00.000Z", afterStarts: null } }, {}, ["expiry already_ended"]],
    ["as many starts as it says already", { expiry: { at: null, afterStarts: 3 } }, { started: 3 }, ["expiry already_ended"]],
    ["a time that is past", { trigger: { ...time, rule: { kind: "once", on: "2026-12-31", at: "09:00" } }, sources: [] }, {}, ["trigger.rule never_comes"]],
    ["a time after its employee's autonomy ends", { trigger: { ...time, rule: { kind: "once", on: "2027-03-01", at: "09:00" } }, sources: [] }, { settings: { ...settings, expiresAt: "2027-02-01T00:00:00.000Z" } }, ["trigger.rule never_comes"]],
  ];
  for (const [what, d, s, problems] of cases)
    test(what, () => {
      const f = read(d, s);
      assert.deepEqual(said(f.problems), problems);
      assert.ok(f.problems.every((p) => p.words.endsWith(".")), "each in a sentence of its own");
      // What a page shows as missing is what refuses the switch: no use is missing without its problem.
      for (const u of f.uses.filter((x) => x.state === "missing")) assert.ok(f.problems.some((p) => p.words === u.words), u.name);
    });

  test("who leads watches as far as it leads, and gives parts of its work away", () => {
    const d: Partial<ResponsibilityDocument> = { trigger: { kind: "event", events: ["orbit.work_blocked"] }, ...gives };
    const reach = (role: "ceo" | "manager" | null, to: "own" | "team" | "department" | "company"): string[] => said(read({ ...d, sources: [{ ...orbit, reach: to }] }, { employee: { id: TAM, name: "Tam", role }, departments: [department()] }).problems);
    assert.deepEqual((["own", "team", "department", "company"] as const).map((r) => reach("manager", r)), [[], [], [], ["sources[0] reach_too_wide"]]);
    assert.deepEqual((["own", "team", "department", "company"] as const).map((r) => reach("ceo", r)), [[], [], ["sources[0] reach_too_wide"], []]);
  });
});

describe("what a person should know, and may switch on all the same", () => {
  const cases: [string, Partial<ResponsibilityDocument>, Partial<Surroundings>, string[]][] = [
    ["its employee is off", {}, { on: false }, ["employee employee_off"]],
    ["its employee only watches", {}, { settings: { ...settings, mode: "observe" } }, ["employee only_observes"]],
    ["it may begin more than its employee may", { limits: { startsPerDay: 50, minutesPerAttempt: 60, openResults: 3 } }, {}, ["limits.startsPerDay above_its_employees"]],
    ["nobody is above its employee", { escalation: { to: "manager", afterHours: 4 } }, { above: null }, ["escalation.to nobody_above"]],
    ["a source is paused", {}, { sources: [source({ state: "paused" })] }, ["sources[0] source_paused"]],
    ["it names what none of its actions uses", { resources: { ...noResources(), mcpServers: [MCP] } }, {}, ["resources.mcpServers named_and_not_used"]],
    ["a department for parts of its work has nobody in it now", gives, { departments: [department({ people: 0 })] }, ["resources.departments department_empty"]],
    ["nobody there may read what a part would be about", gives, { departments: [department({ unread: ["acme/tools"] })] }, ["resources.departments nobody_reads"]],
    ["it names a department and gives nobody a part", { resources: gives.resources }, { departments: [department()] }, ["resources.departments named_and_not_used"]],
    ["the policy denies one thing it would do", { actions: ["workspace.execute", "repository.read", "tool.web"] }, { policy: { begins: "allow", actions: new Map([["tool.web", "deny"], ["repository.read", "require_approval"]]) } }, ["actions policy_denies_action"]],
    ["it would write outside, and its employee's mode does not reach that", { actions: ["workspace.execute", "connector.write"] }, {}, ["actions beyond_its_mode"]],
    ["it has nothing to ask of a connector", { actions: ["workspace.execute", "tool.connector"], resources: noResources() }, {}, ["actions nothing_to_call"]],
    ["who checks its results is away", { verification: { by: "employee", reviewerId: VY, evidence: [] } }, { reviewer: { id: VY, name: "Vy", cannot: null, works: false } }, ["verification.reviewerId reviewer_away"]],
  ];
  for (const [what, d, s, warnings] of cases)
    test(what, () => {
      const f = read(d, s);
      assert.deepEqual([said(f.problems), said(f.warnings)], [[], warnings]);
    });

  test("who gives work to a department through its manager gives it to nobody while nobody manages it", () => {
    const words = (over: Partial<LedDepartment>): string => read(gives, { departments: [department({ people: 0, ...over })] }).warnings[0]?.words ?? "";
    assert.match(words({ through: true }), /^Nobody manages Operations now/);
    assert.match(words({ through: false }), /^Nobody else works in Operations now: Tam does all of its work/);
  });

  test("an approval the policy asks for is said where the policy is", () => {
    const f = read({}, { policy: { begins: "require_approval", actions: new Map() } });
    assert.deepEqual([said(f.problems), said(f.warnings)], [[], []]);
    assert.match(f.uses.find((u) => u.kind === "policy")?.words ?? "", /waits for your approval/);
  });
});

test("something it names twice is one thing it rests on, as bad as the worse of the two says", () => {
  const f = read({ sources: [{ kind: "event_source", sourceId: HOOKS, repositories: [WEB] }], resources: { ...noResources(), repositories: [WEB] } });
  assert.deepEqual(usesOf(f).filter((u) => u.startsWith("repository")), ["repository Fabrikam/Fiber/web: missing"], "it may read it, and its source hears nothing of it");
  assert.deepEqual(said(f.problems), ["sources[0].repositories repository_elsewhere"]);
});

test("when it would look next: in its employee's hours, and not past its own end", () => {
  const trigger = { kind: "time", rule: { kind: "daily", at: "09:30" }, timezone: null, missed: "skip", catchUp: 1 } as const;
  const all = read({ trigger, sources: [] });
  assert.deepEqual(all.next, ["2027-01-01T02:30:00.000Z", "2027-01-04T02:30:00.000Z", "2027-01-05T02:30:00.000Z", "2027-01-06T02:30:00.000Z", "2027-01-07T02:30:00.000Z"], "no Saturday and no Sunday");
  const some = read({ trigger, sources: [], expiry: { at: "2027-01-05T00:00:00.000Z", afterStarts: null } });
  assert.deepEqual([some.next, said(some.problems)], [all.next.slice(0, 2), []]);
  const later = read({ trigger, sources: [] }, { settings: { ...settings, effectiveFrom: "2027-01-06T00:00:00.000Z" } });
  assert.equal(later.next[0], all.next[3]);
});

test("a person who has it run once is held up by what its work needs, not by what it watches", () => {
  const f = read({ trigger: { kind: "event", events: ["azure.build_failed"] }, sources: [{ kind: "today", repositories: [TOOLS] }], actions: ["repository.read"] }, heldBy({ repositories: [repository(TOOLS, "acme/tools", { reads: false })] }));
  assert.deepEqual(said(f.problems), ["sources[0].repositories repository_not_readable", "sources[0] today_not_read", "trigger.events never_heard", "resources.repositories repository_not_readable", "actions no_workspace"]);
  assert.deepEqual(said(f.problems.filter(isOfWork)), ["resources.repositories repository_not_readable", "actions no_workspace"]);
  assert.deepEqual(read({}, { neverStarts: "An answer to you takes what is left." }).problems.filter(isOfWork), [], "what a person has done has the room that what they give has");
});
