// THE ALLOCATOR'S PROTOCOL (ADR 0061): the typed operations Orbit Web may ask of the allocator -- the one process that
// holds the container runtime's socket -- and nothing else. Every operation names IDS and VALUES (an account, an
// employee, an assignment, an attempt's dispatch key, a quota, a command's argument list); none takes a host path, an
// image, a mount, a privilege or a capability: the allocator works those out itself. Each request is checked here,
// whole, before anything is done -- by the HTTP server for a request from the network, and by the allocator itself for
// a call made in process -- and every request on the wire is signed with the shared secret (HMAC-SHA256 over the method,
// the path, a timestamp, a single-use nonce and the body's digest).
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { readFileSync, statSync } from "node:fs";
import { posix } from "node:path";
import { checkDeskClean, checkResourceProfile, isBranchName, type UsageView } from "@orbit-web/contracts";
import type { AreaState, AttemptEvidence, AttemptSpec, DeskCleaned, DeskCleanOrder, DeskListing, DeskRead, ExecRequest, ExecResult, ExperienceFile, ExperiencePut, ExperienceRemoved, FileEntry, HostCapabilities, ProvisionResult, RepositoryClone, RepositoryCloned, RepositoryPromoted, RepositoryPromotion, RepositoryPromotionRefusal, RepositorySynced, RepositorySyncRefusal, RepositoryTransfer, SandboxIds } from "../../application/sandbox.port.js";
import { checkDispatchKey, checkEmployeeIds, checkId, checkLeaf, connectionSubpath, SandboxInputError, type SessionPlaces } from "./ids.js";
import { isRuntimeControlId, isRuntimeMode } from "@orbit-web/governance-core";
import type { ProtectionEvidence } from "@orbit-web/contracts";
import type { AttemptRuntimeSecurity, OpenedAttempt, RuntimePull } from "./runtime-security-wire.js";

// ---- the operations ------------------------------------------------------------------------------------------------

// Read-only inputs on the wire: the bytes themselves (Orbit Web reads them from its own store; the allocator never
// reaches that store).
export interface WireInput {
  name: string;
  base64: string;
}

export type AllocatorAttemptSpec = Omit<AttemptSpec, "inputs"> & { inputs: WireInput[] };
export type AttestSpec = Omit<AttemptSpec, "inputs">;

export interface PlaneRecord {
  id: string;
  name: string;
}

export interface AttemptRecord {
  dispatchKey: string;
  runId: string;
  toolPlane: PlaneRecord | null;
  // The runner listens on `port`; `ip` is its address on the model network (for a caller that cannot resolve names).
  modelPlane: (PlaneRecord & { ip: string | null; port: number }) | null;
  createdAt: string;
  // As the model plane sees them (the port's AttemptHandle carries the same three).
  modelPlaneHome: string;
  modelPlaneCwd: string;
  bridgeCommand: { command: string; args: string[] };
  // What the allocator established about the attempt's runtime protection (null: none recorded, e.g. found again).
  protection: ProtectionEvidence | null;
}

export interface AttemptStatusRecord extends AttemptRecord {
  toolPlaneRunning: boolean;
  modelPlaneRunning: boolean;
  oomKilled: { modelPlane: boolean; toolPlane: boolean };
}

export interface AttestProbes {
  // An address on the internet a direct connection to must fail, and a public name that must not resolve.
  egress: { host: string; port: number };
  dnsName: string;
  // The control plane's database: a connection to it must fail from the tool plane (null: not told -- a failed check).
  database: { host: string; port: number } | null;
}

export interface AttestRequest {
  spec: AttestSpec;
  probes: AttestProbes;
  // The operator accepts SOFT_MONITORED areas while host protection is HARD (ORBIT_WEB_ACCEPT_SOFT_STORAGE).
  acceptSoftStorage: boolean;
}

// How many of a publish's changed paths its answer -- and the desk's version record -- names: the first ones, by path,
// with how many there were. A work tree is the employee's and has no bound (a repository, its dependencies), while
// every answer and record crosses a bounded channel (the storage helper's 4 MiB, a storage worker's 16 MiB).
export const CHANGED_PATHS = 500;

// Why a work tree was not published -- each a definite answer: the desk moved since the tree was made from it
// (published now, it would put back what later accepted work changed), the desk's quota cannot hold it, the tree holds
// what its own employee cannot read (a folder it cannot list, a file it cannot open), the publish failed before it
// wrote the desk -- or the desk is frozen (its employee archived) --, or the assignment has no workspace at all. Every
// refusal but the last two is kept with the workspace and given again to the same claim (an answer lost); a provider
// that gives no answer at all, or a publish cut short while it wrote the desk, is asked again.
export const PUBLISH_REFUSALS = ["moved", "quota", "unreadable", "failed", "no_workspace"] as const;
export type PublishRefusal = (typeof PUBLISH_REFUSALS)[number];

// Where a publish says on the desk, before it writes it, whose tree it writes and what it changes -- and after, that it
// has (syncScript): under the desk's files, in the folder no work tree is seeded from or publishes into.
export const PUBLISH_MARKER = ".orbit/publishing.json";

// The phase of a marker that is this assignment's own (null: none, another's, or not a marker).
export const ownPhase = (m: { assignment: string; phase: "writing" | "written" } | null, assignmentId: string): "writing" | "written" | null => (m !== null && m.assignment === assignmentId ? m.phase : null);

// Whose publish a marker read back from a desk names (null: none, or not a marker).
export const markerOf = (raw: Buffer | string | null): { assignment: string; phase: "writing" | "written" } | null => {
  if (raw === null) return null;
  try {
    const m = JSON.parse(raw.toString()) as { assignment?: unknown; phase?: unknown } | null;
    return m !== null && typeof m.assignment === "string" && (m.phase === "writing" || m.phase === "written") ? { assignment: m.assignment, phase: m.phase } : null;
  } catch {
    return null;
  }
};

