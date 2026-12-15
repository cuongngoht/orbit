// WHAT A MISSION PLAN MEANS AGAINST THE COMPANY NOW (Executive, pure; 0.8.2). Checked when the CEO's answer is kept (the
// owner sees it) and again when the owner gives the mission (what was found then may have changed since):
//
//   - every department it names is still the company's, with a manager in office whose appointment is not suspended
//     (a department's work goes to its manager);
//   - every repository the mission brings is one the company registered, and readable where the work goes: by the one
//     department of a single-department plan, by at least one of a plan's several departments (the CEO shares it with
//     the parts that need it);
//   - a mission still open with the same title or goal is the same work, given only when the owner says it is not.
//
// Availability (who is free now, what capacity is left) is never a problem here: the admission pass decides when work
// starts, and the CEO is told it to plan with, never to refuse with.
import type { ExecutiveIntent, MissionRepositoryRequest, PlanProblem } from "@orbit-web/contracts";

export interface PlanFacts {
  // Each department the plan names, as it stands now.
  departments: { id: string; name: string; live: boolean; systemKind?: string | null; manager: "active" | "suspended" | null; reads: readonly string[] }[];
  // Each repository the mission brings: what the company registered under that name (null: nothing).
  repositories: { request: MissionRepositoryRequest; fullName: string | null }[];
  // The missions still open.
  open: readonly { id: string; title: string; goal: string }[];
}

export const repositoryKey = (r: MissionRepositoryRequest): string => `${r.source}:${r.id}`;

const norm = (s: string): string => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

const problem = (code: PlanProblem["code"], message: string, blocking: boolean, departmentId: string | null = null, missionId: string | null = null): PlanProblem => ({ code, message, blocking, departmentId, missionId });

function departmentProblems(f: PlanFacts): PlanProblem[] {
  const out: PlanProblem[] = [];
  for (const d of f.departments) {
    if (!d.live) out.push(problem("department_gone", `${d.name} is no longer one of the company's departments: ask the CEO again.`, true, d.id));
    else if (d.systemKind !== undefined && d.systemKind !== null) out.push(problem("factory_not_routable", `${d.name} is the built-in Software Factory: transfer an accepted requirement explicitly instead of routing a CEO business mission to it.`, true, d.id));
    else if (d.manager === null) out.push(problem("no_manager", `${d.name} has no manager in office, so nobody there can take the work: appoint one (Office → ${d.name}) first.`, true, d.id));
    else if (d.manager === "suspended") out.push(problem("appointment_suspended", `The appointment of ${d.name}'s manager is suspended, so nobody there can take the work: reinstate it, or appoint another manager, first.`, true, d.id));
  }
  return out;
}

function repositoryProblems(kind: ExecutiveIntent["kind"], f: PlanFacts): PlanProblem[] {
  const out: PlanProblem[] = [];
  const live = f.departments.filter((d) => d.live);
  for (const r of f.repositories) {
    const name = r.fullName ?? r.request.id;
    if (r.fullName === null) {
      out.push(problem("repository_not_registered", `${name} is not a repository the company registered: a person registers it (Company settings → Repositories) first.`, true));
      continue;
    }
    const readers = live.filter((d) => d.reads.includes(repositoryKey(r.request)));
    if (readers.length > 0) continue;
    const who = kind === "SINGLE_DEPARTMENT_MISSION" ? `${live[0]?.name ?? "The department"} may not` : `None of the departments chosen (${live.map((d) => d.name).join(", ")}) may`;
    out.push(problem("repository_not_readable", `${who} read ${name}${r.request.branch !== null ? ` at ${r.request.branch}` : ""}: change that in a department's access (Company settings → Access) first, or ask the CEO for a department that may.`, true));
  }
  return out;
}

function duplicates(proposal: { title: string; goal: string }, f: PlanFacts): PlanProblem[] {
  const title = norm(proposal.title);
  const goal = norm(proposal.goal);
  return f.open.filter((m) => norm(m.title) === title || (goal.length > 0 && norm(m.goal) === goal)).map((m) => problem("duplicate_mission", `"${m.title}" is still open and asks for the same work: give this one only if it is not the same.`, false, null, m.id));
}

// Everything that stands in the way of giving a plan's mission now.
export function planProblems(kind: ExecutiveIntent["kind"], proposal: { title: string; goal: string }, f: PlanFacts): PlanProblem[] {
  return [...departmentProblems(f), ...repositoryProblems(kind, f), ...duplicates(proposal, f)];
}
