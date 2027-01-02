// WHO AN EMPLOYEE MAY GIVE WORK TO (Work, pure; ADR 0061 §8). Authority comes from an APPOINTMENT in force or an explicit
// DELEGATION GRANT a person made -- never from a title, instructions, or a profile's "may delegate" switch:
//
//   - the CEO gives work to the managers in office (a department, which goes to its manager);
//   - a department's manager gives work to the working members of its department;
//   - anyone gives work to whom a person granted it: an employee, or a department (through its manager);
//   - never to itself, nor to anyone above it in this mission's chain of leads;
//   - (0.8.2) the root of a mission given from a CEO's plan the owner confirmed (several departments, each for its own
//     contribution) gives parts only to THOSE departments -- through their managers, or to someone in them a grant names;
//   - (0.9.1) work an employee began by itself gives parts -- and parts of parts -- only to the departments that what it
//     looks after names, and to none where it names none.
//
// ONE function feeds what the attempt is told, whether its delegate tool is offered at all, and what its plan is held to.

export interface AuthorityFacts {
  self: string;
  // The employees of the leads above this assignment (its lead, its lead's lead ...).
  chain: readonly string[];
  // The appointment it holds IN FORCE (a suspended one grants nothing).
  appointment: { role: "ceo" | "manager"; departmentId: string | null } | null;
  // The managers in office (active appointments of working employees).
  managers: readonly { employeeId: string; name: string; title: string; departmentId: string; departmentName: string; appointmentId: string; slotRevision: number }[];
  // The working employees of the account, with their department.
  working: readonly { employeeId: string; name: string; title: string; departmentId: string | null; departmentName: string | null }[];
  // The live departments.
  departments: readonly { id: string; name: string }[];
  // The delegation grants it holds that are active.
  grants: readonly ({ kind: "employee"; employeeId: string } | { kind: "department"; departmentId: string })[];
  // The plan the owner confirmed for this mission, when this assignment is its root (absent or null: no such limit).
  confirmed?: readonly ConfirmedDepartment[] | null;
  // The departments parts of this work may go to at all: it is some employee's own (absent or null: somebody gave it).
  within?: readonly string[] | null;
}

export interface ConfirmedDepartment {
  departmentId: string;
  name: string;
  contribution: string;
  deliverable: string;
}

export type Via = "ceo" | "manager" | "grant";

export interface ScopeEmployee {
  id: string;
  name: string;
  title: string;
  departmentName: string | null;
  via: Via;
}

export interface ScopeDepartment {
  id: string;
  name: string;
  // Who takes work given to it: its manager in office (null: none -- it takes nothing).
  manager: { employeeId: string; name: string; appointmentId: string; slotRevision: number } | null;
  via: Via;
  // What the owner confirmed it for, when a plan holds this work to its departments.
  plan?: { contribution: string; deliverable: string };
}

export interface DelegationScope {
  employees: ScopeEmployee[];
  departments: ScopeDepartment[];
  // The departments a confirmed plan holds this work to, by name (absent: no plan).
  confirmed?: string[];
  // It is for work that is somebody's own: what is left of what they may give otherwise.
  own?: true;
}

export const scopeIsEmpty = (s: DelegationScope): boolean => s.employees.length === 0 && s.departments.length === 0;

export function delegationScope(f: AuthorityFacts): DelegationScope {
  const barred = new Set([f.self, ...f.chain]);
  const employees = new Map<string, ScopeEmployee>();
  const departments = new Map<string, ScopeDepartment>();
  const managerOf = (departmentId: string) => f.managers.find((m) => m.departmentId === departmentId) ?? null;
  const addEmployee = (id: string, via: Via) => {
    const w = f.working.find((x) => x.employeeId === id);
    if (w === undefined || barred.has(id) || employees.has(id)) return;
    employees.set(id, { id, name: w.name, title: w.title, departmentName: w.departmentName, via });
  };
  const addDepartment = (id: string, via: Via) => {
    const d = f.departments.find((x) => x.id === id);
    const m = managerOf(id);
    if (d === undefined || departments.has(id) || (m !== null && barred.has(m.employeeId))) return;
    departments.set(id, { id, name: d.name, manager: m === null ? null : { employeeId: m.employeeId, name: m.name, appointmentId: m.appointmentId, slotRevision: m.slotRevision }, via });
  };
  if (f.appointment?.role === "ceo") {
    for (const m of f.managers) {
      addEmployee(m.employeeId, "ceo");
      addDepartment(m.departmentId, "ceo");
    }
  }
  if (f.appointment?.role === "manager" && f.appointment.departmentId !== null) {
    for (const w of f.working.filter((x) => x.departmentId === f.appointment?.departmentId)) addEmployee(w.employeeId, "manager");
  }
  for (const g of f.grants) {
    if (g.kind === "employee") addEmployee(g.employeeId, "grant");
    else addDepartment(g.departmentId, "grant");
  }
  const scope = { employees: [...employees.values()], departments: [...departments.values()] };
  const planned = f.confirmed === undefined || f.confirmed === null ? scope : heldToPlan(scope, f, f.confirmed);
  return f.within === undefined || f.within === null ? planned : heldWithin(planned, f, f.within);
}

