import assert from "node:assert/strict";
import { test } from "node:test";
import { approvalSupported, checkConstitution, checkOverlay, defaultAccountPolicy, lintDelegation, lintRules, UPGRADE_ACTIONS, upgradeMissing, upgradeOf, type Constitution, type PolicyOverlay, type Rule } from "./constitution.js";
import { evaluate, resourceMatches } from "./evaluate.js";
import { impactOf } from "./risk.js";
import { ACTION_KINDS, ACTIONS, CLAUDE_ACCOUNT_HOSTS, isClaudeAccountHost, OWN_WORK_REASONS, REASON_CODES, strictest } from "./vocabulary.js";
import { ACCOUNT, ask } from "./testing.spec-helpers.js";

const base = (): Constitution => defaultAccountPolicy(ACCOUNT, "governed");
const withRules = (rules: Rule[], over: Partial<Constitution> = {}): Constitution => ({ ...base(), rules, ...over });
const policy = (constitution: Constitution | null, overlays: PolicyOverlay[] = []) => ({ constitution, overlays });
const overlay = (level: PolicyOverlay["metadata"]["level"], target: string, rules: Rule[]): PolicyOverlay => ({ apiVersion: "orbit.governance/v2", kind: "PolicyOverride", metadata: { accountId: ACCOUNT, level, target, name: "narrow" }, rules });

test("the vocabulary is closed: every action says where it is enforced and what an approval of it is bound to", () => {
  for (const kind of ACTION_KINDS) {
    const spec = ACTIONS[kind];
    assert.ok(["boundary", "control", "runtime", "none"].includes(spec.enforcement), kind);
    assert.ok(spec.fingerprint.length > 0, kind);
  }
  assert.equal(strictest("allow", "deny"), "deny");
  assert.equal(strictest("require_approval", "allow"), "require_approval");
  assert.equal(strictest("deny", "require_approval"), "deny");
});

test("a decision is deterministic: the same policy and request give the same answer, with its reasons", () => {
  const a = evaluate(policy(base()), ask());
  const b = evaluate(policy(base()), ask());
  assert.deepEqual(a, b);
  assert.deepEqual(a, { verdict: "allow", matchedRules: ["account:workspace-write"], reasonCodes: ["RULE_MATCHED"], enforcement: "runtime" });
});

test("deny overrides allow, and approval overrides allow, whatever order the rules are written in", () => {
  const rules: Rule[] = [
    { id: "a", action: "network.egress", effect: "allow" },
    { id: "b", action: "network.egress", resource: "evil.example:443", effect: "deny" },
    { id: "c", action: "network.egress", resource: "partner.example:443", effect: "require_approval" },
  ];
  for (const order of [rules, [...rules].reverse()]) {
    assert.equal(evaluate(policy(withRules(order)), ask({ action: "network.egress", resource: "evil.example:443" })).verdict, "deny");
    assert.equal(evaluate(policy(withRules(order)), ask({ action: "network.egress", resource: "partner.example:443" })).verdict, "require_approval");
    assert.equal(evaluate(policy(withRules(order)), ask({ action: "network.egress", resource: "api.anthropic.com:443" })).verdict, "allow");
  }
});

test("what cannot be judged is denied: no policy, no verified identity, an unknown action, another account", () => {
  assert.deepEqual(evaluate(policy(null), ask()).reasonCodes, ["NO_PUBLISHED_POLICY"]);
  assert.deepEqual(evaluate(policy(base()), ask({ principalId: null })).reasonCodes, ["NO_VERIFIED_IDENTITY"]);
  assert.deepEqual(evaluate(policy(base()), ask({ principalId: "" })).reasonCodes, ["NO_VERIFIED_IDENTITY"]);
  assert.deepEqual(evaluate(policy(base()), ask({ action: "system.reboot" })), { verdict: "deny", matchedRules: [], reasonCodes: ["UNKNOWN_ACTION"], enforcement: "none" });
  assert.deepEqual(evaluate(policy(base()), ask({ accountId: "other" })).reasonCodes, ["ACCOUNT_MISMATCH"]);
  for (const r of [evaluate(policy(null), ask()), evaluate(policy(base()), ask({ principalId: null })), evaluate(policy(base()), ask({ accountId: "other" }))]) assert.equal(r.verdict, "deny");
});

test("the Claude account's hosts are declared once: the default policy lets an agent reach exactly them", () => {
  const reach = (resource: string) => evaluate(policy(base()), ask({ action: "network.egress", resource })).verdict;
  assert.deepEqual(CLAUDE_ACCOUNT_HOSTS.map((h) => reach(`${h.host}:${h.port}`)), CLAUDE_ACCOUNT_HOSTS.map(() => "allow"));
  assert.deepEqual(CLAUDE_ACCOUNT_HOSTS.map((h) => [h.host, h.port]), [["api.anthropic.com", 443], ["platform.claude.com", 443], ["claude.ai", 443]]);
  assert.deepEqual([reach("example.com:443"), reach("api.anthropic.com:80")], ["deny", "deny"]);
  assert.deepEqual([isClaudeAccountHost("PLATFORM.claude.com", 443), isClaudeAccountHost("platform.claude.com", 80), isClaudeAccountHost("claude.ai.example.com", 443)], [true, false, false]);
});