export interface PublishResult {
  published: boolean;
  deskVersion: number;
  // The first CHANGED_PATHS changed paths, by path; `changedTotal` is how many there were.
  changed: string[];
  changedTotal: number;
  reason: string | null;
  // Why it was not published (null when it was).
  refusal: PublishRefusal | null;
  // What the desk holds after the publish, by digest (null when nothing was published).
  digest: string | null;
}

// The words of a refusal for a tree made from an older desk, the same from every provider.
export const KEPT_APART = "this work was kept apart from the desk: nothing of its work tree goes there";
export const movedSince = (seeded: number, now: number): string => `this work tree was made from the desk at version ${seeded}, and the desk is at version ${now} now: published, it would put back what later accepted work changed`;

// The words of a refusal for a tree that holds what its employee cannot read, the same from every provider: `denied`
// is what the sync script named (printable ASCII, bounded).
export const unreadableTree = (denied: string): string => `the work tree holds what its employee cannot read (${denied.slice(0, 300)}): nothing was published`;

// The words of a refusal for a publish that failed before it wrote the desk: `code` is what its sync script named, or
// how its worker ended.
export const failedPublish = (code: string): string => `the publish failed before it wrote the desk (${code.replace(/[^\x20-\x7e]/g, "?").slice(0, 200)}): nothing was published`;

// The words of a refusal for a desk that is frozen -- its employee archived -- by what this tree's own marker on it says:
// none (nothing of the tree was published), `writing` (cut short while it wrote the desk: part of it may be there), or
// `written` (all of it is there; only the desk's version was never recorded).
export const frozenDesk = (own: "writing" | "written" | null): string => {
  if (own === "written") return "the employee is archived and its desk frozen: this tree's publish wrote all of it to the desk, but the desk's version was never recorded";
  if (own === "writing") return "the employee is archived and its desk frozen: this tree's publish was cut short while it wrote the desk, so part of it may be there";
  return "the employee is archived and its desk frozen: nothing of this tree was published";
};

// Why a publish cut short while it wrote the desk could not be finished when its assignment asked again (the sync
// script's exit 10): the room the desk has not got, what the work tree holds that its employee cannot read, or another
// error -- with what the script named (a code, or a path and a code).
export type PartWayCause = "quota" | "unreadable" | "failed";
export const partWayOf = (stdout: string): { cause: PartWayCause; detail: string } | null => {
  try {
    const said = JSON.parse(stdout) as { partWay?: unknown; cause?: unknown };
    if (typeof said.partWay !== "string") return null;
    return { cause: said.cause === "quota" || said.cause === "unreadable" ? said.cause : "failed", detail: said.partWay };
  } catch {
    return null;
  }
};

// The words every provider gives -- thrown, never a refusal: part of the tree is on the desk, so only finishing it
// answers, and a refusal would let the tree go -- for a publish cut short that could not be finished, saying what a
// person does when there is something to do.
export const cutShort = (p: { cause: PartWayCause; detail: string } | null): string => {
  const detail = p === null ? "" : p.detail.replace(/[^\x20-\x7e]/g, "?").slice(0, 200);
  if (p?.cause === "quota") return "the desk's quota cannot hold the rest of this work tree, and part of it is on the desk already: give the desk room (the employee's resources), and Orbit finishes it";
  if (p?.cause === "unreadable") return `the work tree now holds what its employee cannot read (${detail}), and part of it is on the desk already: Orbit asks again until it can finish it`;
  return `publishing it was cut short while it wrote the desk${p === null ? "" : ` (${detail})`}: asked again, it is finished`;
};

// What a publish's sync script named when it failed before it wrote the desk (exit 9): its code, or a fixed word.
export const failedOf = (stdout: string): string => {
  try {
    const said = JSON.parse(stdout) as { failed?: unknown };
    return typeof said.failed === "string" ? said.failed : "an error it did not name";
  } catch {
    return "an error it did not name";
  }
};

// When a seed ended, as its sync script said (epoch ms); 0 when it did not say -- then a publish compares every file by
// its bytes.
export const seededAtOf = (stdout: string): number => {
  try {
    const at = (JSON.parse(stdout) as { at?: unknown }).at;
    return typeof at === "number" && Number.isSafeInteger(at) && at > 0 ? at : 0;
  } catch {
    return 0;
  }
};

// What a publish's sync script said when it refused a tree it cannot read (exit 8): its words, or a fixed sentence.
export const deniedOf = (stdout: string): string => {
  try {
    const said = JSON.parse(stdout) as { unreadable?: unknown };
    return typeof said.unreadable === "string" ? said.unreadable : "a path it cannot read";
  } catch {
    return "a path it cannot read";
  }
};

// A chat's or a research session's run in a sandbox of its own: ids and switches, nothing else (the allocator works out
// the image, the mounts and the limits).
export type SessionSpec = SessionPlaces;

export interface SessionRecord {
  dispatchKey: string;
  // The container's name on its own network (Orbit Web reaches its runner there), and its address on that network.
  name: string;
  ip: string | null;
  port: number;
  createdAt: string;
}

