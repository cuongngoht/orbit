// WHAT THE COMPANY'S EMPLOYEES MAY USE (0.8.2): its repositories, its MCP servers, its mailboxes and (0.9.0) the Teams
// accounts a person connected, decided for each employee in ONE order, every time it is asked:
//
//   company mandatory restrictions   a resource closed to everybody (its ceiling NO_ACCESS), branches nobody writes to
//   company ceiling                  the most anybody below may be given
//   company default                  what every employee holds unless something below says otherwise
//   department                       what the employee's department holds (INHERIT: the company's default)
//   employee                         a person's restriction of that employee, or an authorized exception for it
//   mission scope                    (at use) what the work names
//   runtime governance               (at use) the account's policy decides each act
//
// A department's setting is read live -- never copied into its employees -- so a new employee holds its department's
// access at once and a transferred one loses the old department's. Registering a repository grants nobody anything.
// READ_WRITE lets an employee PROPOSE a write (a pull request, a comment); a push, a merge or a deployment stays the
// account's policy's to decide, and a protected branch is never written.
import type { RepositorySource } from "./models.js";
import type { Checked } from "./validate.js";

export const ACCESS_MODES = ["INHERIT", "NO_ACCESS", "READ_ONLY", "READ_WRITE"] as const;
export type AccessMode = (typeof ACCESS_MODES)[number];
// What a layer resolves to: INHERIT is never an answer.
export type GrantedMode = Exclude<AccessMode, "INHERIT">;
export const GRANTED_MODES: readonly GrantedMode[] = ["NO_ACCESS", "READ_ONLY", "READ_WRITE"];
export const MODE_RANK: Record<GrantedMode, number> = { NO_ACCESS: 0, READ_ONLY: 1, READ_WRITE: 2 };
export const ACCESS_MODE_LABELS: Record<AccessMode, string> = { INHERIT: "Inherit", NO_ACCESS: "No access", READ_ONLY: "Read only", READ_WRITE: "Read & write" };

export const ACCESS_RESOURCE_KINDS = ["repository", "mcp_server", "mailbox", "teams_account", "database", "pipeline", "environment"] as const;
export type AccessResourceKind = (typeof ACCESS_RESOURCE_KINDS)[number];
export const ACCESS_RESOURCE_LABELS: Record<AccessResourceKind, string> = {
  repository: "Repository",
  mcp_server: "MCP server",
  mailbox: "Mailbox",
  teams_account: "Teams account",
  database: "Database",
  pipeline: "Pipeline",
  environment: "Environment",
};
// The most a kind can be given: an MCP server's allowed tools are used or not.
export const MAX_MODE: Record<AccessResourceKind, GrantedMode> = {
  repository: "READ_WRITE",
  mcp_server: "READ_ONLY",
  mailbox: "READ_WRITE",
  teams_account: "READ_WRITE",
  database: "READ_WRITE",
  pipeline: "READ_WRITE",
  environment: "READ_WRITE",
};

export const ACCESS_SCOPES = ["company", "department", "employee"] as const;
export type AccessScope = (typeof ACCESS_SCOPES)[number];

// Which layer decided what an employee holds of one resource.
export const ACCESS_LAYERS = ["inactive", "company_mandatory", "company_default", "department", "employee", "company_ceiling", "lead"] as const;
export type AccessLayer = (typeof ACCESS_LAYERS)[number];
export const ACCESS_LAYER_TEXT: Record<AccessLayer, string> = {
  inactive: "not employed now, or the resource is not usable",
  company_mandatory: "closed by the company to everybody",
  company_default: "the company's default",
  department: "its department",
  employee: "its own setting",
  company_ceiling: "capped by the company's ceiling",
  lead: "bounded by the lead that engaged it",
};

// A repository the company registered (as its connector listed it then). Registering grants nobody anything.
export interface RepositoryCatalogEntry {
  id: string;
  source: RepositorySource;
  // As GET /api/repositories names it.
  externalId: string;
  fullName: string;
  owner: string;
  project: string | null;
  name: string;
  defaultBranch: string | null;
  registeredBy: string;
  registeredAt: string;
  archivedAt: string | null;
  version: number;
}

// A resource a rule may name, as the company has it now.
export interface AccessResource {
  kind: AccessResourceKind;
  id: string;
  name: string;
  // What it is ("GitHub · owner/name", the MCP server's address, the mailbox's address).
  detail: string;
  // False: archived, removed or disconnected -- nobody holds it, whatever a rule says.
  available: boolean;
}

// A rule as it is set at one scope (version 0: none set -- what an unset rule means is INHERIT, or at the company the
// default NO_ACCESS under the kind's own ceiling).
export interface AccessRule {
  kind: AccessResourceKind;
  resourceId: string;
  mode: AccessMode;
  // Company rules only: the most anybody below may be given. NO_ACCESS is a mandatory restriction nothing overrides.
  ceiling: GrantedMode | null;
  // Repository rules only. At the company: the PROTECTED branches nobody writes to. Below it: the branches the rule
  // allows (it only narrows: empty lets every branch the layer above lets).
  branches: string[];
  setBy: string | null;
  setAt: string | null;
  version: number;
}