test("an action no rule names gets the default decision, which is never allow", () => {
  const empty = withRules([]);
  assert.deepEqual(evaluate(policy(empty), ask({ action: "repository.read" })), { verdict: "deny", matchedRules: [], reasonCodes: ["DEFAULT_DECISION"], enforcement: "runtime" });
  assert.equal(evaluate(policy(withRules([], { defaults: { decision: "require_approval" } })), ask({ action: "repository.read" })).verdict, "require_approval");
  assert.equal(checkConstitution({ ...empty, defaults: { decision: "allow" } }).ok, false);
});

test("an agent can never be granted authority over its own governance, whatever a rule says", () => {
  const generous = withRules([
    { id: "all-modify", action: "governance.policy.modify", effect: "allow" },
    { id: "all-settings", action: "settings.privileged.write", effect: "allow" },
    { id: "all-approve", action: "governance.approval.decide", effect: "allow" },
    { id: "all-secrets", action: "credential.read_raw", effect: "allow" },
    { id: "all-audit", action: "governance.audit.modify", effect: "allow" },
  ]);
  for (const action of ["governance.policy.modify", "settings.privileged.write", "governance.approval.decide", "credential.read_raw", "governance.audit.modify"]) {
    const r = evaluate(policy(generous), ask({ action }));
    assert.equal(r.verdict, "deny", action);
    assert.ok(r.reasonCodes.includes("PRINCIPAL_CEILING"), action);
  }
  // The account's owner may be allowed the people-only ones; nobody is ever allowed a raw credential or an audit change.
  assert.equal(evaluate(policy(generous), ask({ principalType: "human", principalId: "owner:acc-1", action: "settings.privileged.write" })).verdict, "allow");
  assert.equal(evaluate(policy(generous), ask({ principalType: "human", principalId: "owner:acc-1", action: "credential.read_raw" })).verdict, "deny");
  assert.equal(evaluate(policy(generous), ask({ principalType: "human", principalId: "owner:acc-1", action: "governance.audit.modify" })).verdict, "deny");
});

test("git is the account policy's to decide for an agent: allowed by default; governance may require approval or forbid it", () => {
  const r = evaluate(policy(base()), ask({ action: "repository.push", resource: "github.com/o/r" }));
  assert.deepEqual([r.verdict, r.reasonCodes, r.enforcement], ["allow", ["RULE_MATCHED"], "boundary"]);
  assert.equal(evaluate(policy(withRules([{ id: "push", action: "repository.push", effect: "require_approval" }])), ask({ action: "repository.push", resource: "github.com/o/r" })).verdict, "require_approval");
  assert.equal(evaluate(policy(withRules([{ id: "push", action: "repository.push", effect: "deny" }])), ask({ action: "repository.push", resource: "github.com/o/r" })).verdict, "deny");
});

test("an employee's write through a connector is allowed by default, in either deployment; governance may require approval or forbid it", () => {
  for (const deployment of ["single", "governed"] as const) {
    const r = evaluate(policy(defaultAccountPolicy(ACCOUNT, deployment)), ask({ action: "connector.write", resource: "azure-devops:Fabrikam/Fiber" }));
    assert.deepEqual([r.verdict, r.enforcement], ["allow", "boundary"], deployment);
  }
  assert.equal(evaluate(policy(withRules([{ id: "w", action: "connector.write", effect: "require_approval" }])), ask({ action: "connector.write", resource: "github:o/r" })).verdict, "require_approval");
  assert.equal(evaluate(policy(withRules([{ id: "w", action: "connector.write", effect: "deny" }])), ask({ action: "connector.write", resource: "github:o/r" })).verdict, "deny");
  assert.deepEqual(ACTIONS["connector.write"].fingerprint, ["connector", "target", "operation", "digest"]);
});

test("an employee's desk is a person's to look into, to clean up and to publish kept work into, never an agent's: allowed by default, every decision recorded", () => {
  const owner = { principalType: "human", principalId: "owner:acc-1" } as const;
  for (const deployment of ["single", "governed"] as const) {
    for (const action of ["employee.desk.read", "employee.desk.clean", "employee.desk.publish"] as const) {
      const p = policy(defaultAccountPolicy(ACCOUNT, deployment));
      assert.equal(evaluate(p, ask({ ...owner, action, resource: "emp-1" })).verdict, "allow", `${deployment} ${action}`);
      const agent = evaluate(policy(withRules([{ id: "all", action, effect: "allow" }])), ask({ action, resource: "emp-1" }));
      assert.equal(agent.verdict, "deny", action);
      assert.ok(agent.reasonCodes.includes("PRINCIPAL_CEILING"), action);
    }
  }
  for (const action of ["employee.desk.read", "employee.desk.clean", "employee.desk.publish"] as const) {
    assert.equal(ACTIONS[action].sensitive, true, `${action} is recorded even where only refusals are`);
    assert.deepEqual(ACTIONS[action].fingerprint, ["employee"]);
  }
});