export interface AllocatorApi {
  probe(force: boolean): Promise<HostCapabilities>;
  provisionEmployee(ids: SandboxIds, quotas: { deskMiB: number; cacheMiB: number }): Promise<ProvisionResult>;
  archiveEmployee(ids: SandboxIds): Promise<void>;
  deleteEmployee(ids: SandboxIds): Promise<{ gone: boolean; detail: string }>;
  deleteAccount(orbitId: string): Promise<{ gone: boolean; detail: string }>;
  measure(ids: SandboxIds): Promise<AreaState[]>;
  prepareWorkspace(ids: SandboxIds, assignmentId: string, scratchMiB: number, apart?: boolean): Promise<AreaState>;
  publishWorkspace(ids: SandboxIds, assignmentId: string, expectedDeskVersion: number, claim: number): Promise<PublishResult>;
  removeWorkspace(ids: SandboxIds, assignmentId: string): Promise<{ gone: boolean; detail: string }>;
  listDesk(ids: SandboxIds, dir: string, maxEntries: number): Promise<DeskListing>;
  readDesk(ids: SandboxIds, path: string, maxBytes: number): Promise<DeskRead>;
  cleanDesk(ids: SandboxIds, order: DeskCleanOrder, expectedDeskVersion: number): Promise<DeskCleaned>;
  // (0.8.2) The notes an employee keeps, in its desk's experience folder (sandbox.port.ts).
  putExperience(ids: SandboxIds, experienceId: string, content: Buffer): Promise<ExperiencePut>;
  readExperience(ids: SandboxIds, experienceIds: readonly string[]): Promise<ExperienceFile[]>;
  removeExperience(ids: SandboxIds, experienceIds: readonly string[]): Promise<ExperienceRemoved>;
  // (0.8.2) An employee's managed repositories (sandbox.port.ts).
  syncRepository(ids: SandboxIds, repositoryId: string, branch: string, quotaMiB: number, transfer: RepositoryTransfer): Promise<RepositorySynced>;
  cloneRepositories(ids: SandboxIds, assignmentId: string, repositories: readonly RepositoryClone[], committer: Committer): Promise<RepositoryCloned[]>;
  promoteRepository(ids: SandboxIds, assignmentId: string, promotion: RepositoryPromotion, committer: Committer): Promise<RepositoryPromoted>;
  removeRepository(ids: SandboxIds, repositoryId: string): Promise<{ gone: boolean; detail: string }>;
  startAttempt(spec: AllocatorAttemptSpec): Promise<AttemptRecord>;
  // The gate (ADR 0063): the model plane's runner credential, released only once the attempt's required protection is
  // proven -- the tool plane's shell is refused until then.
  openAttempt(dispatchKey: string): Promise<OpenedAttempt>;
  findAttempt(dispatchKey: string): Promise<AttemptStatusRecord | null>;
  attest(dispatchKey: string, request: AttestRequest): Promise<AttemptEvidence>;
  exec(dispatchKey: string, req: ExecRequest): Promise<ExecResult>;
  readFile(dispatchKey: string, path: string, maxBytes: number): Promise<Buffer | null>;
  writeFile(dispatchKey: string, path: string, bytes: Buffer): Promise<void>;
  list(dispatchKey: string, dir: string, maxEntries: number): Promise<FileEntry[]>;
  usage(dispatchKey: string): Promise<{ modelPlane: UsageView | null; toolPlane: UsageView | null }>;
  stop(dispatchKey: string, graceMs: number): Promise<void>;
  remove(dispatchKey: string): Promise<{ gone: boolean; detail: string }>;
  startSession(spec: SessionSpec): Promise<SessionRecord>;
  removeSession(dispatchKey: string): Promise<{ gone: boolean; detail: string }>;
  // Every run's sandbox left over (Orbit Web restarted while one ran): removed, with its network.
  sweepSessions(): Promise<{ removed: number }>;
  // What the sensor reported since a cursor, attributed by the allocator; the protections it holds; the sensor's state.
  runtimeSecurityPull(cursor: { epoch: string | null; seq: number }, max: number): Promise<RuntimePull>;
}

export const OPERATIONS = ["probe", "provisionEmployee", "archiveEmployee", "deleteEmployee", "deleteAccount", "measure", "prepareWorkspace", "publishWorkspace", "removeWorkspace", "listDesk", "readDesk", "cleanDesk", "putExperience", "readExperience", "removeExperience", "syncRepository", "cloneRepositories", "promoteRepository", "removeRepository", "startAttempt", "openAttempt", "findAttempt", "attest", "exec", "readFile", "writeFile", "list", "usage", "stop", "remove", "startSession", "removeSession", "sweepSessions", "runtimeSecurityPull"] as const;
export type Operation = (typeof OPERATIONS)[number];

// An error the allocator says on purpose: a code a caller can act on, and words.
export const ERROR_STATUS = { bad_request: 400, unauthorized: 401, not_found: 404, conflict: 409, file_too_large: 413, shell_refused: 403, unavailable: 503, internal: 500 } as const;
export type AllocatorErrorCode = keyof typeof ERROR_STATUS;

export class AllocatorError extends Error {
  constructor(
    readonly code: AllocatorErrorCode,
    message: string,
  ) {
    super(message);
  }

  get status(): number {
    return ERROR_STATUS[this.code];
  }
}

export const toAllocatorError = (err: unknown): AllocatorError => {
  if (err instanceof AllocatorError) return err;
  if (err instanceof SandboxInputError) return new AllocatorError("bad_request", err.message);
  return new AllocatorError("internal", err instanceof Error ? err.message : String(err));
};

// ---- checks ----------------------------------------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const bad = (message: string): never => {
  throw new SandboxInputError(message);
};

export function intIn(v: unknown, min: number, max: number, name: string): number {
  if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) bad(`${name} must be a whole number from ${min} to ${max}`);
  return v as number;
}

const HOST = /^[A-Za-z0-9](?:[A-Za-z0-9.-]{0,251}[A-Za-z0-9])?$/;
// A token that goes into a proxy URL's user part: URL-safe characters only.
const TOKEN = /^[A-Za-z0-9._~-]{8,512}$/;
const ENV_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const INPUT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
// Names the allocator sets on a model plane itself; a caller's environment never overrides them.
const RESERVED_ENV = /^(ORBIT_WEB_RUNNER_|ORBIT_WEB_BRIDGE_|ORBIT_WEB_CONFIG_HOME$)/;

export function checkEnv(v: unknown, name: string, max = 256): Record<string, string> {
  if (v === undefined) return {};
  if (!isRecord(v)) return bad(`${name} must be an object of strings`);
  const entries = Object.entries(v);
  if (entries.length > max) bad(`${name} has more than ${max} variables`);
  for (const [k, val] of entries) {
    if (!ENV_NAME.test(k)) bad(`${name}: ${JSON.stringify(k.slice(0, 40))} is not a variable name`);
    if (typeof val !== "string" || val.length > 32 * 1024 || val.includes("\0")) bad(`${name}.${k} must be a string of at most 32 KiB without NUL`);
  }
  return v as Record<string, string>;
}

const checkHost = (v: unknown, name: string): string => (typeof v === "string" && HOST.test(v) ? v : bad(`${name} must be a host name`));
const checkToken = (v: unknown, name: string): string => (typeof v === "string" && TOKEN.test(v) ? v : bad(`${name} must be 8-512 URL-safe characters`));

