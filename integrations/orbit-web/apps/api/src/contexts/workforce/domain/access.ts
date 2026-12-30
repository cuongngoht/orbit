// WHAT AN EMPLOYEE HOLDS OF ONE RESOURCE (0.8.2): the ONE resolver every reader of access asks -- the Access page, a
// mission's repositories, an attempt's clone, the connector and MCP tools, the mailbox and the Teams tools, the access
// watch, an experience's dependencies, the CEO's context. Pure: the layers are read by the caller, live, every time; nothing a
// layer says is ever copied into the layer below it.
//
// The order (packages/contracts/src/access.ts says it in words):
//   1. an employee not employed now, or a resource not usable now  -> nothing ("inactive")
//   2. the company's ceiling NO_ACCESS                              -> nothing, whatever is set below ("company_mandatory")
//   3. the company's default                                        (no company rule: nothing)
//   4. the department's mode replaces it (INHERIT: it does not)
//   5. the employee's own mode replaces that -- a restriction or an authorized exception
//   6. a restriction (a rule about a mailbox or a Teams account; a temporary assistant's own rule) only ever lowers
//   7. the company's ceiling caps whatever came out                  ("company_ceiling")
//   8. a temporary assistant holds at most what its lead holds       ("lead")
// Branches only ever narrow: each layer's list is one more a branch must match, and the company's are the branches
// nobody writes to. What runs at use -- the mission's scope, the account's policy -- is the caller's to add.
import { MAX_MODE, MODE_RANK, type AccessLayer, type AccessMode, type AccessResourceKind, type GrantedMode } from "@orbit-web/contracts";

// One scope's rule of one resource.
export interface LayerRule {
  mode: AccessMode;
  branches: readonly string[];
}

// The company's rule of one resource: what everybody holds unless something below says otherwise, the most anybody may
// be given (null: the kind's own most), and -- a repository's -- the branches nobody writes to.
export interface CompanyRule {
  mode: GrantedMode;
  ceiling: GrantedMode | null;
  branches: readonly string[];
}

export interface AccessLayers {
  kind: AccessResourceKind;
  // The employee employed now (probation or active, an assistant's engagement not over) and the resource usable now
  // (registered and not archived, still among the account's MCP servers, a mailbox or a Teams account not disconnected).
  usable: boolean;
  company: CompanyRule | null;
  department: LayerRule | null;
  // The employee's own rule: it replaces what its department says (a restriction, or an exception up to the ceiling).
  employee: LayerRule | null;
  // A rule that only ever lowers (one about what is granted; a temporary assistant's own rule: an assistant has no
  // exceptions).
  restriction: LayerRule | null;
}

export interface Resolved {
  mode: GrantedMode;
  decidedBy: AccessLayer;
  // One list per layer that narrowed the branches: a branch must match every list (none: every branch).
  branches: string[][];
  // The branches nobody writes to (the company's).
  protectedBranches: string[];
}

const lower = (a: GrantedMode, b: GrantedMode): GrantedMode => (MODE_RANK[a] <= MODE_RANK[b] ? a : b);
const sameList = (a: readonly string[], b: readonly string[]): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

function nothing(decidedBy: AccessLayer, protectedBranches: string[]): Resolved {
  return { mode: "NO_ACCESS", decidedBy, branches: [], protectedBranches };
}

