// THE SANDBOX PORT (Execution context, ADR 0061): what the execution worker asks of the infrastructure that runs an
// employee's attempt. One port, two providers:
//
//   container  the standard runtime. A trusted ALLOCATOR (the only holder of the container runtime's socket) creates,
//              for each attempt, TWO containers from fixed images and a fixed mount list worked out from the ids below --
//              never from a path, an image or a privilege a caller names:
//                model plane  the AI CLI, the connection's config home (its login) and the tool bridge; read-only root,
//                             no desk/scratch/team mounts, network only to the runtime's provider hosts and the bridge
//                tool plane   the employee's sandbox: /work (the assignment's disk-backed scratch, seeded from the desk),
//                             /output, /input (read-only), /cache, /team, a small tmpfs /tmp; holds NO credential;
//                             network only through Orbit's egress proxy (the run's token decides each connection)
//              Limits (CPU, memory, PIDs, storage, time) come from the employee's pinned resource revision and are read
//              back as evidence; nothing is "enforced" because a value was stored.
//   process    development only (no container runtime). Directories under the data volume, the CLI as a local child.
//              It is NOT isolated: it never grants a shell, and says so.
//
// Every operation is idempotent by the ids it is given (a retry after a crash finds what the first call made), and a
// stop or a removal is VERIFIED (read back from the runtime) before the worker releases what the attempt held.
import type { PublishResult } from "../infrastructure/sandbox/allocator-protocol.js";
import type { AttemptRuntimeSecurity, RuntimeHostProbe, RuntimePull } from "../infrastructure/sandbox/runtime-security-wire.js";
import type { DeskCleanRequest, DeskEntry, EnforcementLevel, ProtectionEvidence, ResourceProfile, SandboxAttestation, StorageArea, StorageCapability, UsageView } from "@orbit-web/contracts";
import type { ProcessPort } from "../../../infra/process/process.port.js";

export const SANDBOX_PROVIDER = Symbol("SANDBOX_PROVIDER");

export type ProviderKind = "container" | "process";

// What this host can do, found by trying (a probe), with the evidence.
export interface HostCapabilities {
  provider: ProviderKind;
  // The container runtime answers (container provider), and its version.
  runtime: { reachable: boolean; version: string | null; cgroup: "v1" | "v2" | null; detail: string };
  // Whether CPU, memory and PID limits are applied by the kernel here.
  limits: { cpu: EnforcementLevel; memory: EnforcementLevel; pids: EnforcementLevel; evidence: string };
  storage: StorageCapability;
  // What the host has, for the capacity (null: not known).
  host: { cpuMillis: number | null; memoryMiB: number | null; storageMiB: number | null };
  // Whether this provider can ever grant an attempt a shell (process: never).
  shellPossible: boolean;
  // Runtime security (ADR 0063): what this host can observe and prevent, each from a probe (absent: no allocator).
  runtimeSecurity?: RuntimeHostProbe;
  probedAt: string;
}

export interface SandboxIds {
  orbitId: string;
  employeeId: string;
  sandboxId: string;
}

export interface AreaState {
  area: StorageArea;
  quotaMiB: number;
  level: EnforcementLevel;
  // How the level was established: the over-quota write that was refused, the measurement, or why nothing enforces it.
  evidence: string;
  usedMiB: number | null;
}

// A person looking into an employee's desk (Governance → Employee desks): one folder's entries, the biggest first, or a
// file's first bytes, with the desk's version they were read at.
export interface DeskListing {
  deskVersion: number;
  entries: DeskEntry[];
  truncated: boolean;
  bytes: number;
  files: number;
}

export interface DeskRead {
  deskVersion: number;
  // The file's size; `data` is at most what was asked of it (`truncated` when the file holds more).
  bytes: number;
  data: Buffer;
  truncated: boolean;
  modifiedAt: string;
}

// A person's clean-up of a desk: what went (the first paths of it), what was named and not there, and the desk's
// version, which a clean does not move.
export type DeskCleanOrder = Required<DeskCleanRequest>;

export interface DeskCleaned {
  removed: number;
  paths: string[];
  missing: string[];
  cacheEmptied: boolean;
  deskVersion: number;
}

// (0.8.2) WHAT AN EMPLOYEE'S ACCEPTED WORK TAUGHT IT, kept in its desk (Employee intelligence): one file per kept note, in
// the desk's own area beside its files -- never seeded into a work tree, never published over, never in a person's look
// into the desk. A write answers what it READ BACK (its size and SHA-256), or why the desk did not take it: its quota
// has no room, or it is frozen (its employee archived).
export type ExperiencePut = { written: true; bytes: number; digest: string } | { written: false; refusal: "quota" | "frozen"; reason: string };