function checkUrl(v: unknown, name: string): string {
  if (typeof v !== "string" || v.length > 2048) return bad(`${name} must be an http(s) URL`);
  let u: URL;
  try {
    u = new URL(v);
  } catch {
    return bad(`${name} must be an http(s) URL`);
  }
  if ((u.protocol !== "http:" && u.protocol !== "https:") || u.username !== "" || u.password !== "") bad(`${name} must be an http(s) URL without credentials`);
  return v;
}

export function checkSandboxIds(v: unknown): SandboxIds {
  return checkEmployeeIds(v);
}

// What the desk's program said by its exit code (deskScript), as the allocator's error.
export function deskRefusal(code: number | null, said: string, what: string): AllocatorError {
  const why = said.trim().slice(0, 300);
  if (code === 2 || code === 6) return new AllocatorError("bad_request", `${what}: ${why}`);
  if (code === 3) return new AllocatorError("not_found", `${what}: it is not in the desk`);
  if (code === 4) return new AllocatorError("bad_request", `${what}: a link is in the way (a link in a desk is never followed)`);
  return new AllocatorError("internal", `${what} failed (exit ${code ?? "none"})${why === "" ? "" : `: ${why}`}`);
}

// What a person's clean-up of a desk removes, held to the same rules the API holds the request to.
export function checkDeskOrder(v: unknown): DeskCleanOrder {
  const c = checkDeskClean(v);
  if (!c.ok) throw new AllocatorError("bad_request", c.errors.join("; "));
  return c.value;
}

// (0.8.2) Why a desk did not take a kept note: the same words from every provider.
export const experienceRefused = (refusal: "quota" | "frozen"): ExperiencePut => ({
  written: false,
  refusal,
  reason: refusal === "frozen" ? "the employee is archived and its desk frozen: the note was not written" : "the desk's quota has no room for the note: it was not written",
});

// (0.8.2) A kept note's file as it travels (and as the storage worker's program answers it): bytes as base64.
export interface WireExperienceFile {
  id: string;
  base64: string | null;
  bytes: number;
  digest: string | null;
  tooLarge: boolean;
}
export const experienceFileOf = (f: WireExperienceFile): ExperienceFile => ({ id: f.id, data: f.base64 === null ? null : Buffer.from(f.base64, "base64"), bytes: f.bytes, digest: f.digest, tooLarge: f.tooLarge });
export const wireExperienceFile = (f: ExperienceFile): WireExperienceFile => ({ id: f.id, base64: f.data === null ? null : f.data.toString("base64"), bytes: f.bytes, digest: f.digest, tooLarge: f.tooLarge });

// (0.8.2) The kept notes one read or removal names: 1 to `max` experience ids, each once.
export function checkExperienceIds(v: unknown, max: number): string[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > max) return bad(`experienceIds must be a list of 1 to ${max} ids`);
  const ids = v.map((id: unknown, n) => checkId(id, `experienceIds[${n}]`));
  if (new Set(ids).size !== ids.length) bad("experienceIds names an id twice");
  return ids;
}

// (0.8.2) A kept note's content as a desk holds it: bytes, at most what one note may be.
export function checkExperienceContent(v: unknown, maxBytes: number): Buffer {
  if (!Buffer.isBuffer(v) || v.length === 0 || v.length > maxBytes) return bad(`content must be 1 to ${maxBytes} bytes`);
  return v;
}

export function checkQuotas(v: unknown): { deskMiB: number; cacheMiB: number } {
  if (!isRecord(v)) return bad("quotas must be an object");
  return { deskMiB: intIn(v.deskMiB, 16, 4 * 1024 * 1024, "quotas.deskMiB"), cacheMiB: intIn(v.cacheMiB, 0, 4 * 1024 * 1024, "quotas.cacheMiB") };
}

export const checkInputName = (v: unknown): string => (typeof v === "string" && INPUT_NAME.test(v) ? v : bad("an input's name must be a plain file name"));

function checkInputs(v: unknown): WireInput[] {
  if (v === undefined) return [];
  if (!Array.isArray(v) || v.length > 256) return bad("inputs must be a list of at most 256");
  const names = new Set<string>();
  return v.map((i: unknown, n) => {
    if (!isRecord(i) || typeof i.name !== "string" || !INPUT_NAME.test(i.name) || typeof i.base64 !== "string") return bad(`inputs[${n}] must be {name, base64} with a plain file name`);
    if (names.has(i.name)) bad(`inputs[${n}]: ${i.name} is named twice`);
    names.add(i.name);
    return { name: i.name, base64: i.base64 };
  });
}

// The parts of an attempt both a start and an attestation need.
export function checkAttestSpec(v: unknown): AttestSpec {
  if (!isRecord(v)) return bad("spec must be an object");
  const ids = checkEmployeeIds(v);
  const resources = checkResourceProfile(v.resources);
  if (!resources.ok) return bad(resources.errors.join("; "));
  const mp = isRecord(v.modelPlane) ? v.modelPlane : bad("modelPlane must be an object");
  const eg = isRecord(v.egress) ? v.egress : bad("egress must be an object");
  const br = isRecord(v.bridge) ? v.bridge : bad("bridge must be an object");
  const env = checkEnv(mp.env, "modelPlane.env", 64);
  for (const k of Object.keys(env)) if (RESERVED_ENV.test(k)) bad(`modelPlane.env.${k} is set by the allocator`);
  connectionSubpath(ids.orbitId, mp.connectionHome);
  let teamRoom: AttestSpec["teamRoom"] = null;
  if (v.teamRoom !== null && v.teamRoom !== undefined) {
    const t = isRecord(v.teamRoom) ? v.teamRoom : bad("teamRoom must be an object or null");
    teamRoom = { id: checkId(t.id, "teamRoom.id"), quotaMiB: intIn(t.quotaMiB, 16, 4 * 1024 * 1024, "teamRoom.quotaMiB") };
  }
  const repositories = checkAttemptRepositories(v.repositories);
  return {
    ...(repositories.length > 0 ? { repositories } : {}),
    ...ids,
    runtimeSecurity: checkRuntimeSecurity(v.runtimeSecurity),
    runId: checkId(v.runId, "runId"),
    dispatchKey: checkDispatchKey(v.dispatchKey),
    fence: intIn(v.fence, 0, Number.MAX_SAFE_INTEGER, "fence"),
    assignmentId: checkId(v.assignmentId, "assignmentId"),
    resources: resources.value,
    modelPlane: { cpuMillis: intIn(mp.cpuMillis, 100, 64_000, "modelPlane.cpuMillis"), memoryMiB: intIn(mp.memoryMiB, 128, 256 * 1024, "modelPlane.memoryMiB"), connectionHome: mp.connectionHome as string, env },
    egress: { proxyHost: checkHost(eg.proxyHost, "egress.proxyHost"), proxyPort: intIn(eg.proxyPort, 1, 65535, "egress.proxyPort"), runToken: checkToken(eg.runToken, "egress.runToken") },
    bridge: { url: checkUrl(br.url, "bridge.url"), runToken: checkToken(br.runToken, "bridge.runToken") },
    teamRoom,
  };
}

