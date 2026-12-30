import assert from "node:assert/strict";
import { test } from "node:test";
import { branchAllowed } from "@orbit-web/contracts";
import { conversationModeOf, grantLayers, mailboxModeOf, resolveAccess, ruleLayers, type AccessLayers, type CompanyRule, type LayerRule } from "./access.js";

const rule = (mode: LayerRule["mode"], branches: string[] = []): LayerRule => ({ mode, branches });
const company = (mode: CompanyRule["mode"], ceiling: CompanyRule["ceiling"] = null, branches: string[] = []): CompanyRule => ({ mode, ceiling, branches });
const repo = (over: Partial<AccessLayers> = {}): AccessLayers => ({ kind: "repository", usable: true, company: null, department: null, employee: null, restriction: null, ...over });
const said = (l: AccessLayers, lead: ReturnType<typeof resolveAccess> | null = null) => {
  const r = resolveAccess(l, lead);
  return [r.mode, r.decidedBy];
};

test("nothing is held unless something says so: a resource registered grants nobody anything", () => {
  assert.deepEqual(said(repo()), ["NO_ACCESS", "company_default"]);
  assert.deepEqual(said(repo({ company: company("READ_ONLY") })), ["READ_ONLY", "company_default"]);
});

test("a department's mode replaces the company's default for its employees, and INHERIT keeps it", () => {
  assert.deepEqual(said(repo({ company: company("READ_ONLY"), department: rule("READ_WRITE") })), ["READ_WRITE", "department"]);
  assert.deepEqual(said(repo({ company: company("READ_ONLY"), department: rule("NO_ACCESS") })), ["NO_ACCESS", "department"]);
  assert.deepEqual(said(repo({ company: company("READ_ONLY"), department: rule("INHERIT", ["main"]) })), ["READ_ONLY", "company_default"]);
});

test("an employee's own rule narrows what it inherits, or -- an authorized exception -- widens it up to the company's ceiling", () => {
  const inherited = { company: company("READ_ONLY", "READ_ONLY"), department: rule("READ_ONLY") };
  assert.deepEqual(said(repo({ ...inherited, employee: rule("NO_ACCESS") })), ["NO_ACCESS", "employee"]);
  assert.deepEqual(said(repo({ ...inherited, employee: rule("READ_WRITE") })), ["READ_ONLY", "company_ceiling"], "an exception never passes the ceiling");
  assert.deepEqual(said(repo({ company: company("NO_ACCESS"), department: rule("READ_ONLY"), employee: rule("READ_WRITE") })), ["READ_WRITE", "employee"]);
  assert.deepEqual(said(repo({ company: company("READ_WRITE"), department: rule("READ_WRITE"), employee: rule("INHERIT", ["release/*"]) })), ["READ_WRITE", "department"]);
});

test("the company's mandatory restriction is what everybody holds, whatever a department or an employee says", () => {
  const closed = company("NO_ACCESS", "NO_ACCESS");
  assert.deepEqual(said(repo({ company: closed, department: rule("READ_WRITE"), employee: rule("READ_WRITE") })), ["NO_ACCESS", "company_mandatory"]);
  assert.deepEqual(said(repo({ company: closed, employee: rule("READ_ONLY") })), ["NO_ACCESS", "company_mandatory"]);
});

test("an employee not employed now, or a resource no longer usable, holds nothing", () => {
  assert.deepEqual(said(repo({ usable: false, company: company("READ_WRITE"), employee: rule("READ_WRITE") })), ["NO_ACCESS", "inactive"]);
});

test("branches only narrow: every layer's list must let a branch, and nobody writes to a protected one", () => {
  const r = resolveAccess(repo({ company: company("READ_WRITE", null, ["main", "release/**"]), department: rule("INHERIT", ["main", "feature/*", "release/**"]), employee: rule("READ_WRITE", ["feature/*", "main"]) }));
  assert.equal(r.mode, "READ_WRITE");
  assert.deepEqual(r.branches, [["main", "feature/*", "release/**"], ["feature/*", "main"]]);
  assert.deepEqual(r.protectedBranches, ["main", "release/**"]);
  assert.equal(branchAllowed(r, "main"), true, "read main");
  assert.equal(branchAllowed(r, "main", true), false, "never write a protected branch");
  assert.equal(branchAllowed(r, "feature/login", true), true);
  assert.equal(branchAllowed(r, "feature/a/b"), false, "one * is one segment");
  assert.equal(branchAllowed(r, "release/1.0"), false, "the employee's own list does not let it");
  const ro = resolveAccess(repo({ company: company("READ_ONLY") }));
  assert.equal(branchAllowed(ro, "anything"), true);
  assert.equal(branchAllowed(ro, "anything", true), false, "READ_ONLY writes nothing");
  assert.deepEqual(resolveAccess(repo({ department: rule("NO_ACCESS", ["main"]) })).branches, [], "nothing held, no branches said");
});