// How many kept notes' files one read names, and one removal.
export const EXPERIENCE_FILES_PER_READ = 5;
export const EXPERIENCE_FILES_PER_REMOVAL = 50;

// A provider that gave no answer: it could not be reached, its answer broke off or did not come in time, or it has
// nowhere to work now. An outage, never an answer -- every provider says so by an error whose code is `unavailable`.
export const providerOutage = (err: unknown): boolean => typeof err === "object" && err !== null && (err as { code?: unknown }).code === "unavailable";

// One kept note's file as the desk holds it: `data` null when there is no such file -- or when it holds more than a note
// may (`tooLarge`, left unread); `digest` the SHA-256 of what was read.
export interface ExperienceFile {
  id: string;
  data: Buffer | null;
  bytes: number;
  digest: string | null;
  tooLarge: boolean;
}

// What a removal of kept notes' files did: the ones it removed (one already gone is not named), or nothing at all from a
// desk that is frozen.
export interface ExperienceRemoved {
  removed: string[];
  frozen: boolean;
}

// (0.8.2) AN EMPLOYEE'S MANAGED REPOSITORIES (P13): each a bare git repository of its own in the employee's repositories
// area (repos/<id>/repo.git, one quota for all of them), made by its first sync and kept across missions -- never another
// employee's, never written by an attempt. Only the control plane holds a credential: it fetches the upstream into a
// mirror of its own and hands over what the repository lacks as a pack -- the upstream's own commits, never one Orbit
// made up. A storage worker, as the employee and with no network, takes it in where nothing else is, checks it connects
// to what the repository holds and moves the upstream branch; the local line follows while it holds no accepted commit
// of its own. An attempt sees the repository read-only at /repos/<leaf>.git and works in a clone at /work/repos/<leaf>
// that borrows its objects (nothing copied); only work that was ACCEPTED is promoted into it, and only what was committed.
export interface RepositoryTransfer {
  // The upstream branch's tip, the commits of the upstream's shallow boundary the pack holds, and the pack.
  tip: string;
  shallow: string[];
  pack: Buffer;
}

// Where a managed repository's two lines stand: the upstream branch as last synced, the local line (the upstream and the
// accepted commits of its own), how many commits each holds the other does not, and what the repository takes on disk.
export interface RepositoryLines {
  upstream: string | null;
  local: string | null;
  ahead: number;
  behind: number;
  bytes: number;
}

// Why a sync took nothing in -- each a definite answer: the repositories' quota has no room, the pack does not connect to
// what the repository holds (the control plane sends it whole, once), the employee is archived (frozen), or something not
// Orbit's stands where the repository goes.
export type RepositorySyncRefusal = "quota" | "disconnected" | "frozen" | "occupied";
export type RepositorySynced =
  | (RepositoryLines & {
      synced: true;
      // READY: the local line is the upstream; LOCAL_CHANGES: it holds accepted commits of its own (and the upstream merges
      // into it); CONFLICTED: it holds accepted commits the upstream does not merge into cleanly -- nothing was overwritten.
      state: "READY" | "LOCAL_CHANGES" | "CONFLICTED";
      // Whether objects arrived (false: the upstream had not moved), whether the repository was made by this sync, and how
      // many commits its shallow boundary holds.
      transferred: boolean;
      created: boolean;
      shallow: number;
    })
  | { synced: false; refusal: RepositorySyncRefusal; reason: string };

// One managed repository an attempt is given: cloned into its work tree, mounted read-only.
export interface RepositoryClone {
  id: string;
  leaf: string;
  branch: string;
}

export interface RepositoryCloned {
  leaf: string;
  // false: a clone was already there (an earlier attempt of the assignment: kept as it is), or none could be made (`reason`).
  cloned: boolean;
  head: string | null;
  upstream: string | null;
  reason: string | null;
}

// An accepted work tree's committed work on a repository's branch, into its managed repository: `version` names the
// version its local line becomes (the line it replaces is kept under it); `waiting` the accepted commits an earlier
// promotion could not merge, of which the answer says which the local line now holds (`settled`).
export interface RepositoryPromotion extends RepositoryClone {
  version: number;
  waiting: string[];
}