// (0.8.2) THE LIMITS OF A MANAGED REPOSITORY'S OPERATIONS (sandbox.port.ts): what one sync may hand over (the wire carries
// a 64 MiB file as base64), how many commits a shallow boundary may name, how many repositories one attempt is given, and
// how many accepted commits waiting to be merged one promotion is asked about.
export const REPOSITORY_LIMITS = { packBytes: 64 * 1024 * 1024, shallowCommits: 10_000, perAttempt: 32, waiting: 100 } as const;
const COMMIT = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
export const isCommitId = (v: unknown): v is string => typeof v === "string" && COMMIT.test(v);
const checkCommit = (v: unknown, name: string): string => (isCommitId(v) ? v : bad(`${name} must be a commit id (40 or 64 hexadecimal digits)`));
export const checkBranch = (v: unknown, name = "branch"): string => (isBranchName(v) && v.toUpperCase() !== "HEAD" ? v : bad(`${name} must be a branch name`));

// Who commits a merge in a managed repository, and in a clone: the employee, by name and an address of Orbit's own.
export interface Committer {
  name: string;
  email: string;
}
const EMAIL = /^[A-Za-z0-9._+-]{1,64}@[A-Za-z0-9.-]{1,190}$/;
// A name git writes into a commit's header: printable, no angle bracket (the address's), no line break.
const personName = (v: unknown): v is string => typeof v === "string" && v.trim() !== "" && v.length <= 200 && [...v].every((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f && c !== "<" && c !== ">");
export function checkCommitter(v: unknown): Committer {
  if (!isRecord(v) || !personName(v.name)) return bad("committer.name must be a name of 1 to 200 printable characters");
  if (typeof v.email !== "string" || !EMAIL.test(v.email)) return bad("committer.email must be an address");
  return { name: v.name, email: v.email };
}

// The managed repositories an attempt is given: each an id and the plain name it goes by there, each once.
export function checkAttemptRepositories(v: unknown): { id: string; leaf: string }[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v) || v.length > REPOSITORY_LIMITS.perAttempt) return bad(`repositories must be a list of at most ${REPOSITORY_LIMITS.perAttempt}`);
  const out = v.map((r: unknown, n) => (isRecord(r) ? { id: checkId(r.id, `repositories[${n}].id`), leaf: checkLeaf(r.leaf, `repositories[${n}].leaf`) } : bad(`repositories[${n}] must be {id, leaf}`)));
  if (new Set(out.map((r) => r.id)).size !== out.length || new Set(out.map((r) => r.leaf.toLowerCase())).size !== out.length) bad("repositories names a repository, or a leaf, twice");
  return out;
}

export function checkRepositoryClones(v: unknown): RepositoryClone[] {
  if (!Array.isArray(v) || v.length === 0 || v.length > REPOSITORY_LIMITS.perAttempt) return bad(`repositories must be a list of 1 to ${REPOSITORY_LIMITS.perAttempt}`);
  const out = v.map((r: unknown, n) => (isRecord(r) ? { id: checkId(r.id, `repositories[${n}].id`), leaf: checkLeaf(r.leaf, `repositories[${n}].leaf`), branch: checkBranch(r.branch, `repositories[${n}].branch`) } : bad(`repositories[${n}] must be {id, leaf, branch}`)));
  if (new Set(out.map((r) => r.id)).size !== out.length || new Set(out.map((r) => r.leaf.toLowerCase())).size !== out.length) bad("repositories names a repository, or a leaf, twice");
  return out;
}

export function checkPromotion(v: unknown): RepositoryPromotion {
  if (!isRecord(v)) return bad("promotion must be an object");
  const waiting = v.waiting === undefined ? [] : Array.isArray(v.waiting) && v.waiting.length <= REPOSITORY_LIMITS.waiting ? v.waiting.map((c: unknown, n) => checkCommit(c, `waiting[${n}]`)) : bad(`waiting must be a list of at most ${REPOSITORY_LIMITS.waiting} commit ids`);
  return { id: checkId(v.id, "promotion.id"), leaf: checkLeaf(v.leaf, "promotion.leaf"), branch: checkBranch(v.branch, "promotion.branch"), version: intIn(v.version, 1, Number.MAX_SAFE_INTEGER, "promotion.version"), waiting: [...new Set(waiting)] };
}

// What the control plane hands over: a tip, the shallow boundary's commits the pack holds, the pack (bounded).
export function checkTransfer(v: unknown): RepositoryTransfer {
  if (!isRecord(v)) return bad("transfer must be an object");
  if (!Buffer.isBuffer(v.pack) || v.pack.length > REPOSITORY_LIMITS.packBytes) return bad(`transfer.pack must be at most ${REPOSITORY_LIMITS.packBytes} bytes`);
  if (!Array.isArray(v.shallow) || v.shallow.length > REPOSITORY_LIMITS.shallowCommits) return bad(`transfer.shallow must be a list of at most ${REPOSITORY_LIMITS.shallowCommits} commit ids`);
  return { tip: checkCommit(v.tip, "transfer.tip"), shallow: v.shallow.map((c: unknown, n) => checkCommit(c, `transfer.shallow[${n}]`)), pack: v.pack };
}