// The department an employee works in now.
const departmentOf = (f: AuthorityFacts, id: string): string | null => f.working.find((w) => w.employeeId === id)?.departmentId ?? null;

// What a confirmed plan leaves of a scope: its departments (each told what it was confirmed for) and the people in them.
function heldToPlan(scope: DelegationScope, f: AuthorityFacts, plan: readonly ConfirmedDepartment[]): DelegationScope {
  const planned = new Map(plan.map((p) => [p.departmentId, p]));
  return {
    employees: scope.employees.filter((e) => planned.has(departmentOf(f, e.id) ?? "")),
    departments: scope.departments.filter((d) => planned.has(d.id)).map((d) => ({ ...d, plan: { contribution: planned.get(d.id)?.contribution ?? "", deliverable: planned.get(d.id)?.deliverable ?? "" } })),
    confirmed: plan.map((p) => p.name),
  };
}

// What is left of it for work that is an employee's own: who is in the departments that may have parts of it.
function heldWithin(scope: DelegationScope, f: AuthorityFacts, within: readonly string[]): DelegationScope {
  const named = new Set(within);
  return {
    ...scope,
    employees: scope.employees.filter((e) => named.has(departmentOf(f, e.id) ?? "")),
    departments: scope.departments.filter((d) => named.has(d.id)),
    own: true,
  };
}

const outsidePlan = (scope: DelegationScope, named: string): string | null =>
  scope.confirmed === undefined ? null : `"${named}" is outside the departments the owner confirmed for this mission (${scope.confirmed.join(", ")}): give the part to one of them, or do it yourself.`;

// Who may have a part of somebody's own work, when somebody else was named for one (null: it is no such work).
const NAMED = 12;
function notTheirs(scope: DelegationScope, named: string): string | null {
  if (scope.own !== true) return null;
  // (What the CEO gives to a manager goes to their department: it is named once.)
  const whom = [...scope.departments.map((d) => `the department ${d.name}`), ...scope.employees.filter((e) => e.via !== "ceo").map((e) => e.name)];
  if (whom.length === 0) return "No part of this work may be given to anybody: do it yourself, and say in your hand-in what somebody else should do.";
  return `"${named}" may have no part of this work. You may give one to ${whom.slice(0, NAMED).join(", ")}${whom.length > NAMED ? ` or ${whom.length - NAMED} more` : ""}, or do it yourself.`;
}

export interface ResolvedTarget {
  employeeId: string;
  target: { kind: "employee" | "department"; departmentId: string | null; appointmentId: string | null; appointmentRevision: number | null };
}

const same = (a: string, b: string): boolean => a.trim().toLowerCase() === b.trim().toLowerCase();

// Who a part of a plan goes to: an employee in its scope (by id or exact name), or a department in its scope (by id or
// exact name), which goes to its manager in office.
export function resolveTarget(scope: DelegationScope, to: { employee?: string; department?: string }): ResolvedTarget | { problem: string } {
  if (to.department !== undefined && to.department.trim() !== "") {
    const d = scope.departments.find((x) => x.id === to.department || same(x.name, to.department ?? ""));
    if (d === undefined) return { problem: outsidePlan(scope, to.department) ?? notTheirs(scope, to.department) ?? `"${to.department}" is not a department you may give work to.` };
    if (d.manager === null) return { problem: `${d.name} has no manager in office: nobody there can take it.` };
    return { employeeId: d.manager.employeeId, target: { kind: "department", departmentId: d.id, appointmentId: d.manager.appointmentId, appointmentRevision: d.manager.slotRevision } };
  }
  const who = to.employee ?? "";
  const e = scope.employees.find((x) => x.id === who || same(x.name, who));
  if (e === undefined) {
    const own = notTheirs(scope, who);
    if (own !== null) return { problem: own };
    const hint = scope.departments.length > 0 ? ` Give it to a department instead (${scope.departments.map((d) => d.name).join(", ")}): it goes to its manager.` : "";
    const plan = scope.confirmed === undefined ? "" : ` The plan the owner confirmed for this mission holds it to ${scope.confirmed.join(", ")}.`;
    return { problem: `"${who}" is not someone you may give work to.${plan}${hint}` };
  }
  return { employeeId: e.id, target: { kind: "employee", departmentId: null, appointmentId: null, appointmentRevision: null } };
}