// Why a promotion took nothing -- each a definite answer: no room, the employee archived (frozen), the work tree's commits
// could not be taken (a broken or hostile clone), something not Orbit's in the repository's place, no managed repository,
// or no clone of it in the assignment's work tree.
export type RepositoryPromotionRefusal = "quota" | "frozen" | "unreadable" | "occupied" | "no_repository" | "no_workspace";
export type RepositoryPromoted =
  | (RepositoryLines & {
      refusal: null;
      // fast-forward or merge: the local line holds the work now; already: an earlier ask did it; conflicted: it does not
      // merge into the local line (kept aside, the line untouched); nothing: no commit beyond the local line (`reason`).
      how: "fast-forward" | "merge" | "already" | "conflicted" | "nothing";
      // How the local line stands beside the upstream now, as a sync says it (a conflicted promotion leaves it as it was).
      state: "READY" | "LOCAL_CHANGES" | "CONFLICTED";
      promoted: boolean;
      reason: string | null;
      commit: string | null;
      previous: string | null;
      settled: string[];
    })
  | { refusal: RepositoryPromotionRefusal; promoted: false; reason: string };

export interface ProvisionResult {
  state: "READY" | "FAILED";
  areas: AreaState[];
  reason: string | null;
}

// One attempt: everything the allocator needs, as ids and values -- never a host path a request supplied.
export interface AttemptSpec extends SandboxIds {
  runId: string;
  // Idempotency: a second start with the same key returns the attempt the first made.
  dispatchKey: string;
  fence: number;
  assignmentId: string;
  // The tool plane's limits: the employee's resource revision pinned at admission.
  resources: ResourceProfile;
  // The model plane: its own limits, the connection whose config home it mounts (resolved by the provider from the
  // connections room), and the CLI's environment (from the adapter's allow-list; secrets only for an api_key method).
  modelPlane: { cpuMillis: number; memoryMiB: number; connectionHome: string; env: Record<string, string> };
  // The tool plane's way out: Orbit's egress proxy, with the run's token as its credential.
  egress: { proxyHost: string; proxyPort: number; runToken: string };
  // The bridge's way to Orbit's tool endpoint (the model plane only).
  bridge: { url: string; runToken: string };
  // Read-only inputs, materialized from pinned research revisions: name -> bytes' location in Orbit's own store.
  inputs: { name: string; storePath: string }[];
  // The mission's team room, when the assignment belongs to a team.
  teamRoom: { id: string; quotaMiB: number } | null;
  // (0.8.2) The employee's managed repositories this attempt may read, each mounted read-only at /repos/<leaf>.git (its
  // clone in the work tree is cloneRepositories'). Not said: none.
  repositories?: { id: string; leaf: string }[];
  // What the attempt is to be held to while its programs run (ADR 0063). Not said: disabled (the deployment's floor still
  // applies in the allocator).
  runtimeSecurity?: AttemptRuntimeSecurity;
}

export interface AttemptHandle {
  runId: string;
  dispatchKey: string;
  // The runtime's ids (container ids), or the directory (process provider).
  toolPlane: string;
  modelPlane: string | null;
  provider: ProviderKind;
  createdAt: string;
  // How the model plane sees what the runtime adapter needs: the connection's config home (container: its mount point;
  // process: the directory itself), an empty working directory for the CLI, and the command that starts the Orbit tool
  // bridge there (the bridge's own environment -- ORBIT_TOOL_URL, ORBIT_RUN_TOKEN -- is given by the adapter in the MCP config).
  modelPlaneHome: string;
  modelPlaneCwd: string;
  bridgeCommand: { command: string; args: string[] };
  // What the allocator established about the attempt's runtime protection when it started it (ADR 0063).
  protection?: ProtectionEvidence | null;
}

export interface ExecRequest {
  argv: string[];
  // Relative to /work; never absolute, never above it.
  cwd?: string;
  env?: Record<string, string>;
  stdin?: string;
  timeoutMs: number;
  maxOutputBytes: number;
}

export interface ExecResult {
  code: number | null;
  signal: string | null;
  stdout: string;
  stderr: string;
  timedOut: boolean;
  truncated: boolean;
}

export interface FileEntry {
  // Relative to the area's root.
  path: string;
  type: "file" | "dir" | "symlink" | "other";
  size: number;
}