// The pack on the wire: base64, beside the tip and the shallow boundary.
export interface WireTransfer {
  tip: string;
  shallow: string[];
  base64: string;
}

// What the repository program (repositoryScript) said by its exit code, as a sync's or a promotion's refusal -- the same
// words from every provider. Null: not a refusal (the caller says what failed).
export function syncRefusalOf(code: number | null, said: string): { refusal: RepositorySyncRefusal; reason: string } | null {
  const why = said.replace(/[^\x20-\x7e]/g, "?").trim().slice(0, 300);
  if (code === 7) return { refusal: "quota", reason: "the employee's repositories quota has no room for what the upstream holds: nothing was taken in" };
  if (code === 11) return { refusal: "disconnected", reason: `what was handed over does not connect to what the repository holds${why === "" ? "" : ` (${why})`}` };
  if (code === 13) return { refusal: "occupied", reason: `something that is not the repository stands in its place${why === "" ? "" : ` (${why})`}` };
  return null;
}
export const syncRefused = (refusal: RepositorySyncRefusal, reason: string): RepositorySynced => ({ synced: false, refusal, reason });
export const FROZEN_REPOSITORIES = "the employee is archived: its managed repositories are frozen";

export function promotionRefusalOf(code: number | null, said: string): { refusal: RepositoryPromotionRefusal; reason: string } | null {
  const why = said.replace(/[^\x20-\x7e]/g, "?").trim().slice(0, 300);
  if (code === 7) return { refusal: "quota", reason: "the employee's repositories quota has no room for the accepted work: nothing was promoted" };
  if (code === 12) return { refusal: "unreadable", reason: `the work tree's committed work could not be taken${why === "" ? "" : ` (${why})`}: nothing was promoted` };
  if (code === 13) return { refusal: "occupied", reason: `something that is not the repository stands in its place${why === "" ? "" : ` (${why})`}` };
  return null;
}
export const promotionRefused = (refusal: RepositoryPromotionRefusal, reason: string): RepositoryPromoted => ({ refusal, promoted: false, reason });

// The repository program's answers, held to their shape before anything reads them (a worker's output is data).
const lines = (o: Record<string, unknown>) => ({
  upstream: isCommitId(o.upstream) ? o.upstream : null,
  local: isCommitId(o.local) ? o.local : null,
  ahead: Number.isSafeInteger(o.ahead) ? (o.ahead as number) : 0,
  behind: Number.isSafeInteger(o.behind) ? (o.behind as number) : 0,
  bytes: Number.isSafeInteger(o.bytes) ? (o.bytes as number) : 0,
});
export function syncedOf(stdout: string, created: boolean): RepositorySynced {
  const o = JSON.parse(stdout) as Record<string, unknown>;
  const state = o.state === "READY" || o.state === "LOCAL_CHANGES" || o.state === "CONFLICTED" ? o.state : null;
  if (state === null || !isCommitId(o.upstream) || !isCommitId(o.local)) throw new AllocatorError("internal", "the repository program's answer is not a sync's");
  return { synced: true, state, ...lines(o), transferred: o.transferred === true, created, shallow: Number.isSafeInteger(o.shallow) ? (o.shallow as number) : 0 };
}
export function clonedOf(stdout: string): RepositoryCloned[] {
  const o = JSON.parse(stdout) as { clones?: unknown };
  if (!Array.isArray(o.clones)) throw new AllocatorError("internal", "the repository program's answer is not a clone's");
  return o.clones.map((c: Record<string, unknown>) => ({ leaf: String(c.leaf), cloned: c.cloned === true, head: isCommitId(c.head) ? c.head : null, upstream: isCommitId(c.upstream) ? c.upstream : null, reason: typeof c.reason === "string" ? c.reason.slice(0, 300) : null }));
}
const HOW = new Set(["fast-forward", "merge", "already", "conflicted", "nothing"]);
export function promotedOf(stdout: string): RepositoryPromoted {
  const o = JSON.parse(stdout) as Record<string, unknown>;
  const state = o.state === "READY" || o.state === "LOCAL_CHANGES" || o.state === "CONFLICTED" ? o.state : null;
  if (typeof o.how !== "string" || !HOW.has(o.how) || state === null) throw new AllocatorError("internal", "the repository program's answer is not a promotion's");
  return {
    refusal: null,
    how: o.how as Extract<RepositoryPromoted, { refusal: null }>["how"],
    state,
    promoted: o.promoted === true,
    reason: typeof o.reason === "string" ? o.reason.slice(0, 300) : null,
    commit: isCommitId(o.commit) ? o.commit : null,
    previous: isCommitId(o.previous) ? o.previous : null,
    settled: Array.isArray(o.settled) ? o.settled.filter(isCommitId) : [],
    ...lines(o),
  };
}

// What an attempt asks to be held to: a mode and catalog controls, nothing else (no hook, path or policy text). Not said:
// disabled -- and the allocator still applies the deployment's floor itself.
export function checkRuntimeSecurity(v: unknown): AttemptRuntimeSecurity {
  if (v === undefined || v === null) return { mode: "disabled", controls: [] };
  if (!isRecord(v)) return bad("runtimeSecurity must be an object");
  for (const k of Object.keys(v)) if (k !== "mode" && k !== "controls") bad(`runtimeSecurity.${k} is not part of an attempt's runtime security`);
  if (!isRuntimeMode(v.mode)) bad("runtimeSecurity.mode must be disabled, observe or enforce");
  if (!Array.isArray(v.controls) || v.controls.length > 16 || !v.controls.every(isRuntimeControlId)) bad("runtimeSecurity.controls must be runtime controls Orbit Web offers");
  return { mode: v.mode as AttemptRuntimeSecurity["mode"], controls: [...new Set(v.controls as AttemptRuntimeSecurity["controls"])] };
}

