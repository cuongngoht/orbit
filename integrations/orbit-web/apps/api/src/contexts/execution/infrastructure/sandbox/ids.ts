// WHAT THE SANDBOX NAMES, worked out from ids alone (ADR 0061). The allocator never takes a path, an image, a mount or
// a name from a caller: every container, label and storage area below is derived here from the ids of an account, an
// employee, an assignment or an attempt -- each checked to be a plain identifier first, so none can climb out of the
// place it names ("..", "/", a NUL byte).
import { createHash, createHmac } from "node:crypto";

// An id: letters, digits, '_' and '-' (a UUID is one), starting with a letter or digit.
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
// A dispatch key: printable ASCII without spaces (the worker builds it from the run and its fence).
const DISPATCH_KEY = /^[\x21-\x7e]{1,256}$/;

export class SandboxInputError extends Error {
  readonly code = "bad_request";
}

export const isId = (v: unknown): v is string => typeof v === "string" && ID.test(v);

export function checkId(v: unknown, name: string): string {
  if (!isId(v)) throw new SandboxInputError(`${name} must be an identifier (letters, digits, '_' and '-', at most 64)`);
  return v;
}

export function checkDispatchKey(v: unknown): string {
  if (typeof v !== "string" || !DISPATCH_KEY.test(v)) throw new SandboxInputError("dispatchKey must be 1-256 printable characters without spaces");
  return v;
}

export interface EmployeeIds {
  orbitId: string;
  employeeId: string;
  sandboxId: string;
}

export function checkEmployeeIds(v: unknown): EmployeeIds {
  const o = (v ?? {}) as Record<string, unknown>;
  return { orbitId: checkId(o.orbitId, "orbitId"), employeeId: checkId(o.employeeId, "employeeId"), sandboxId: checkId(o.sandboxId, "sandboxId") };
}

// One attempt's short, stable name part: the same dispatch key always gives the same containers.
export const attemptHash = (dispatchKey: string): string => createHash("sha256").update(dispatchKey, "utf8").digest("hex").slice(0, 24);

export interface PlaneNames {
  tool: string;
  model: string;
}

export const planeNames = (prefix: string, dispatchKey: string): PlaneNames => {
  const h = attemptHash(dispatchKey);
  return { tool: `${prefix}-tp-${h}`, model: `${prefix}-mp-${h}` };
};

// Each plane's own internal network: its container and Orbit Web's are its only members, so no attempt -- of this
// account or another -- can reach a port another attempt listens on, and no model plane another's runner.
export const attemptNetworks = (prefix: string, dispatchKey: string): PlaneNames => {
  const h = attemptHash(dispatchKey);
  return { tool: `${prefix}-tn-${h}`, model: `${prefix}-mn-${h}` };
};

// The /28 networks the given IPv4 ranges hold, in order ("10.0.0.0/27": 10.0.0.0/28, then 10.0.0.16/28).
export function* subnetBlocks(ranges: readonly string[], bits = 28): Generator<string> {
  for (const r of ranges) {
    const [ip = "", len = "32"] = r.split("/");
    const base = ip.split(".").reduce((n, o) => n * 256 + Number(o), 0);
    const size = 2 ** (32 - Number(len));
    const start = base - (base % size);
    for (let a = start; a < start + size; a += 2 ** (32 - bits)) yield `${[24, 16, 8, 0].map((sh) => Math.floor(a / 2 ** sh) % 256).join(".")}/${bits}`;
  }
}

// The token the model plane's runner asks for before it starts anything: one per attempt, derived from the secret Orbit
// Web and the allocator share, so neither has to store it and one attempt's token opens no other attempt's runner.
export const runnerToken = (secret: string, dispatchKey: string): string => createHmac("sha256", secret).update(`orbit-web model-plane runner\n${dispatchKey}`, "utf8").digest("hex");

// Every container the allocator makes carries these, and is recognised by them alone.
export const LABELS = {
  managed: "orbit-web.sandbox",
  role: "orbit-web.role",
  dispatchKey: "orbit-web.dispatch-key",
  account: "orbit-web.account",
  employee: "orbit-web.employee",
  sandbox: "orbit-web.sandbox-id",
  run: "orbit-web.run",
  assignment: "orbit-web.assignment",
  fence: "orbit-web.fence",
  prefix: "orbit-web.prefix",
  session: "orbit-web.session",
  kind: "orbit-web.kind",
} as const;

export type ContainerRole = "tool-plane" | "model-plane" | "tool-network" | "model-network" | "storage-helper" | "storage-worker" | "probe" | "session-plane" | "session-network";