// What the attestation of an attempt observed, kept apart from what was requested and applied.
export interface AttemptEvidence {
  attestation: SandboxAttestation;
  applied: { cpuMillis: number | null; memoryMiB: number | null; pidsLimit: number | null; readBackAt: string } | null;
  observed: { cpuQuota: string | null; memoryLimit: string | null; pidsMax: string | null; storage: { area: StorageArea; level: EnforcementLevel; evidence: string }[]; at: string } | null;
}

export interface AttemptStatus {
  handle: AttemptHandle;
  // Whether each plane's container (or process) is alive now.
  toolPlaneRunning: boolean;
  modelPlaneRunning: boolean;
  // Set when the runtime says a container was killed for memory.
  oomKilled: { modelPlane: boolean; toolPlane: boolean };
}

export interface SandboxProvider {
  readonly kind: ProviderKind;

  probe(force?: boolean): Promise<HostCapabilities>;

  // The Personal Sandbox: desk (with the toolbox) and cache volumes with their quotas. Idempotent; READY only when every
  // area exists, was written to and its enforcement level is recorded with evidence. Starts no container that stays.
  provisionEmployee(ids: SandboxIds, quotas: { deskMiB: number; cacheMiB: number }): Promise<ProvisionResult>;
  // Frozen read-only (the employee was archived); nothing is deleted.
  archiveEmployee(ids: SandboxIds): Promise<void>;
  // Deleted (an archived employee its owner deleted): every area of the employee and its record, read back -- refused
  // (`gone: false`, said why) while a container of one of its attempts exists. Gone already is gone.
  deleteEmployee(ids: SandboxIds): Promise<{ gone: boolean; detail: string }>;
  // (0.9.1) A whole COMPANY deleted by its owner: every employee's sandbox and every team's room of the account, found on
  // the storage itself and not from a list, so that nothing a record forgot stays. Refused (`gone: false`, said why) while
  // a container of one of its attempts exists. It answers within a bounded time, saying what is left while the removal
  // goes on; asked again, it says where that stands. Gone already is gone.
  deleteAccount(orbitId: string): Promise<{ gone: boolean; detail: string }>;
  // Current use of the employee's areas.
  measure(ids: SandboxIds): Promise<AreaState[]>;

  // The assignment's workspace (disk-backed scratch with its quota), seeded from the desk on first use; kept across the
  // attempts of one assignment (a revision continues in the same work tree) until the assignment ends.
  // (0.9.0) `apart`: of confined work. Its work tree is made EMPTY -- nothing of the desk is in it -- its attempts have no
  // cache, and it is never published: what it leaves is its hand-in alone. Fixed when the workspace is made.
  prepareWorkspace(ids: SandboxIds, assignmentId: string, scratchMiB: number, apart?: boolean): Promise<AreaState>;
  // On acceptance: the desk becomes a MIRROR of the workspace's work tree -- what left the tree leaves the desk -- if the
  // desk is still at `expectedDeskVersion` AND the tree was made from that very version (one made from an older desk
  // would put back what later accepted work changed: refused "moved"), within the desk's quota ("quota"). Its answer
  // names the first changed paths (a bounded list), how many there were (`changedTotal`) and, when published, what the
  // desk holds now by digest. Asked again for the assignment that produced the desk's version, it answers the same.
  // `claim` names the ask (a number that grows with every new claim of the tree): a refusal is kept with the workspace
  // and given again to that claim and any older one -- a straggling ask never runs a second publish -- while a newer
  // claim is tried afresh. A publish cut short while it wrote the desk gives no answer; asked again, it is finished.
  publishWorkspace(ids: SandboxIds, assignmentId: string, expectedDeskVersion: number, claim: number): Promise<PublishResult>;
  // When the assignment ends: its workspace is removed (verified).
  removeWorkspace(ids: SandboxIds, assignmentId: string): Promise<{ gone: boolean; detail: string }>;

  // A PERSON LOOKING INTO THE DESK (Governance → Employee desks), under the employee's lock: one folder, or a file's
  // first bytes -- never through a link, never Orbit Web's own names at its top. A path that is not one is refused
  // (bad_request), one that is not there is not_found, one through a link is bad_request.
  listDesk(ids: SandboxIds, dir: string, maxEntries: number): Promise<DeskListing>;
  readDesk(ids: SandboxIds, path: string, maxBytes: number): Promise<DeskRead>;
  // A person cleaning it up: named paths, everything but the toolbox, and/or the cache. Refused (conflict) while the
  // desk is not at `expectedDeskVersion`, or while any workspace or attempt container of the employee exists -- so no work
  // is disturbed, and no later publish of a work tree seeded before the clean puts back what went. The desk's version
  // does not move (it counts accepted results).
  cleanDesk(ids: SandboxIds, order: DeskCleanOrder, expectedDeskVersion: number): Promise<DeskCleaned>;