export function checkPullCursor(v: unknown, max: unknown): { cursor: { epoch: string | null; seq: number }; max: number } {
  if (!isRecord(v)) return bad("cursor must be an object");
  const epoch = v.epoch === null || v.epoch === undefined ? null : typeof v.epoch === "string" && /^[0-9a-f]{16}$/.test(v.epoch) ? v.epoch : bad("cursor.epoch must be an epoch the allocator gave, or null");
  return { cursor: { epoch, seq: intIn(v.seq, 0, Number.MAX_SAFE_INTEGER, "cursor.seq") }, max: intIn(max, 1, 5_000, "max") };
}

const SESSION_FIELDS = ["accountId", "sessionId", "connectionId", "runId", "dispatchKey", "kind", "workspace", "switches"];

// A run's sandbox, whole: a field nobody declared (an image, a mount, an environment) is refused, never ignored.
export function checkSessionSpec(v: unknown): SessionSpec {
  if (!isRecord(v)) return bad("spec must be an object");
  for (const k of Object.keys(v)) if (!SESSION_FIELDS.includes(k)) bad(`${k} is not a field of a run's sandbox`);
  const kind = v.kind === "chat" || v.kind === "research" || v.kind === "executive" ? v.kind : bad("kind must be chat, research or executive");
  const workspace = v.workspace === "rw" || v.workspace === "ro" || v.workspace === "none" ? v.workspace : bad("workspace must be rw, ro or none");
  const sw = isRecord(v.switches) && typeof v.switches.github === "boolean" && typeof v.switches.azure === "boolean" ? v.switches : bad("switches must be {github, azure}, each true or false");
  if (kind === "chat" && workspace === "none") bad("a chat's run mounts its workspace (rw or ro)");
  if (kind !== "chat" && workspace !== "none") bad(`a ${kind} run has no workspace`);
  if (kind !== "chat" && (sw.github === true || sw.azure === true)) bad(`a ${kind} run is given no sign-in of GitHub or Azure`);
  return {
    accountId: checkId(v.accountId, "accountId"),
    sessionId: checkId(v.sessionId, "sessionId"),
    connectionId: checkId(v.connectionId, "connectionId"),
    runId: checkId(v.runId, "runId"),
    dispatchKey: checkDispatchKey(v.dispatchKey),
    kind,
    workspace,
    switches: { github: sw.github as boolean, azure: sw.azure as boolean },
  };
}

export function checkAttemptSpec(v: unknown): AllocatorAttemptSpec {
  const spec = checkAttestSpec(v);
  return { ...spec, inputs: checkInputs((v as Record<string, unknown>).inputs) };
}

export function checkProbes(v: unknown): AttestProbes {
  if (!isRecord(v)) return bad("probes must be an object");
  const eg = isRecord(v.egress) ? v.egress : bad("probes.egress must be an object");
  const db = v.database === null || v.database === undefined ? null : isRecord(v.database) ? v.database : bad("probes.database must be an object or null");
  return {
    egress: { host: checkHost(eg.host, "probes.egress.host"), port: intIn(eg.port, 1, 65535, "probes.egress.port") },
    dnsName: checkHost(v.dnsName, "probes.dnsName"),
    database: db === null ? null : { host: checkHost(db.host, "probes.database.host"), port: intIn(db.port, 1, 65535, "probes.database.port") },
  };
}

// A working directory: relative to /work, never above it.
export function checkCwd(v: unknown): string {
  if (v === undefined || v === "" || v === ".") return "/work";
  if (typeof v !== "string" || v.length > 4096 || v.includes("\0") || v.startsWith("/")) return bad("cwd must be a path relative to /work");
  const joined = posix.normalize(`/work/${v}`);
  if (joined !== "/work" && !joined.startsWith("/work/")) bad("cwd must stay inside /work");
  return joined;
}

export const MAX_OUTPUT_BYTES = 64 * 1024 * 1024;
export const MAX_FILE_BYTES = 64 * 1024 * 1024;

export function checkExecRequest(v: unknown): ExecRequest & { cwd: string } {
  if (!isRecord(v)) return bad("the request must be an object");
  const argv = v.argv;
  if (!Array.isArray(argv) || argv.length === 0 || argv.length > 4096) return bad("argv must be a list of 1 to 4096 arguments");
  let total = 0;
  for (const a of argv) {
    if (typeof a !== "string" || a.includes("\0") || a.length > 128 * 1024) bad("every argument must be a string of at most 128 KiB without NUL");
    total += (a as string).length;
  }
  if (total > 1024 * 1024) bad("the arguments are longer than 1 MiB together");
  if (typeof argv[0] !== "string" || argv[0] === "") bad("argv[0] must name a program");
  if (v.stdin !== undefined && (typeof v.stdin !== "string" || v.stdin.length > MAX_FILE_BYTES)) bad("stdin must be a string of at most 64 MiB");
  return {
    argv: argv as string[],
    cwd: checkCwd(v.cwd),
    env: checkEnv(v.env, "env"),
    ...(typeof v.stdin === "string" ? { stdin: v.stdin } : {}),
    timeoutMs: intIn(v.timeoutMs, 1, 24 * 3_600_000, "timeoutMs"),
    maxOutputBytes: intIn(v.maxOutputBytes, 1, MAX_OUTPUT_BYTES, "maxOutputBytes"),
  };
}

// ---- tool-plane paths ------------------------------------------------------------------------------------------------

// THE AREAS an employee's file tools reach in its tool plane -- declared ONCE: the tool door (tools.service.ts), the
// allocator, the program that touches the file inside the container (handed them as data: toolFileAreas) and the
// process provider all read them from here, so no two of them can disagree about a place. /input is what was handed to
// this attempt -- its team's hand-ins for review, what its lead shared, the mission's sources -- mounted read-only:
// read with the file tools as with a shell, never written. /toolbox is the desk's toolbox inside the work tree.
export const FILE_AREAS: readonly { root: string; writable: boolean }[] = [
  { root: "/work", writable: true },
  { root: "/output", writable: true },
  { root: "/input", writable: false },
  { root: "/team", writable: true },
];
export const FILE_ROOTS = FILE_AREAS.map((a) => a.root);
export const TOOLBOX = { path: "/toolbox", at: "/work/toolbox" } as const;