export interface AttemptLabelInput extends EmployeeIds {
  dispatchKey: string;
  runId: string;
  assignmentId: string;
  fence: number;
}

export function attemptLabels(prefix: string, a: AttemptLabelInput, role: "tool-plane" | "model-plane" | "tool-network" | "model-network"): Record<string, string> {
  return {
    [LABELS.managed]: "1",
    [LABELS.prefix]: prefix,
    [LABELS.role]: role,
    [LABELS.dispatchKey]: a.dispatchKey,
    [LABELS.account]: a.orbitId,
    [LABELS.employee]: a.employeeId,
    [LABELS.sandbox]: a.sandboxId,
    [LABELS.run]: a.runId,
    [LABELS.assignment]: a.assignmentId,
    [LABELS.fence]: String(a.fence),
  };
}

// ---- a chat's or a research session's run in a sandbox of its own -----------------------------------------------------

export interface SessionNames {
  container: string;
  network: string;
}

// One container on one network of its own (Orbit Web's container is the network's only other member), both named from
// the run's dispatch key alone.
export const sessionNames = (prefix: string, dispatchKey: string): SessionNames => {
  const h = attemptHash(dispatchKey);
  return { container: `${prefix}-ss-${h}`, network: `${prefix}-sn-${h}` };
};

export interface SessionPlaces {
  accountId: string;
  sessionId: string;
  connectionId: string;
  runId: string;
  dispatchKey: string;
  kind: "chat" | "research" | "executive";
  workspace: "rw" | "ro" | "none";
  switches: { github: boolean; azure: boolean };
}

export function sessionLabels(prefix: string, s: SessionPlaces, role: "session-plane" | "session-network"): Record<string, string> {
  return {
    [LABELS.managed]: "1",
    [LABELS.prefix]: prefix,
    [LABELS.role]: role,
    [LABELS.dispatchKey]: s.dispatchKey,
    [LABELS.account]: s.accountId,
    [LABELS.session]: s.sessionId,
    [LABELS.kind]: s.kind,
    [LABELS.run]: s.runId,
  };
}

export interface SessionMount {
  // Inside Orbit Web's data volume, and where the sandbox sees it: the same path Orbit Web uses.
  subpath: string;
  target: string;
  readOnly: boolean;
}

// What of Orbit Web's data a run's sandbox sees: its chat's workspace (read-only for a Plan run that is held there) and
// project plugin, its connection's home, its own account's Orbit store -- and the installation's GitHub or Azure
// sign-in only where the account turned that switch on. A research run, and an employee's answer in CEO Chat: its
// connection's home alone.
export function sessionMounts(s: SessionPlaces): SessionMount[] {
  const at = (subpath: string, readOnly = false): SessionMount => ({ subpath, target: `/data/${subpath}`, readOnly });
  const account = checkId(s.accountId, "accountId");
  const connection = at(`connections/${account}/${checkId(s.connectionId, "connectionId")}`);
  if (s.kind === "research" || s.kind === "executive") return [connection];
  const chat = checkId(s.sessionId, "sessionId");
  return [
    at(`workspaces/${chat}`, s.workspace === "ro"),
    at(`sessions/${chat}`, true),
    connection,
    at(`orbit/accounts/${account}`),
    ...(s.switches.github ? [at("github")] : []),
    ...(s.switches.azure ? [at("azure")] : []),
  ];
}

// ---- storage areas: paths inside the workforce volume ----------------------------------------------------------------
//
//   accounts/<orbitId>/employees/<employeeId>/sandbox.json          the sandbox's labels (never mounted anywhere)
//   accounts/<orbitId>/employees/<employeeId>/desk/files/...         the desk (with toolbox/skills, toolbox/scripts)
//   accounts/<orbitId>/employees/<employeeId>/desk/version           its version (published under a check)
//   accounts/<orbitId>/employees/<employeeId>/cache                   the dependency cache (/cache)
//   accounts/<orbitId>/employees/<employeeId>/assignments/<id>/scratch/{work,output,input,home}
//   accounts/<orbitId>/employees/<employeeId>/assignments/<id>/workspace.json
//   accounts/<orbitId>/employees/<employeeId>/repos/<repositoryId>/repo.git   (0.8.2) a managed repository
//   accounts/<orbitId>/teams/<teamRoomId>/room                        a mission team's room (/team)
//
// Each of desk, cache, scratch, repos and room is one AREA with its own quota (repos: every managed repository of the
// employee together).