test("an employee's managed repositories are a person's to look at, sync and remove, never an agent's: allowed by default, every decision recorded", () => {
  const owner = { principalType: "human", principalId: "owner:acc-1" } as const;
  const actions = ["employee.repositories.read", "employee.repositories.sync", "employee.repositories.remove"] as const;
  for (const deployment of ["single", "governed"] as const) {
    for (const action of actions) {
      assert.equal(evaluate(policy(defaultAccountPolicy(ACCOUNT, deployment)), ask({ ...owner, action, resource: "emp-1" })).verdict, "allow", `${deployment} ${action}`);
      const agent = evaluate(policy(withRules([{ id: "all", action, effect: "allow" }])), ask({ action, resource: "emp-1" }));
      assert.equal(agent.verdict, "deny", action);
      assert.ok(agent.reasonCodes.includes("PRINCIPAL_CEILING"), action);
    }
  }
  for (const action of actions) {
    assert.equal(ACTIONS[action].sensitive, true, action);
    assert.deepEqual(ACTIONS[action].fingerprint, ["employee"]);
  }
});

test("a lead engages a temporary assistant within its quota (a grant it holds or not); hiring a permanent employee is never an agent's", () => {
  const lead = { principalType: "agent", principalId: "employee:lead-1", runKind: "assignment", employeeId: "lead-1" } as const;
  for (const deployment of ["single", "governed"] as const) {
    const p = policy(defaultAccountPolicy(ACCOUNT, deployment));
    const engaged = evaluate(p, ask({ ...lead, action: "employee.hire_assistant", resource: "emp-9" }), { grant: "held" });
    assert.deepEqual([engaged.verdict, engaged.matchedRules], ["allow", ["account:office-assistants"]], deployment);
    const full = evaluate(p, ask({ ...lead, action: "employee.hire_assistant", resource: "emp-9" }), { grant: "not_held" });
    assert.deepEqual([full.verdict, full.reasonCodes], ["deny", ["RULE_MATCHED", "NO_GRANT"]], `${deployment}: its quota is full`);
  }
  const generous = policy(withRules([{ id: "all-hire", action: "employee.hire", effect: "allow" }, { id: "assist", action: "employee.hire_assistant", effect: "deny" }]));
  const hire = evaluate(generous, ask({ ...lead, action: "employee.hire", resource: "emp-9" }));
  assert.deepEqual([hire.verdict, hire.reasonCodes.includes("PRINCIPAL_CEILING")], ["deny", true], "a permanent hire stays people-only, whatever a rule says");
  assert.equal(evaluate(generous, ask({ principalType: "human", principalId: "owner:acc-1", action: "employee.hire", resource: "emp-9" })).verdict, "allow");
  assert.equal(evaluate(generous, ask({ ...lead, action: "employee.hire_assistant", resource: "emp-9" }), { grant: "held" }).verdict, "deny", "the policy may refuse assistants altogether");
  assert.deepEqual(ACTIONS["employee.hire_assistant"].fingerprint, ["mission", "employee"]);
});

test("an employee's own work is held to the yes it runs under: it narrows whatever the rules say, and never widens it", () => {
  const own = { principalType: "agent", principalId: "employee:tam", runKind: "assignment", employeeId: "tam" } as const;
  const rules = withRules([
    { id: "read", action: "tool.connector", effect: "allow" },
    { id: "write", action: "connector.write", effect: "require_approval" },
    { id: "mail", action: "email.send", effect: "deny" },
    { id: "ship", action: "deployment.production", effect: "allow" },
  ]);
  const of = (action: string, facts?: Parameters<typeof evaluate>[2]) => evaluate(policy(rules), ask({ ...own, action, resource: "x" }), facts);
  const said = ["tool.connector", "connector.write", "email.send", "deployment.production"];
  // A yes that lets it: what the rules say stands as it is -- an approval is still asked for, a refusal stays one.
  for (const action of said) assert.deepEqual(of(action, { yes: "held" }), of(action), action);
  assert.deepEqual(said.map((a) => of(a, { yes: "held" }).verdict), ["allow", "require_approval", "deny", "require_approval"]);
  // One that does not: denied, and the decision says why. What was denied already keeps the reason it had.
  for (const why of OWN_WORK_REASONS) {
    for (const action of ["tool.connector", "connector.write", "deployment.production"]) assert.deepEqual([of(action, { yes: why }).verdict, of(action, { yes: why }).reasonCodes.at(-1)], ["deny", why], `${action} ${why}`);
    assert.deepEqual(of("email.send", { yes: why }), of("email.send"), why);
  }
  // Both are asked: what is not held stays refused, whatever that yes says.
  assert.deepEqual(of("tool.connector", { grant: "not_held", yes: "held" }).reasonCodes, ["RULE_MATCHED", "NO_GRANT"]);
  assert.deepEqual(of("tool.connector", { grant: "held", yes: "RESPONSIBILITY_RESOURCE_NOT_NAMED" }).reasonCodes, ["RULE_MATCHED", "RESPONSIBILITY_RESOURCE_NOT_NAMED"]);
  for (const why of OWN_WORK_REASONS) assert.ok((REASON_CODES as readonly string[]).includes(why), why);
});

