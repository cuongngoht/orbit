import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { delegationScope, resolveTarget, scopeIsEmpty, type AuthorityFacts } from "./authority.js";

const working = [
  { employeeId: "an", name: "An", title: "CEO", departmentId: null, departmentName: null },
  { employeeId: "minh", name: "Minh", title: "Research lead", departmentId: "R", departmentName: "Research" },
  { employeeId: "lan", name: "Lan", title: "Analyst", departmentId: "R", departmentName: "Research" },
  { employeeId: "hoa", name: "Hoa", title: "Finance lead", departmentId: "F", departmentName: "Finance" },
  { employeeId: "binh", name: "Binh", title: "Accountant", departmentId: "F", departmentName: "Finance" },
];
const managers = [
  { employeeId: "minh", name: "Minh", title: "Research lead", departmentId: "R", departmentName: "Research", appointmentId: "ap-r", slotRevision: 1 },
  { employeeId: "hoa", name: "Hoa", title: "Finance lead", departmentId: "F", departmentName: "Finance", appointmentId: "ap-f", slotRevision: 2 },
];
const departments = [{ id: "R", name: "Research" }, { id: "F", name: "Finance" }, { id: "L", name: "Legal" }];
const base: AuthorityFacts = { self: "x", chain: [], appointment: null, managers, working, departments, grants: [] };

describe("who an employee may give work to", () => {
  test("a title, instructions or a profile switch grant nothing: no appointment, no grant -- no one", () => {
    assert.equal(scopeIsEmpty(delegationScope({ ...base, self: "lan" })), true);
  });

  test("the CEO gives work to the managers in office, and to the departments they run (never one without a manager in office)", () => {
    const s = delegationScope({ ...base, self: "an", appointment: { role: "ceo", departmentId: null } });
    assert.deepEqual(s.employees.map((e) => e.id), ["minh", "hoa"]);
    assert.deepEqual(s.departments.map((d) => [d.id, d.manager?.employeeId]), [["R", "minh"], ["F", "hoa"]]);
    assert.ok(!s.employees.some((e) => e.id === "lan"), "a CEO reaches a department's members only through its manager");
    const r = resolveTarget(s, { department: "research" });
    assert.deepEqual(r, { employeeId: "minh", target: { kind: "department", departmentId: "R", appointmentId: "ap-r", appointmentRevision: 1 } });
    assert.match((resolveTarget(s, { employee: "Lan" }) as { problem: string }).problem, /not someone you may give work to.*Research, Finance/);
  });

  test("a manager gives work to the working members of its own department -- not itself, not another department's", () => {
    const s = delegationScope({ ...base, self: "minh", appointment: { role: "manager", departmentId: "R" } });
    assert.deepEqual(s.employees.map((e) => e.id), ["lan"]);
    assert.ok("problem" in resolveTarget(s, { employee: "Binh" }));
  });

  test("a grant reaches its employee, or a department through its manager; never anyone above it in the mission's chain", () => {
    const s = delegationScope({ ...base, self: "binh", chain: ["hoa"], grants: [{ kind: "employee", employeeId: "lan" }, { kind: "department", departmentId: "F" }, { kind: "department", departmentId: "L" }] });
    assert.deepEqual(s.employees.map((e) => [e.id, e.via]), [["lan", "grant"]]);
    assert.deepEqual(s.departments.map((d) => d.id), ["L"], "Finance's manager is its own lead: not a target");
    assert.match((resolveTarget(s, { department: "Legal" }) as { problem: string }).problem, /no manager in office/);
  });

  test("(0.9.1) an employee's own work gives parts only in the departments it names, whoever leads there; where it names none, to nobody", () => {
    const ceo: AuthorityFacts = { ...base, self: "an", appointment: { role: "ceo", departmentId: null } };
    const only = delegationScope({ ...ceo, within: ["R", "gone"] });
    assert.deepEqual([only.employees.map((e) => e.id), only.departments.map((d) => d.id)], [["minh"], ["R"]]);
    for (const to of [{ department: "Finance" }, { employee: "Hoa" }, { employee: "Lan" }]) assert.match((resolveTarget(only, to) as { problem: string }).problem, /may have no part of this work\. You may give one to the department Research, or do it yourself/);
    assert.equal((resolveTarget(only, { department: "Research" }) as { employeeId: string }).employeeId, "minh");
    // A grant widens nothing here either, and who is in no department is in none of them.
    const granted = delegationScope({ ...base, self: "minh", appointment: { role: "manager", departmentId: "R" }, grants: [{ kind: "employee", employeeId: "binh" }, { kind: "employee", employeeId: "an" }], within: ["R"] });
    assert.deepEqual(granted.employees.map((e) => e.id), ["lan"]);
    const nobody = delegationScope({ ...ceo, within: [] });
    assert.ok(scopeIsEmpty(nobody));
    assert.match((resolveTarget(nobody, { department: "Research" }) as { problem: string }).problem, /^No part of this work may be given to anybody: do it yourself/);
    assert.equal(delegationScope({ ...ceo, within: null }).own, undefined, "what somebody gave is held to nothing of the kind");
  });

  test("(0.8.2) a plan the owner confirmed holds the CEO's root to its departments -- each told what it was confirmed for -- and nothing else", () => {
    const plan = [{ departmentId: "F", name: "Finance", contribution: "Cost the launch.", deliverable: "costs.md" }];
    const s = delegationScope({ ...base, self: "an", appointment: { role: "ceo", departmentId: null }, confirmed: plan });
    assert.deepEqual(s.departments.map((d) => [d.id, d.plan?.deliverable]), [["F", "costs.md"]], "Research was not confirmed");
    assert.deepEqual(s.employees.map((e) => e.id), ["hoa"], "Finance's manager, not Research's");
    assert.deepEqual(s.confirmed, ["Finance"]);
    assert.deepEqual(resolveTarget(s, { department: "Finance" }), { employeeId: "hoa", target: { kind: "department", departmentId: "F", appointmentId: "ap-f", appointmentRevision: 2 } });
    assert.match((resolveTarget(s, { department: "Research" }) as { problem: string }).problem, /outside the departments the owner confirmed for this mission \(Finance\)/);
    assert.match((resolveTarget(s, { employee: "Minh" }) as { problem: string }).problem, /plan the owner confirmed for this mission holds it to Finance/);
    // A grant reaches no further than the plan either.
    const granted = delegationScope({ ...base, self: "an", appointment: { role: "ceo", departmentId: null }, grants: [{ kind: "employee", employeeId: "lan" }], confirmed: plan });
    assert.ok(!granted.employees.some((e) => e.id === "lan"), "Lan is in Research, which the plan leaves out");
    // No plan (or a part's own lead): the CEO's scope as before.
    assert.equal(delegationScope({ ...base, self: "an", appointment: { role: "ceo", departmentId: null }, confirmed: null }).departments.length, 2);
  });
});