// What an employee (or a department, for the employees it has) holds of one resource, and which layer decided it.
export interface EffectiveAccessView {
  kind: AccessResourceKind;
  resourceId: string;
  name: string;
  mode: GrantedMode;
  decidedBy: AccessLayer;
  // The branches it may use: each list is one layer's narrowing, and a branch must be let by every list (none: every
  // branch).
  branches: string[][];
  // Branches nobody writes to (the company's).
  protectedBranches: string[];
}

// One change of one rule, and what it is to be. `version`: the version the person read (0: none was set) -- a rule
// changed meanwhile refuses the change; absent, the change replaces whatever is set (one change of a scope at a time).
export interface AccessRuleChange {
  kind: AccessResourceKind;
  resourceId: string;
  mode: AccessMode;
  ceiling?: GrantedMode;
  branches?: string[];
  version?: number;
}

export interface UpdateAccessRulesRequest {
  rules: AccessRuleChange[];
}

export interface CompanyAccess {
  resources: AccessResource[];
  rules: AccessRule[];
  repositories: RepositoryCatalogEntry[];
}

export interface RegisterRepositoryRequest {
  source: RepositorySource;
  // As GET /api/repositories?source= names it.
  id: string;
}

export const ACCESS_LIMITS = { rulesPerChange: 100, branchesPerRule: 20, branchLength: 200, catalogSize: 500 } as const;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u001f\u007f]/;