test("a production action is never simply allowed to an agent: the most it gets is one approval", () => {
  for (const action of ["deployment.production", "database.production.migrate", "data.production.destroy"] as const) {
    const most = (ACTIONS[action].ceiling as Partial<Record<string, string>>).agent;
    assert.equal(most, "require_approval", action);
  }
});

test("an action nothing can carry out is denied, even when a rule allows it", () => {
  const generous = withRules([{ id: "destroy", action: "data.production.destroy", effect: "require_approval" }]);
  const r = evaluate(policy(generous), ask({ action: "data.production.destroy", resource: "prod", environment: "production" }));
  assert.deepEqual([r.verdict, r.reasonCodes.at(-1)], ["deny", "NO_EXECUTOR"]);
  assert.deepEqual(lintRules(generous.rules).map((w) => w.code), ["NO_EXECUTOR"]);
  // deployment.production and database.production.migrate have real boundaries, require approval by default (capped at require_approval for agents), and deny when configured.
  assert.equal(ACTIONS["deployment.production"].enforcement, "boundary");
  assert.equal(ACTIONS["database.production.migrate"].enforcement, "boundary");
  assert.equal(evaluate(policy(base()), ask({ action: "deployment.production", resource: "prod", environment: "production" })).verdict, "require_approval");
  assert.equal(evaluate(policy(base()), ask({ action: "database.production.migrate", resource: "prod", environment: "production" })).verdict, "require_approval");
  assert.equal(evaluate(policy(withRules([{ id: "no-prod", action: "deployment.production", effect: "deny" }])), ask({ action: "deployment.production", resource: "prod", environment: "production" })).verdict, "deny");
});

test("an override only narrows: its deny binds, its allow changes nothing, and it applies only to its own target", () => {
  const narrow = overlay("workspace", "ws-1", [{ id: "no-write", action: "repository.write", effect: "deny" }]);
  const r = evaluate(policy(base(), [narrow]), ask());
  assert.deepEqual(r, { verdict: "deny", matchedRules: ["account:workspace-write", "workspace:ws-1:no-write"], reasonCodes: ["RULE_MATCHED", "OVERLAY_NARROWED"], enforcement: "runtime" });
  assert.equal(evaluate(policy(base(), [narrow]), ask({ workspaceId: "ws-2", resource: "ws-2" })).verdict, "allow");
  const restricted = withRules([
    { id: "push-approve", action: "repository.push", effect: "require_approval" },
    { id: "no-web", action: "tool.web", effect: "deny" },
  ]);
  const widen = overlay("workspace", "ws-1", [{ id: "push-free", action: "repository.push", effect: "allow" }, { id: "web", action: "tool.web", effect: "allow" }]);
  assert.equal(evaluate(policy(restricted, [widen]), ask({ action: "tool.web" })).verdict, "deny");
  assert.equal(evaluate(policy(restricted, [widen]), ask({ action: "repository.push", resource: "x" })).verdict, "require_approval");
  assert.deepEqual(lintRules(widen.rules, true).map((w) => w.code), ["OVERLAY_CANNOT_WIDEN", "OVERLAY_CANNOT_WIDEN"]);
  // A research workspace's override reaches only requests about that research workspace.
  const research = overlay("research_workspace", "rws-9", [{ id: "x", action: "repository.write", effect: "deny" }]);
  assert.equal(evaluate(policy(base(), [research]), ask()).verdict, "allow");
  assert.equal(evaluate(policy(base(), [research]), ask({ workspaceId: null, researchWorkspaceId: "rws-9" })).verdict, "deny");
  // Another account's override never applies, even to the same target.
  const foreign = { ...narrow, metadata: { ...narrow.metadata, accountId: "acc-2" } };
  assert.equal(evaluate(policy(base(), [foreign]), ask()).verdict, "allow");
  assert.equal(checkOverlay(narrow).ok, true);
  assert.equal(checkOverlay({ ...narrow, metadata: { ...narrow.metadata, level: "galaxy" } }).ok, false);
});