  // (0.8.2) THE NOTES AN EMPLOYEE KEEPS (Employee intelligence), each a file named by its experience's id in the desk's
  // experience folder, under the employee's lock, as the employee (its desk's quota holds them). Asked again, a write
  // writes the same bytes; a read is of at most EXPERIENCE_FILES_PER_READ files; a removal of a file already gone is no
  // error. Another sandbox's ids are not_found.
  putExperience(ids: SandboxIds, experienceId: string, content: Buffer): Promise<ExperiencePut>;
  readExperience(ids: SandboxIds, experienceIds: readonly string[]): Promise<ExperienceFile[]>;
  removeExperience(ids: SandboxIds, experienceIds: readonly string[]): Promise<ExperienceRemoved>;

  // (0.8.2) AN EMPLOYEE'S MANAGED REPOSITORIES (P13), each operation under the employee's lock, as the employee, with no
  // network. A sync takes in what the control plane handed over (made with the repositories' area, `quotaMiB`, on first
  // use); asked again with the same tip, it takes in nothing. Clones are made in an assignment's work tree, which must be
  // prepared (one already there is kept). A promotion reads an accepted work tree's committed work as data -- never runs
  // git in its clone -- and asked again answers `already`. A removal is refused while a container of the employee's
  // attempts or a workspace holding a clone of the repository exists, and verified.
  syncRepository(ids: SandboxIds, repositoryId: string, branch: string, quotaMiB: number, transfer: RepositoryTransfer): Promise<RepositorySynced>;
  cloneRepositories(ids: SandboxIds, assignmentId: string, repositories: readonly RepositoryClone[], committer: { name: string; email: string }): Promise<RepositoryCloned[]>;
  promoteRepository(ids: SandboxIds, assignmentId: string, promotion: RepositoryPromotion, committer: { name: string; email: string }): Promise<RepositoryPromoted>;
  removeRepository(ids: SandboxIds, repositoryId: string): Promise<{ gone: boolean; detail: string }>;

  // Both planes of one attempt. Idempotent by `dispatchKey`.
  startAttempt(spec: AttemptSpec): Promise<AttemptHandle>;
  // What the runtime knows of an attempt started earlier (recovery after a crash or restart); null: nothing exists.
  find(dispatchKey: string): Promise<AttemptStatus | null>;
  // The attempt's isolation and limits, checked from outside the shell (canaries, cgroup files, mounts, network).
  attest(handle: AttemptHandle, spec: AttemptSpec): Promise<AttemptEvidence>;
  // THE GATE (ADR 0063): the attempt opened for what the employee runs -- the model plane's runner made reachable, the
  // tool plane's shell allowed -- only once its required runtime protection is proven and fresh. Refused otherwise.
  open(handle: AttemptHandle): Promise<{ protection: ProtectionEvidence | null }>;
  // What the allocator's security plane reported since a cursor (ADR 0063): null where there is no allocator.
  runtimeSecurityPull(cursor: { epoch: string | null; seq: number }, max: number): Promise<RuntimePull | null>;
  // Starts programs in the MODEL plane (the CLI): the runtime adapter streams them like any child process.
  modelPlane(handle: AttemptHandle): ProcessPort;
  // The TOOL plane (what the employee's tools do): a command, and files in the areas of FILE_AREAS (allocator-protocol.ts)
  // and /toolbox -- /input read, never written.
  exec(handle: AttemptHandle, req: ExecRequest): Promise<ExecResult>;
  readFile(handle: AttemptHandle, path: string, maxBytes: number): Promise<Buffer | null>;
  writeFile(handle: AttemptHandle, path: string, bytes: Buffer): Promise<void>;
  list(handle: AttemptHandle, dir: string, maxEntries: number): Promise<FileEntry[]>;
  usage(handle: AttemptHandle): Promise<{ modelPlane: UsageView | null; toolPlane: UsageView | null }>;
  // Stop both planes (SIGTERM, then SIGKILL after `graceMs`); `remove` deletes them and VERIFIES they are gone.
  stop(handle: AttemptHandle, graceMs: number): Promise<void>;
  remove(handle: AttemptHandle): Promise<{ gone: boolean; detail: string }>;
}