test("a temporary assistant holds at most what its lead holds, has no exceptions of its own, and holds nothing once its lead holds nothing", () => {
  const lead = resolveAccess(repo({ company: company("READ_ONLY"), employee: rule("READ_WRITE", ["feature/*"]) }));
  assert.deepEqual([lead.mode, lead.decidedBy], ["READ_WRITE", "employee"]);
  const assistant = (own: LayerRule | null, department: LayerRule | null, l = lead) => said(ruleLayers({ kind: "repository", usable: true, company: company("READ_ONLY"), department, own, assistant: true }), l);
  assert.deepEqual(assistant(null, rule("READ_WRITE")), ["READ_WRITE", "department"], "bounded by the lead: here the lead holds as much");
  assert.deepEqual(assistant(rule("READ_WRITE"), null), ["READ_ONLY", "company_default"], "an assistant's own rule is never an exception");
  assert.deepEqual(assistant(rule("NO_ACCESS"), rule("READ_WRITE")), ["NO_ACCESS", "employee"], "but it restricts");
  const narrowLead = resolveAccess(repo({ company: company("READ_ONLY") }));
  assert.deepEqual(assistant(null, rule("READ_WRITE"), narrowLead), ["READ_ONLY", "lead"]);
  const goneLead = resolveAccess(repo({ usable: false, company: company("READ_WRITE") }));
  assert.deepEqual(assistant(null, rule("READ_WRITE"), goneLead), ["NO_ACCESS", "lead"]);
  const bounded = resolveAccess(ruleLayers({ kind: "repository", usable: true, company: company("READ_ONLY"), department: rule("READ_WRITE"), own: null, assistant: true }), lead);
  assert.deepEqual(bounded.branches, [["feature/*"]], "the lead's branches bound it too");
  assert.deepEqual(ruleLayers({ kind: "repository", usable: true, company: null, department: null, own: rule("READ_WRITE"), assistant: false }).employee, rule("READ_WRITE"));
});

test("an MCP server is used or not: nothing is above READ_ONLY", () => {
  const mcp = (over: Partial<AccessLayers>): AccessLayers => ({ ...repo(over), kind: "mcp_server" });
  assert.deepEqual(said(mcp({ company: company("READ_ONLY"), employee: rule("READ_WRITE") })), ["READ_ONLY", "company_ceiling"]);
  assert.deepEqual(said(mcp({ department: rule("READ_ONLY") })), ["READ_ONLY", "department"]);
  assert.deepEqual(resolveAccess(mcp({ company: company("READ_ONLY", null, ["main"]) })).protectedBranches, [], "branches are a repository's alone");
});

test("what a grant lets is reading, and writing where it may reply, send or propose", () => {
  const mail = (mayReply: boolean, maySend: boolean) => mailboxModeOf({ mayReply, maySend });
  assert.deepEqual([mail(false, false), mail(true, false), mail(false, true)], ["READ_ONLY", "READ_WRITE", "READ_WRITE"]);
  assert.deepEqual([conversationModeOf({ mayPropose: false }), conversationModeOf({ mayPropose: true })], ["READ_ONLY", "READ_WRITE"]);
});

for (const kind of ["mailbox", "teams_account"] as const) test(`a ${kind} is read through its department's grant or the employee's own, bounded by the company's ceiling and the employee's restriction`, () => {
  const dept = { id: "g-dept", mode: "READ_ONLY" as const };
  const own = { id: "g-own", mode: "READ_WRITE" as const };
  const of = (a: Partial<Parameters<typeof grantLayers>[0]>) => {
    const m = grantLayers({ kind, usable: true, company: null, departmentGrant: null, ownGrant: null, rule: null, ...a });
    assert.equal(m.layers.kind, kind);
    const r = resolveAccess(m.layers);
    return [r.mode, r.decidedBy, m.grant?.id ?? null];
  };
  assert.deepEqual(of({}), ["NO_ACCESS", "company_default", null]);
  assert.deepEqual(of({ departmentGrant: dept }), ["READ_ONLY", "department", "g-dept"]);
  assert.deepEqual(of({ departmentGrant: dept, ownGrant: own }), ["READ_WRITE", "employee", "g-own"], "its own grant takes its department's place");
  assert.deepEqual(of({ ownGrant: own, rule: rule("READ_ONLY") }), ["READ_ONLY", "employee", "g-own"], "a restriction: it reads, never replies");
  assert.deepEqual(of({ departmentGrant: dept, rule: rule("NO_ACCESS") }), ["NO_ACCESS", "employee", "g-dept"]);
  assert.deepEqual(of({ ownGrant: own, company: company("NO_ACCESS", "READ_ONLY") }), ["READ_ONLY", "company_ceiling", "g-own"]);
  assert.deepEqual(of({ ownGrant: own, company: company("NO_ACCESS", "NO_ACCESS") }), ["NO_ACCESS", "company_mandatory", "g-own"]);
  assert.deepEqual(of({ departmentGrant: dept, usable: false }), ["NO_ACCESS", "inactive", "g-dept"]);
  // A temporary assistant: only through the grant its lead reads through, never one of its own.
  assert.deepEqual(of({ departmentGrant: dept, ownGrant: own, assistantOfGrant: "g-dept" }), ["READ_ONLY", "department", "g-dept"]);
  assert.deepEqual(of({ departmentGrant: dept, assistantOfGrant: "g-lead-own" }), ["NO_ACCESS", "company_default", null]);
  assert.deepEqual(of({ ownGrant: own, assistantOfGrant: null }), ["NO_ACCESS", "company_default", null]);
});