test("a rule's resource is a name or a prefix, and its principal and environment narrow whom it speaks to", () => {
  assert.equal(resourceMatches(undefined, "anything"), true);
  assert.equal(resourceMatches("a.example:443", "a.example:443"), true);
  assert.equal(resourceMatches("a.example:443", "a.example:4430"), false);
  assert.equal(resourceMatches("github.com/acme/*", "github.com/acme/app"), true);
  assert.equal(resourceMatches("github.com/acme/*", "github.com/other/app"), false);
  const p = withRules([{ id: "prod-only", action: "repository.write", environment: "production", effect: "deny" }, { id: "write", action: "repository.write", effect: "allow" }]);
  assert.equal(evaluate(policy(p), ask({ environment: "production" })).verdict, "deny");
  assert.equal(evaluate(policy(p), ask({ environment: "unknown" })).verdict, "allow");
});

test("a Constitution is refused for anything it does not declare correctly, and every problem is named", () => {
  assert.equal(checkConstitution(base()).ok, true);
  assert.equal(checkConstitution("rules: allow everything").ok, false);
  const bad = checkConstitution({
    apiVersion: "v0",
    kind: "AccountPolicy",
    metadata: { accountId: ACCOUNT, name: "x", revision: 3 },
    defaults: { decision: "deny" },
    obligations: { auditDecisions: "none", dailyReport: "yes", isolation: "required" },
    rules: [
      { id: "Bad Id", action: "repository.write", effect: "allow" },
      { id: "a", action: "launch.missiles", effect: "allow" },
      { id: "a", action: "repository.write", effect: "maybe" },
      { id: "b", action: "network.egress", resource: "a*b", effect: "allow" },
      { id: "c", action: "governance.policy.modify", principalType: "agent", effect: "allow" },
      { id: "d", action: "repository.write", effect: "allow", command: "rm -rf /" },
    ],
    extra: true,
  });
  assert.equal(bad.ok, false);
  const errors = bad.ok ? [] : bad.errors;
  for (const needle of ["extra is not a known field", "apiVersion must be", "metadata.revision is not a known field", "obligations.auditDecisions", "obligations.dailyReport", "rules[0].id", "rules[1].action", "rules[2].effect", "rules[3].resource", 'can never be more than "deny" for an agent', "rules[5].command is not a known field", 'the rule id "a" is used twice']) {
    assert.ok(errors.some((e) => e.includes(needle)), `${needle} in ${errors.join(" | ")}`);
  }
});

test("a change that loosens a sensitive action, or weakens an obligation, is high risk -- worked out from the policies", () => {
  const b = base();
  assert.deepEqual([impactOf(b, b).risk, impactOf(b, b).widened.length, impactOf(b, b).rules.length], ["low", 0, 0]);

  const tighter = withRules(b.rules.map((r) => (r.id === "workspace-execute" ? { ...r, effect: "deny" as const } : r)));
  const narrowed = impactOf(b, tighter);
  assert.deepEqual([narrowed.risk, narrowed.widened.length, narrowed.narrowed.length > 0, narrowed.rules.map((r) => r.change)], ["low", 0, true, ["changed"]]);

  const moreEgress = withRules([...b.rules, { id: "egress-github", action: "network.egress", resource: "github.com:443", effect: "allow" }]);
  const wide = impactOf(b, moreEgress);
  assert.equal(wide.risk, "high");
  assert.deepEqual(wide.widened.map((c) => [c.action, c.resource, c.before, c.after, c.environments.length]), [
    ["network.egress", "github.com:443", "deny", "allow", 6],
    ["network.egress", "github.com:443", "deny", "allow", 6],
    ["network.egress", "github.com:443", "deny", "allow", 6],
  ]);
  assert.deepEqual(wide.reasons, ["It loosens network.egress, a sensitive action."]);

  const noAudit = { ...b, obligations: { ...b.obligations, auditDecisions: "non_allow" as const } };
  assert.deepEqual([impactOf(b, noAudit).risk, impactOf(b, noAudit).obligations], ["high", [{ field: "auditDecisions", before: "all", after: "non_allow", weakened: true }]]);
  const noIsolation = { ...b, obligations: { ...b.obligations, isolation: "optional" as const } };
  assert.equal(impactOf(b, noIsolation).risk, "high");
  const softDefault = { ...b, defaults: { decision: "require_approval" as const } };
  assert.equal(impactOf(b, softDefault).risk, "high");

  // Removing an approval requirement frees an agent's git as much as a person's: high, so the owner acknowledges it.
  const pushGated = withRules(b.rules.map((r) => (r.id === "git-push" ? { ...r, effect: "require_approval" as const } : r)));
  const freed = impactOf(pushGated, b);
  assert.deepEqual([freed.risk, [...new Set(freed.widened.map((c) => c.principalType))]], ["high", ["human", "agent", "service"]]);

  // A prefix rule is asked about with a resource under it, and one outside it stays as it was.
  const prefix = withRules([...b.rules, { id: "egress-corp", action: "network.egress", resource: "corp.example/*", effect: "allow" }]);
  assert.deepEqual([...new Set(impactOf(b, prefix).widened.map((c) => c.resource))], ["corp.example/*"]);

  const elevated = impactOf(withRules(b.rules.filter((r) => r.id !== "workspace-execute")), b);
  assert.deepEqual([elevated.risk, elevated.reasons], ["elevated", ["It loosens an action that is not sensitive."]]);
});