// What one employee holds of one resource, and which layer decided it. `lead`: what the lead that engaged a temporary
// assistant holds of the same resource, resolved the same way.
export function resolveAccess(l: AccessLayers, lead: Resolved | null = null): Resolved {
  const protectedBranches = l.kind === "repository" ? [...new Set(l.company?.branches ?? [])] : [];
  if (!l.usable) return nothing("inactive", protectedBranches);
  const ceiling = lower(l.company?.ceiling ?? MAX_MODE[l.kind], MAX_MODE[l.kind]);
  if (ceiling === "NO_ACCESS") return nothing("company_mandatory", protectedBranches);
  let mode: GrantedMode = l.company?.mode ?? "NO_ACCESS";
  let decidedBy: AccessLayer = "company_default";
  const lists: string[][] = [];
  for (const [layer, rule] of [["department", l.department], ["employee", l.employee]] as const) {
    if (rule === null) continue;
    if (rule.mode !== "INHERIT") {
      mode = rule.mode;
      decidedBy = layer;
    }
    if (rule.branches.length > 0) lists.push([...rule.branches]);
  }
  if (l.restriction !== null) {
    if (l.restriction.mode !== "INHERIT" && MODE_RANK[l.restriction.mode] < MODE_RANK[mode]) {
      mode = l.restriction.mode;
      decidedBy = "employee";
    }
    if (l.restriction.branches.length > 0) lists.push([...l.restriction.branches]);
  }
  if (MODE_RANK[mode] > MODE_RANK[ceiling]) {
    mode = ceiling;
    decidedBy = "company_ceiling";
  }
  if (lead !== null) {
    if (MODE_RANK[lead.mode] < MODE_RANK[mode]) {
      mode = lead.mode;
      decidedBy = "lead";
    }
    lists.push(...lead.branches.map((b) => [...b]));
  }
  if (mode === "NO_ACCESS") return nothing(decidedBy, protectedBranches);
  const branches = lists.filter((list, i) => lists.findIndex((o) => sameList(o, list)) === i);
  return { mode, decidedBy, branches, protectedBranches };
}

// The layers of a repository or an MCP server for one employee, from the rules its scopes set. A temporary assistant has
// no exceptions: its own rule only ever lowers (and its lead bounds it -- the caller passes the lead's).
export function ruleLayers(a: { kind: AccessResourceKind; usable: boolean; company: CompanyRule | null; department: LayerRule | null; own: LayerRule | null; assistant: boolean }): AccessLayers {
  return { kind: a.kind, usable: a.usable, company: a.company, department: a.department, employee: a.assistant ? null : a.own, restriction: a.assistant ? a.own : null };
}

// What a mailbox grant lets: reading its folders, and -- when it may reply or send -- writing.
export const mailboxModeOf = (g: { mayReply: boolean; maySend: boolean }): GrantedMode => (g.mayReply || g.maySend ? "READ_WRITE" : "READ_ONLY");

// What a grant of a Teams account's conversations lets: reading them, and -- when it may propose messages -- writing.
export const conversationModeOf = (g: { mayPropose: boolean }): GrantedMode => (g.mayPropose ? "READ_WRITE" : "READ_ONLY");

// The layers of what is granted in parts -- a mailbox by its folders, a Teams account by its conversations -- for one
// employee: its department's grant (what its members read), its own grant (which takes the department's place), and its own
// rule (a restriction). A temporary assistant reads only through the very grant its lead reads through -- its department's,
// when it is its lead's too -- and never through a grant of its own: what it reads is never more than its lead reads, part
// for part.
export interface GrantLayer {
  id: string;
  mode: GrantedMode;
}

export function grantLayers(a: {
  kind: "mailbox" | "teams_account";
  usable: boolean;
  company: CompanyRule | null;
  departmentGrant: GrantLayer | null;
  ownGrant: GrantLayer | null;
  rule: LayerRule | null;
  // An assistant: the grant its lead reads through (null: none, or not an assistant).
  assistantOfGrant?: string | null;
}): { layers: AccessLayers; grant: GrantLayer | null } {
  const assistant = a.assistantOfGrant !== undefined;
  const departmentGrant = assistant && a.departmentGrant?.id !== a.assistantOfGrant ? null : a.departmentGrant;
  const ownGrant = assistant ? null : a.ownGrant;
  const layers: AccessLayers = {
    kind: a.kind,
    usable: a.usable,
    company: a.company === null ? null : { mode: "NO_ACCESS", ceiling: a.company.ceiling, branches: [] },
    department: departmentGrant === null ? null : { mode: departmentGrant.mode, branches: [] },
    employee: ownGrant === null ? null : { mode: ownGrant.mode, branches: [] },
    restriction: a.rule,
  };
  return { layers, grant: ownGrant ?? departmentGrant };
}