// A branch, or a pattern of branches: git's own characters, `*` for any run of characters within one path segment and
// `**` for any run at all. Never a leading "-" or "/", never "..", "//", "@{", a trailing "/" or ".lock".
export function isBranchPattern(p: unknown): p is string {
  if (typeof p !== "string" || p.length === 0 || p.length > ACCESS_LIMITS.branchLength) return false;
  if (!/^[A-Za-z0-9._/*+-]+$/.test(p)) return false;
  return !(/^[-/]/.test(p) || p.includes("..") || p.includes("//") || p.endsWith("/") || p.endsWith(".lock") || p.includes("@{") || p.includes("***"));
}

// Whether a branch is one a pattern names.
export function branchMatches(pattern: string, branch: string): boolean {
  const re = pattern
    .split("**")
    .map((part) => part.split("*").map((s) => s.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join("[^/]*"))
    .join(".*");
  return new RegExp(`^${re}$`).test(branch);
}

// Whether a branch is let by every list of an effective access (and, to write, is protected by none).
export function branchAllowed(e: Pick<EffectiveAccessView, "mode" | "branches" | "protectedBranches">, branch: string, write = false): boolean {
  if (MODE_RANK[e.mode] < (write ? 2 : 1)) return false;
  if (!e.branches.every((list) => list.some((p) => branchMatches(p, branch)))) return false;
  return !write || !e.protectedBranches.some((p) => branchMatches(p, branch));
}

// What is read through a grant that names parts of it (the department's, or the employee's own): a mailbox by its folders, a
// Teams account by its conversations. A RULE on one is only the company's ceiling or an employee's restriction.
export const GRANTED_IN_PARTS: readonly AccessResourceKind[] = ["mailbox", "teams_account"];

// The modes a scope may set for a kind: the company always says something concrete; an MCP server is never written to.
export function modesAllowed(scope: AccessScope, kind: AccessResourceKind): readonly AccessMode[] {
  if (kind === "mcp_server") return scope === "company" ? ["NO_ACCESS", "READ_ONLY"] : ["INHERIT", "NO_ACCESS", "READ_ONLY"];
  if (GRANTED_IN_PARTS.includes(kind)) return scope === "company" ? ["NO_ACCESS"] : scope === "employee" ? ["INHERIT", "NO_ACCESS", "READ_ONLY"] : [];
  return scope === "company" ? GRANTED_MODES : ACCESS_MODES;
}

// How a refusal names a scope and a kind, in words.
const SCOPE_WORDS: Record<AccessScope, string> = { company: "the company", department: "a department", employee: "an employee" };
const KIND_WORDS: Record<AccessResourceKind, string> = {
  repository: "a repository",
  mcp_server: "an MCP server",
  mailbox: "a mailbox",
  teams_account: "a Teams account",
  database: "a database",
  pipeline: "a pipeline",
  environment: "an environment",
};

function ruleOf(r: unknown, i: number, scope: AccessScope, seen: Set<string>, errors: string[]): AccessRuleChange {
  const at = `rules[${i}]`;
  if (!isRecord(r)) {
    errors.push(`${at} must be an object`);
    return { kind: "repository", resourceId: "", mode: "INHERIT", version: 0 };
  }
  for (const k of Object.keys(r)) if (!["kind", "resourceId", "mode", "ceiling", "branches", "version"].includes(k)) errors.push(`${at}.${k} is not a field of a rule`);
  const kind = (ACCESS_RESOURCE_KINDS as readonly unknown[]).includes(r.kind) ? (r.kind as AccessResourceKind) : null;
  if (kind === null) errors.push(`${at}.kind must be one of ${ACCESS_RESOURCE_KINDS.join(", ")}`);
  const resourceId = typeof r.resourceId === "string" && UUID.test(r.resourceId) ? r.resourceId : "";
  if (resourceId === "") errors.push(`${at}.resourceId must be the resource's id`);
  else if (kind !== null && seen.has(`${kind}:${resourceId}`)) errors.push(`${at} names ${kind} ${resourceId} twice`);
  else if (kind !== null) seen.add(`${kind}:${resourceId}`);
  const mode = (ACCESS_MODES as readonly unknown[]).includes(r.mode) ? (r.mode as AccessMode) : null;
  if (mode === null) errors.push(`${at}.mode must be one of ${ACCESS_MODES.join(", ")}`);
  else if (kind !== null && !modesAllowed(scope, kind).includes(mode)) errors.push(modesAllowed(scope, kind).length === 0 ? `${at}: ${SCOPE_WORDS[scope]}'s access to ${KIND_WORDS[kind]} is not a rule (give a grant of it instead)` : `${at}.mode: ${SCOPE_WORDS[scope]} sets ${KIND_WORDS[kind]} to ${modesAllowed(scope, kind).join(", ")}`);
  const ceiling = r.ceiling === undefined || r.ceiling === null ? undefined : (GRANTED_MODES as readonly unknown[]).includes(r.ceiling) ? (r.ceiling as GrantedMode) : null;
  if (ceiling === null) errors.push(`${at}.ceiling must be one of ${GRANTED_MODES.join(", ")}`);
  if (scope !== "company" && ceiling !== undefined && ceiling !== null) errors.push(`${at}.ceiling is the company's alone`);
  if (scope === "company" && kind !== null && ceiling !== undefined && ceiling !== null && MODE_RANK[ceiling] > MODE_RANK[MAX_MODE[kind]]) errors.push(`${at}.ceiling: ${KIND_WORDS[kind]} is at most ${MAX_MODE[kind]}`);
  if (scope === "company" && mode !== null && mode !== "INHERIT" && ceiling !== undefined && ceiling !== null && MODE_RANK[mode] > MODE_RANK[ceiling]) errors.push(`${at}.mode is above its own ceiling`);
  const branches = r.branches === undefined ? [] : Array.isArray(r.branches) && r.branches.length <= ACCESS_LIMITS.branchesPerRule && r.branches.every(isBranchPattern) ? [...new Set(r.branches as string[])] : null;
  if (branches === null) errors.push(`${at}.branches must be at most ${ACCESS_LIMITS.branchesPerRule} branch names or patterns (letters, digits, . _ - / + and *)`);
  else if (branches.length > 0 && kind !== null && kind !== "repository") errors.push(`${at}.branches are a repository's alone`);
  if (r.version !== undefined && (!Number.isInteger(r.version) || (r.version as number) < 0)) errors.push(`${at}.version must be the version read (0: none was set)`);
  if (scope === "company" && mode !== null && mode !== "INHERIT" && kind !== null && ceiling === undefined && MODE_RANK[mode] > MODE_RANK[MAX_MODE[kind]]) errors.push(`${at}.mode: ${KIND_WORDS[kind]} is at most ${MAX_MODE[kind]}`);
  return { kind: kind ?? "repository", resourceId, mode: mode ?? "INHERIT", ...(ceiling ? { ceiling } : {}), branches: branches ?? [], ...(Number.isInteger(r.version) ? { version: r.version as number } : {}) };
}

export function checkAccessRules(body: unknown, scope: AccessScope): Checked<UpdateAccessRulesRequest> {
  if (!isRecord(body)) return { ok: false, errors: ["the body must be a JSON object"] };
  const errors = Object.keys(body).filter((k) => k !== "rules").map((k) => `${k} is not a field of this request`);
  if (!Array.isArray(body.rules) || body.rules.length === 0 || body.rules.length > ACCESS_LIMITS.rulesPerChange) {
    errors.push(`rules must name 1 to ${ACCESS_LIMITS.rulesPerChange} rules`);
    return { ok: false, errors };
  }
  const seen = new Set<string>();
  const rules = body.rules.map((r, i) => ruleOf(r, i, scope, seen, errors));
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { rules } };
}

export function checkRegisterRepository(body: unknown): Checked<RegisterRepositoryRequest> {
  if (!isRecord(body)) return { ok: false, errors: ["the body must be a JSON object"] };
  const errors = Object.keys(body).filter((k) => !["source", "id"].includes(k)).map((k) => `${k} is not a field of this request`);
  if (body.source !== "github" && body.source !== "azure") errors.push("source must be github or azure");
  if (typeof body.id !== "string" || body.id.length === 0 || body.id.length > 300 || CONTROL.test(body.id)) errors.push("id must be the repository's id as its source lists it");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { source: body.source as RepositorySource, id: body.id as string } };
}