test("an account starts permissive by default in both deployments, preserving hard security floors until narrowed in governance", () => {
  const single = defaultAccountPolicy(ACCOUNT, "single");
  const governed = defaultAccountPolicy(ACCOUNT, "governed");
  for (const p of [single, governed]) {
    assert.equal(checkConstitution(p).ok, true);
    assert.deepEqual([p.kind, p.metadata.accountId, p.defaults.decision], ["AccountPolicy", ACCOUNT, "deny"]);
  }
  const verdict = (p: Constitution, action: string) => evaluate(policy(p), ask({ action, resource: "x" })).verdict;
  assert.equal(single.obligations.isolation, "optional");
  assert.equal(governed.obligations.isolation, "required");
  for (const p of [single, governed]) {
    for (const allowed of ["tool.web", "tool.connector", "repository.push", "connector.write", "email.send", "repository.pull_request", "repository.merge", "deployment.staging", "deployment.rollback", "database.external.write"] as const) {
      assert.equal(verdict(p, allowed), "allow", allowed);
    }
    assert.equal(evaluate(policy(p), ask({ principalType: "service", principalId: "delivery", action: "delivery.send", resource: "hook-1" })).verdict, "allow");
    assert.equal(verdict(p, "deployment.production"), "require_approval");
    assert.equal(verdict(p, "database.production.migrate"), "require_approval");
    // What an employee would write as a person, that person reads first; what it was let read, it reads.
    assert.equal(verdict(p, "teams.send"), "require_approval");
    assert.equal(verdict(p, "teams.read"), "allow");
    for (const denied of ["data.production.destroy", "filesystem.outside_workspace", "credential.read_raw", "governance.policy.modify"] as const) {
      assert.equal(verdict(p, denied), "deny", denied);
    }
    assert.equal(evaluate(policy(p), ask({ principalType: "human", principalId: "owner:acc-1", action: "settings.privileged.write", resource: "githubForClaude" })).verdict, "allow");
  }
  // A connector is decided one by one: a rule may name one connector and leave the others to the rest of the policy.
  const one = withRules([{ id: "docs-only", action: "tool.connector", resource: "claude.ai Claude Docs", effect: "allow" }]);
  assert.equal(evaluate(policy(one), ask({ action: "tool.connector", resource: "claude.ai Claude Docs" })).verdict, "allow");
  assert.equal(evaluate(policy(one), ask({ action: "tool.connector", resource: "claude.ai Gmail" })).verdict, "deny");
  assert.deepEqual(ACTIONS["tool.connector"].fingerprint, ["connector"]);
});

// 0.8.2: an external system (a service account's key) is a principal of its own, and no action reaches it by being
// forgotten: every row names its ceiling for it.
test("every action names its ceiling for an external system; under the default policy one reaches only its intake, its reads and the assignment intake leads to", () => {
  for (const action of ACTION_KINDS) assert.ok(Object.hasOwn(ACTIONS[action].ceiling, "external"), `${action} names no ceiling for an external system`);
  const reached = new Set(["enterprise.mission.create", "enterprise.artifact.read", "work.assign"]);
  for (const deployment of ["single", "governed"] as const) {
    const p = policy(defaultAccountPolicy(ACCOUNT, deployment));
    for (const action of ACTION_KINDS) {
      const r = evaluate(p, ask({ principalType: "external", principalId: "external:sa-1", workspaceId: null, action, resource: "x" }));
      assert.equal(r.verdict, reached.has(action) ? "allow" : "deny", `${deployment}: ${action}`);
    }
    // Whatever a rule says, the office, people's settings, credentials and governance stay a person's.
    const generous = policy(withRules(ACTION_KINDS.map((action, i): Rule => ({ id: `all-${i}`, action, effect: "allow" }))));
    for (const action of ACTION_KINDS.filter((a) => /^(office|employee|governance)\./.test(a) || ["budget.change", "connection.manage", "access.manage", "service_account.manage", "automation.configure", "delivery.configure", "objective.manage", "credential.read_raw"].includes(a))) {
      assert.equal(evaluate(generous, ask({ principalType: "external", principalId: "external:sa-1", action, resource: "x" })).verdict, "deny", action);
    }
  }
  assert.match(checkConstitution({ ...base(), rules: [{ id: "x", action: "employee.hire", principalType: "external", effect: "allow" }] }).ok ? "" : "refused", /refused/);
});