const under = (abs: string, root: string): boolean => abs === root || abs.startsWith(`${root}/`);
const listed = (paths: readonly string[]): string => `${paths.slice(0, -1).join(", ")} or ${paths.at(-1) ?? ""}`;

// The areas as a sentence: every one ("/work, /output, /input, /team or /toolbox"), or those a file may be written in.
export const areaWords = (o: { write?: boolean } = {}): string => listed([...FILE_AREAS.filter((a) => o.write !== true || a.writable).map((a) => a.root), TOOLBOX.path]);

// What the file program in a tool plane is given: the roots it may read, and those it may write.
export const toolFileAreas = (): { read: string[]; write: string[] } => ({ read: [...FILE_ROOTS], write: FILE_AREAS.filter((a) => a.writable).map((a) => a.root) });

// The read-only area a path is in, or null.
export const readOnlyAreaOf = (abs: string): string | null => FILE_AREAS.find((a) => !a.writable && under(abs, a.root))?.root ?? null;

// An absolute path inside one of the areas, or null. A relative path is relative to /work. Symlinks are resolved -- and
// held to the area the path names -- inside the tool plane itself, by the program that touches the file.
export function toolPath(p: unknown): string | null {
  if (typeof p !== "string" || p.length === 0 || p.length > 4096 || p.includes("\0")) return null;
  let abs = posix.normalize(p.startsWith("/") ? p : `/work/${p}`);
  if (abs.length > 1 && abs.endsWith("/")) abs = abs.slice(0, -1);
  if (under(abs, TOOLBOX.path)) abs = `${TOOLBOX.at}${abs.slice(TOOLBOX.path.length)}`;
  return FILE_ROOTS.some((r) => under(abs, r)) ? abs : null;
}

// A path a file tool may use -- to read, or (`write`) to write -- or a refusal that says why.
export function checkToolPath(p: unknown, o: { write?: boolean } = {}): string {
  const abs = toolPath(p);
  if (abs === null) return bad(`path must be inside ${areaWords()}`);
  const readOnly = o.write === true ? readOnlyAreaOf(abs) : null;
  if (readOnly !== null) return bad(`${readOnly} is read-only: it holds what was handed to you. Write under ${areaWords({ write: true })}`);
  return abs;
}

// ---- signing ---------------------------------------------------------------------------------------------------------

export const SIGNATURE_HEADERS = { time: "x-orbit-allocator-time", nonce: "x-orbit-allocator-nonce", signature: "x-orbit-allocator-signature" } as const;
// How far a request's clock may be from the allocator's, and how long a nonce is remembered (twice that).
export const CLOCK_SKEW_MS = 60_000;
const NONCE = /^[a-f0-9]{32,64}$/;

const sha256 = (b: Buffer): string => createHash("sha256").update(b).digest("hex");

export function signature(secret: string, method: string, path: string, time: string, nonce: string, body: Buffer): string {
  return createHmac("sha256", secret).update(`${method.toUpperCase()}\n${path}\n${time}\n${nonce}\n${sha256(body)}`, "utf8").digest("hex");
}

export function signedHeaders(secret: string, method: string, path: string, body: Buffer, now = Date.now()): Record<string, string> {
  const time = String(now);
  const nonce = randomBytes(16).toString("hex");
  return { [SIGNATURE_HEADERS.time]: time, [SIGNATURE_HEADERS.nonce]: nonce, [SIGNATURE_HEADERS.signature]: signature(secret, method, path, time, nonce, body) };
}

// The nonces seen within the window: a request is accepted once.
export class NonceCache {
  private readonly seen = new Map<string, number>();

  constructor(private readonly ttlMs = 2 * CLOCK_SKEW_MS) {}

  // False when the nonce was already used.
  claim(nonce: string, now: number): boolean {
    if (this.seen.size > 10_000) for (const [n, at] of this.seen) if (now - at > this.ttlMs) this.seen.delete(n);
    if (this.seen.has(nonce)) return false;
    this.seen.set(nonce, now);
    return true;
  }
}

const header = (h: Record<string, string | string[] | undefined>, name: string): string | null => {
  const v = h[name];
  return typeof v === "string" ? v : null;
};

// Null when the request is the secret holder's, fresh and not a replay; otherwise why not.
export function verifySigned(secret: string, method: string, path: string, headers: Record<string, string | string[] | undefined>, body: Buffer, nonces: NonceCache, now = Date.now()): string | null {
  const time = header(headers, SIGNATURE_HEADERS.time);
  const nonce = header(headers, SIGNATURE_HEADERS.nonce);
  const given = header(headers, SIGNATURE_HEADERS.signature);
  if (time === null || nonce === null || given === null) return "the request is not signed";
  if (!/^\d{1,16}$/.test(time) || Math.abs(now - Number(time)) > CLOCK_SKEW_MS) return "the request's time is outside the allowed window";
  if (!NONCE.test(nonce)) return "the request's nonce is malformed";
  const expected = Buffer.from(signature(secret, method, path, time, nonce, body), "hex");
  const actual = Buffer.from(/^[a-f0-9]{64}$/.test(given) ? given : "", "hex");
  if (actual.length !== expected.length || !timingSafeEqual(actual, expected)) return "the request's signature does not match";
  if (!nonces.claim(nonce, now)) return "the request was already used";
  return null;
}

// The shared secret, from the file the operator created: at least 32 characters, never writable by everybody.
export function readSecret(file: string): string {
  let mode: number;
  try {
    mode = statSync(file).mode;
  } catch (err) {
    throw new Error(`the allocator's secret file ${file} cannot be read (${(err as NodeJS.ErrnoException).code ?? "error"}): create it first (see docker/compose.yaml)`, { cause: err });
  }
  if ((mode & 0o002) !== 0) throw new Error(`the allocator's secret file ${file} is writable by everybody: make it 0640 (or 0600)`);
  const secret = readFileSync(file, "utf8").trim();
  if (secret.length < 32) throw new Error(`the allocator's secret in ${file} is shorter than 32 characters`);
  return secret;
}