// (0.9.1) Everything of one account: its employees' folders and its teams'.
export const accountDir = (orbitId: string): string => `accounts/${checkId(orbitId, "orbitId")}`;
// Whose folder: their sandbox's own id is in its record, never in a path.
export type EmployeePlace = Pick<EmployeeIds, "orbitId" | "employeeId">;
export const employeeDir = (ids: EmployeePlace): string => `${accountDir(ids.orbitId)}/employees/${checkId(ids.employeeId, "employeeId")}`;
export const deskArea = (ids: EmployeePlace): string => `${employeeDir(ids)}/desk`;
// (0.8.2) The notes an employee keeps, in its desk's area beside its files (never under them: nothing seeds a work tree
// from it, and nothing publishes over it).
export const experienceArea = (ids: EmployeePlace): string => `${deskArea(ids)}/experience`;
export const cacheArea = (ids: EmployeePlace): string => `${employeeDir(ids)}/cache`;
export const sandboxMeta = (ids: EmployeePlace): string => `${employeeDir(ids)}/sandbox.json`;
export const assignmentDir = (ids: EmployeePlace, assignmentId: string): string => `${employeeDir(ids)}/assignments/${checkId(assignmentId, "assignmentId")}`;
export const scratchArea = (ids: EmployeePlace, assignmentId: string): string => `${assignmentDir(ids, assignmentId)}/scratch`;
export const workspaceMeta = (ids: EmployeePlace, assignmentId: string): string => `${assignmentDir(ids, assignmentId)}/workspace.json`;
export const teamDir = (orbitId: string, teamRoomId: string): string => `${accountDir(orbitId)}/teams/${checkId(teamRoomId, "teamRoom.id")}`;
export const teamArea = (orbitId: string, teamRoomId: string): string => `${teamDir(orbitId, teamRoomId)}/room`;
// (0.8.2) An employee's managed repositories: one area, a folder per repository (named by its id) holding repo.git.
export const repositoriesArea = (ids: EmployeePlace): string => `${employeeDir(ids)}/repos`;
export const repositoryDir = (ids: EmployeePlace, repositoryId: string): string => `${repositoriesArea(ids)}/${checkId(repositoryId, "repositoryId")}`;
export const REPOSITORY_GIT = "repo.git";

// (0.8.2) The name a managed repository goes by inside one attempt: its clone is /work/repos/<leaf>, the repository itself
// /repos/<leaf>.git (read-only) -- the same place for the attempt and for every worker that makes or reads its clone,
// since a clone names the repository it borrows objects from by that path. Letters, digits, '.', '_' and '-', not
// starting with a dot.
const LEAF = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
export const isLeaf = (v: unknown): v is string => typeof v === "string" && LEAF.test(v);
export function checkLeaf(v: unknown, name: string): string {
  if (!isLeaf(v)) throw new SandboxInputError(`${name} must be a plain name (letters, digits, '.', '_' and '-', at most 64, not starting with '.')`);
  return v;
}
export const repositoryTarget = (leaf: string): string => `/repos/${checkLeaf(leaf, "leaf")}.git`;
export const cloneTarget = (leaf: string): string => `/work/repos/${checkLeaf(leaf, "leaf")}`;

// The subdirectories of a scratch area, and where the tool plane sees them.
export const SCRATCH_DIRS = ["work", "output", "input", "home"] as const;

// A connection's config home inside Orbit Web's data volume: `<orbitId>/<connectionId>` of the connections room. It
// must belong to the attempt's own account.
export function connectionSubpath(orbitId: string, connectionHome: unknown): string {
  if (typeof connectionHome !== "string") throw new SandboxInputError("modelPlane.connectionHome must be <orbitId>/<connectionId>");
  const parts = connectionHome.split("/");
  if (parts.length !== 2 || !isId(parts[0]) || !isId(parts[1])) throw new SandboxInputError("modelPlane.connectionHome must be <orbitId>/<connectionId>");
  if (parts[0] !== orbitId) throw new SandboxInputError("modelPlane.connectionHome belongs to another account");
  return `connections/${parts[0]}/${parts[1]}`;
}

// A relative path inside the workforce volume built above: never absolute, never "..", never empty segments.
export function isAreaPath(p: string): boolean {
  return p.length > 0 && p.length < 1024 && !p.startsWith("/") && p.split("/").every((s) => s.length > 0 && s !== "." && s !== ".." && /^[A-Za-z0-9_.-]+$/.test(s));
}