test("an account's policy written before 0.8.2 names none of its actions: each is decided by the default decision, never allowed", () => {
  const added = new Set(["service_account.manage", "enterprise.mission.create", "enterprise.artifact.read", "automation.configure", "automation.execute", "delivery.configure", "delivery.send", "email.read", "email.send", "teams.read", "teams.send", "intelligence.promote", "performance.read", "objective.manage", "objective.evaluate", "objective.propose"]);
  const before = { ...base(), rules: base().rules.filter((r) => !added.has(r.action)) };
  for (const action of added) {
    for (const principalType of ["human", "agent", "service", "external"] as const) {
      const r = evaluate(policy(before), ask({ principalType, principalId: "p", action: action as Rule["action"], resource: "x" }));
      assert.equal(r.verdict, "deny", `${action} for ${principalType}`);
      assert.ok(r.reasonCodes.includes("DEFAULT_DECISION"), `${action} for ${principalType}: ${r.reasonCodes.join(",")}`);
    }
  }
  // A new account starts permissive by default: people configure, intake, Automation, delivery and email are allowed until narrowed.
  const fresh = policy(base());
  assert.equal(evaluate(fresh, ask({ principalType: "human", principalId: "owner:acc-1", action: "automation.configure", resource: "rule-1" })).verdict, "allow");
  assert.equal(evaluate(fresh, ask({ principalType: "service", principalId: "automation:grant-1", action: "automation.execute", resource: "rule-1" })).verdict, "allow");
  assert.equal(evaluate(fresh, ask({ principalType: "service", principalId: "delivery", action: "delivery.send", resource: "hook-1" })).verdict, "allow");
  // A result put in a person's Needs me is the office's own: Orbit Web's delivery may put it there.
  assert.equal(evaluate(fresh, ask({ principalType: "service", principalId: "delivery", action: "notification.send", resource: "user-1" })).verdict, "allow");
  assert.deepEqual(lintDelegation(base()).filter((w) => w.code === "APPROVAL_UNSUPPORTED"), []);
  assert.equal(evaluate(fresh, ask({ principalType: "agent", action: "email.send", resource: "mbx-1" })).verdict, "allow");
  assert.equal(evaluate(fresh, ask({ principalType: "agent", action: "automation.execute", resource: "rule-1" })).verdict, "deny", "an agent never starts Automation");
});

test("an action nothing asks a person to approve is said so: approvalSupported, and the policy's lint warns of a rule that would stop it", () => {
  for (const action of ["automation.configure", "email.read", "teams.read", "objective.evaluate", "work.assign", "notification.send"] as const) assert.equal(approvalSupported(action), false, action);
  for (const action of ["enterprise.mission.create", "automation.execute", "delivery.send", "email.send", "teams.send", "repository.push"] as const) assert.equal(approvalSupported(action), true, action);
  const warned = lintDelegation({ rules: [{ id: "slow", action: "objective.manage", effect: "require_approval" }], delegation: undefined });
  assert.deepEqual(warned.map((w) => w.code), ["APPROVAL_UNSUPPORTED"]);
});

// 0.9.0, Orbit Today: a person's own day. What a person does is theirs alone; what runs by itself is Orbit Web's own task,
// never an employee's and never an external system's, whatever a rule says.
test("Orbit Today: a person connects, reads, plans and hands over; Orbit Web's own tasks only sync and prepare; an agent and an external system do none of it", () => {
  const people = ["today.source.manage", "today.read", "today.plan.change", "today.delegate"] as const;
  const tasks = ["today.sync", "executive.plan.prepare", "executive.today.read", "review.prepare"] as const;
  const verdictOf = (p: Constitution, principalType: Rule["principalType"], action: Rule["action"]) => evaluate(policy(p), ask({ principalType, principalId: "p", workspaceId: null, action, resource: "x" })).verdict;
  for (const deployment of ["single", "governed"] as const) {
    const p = defaultAccountPolicy(ACCOUNT, deployment);
    for (const action of [...people, ...tasks]) {
      assert.equal(verdictOf(p, "human", action), "allow", `${deployment}: a person, ${action}`);
      assert.equal(verdictOf(p, "service", action), (tasks as readonly string[]).includes(action) ? "allow" : "deny", `${deployment}: a task, ${action}`);
    }
  }
  const generous = withRules([...people, ...tasks].map((action, i): Rule => ({ id: `all-${i}`, action, effect: "allow" })));
  for (const action of [...people, ...tasks]) {
    for (const principalType of ["agent", "external"] as const) assert.equal(verdictOf(generous, principalType, action), "deny", `${principalType}: ${action}`);
    assert.equal(approvalSupported(action), false, `nothing asks a person to approve ${action}`);
    assert.equal(verdictOf(withRules([{ id: "no", action, effect: "deny" }]), "human", action), "deny", `${action} can be turned off for everybody`);
  }
});

// 0.9.1, Employee Autonomy: whether an employee may begin work by itself is a person's to say, and nobody else's; what then
// begins is Orbit Web's own task for that employee -- never the employee's run, never an external system.
test("Employee Autonomy: only a person sets it; a start is Orbit Web's to make, may wait for a person, and is narrowed by the department and for the employee alone", () => {
  const start = (over: Parameters<typeof ask>[0] = {}) => ask({ principalType: "service", principalId: "autonomy:emp-1", workspaceId: null, action: "autonomy.execute", resource: "emp-1", employeeId: "emp-1", ...over });
  const set = (over: Parameters<typeof ask>[0] = {}) => ask({ principalType: "human", principalId: "owner:acc-1", workspaceId: null, action: "autonomy.configure", resource: "emp-1", ...over });
  const generous = withRules(["autonomy.configure", "autonomy.execute"].map((action, i): Rule => ({ id: `all-${i}`, action: action as Rule["action"], effect: "allow" })));
  for (const p of [defaultAccountPolicy(ACCOUNT, "single"), defaultAccountPolicy(ACCOUNT, "governed"), generous]) {
    assert.equal(evaluate(policy(p), set()).verdict, "allow");
    assert.equal(evaluate(policy(p), start()).verdict, "allow");
    // Nobody who works here switches itself, or anybody, on: whatever a rule says.
    for (const principalType of ["agent", "service", "external"] as const) assert.equal(evaluate(policy(p), set({ principalType, principalId: "p" })).verdict, "deny", principalType);
    for (const principalType of ["agent", "external"] as const) assert.equal(evaluate(policy(p), start({ principalType, principalId: "p" })).verdict, "deny", principalType);
  }
  // Each start may wait for a person; setting it cannot, and the lint says so of a rule that would stop it.
  assert.deepEqual([approvalSupported("autonomy.execute"), approvalSupported("autonomy.configure")], [true, false]);
  assert.equal(evaluate(policy(withRules([{ id: "ask", action: "autonomy.execute", effect: "require_approval" }])), start()).verdict, "require_approval");
  // What was narrowed for one employee narrows its own work, and nobody else's.
  const only = policy(generous, [overlay("employee", "emp-1", [{ id: "not-this-one", action: "autonomy.execute", effect: "deny" }])]);
  const held = evaluate(only, start());
  assert.deepEqual([held.verdict, held.reasonCodes.includes("OVERLAY_NARROWED")], ["deny", true]);
  assert.equal(evaluate(only, start({ principalId: "autonomy:emp-2", resource: "emp-2", employeeId: "emp-2" })).verdict, "allow");
  // A policy written before this release names neither: nobody is switched on behind its owner's back.
  const before = withRules([]);
  for (const r of [set(), start()]) assert.deepEqual([evaluate(policy(before), r).verdict, evaluate(policy(before), r).reasonCodes], ["deny", ["DEFAULT_DECISION"]]);
});

test("the upgrade draft: a policy published before 0.8.2 gains the recommended rules for what it does not name, and nothing else", () => {
  const old: Constitution = { ...defaultAccountPolicy("acct-1", "single"), rules: defaultAccountPolicy("acct-1", "single").rules.filter((r) => !UPGRADE_ACTIONS.includes(r.action)) };
  assert.deepEqual(upgradeMissing(old), [...UPGRADE_ACTIONS]);
  const draft = upgradeOf(old, defaultAccountPolicy("acct-1", "single"));
  assert.ok(draft !== null);
  assert.deepEqual(upgradeMissing(draft), []);
  assert.deepEqual(draft.rules.slice(0, old.rules.length), old.rules, "every rule in effect is kept as it is, in its place");
  assert.equal(draft.rules.find((r) => r.action === "delivery.send")?.effect, "allow");
  assert.equal(draft.rules.some((r) => r.action === "work.assign" && r.principalType === "external"), false, "an office-assign rule naming no principal type already covers the intake");
  assert.equal(checkConstitution(draft).ok, true);
  // Nothing to add: no draft.
  assert.equal(upgradeOf(draft, defaultAccountPolicy("acct-1", "single")), null);
  // An owner who narrowed who gives work: the intake gets a rule of its own, and a rule id already taken is not reused.
  const narrowed: Constitution = { ...old, rules: [...old.rules.filter((r) => r.action !== "work.assign"), { id: "enterprise-intake", action: "work.assign", effect: "allow", principalType: "human" }] };
  const d2 = upgradeOf(narrowed, defaultAccountPolicy("acct-1", "single"));
  const intake = d2?.rules.filter((r) => r.action === "enterprise.mission.create") ?? [];
  assert.equal(intake.length, 1);
  assert.equal(intake[0]?.id, "enterprise-intake-2");
  assert.deepEqual(d2?.rules.filter((r) => r.action === "work.assign").map((r) => r.principalType), ["human", "external"]);
  assert.equal(new Set(d2?.rules.map((r) => r.id)).size, d2?.rules.length);
  assert.equal(checkConstitution(d2).ok, true);
});
