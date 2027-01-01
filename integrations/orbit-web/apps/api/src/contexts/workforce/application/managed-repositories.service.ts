// AN EMPLOYEE'S MANAGED REPOSITORIES (0.8.2, P13; Workforce). Every repository a mission brings in that its employee may
// read is kept as the employee's OWN copy, across its missions, on its workforce volume -- never another employee's, never
// shared, never written by an attempt:
//
//   the first attempt of an assignment -- the copy synced from the upstream: the control plane fetches the branch into a
//       mirror of its own with the source's sign-in (RepositoryMirror) and hands over only what the copy lacks, as a pack
//       of the upstream's own commits (a bounded depth of them); the revision the attempt is given is then PINNED for the
//       assignment -- a later attempt of it keeps what its first one was given, and is never synced under it.
//   every attempt -- the copy mounted read-only (/repos/<leaf>.git) and cloned into the work tree (/work/repos/<leaf>),
//       the clone borrowing the copy's objects: nothing copied, nothing unchanged downloaded again.
//   acceptance -- the clone's COMMITTED work promoted into the copy's local line (refs/orbit/accepted/<assignment>; the
//       line it replaced kept as refs/orbit/versions/<n>): fast-forwarded, merged, or -- when it does not merge cleanly --
//       kept aside, the line untouched and CONFLICTED until later accepted work holds it. Work that was not accepted (a
//       revision asked, cancelled, failed, handed over, let go) is never promoted, and that is recorded. Nothing is ever
//       pushed: a change reaches its source as a pull request a person approves.
//
// What decides is the access resolver (EffectiveAccessService), read again at every use: the company's layer, the
// department's, the employee's own and -- a temporary assistant's -- its lead's. Whatever moves access (AccessHooks), a
// heartbeat and the employee's lifecycle hold every line to it: a line its employee may no longer read is ACCESS_REVOKED
// -- never synced, mounted or cloned again, its bytes kept QUARANTINED until a person removes them (nothing here claims to
// erase what an earlier attempt read); readable again, it is synced before it is used. An archived employee's lines are
// ARCHIVED with it, and go with its sandbox (their rows kept: where each came from).
//
// One claim at a time changes a line -- a sync, a promotion, a person's removal: taken by a guarded update, settled only
// against the claim it was asked for, and taken back once it is old (its asker died). The provider is never asked inside
// a transaction; a transaction that moves a line and records it holds the account's audit chain first. What is recorded:
// each move of a line (office.repository.changed) and each look at them (office.repositories.read) -- revisions and
// states, never a file, a URL or a credential.
import { randomUUID } from "node:crypto";
import { Inject, Injectable, Logger, Optional, type OnModuleDestroy, type OnModuleInit } from "@nestjs/common";
import { branchAllowed, isWorkforceId, type EmployeeRepositories, type IntegrationEvent, type ManagedRepository, type ManagedRepositoryState, type ManagedRepositoryVersion, type PromotionOutcome } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { repositorySettingsOf, type RepositorySettings } from "../../../config/repository-config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, type Param, type Row } from "../../../infra/db/db.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { contextOf, type GovernanceContext } from "../../../modules/auth/principal.js";
import { EffectiveAccessService, readable, writable, type EmployeeAccessResolution, type RepositoryAccess } from "../../../modules/employee-access/effective-access.service.js";
import { RepositoryMirror } from "../../../modules/employee-access/repository-mirror.js";
import { AccessHooks } from "../../../modules/governance/access-hooks.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { REPO_MOUNT_PREFIX, type AttemptAt, type AttemptRepository, type ManagedRepositories, type PreparedRepositories } from "../../execution/application/managed-repositories.port.js";
import { ResourcesService } from "../../execution/application/resources.service.js";
import { SANDBOX_PROVIDER, type RepositoryCloned, type RepositoryPromoted, type RepositorySynced, type SandboxIds, type SandboxProvider } from "../../execution/application/sandbox.port.js";
import { REPOSITORY_LIMITS } from "../../execution/infrastructure/sandbox/allocator-protocol.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, DomainError, missing } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { lineNote, nextState, promotable, usable, type RepositoryMove } from "../domain/employee-repository.js";

const MiB = 1024 * 1024;
// A claim nobody settled in this long is taken back (its asker died: a sync or a promotion ends well within it).
const CLAIM_STALE_MINUTES = 20;
// How long an attempt (or a promotion) waits for a claim another holds on the same line, and how often it looks.
const WAIT_MS = 60_000;
const POLL_MS = 250;
// What no hook says (a claim left behind, access moved while Orbit Web was down) is looked at this often.
const HEARTBEAT_MS = 5 * 60_000;
// The newest versions shown of each line.
const VERSIONS_SHOWN = 20;
// How many accepted commits kept aside an attempt is told how to fetch, at most.
const ASIDE_TOLD = 5;
// Employment that took the employee out of the office: its lines go with it.
const LEFT = new Set(["archived", "deleted"]);
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// How the storage worker holds the area to its quota: it checks before it takes anything in -- no filesystem limit.
const STORAGE_LEVEL = "SOFT_MONITORED";
const STORAGE_EVIDENCE = "measured by the storage worker after each sync, promotion and removal; the repositories area's quota is checked before anything is taken in";

const short = (sha: string | null): string => (sha === null ? "none" : sha.slice(0, 12));
const messageOf = (err: unknown): string => redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 300);
const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
const shaOrNull = (v: unknown): string | null => (typeof v === "string" && SHA.test(v) ? v : null);
const textOrNull = (v: unknown): string | null => (v === null || v === undefined ? null : String(v));
const systemCtx = (orbitId: string, correlationId: string): GovernanceContext => contextOf({ kind: "system", id: "managed-repositories", accountId: orbitId }, correlationId);

type ClaimFor = "sync" | "promotion" | "removal";

// One line (a branch) of an employee's copy of one catalog repository, as its row holds it.
interface Line {
  id: string;
  orbitId: string;
  employeeId: string;
  repositoryId: string;
  branch: string;
  state: ManagedRepositoryState;
  upstream: string | null;
  local: string | null;
  ahead: number;
  behind: number;
  shallow: boolean;
  bytes: number;
  authorizedMode: "READ_ONLY" | "READ_WRITE" | null;
  authorizedBranches: string[];
  authorizedAt: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  claim: string | null;
  claimedAt: string | null;
  claimedFor: ClaimFor | null;
  claimedFrom: ManagedRepositoryState | null;
  createdBy: string;
  firstAssignmentId: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

function lineOf(r: Row): Line {
  return {
    id: String(r.id),
    orbitId: String(r.account_id),
    employeeId: String(r.employee_id),
    repositoryId: String(r.repository_id),
    branch: String(r.branch),
    state: String(r.state) as ManagedRepositoryState,
    upstream: shaOrNull(r.upstream_revision),
    local: shaOrNull(r.local_revision),
    ahead: Number(r.ahead),
    behind: Number(r.behind),
    shallow: r.shallow === true,
    bytes: Number(r.storage_bytes),
    authorizedMode: r.authorized_mode === "READ_ONLY" || r.authorized_mode === "READ_WRITE" ? r.authorized_mode : null,
    authorizedBranches: Array.isArray(r.authorized_branches) ? r.authorized_branches.map(String) : [],
    authorizedAt: textOrNull(r.authorized_at),
    lastSyncedAt: textOrNull(r.last_synced_at),
    lastError: textOrNull(r.last_error),
    claim: textOrNull(r.claim),
    claimedAt: textOrNull(r.claimed_at),
    claimedFor: r.claimed_for === "sync" || r.claimed_for === "promotion" || r.claimed_for === "removal" ? r.claimed_for : null,
    claimedFrom: r.claimed_from === null || r.claimed_from === undefined ? null : (String(r.claimed_from) as ManagedRepositoryState),
    createdBy: String(r.created_by),
    firstAssignmentId: textOrNull(r.first_assignment_id),
    createdAt: String(r.created_at),
    updatedAt: String(r.updated_at),
    version: Number(r.version),
  };
}

function versionOf(r: Row): ManagedRepositoryVersion {
  return {
    version: Number(r.version),
    assignmentId: String(r.assignment_id),
    missionId: String(r.mission_id),
    handoffId: textOrNull(r.handoff_id),
    commit: String(r.commit_id),
    previous: shaOrNull(r.previous),
    local: shaOrNull(r.local_after),
    upstream: shaOrNull(r.upstream),
    how: String(r.how) as PromotionOutcome,
    settled: r.settled === true,
    at: String(r.at),
  };
}

// What taking a claim on a line came to: taken; held by another (still, once the wait was over); refused by the line's
// state (nothing of that kind may be done to it now); or the line is gone.
type Claimed = { kind: "claimed"; line: Line } | { kind: "busy"; line: Line } | { kind: "refused"; line: Line } | { kind: "gone" };

// What a sync of a line came to: the line as it is now, what the attempt is told of it (null: nothing more than where it
// stands), and whether it did not run because another claim held the line, or because of the line's state.
interface SyncResult {
  line: Line;
  note: string | null;
  busy: boolean;
  refused: boolean;
}

// A clone of an assignment's work tree, as its row pins it.
interface Pinned {
  leaf: string;
  upstream: string | null;
  local: string | null;
  outcome: string | null;
}

// Accepted work an earlier promotion could not merge into a line, kept aside.
interface Aside {
  assignmentId: string;
  commit: string;
}

// The name a repository's clone has in the work tree (/work/repos/<leaf>) and its mount (/repos/<leaf>.git): its name,
// made safe, never one another repository of the attempt has (whatever its case).
export function leafOf(name: string, used: Set<string>): string {
  const base = name.replace(/[^A-Za-z0-9._-]+/g, "-").replace(/^[^A-Za-z0-9]+/, "").slice(0, 58) || "repository";
  let leaf = base;
  for (let n = 2; used.has(leaf.toLowerCase()); n += 1) leaf = `${base}-${n}`;
  used.add(leaf.toLowerCase());
  return leaf;
}

// What the employee is told once about every repository it was handed. `own`: it began the work by itself, so none of it
// comes into its copies.
function rulesOf(own: boolean): string[] {
  return [
    "- How to work in them: each is your OWN managed copy, kept across your missions (the upstream's real history, a bounded depth of it, and your accepted work on top). /work/repos/<name> is a clone of it at its local branch, with the upstream as `upstream/<branch>`; /repos/<name>.git is the copy itself, read-only.",
    own
      ? "- Nothing you do in /work/repos is kept once this work ends, committed or not: you began it yourself, beside the work you are given, and none of it comes into your copies. What matters goes into your hand-in (a change worth making, as a patch in /output)."
      : "- Only COMMITTED work in /work/repos is kept, and only once your work is accepted: it is then promoted into your copy for your later work. Uncommitted changes, and work that is not accepted, are not kept. /work/repos is never published to your desk.",
    "- Nothing is ever pushed. To propose a change to a repository's source (if you may write to it), commit it, then open a pull request with your connector's tool (github_create_pull_request or azure_devops_create_pull_request), naming the clone's folder as `repositoryLeaf`: Orbit Web reads the change from there, and pushes it with its own sign-in once the account's policy or its owner lets it.",
    "- `git fetch managed` brings in what your copy holds now; accepted work kept aside (below, if any) is fetched by its ref.",
  ];
}

// Why a line cannot be handed to an attempt now (said to its employee).
function whyNot(line: Line, note: string | null): string {
  if (line.state === "ACCESS_REVOKED") return "you may no longer read it (your copy of it is quarantined)";
  if (line.state === "ARCHIVED") return "your copy of it was archived";
  if (line.state === "CLONING" || line.state === "SYNCING") return "your first copy of it is still being made by other work";
  if (line.claimedFor === "removal") return "a person is removing your copy of it";
  const error = note ?? line.lastError;
  return `your copy of it could not be made${error === null ? "" : ` (${error.slice(0, 300)})`}`;
}

// Why accepted work was not promoted into a line, from the line's state.
function notPromotable(line: Line): string {
  if (line.state === "ACCESS_REVOKED") return "its employee may no longer read the repository: its copy is quarantined, and nothing is promoted into it";
  if (line.state === "ARCHIVED") return "its employee has left the office";
  return `its copy is ${line.state}`;
}

@Injectable()
export class ManagedRepositoriesService implements ManagedRepositories, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger("ManagedRepositories");
  private readonly settings: RepositorySettings;
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(APP_CONFIG) config: AppConfig,
    @Inject(Db) private readonly db: Db,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(AccessHooks) private readonly hooks: AccessHooks,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(RepositoryMirror) private readonly mirror: RepositoryMirror,
    @Inject(ResourcesService) private readonly resources: ResourcesService,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Optional() @Inject(SANDBOX_PROVIDER) private readonly provider: SandboxProvider | null = null,
  ) {
    this.settings = repositorySettingsOf(config.sourceEnv);
  }

  onModuleInit(): void {
    this.hooks.on(async (accountId, change) => {
      await this.revalidate(accountId, change.employeeId ?? null, change.cause ?? "access changed");
    });
    this.dispatcher.register({ id: "workforce.managed-repositories", types: ["EmployeeEmploymentChanged", "SandboxDeleted"], handle: (e) => this.lifecycle(e) });
    this.timer = setInterval(() => void this.heartbeat(), HEARTBEAT_MS);
    this.timer.unref();
  }

  onModuleDestroy(): void {
    if (this.timer !== null) clearInterval(this.timer);
  }

  // ---- an attempt's repositories ---------------------------------------------------------------------------------------

  async prepare(at: AttemptAt, repositories: readonly AttemptRepository[]): Promise<PreparedRepositories> {
    const out: PreparedRepositories = { mounts: [], inputs: [], clones: [], lines: [] };
    if (repositories.length === 0) return out;
    if (this.provider === null) {
      out.lines.push("- They are not brought in here (no sandbox provider keeps them): read them through your connector tools instead.");
      return out;
    }
    const resolution = await this.access.ofEmployee(at.orbitId, at.employeeId);
    const pinned = await this.pinnedOf(at);
    const used = new Set([...pinned.values()].map((p) => p.leaf.toLowerCase()));
    const limit = REPOSITORY_LIMITS.perAttempt;
    const told: string[] = [];
    for (const r of repositories.slice(0, limit)) {
      let why: string | null;
      try {
        why = await this.bringIn(at, r, resolution, pinned, used, out, told);
      } catch (err) {
        why = `it could not be brought in (${messageOf(err)})`;
      }
      if (why !== null) told.push(`- ${r.fullName}${r.branch === null ? "" : ` (${r.branch})`}: not brought in -- ${why}. Read it through your connector tools instead.`);
    }
    if (repositories.length > limit) told.push(`- ${repositories.length - limit} more repositories were not brought in: one attempt holds at most ${limit}.`);
    out.lines = out.mounts.length > 0 ? [...told, ...rulesOf(at.own)] : told;
    return out;
  }

  async cloneInto(at: AttemptAt, employeeName: string, prepared: PreparedRepositories): Promise<string[]> {
    if (prepared.clones.length === 0 || this.provider === null) return [];
    const ids: SandboxIds = { orbitId: at.orbitId, employeeId: at.employeeId, sandboxId: at.sandboxId };
    let answers: RepositoryCloned[];
    try {
      answers = await this.provider.cloneRepositories(ids, at.assignmentId, prepared.clones, this.committerOf(at.employeeId, employeeName));
    } catch (err) {
      return [`- No clone could be made in your work tree (${messageOf(err)}): each repository is still mounted read-only at /repos/<name>.git -- clone it yourself (\`git clone /repos/<name>.git /work/repos/<name>\`).`];
    }
    const lines: string[] = [];
    for (const a of answers) {
      // What the clone was made from, as it was made (a promotion may have moved the line since it was pinned).
      if (a.cloned && a.head !== null) await this.db.query("UPDATE workforce.assignment_repositories SET local_revision = $5, upstream_revision = COALESCE($6, upstream_revision) WHERE account_id = $1 AND assignment_id = $2 AND employee_id = $3 AND leaf = $4", [at.orbitId, at.assignmentId, at.employeeId, a.leaf, a.head, a.upstream]);
      if (!a.cloned && a.reason !== null) lines.push(`- /work/repos/${a.leaf}: no clone could be made (${a.reason.slice(0, 200)}) -- clone /repos/${a.leaf}.git yourself.`);
    }
    return lines;
  }

  // (0.9.0) What the assignment is pinned to moves with it: a later attempt is told where the copy stands now.
  async refresh(work: { orbitId: string; employeeId: string; assignmentId: string; runId: string }, repositoryId: string, branch: string): Promise<{ leaf: string; upstream: string } | null> {
    const { orbitId, employeeId, assignmentId } = work;
    const row = await this.db.one(
      `SELECT r.*, ar.leaf AS pinned_leaf, s.id AS sandbox FROM workforce.employee_repositories r
         JOIN workforce.assignment_repositories ar ON ar.account_id = r.account_id AND ar.managed_id = r.id AND ar.assignment_id = $5 AND ar.outcome IS NULL
         JOIN workforce.sandboxes s ON s.account_id = r.account_id AND s.employee_id = r.employee_id AND s.state = 'READY'
        WHERE r.account_id = $1 AND r.employee_id = $2 AND r.repository_id = $3 AND r.branch = $4`,
      [orbitId, employeeId, repositoryId, branch, assignmentId],
    );
    if (row === null) return null;
    const held = this.heldOf(await this.access.ofEmployee(orbitId, employeeId), repositoryId);
    if (held === null || !readable(held.access) || !branchAllowed(held.access, branch)) return null;
    const { line, note, busy, refused: not } = await this.syncLine(systemCtx(orbitId, `run:${work.runId}`), { orbitId, employeeId, sandboxId: String(row.sandbox) }, lineOf(row), held, WAIT_MS, assignmentId);
    if (note !== null || busy || not || line.upstream === null) return null;
    await this.db.query("UPDATE workforce.assignment_repositories SET upstream_revision = $4 WHERE account_id = $1 AND assignment_id = $2 AND managed_id = $3 AND outcome IS NULL", [orbitId, assignmentId, line.id, line.upstream]);
    return { leaf: String(row.pinned_leaf), upstream: line.upstream };
  }

  async promoteAccepted(orbitId: string, employeeId: string, sandboxId: string, assignmentId: string): Promise<void> {
    const provider = this.provider;
    if (provider === null) return;
    const rows = await this.db.query(
      `SELECT ar.managed_id, ar.leaf, a.mission_id FROM workforce.assignment_repositories ar
         JOIN workforce.assignments a ON a.account_id = ar.account_id AND a.id = ar.assignment_id
        WHERE ar.account_id = $1 AND ar.assignment_id = $2 AND ar.employee_id = $3 AND ar.outcome IS NULL ORDER BY ar.leaf`,
      [orbitId, assignmentId, employeeId],
    );
    if (rows.length === 0) return;
    const handoff = await this.db.one("SELECT id FROM workforce.handoffs WHERE account_id = $1 AND assignment_id = $2 AND status = 'accepted' ORDER BY revision DESC LIMIT 1", [orbitId, assignmentId]);
    const e = await this.db.one("SELECT name FROM workforce.employees WHERE account_id = $1 AND id = $2", [orbitId, employeeId]);
    const ctx = systemCtx(orbitId, `assignment:${assignmentId}`);
    const ids: SandboxIds = { orbitId, employeeId, sandboxId };
    const work = { assignmentId, handoffId: handoff === null ? null : String(handoff.id), committer: this.committerOf(employeeId, String(e?.name ?? "")) };
    try {
      for (const r of rows) await this.promoteOne(ctx, ids, { ...work, missionId: String(r.mission_id) }, String(r.managed_id), String(r.leaf), provider);
    } finally {
      await this.measure(orbitId, employeeId);
    }
  }

  async notPromoted(orbitId: string, employeeId: string, assignmentId: string, why: string): Promise<void> {
    await this.db.query("UPDATE workforce.assignment_repositories SET outcome = 'not_promoted', reason = $4, decided_at = now() WHERE account_id = $1 AND assignment_id = $2 AND employee_id = $3 AND outcome IS NULL", [orbitId, assignmentId, employeeId, why.slice(0, 1000)]);
  }

  // ---- a person's look, sync and removal ---------------------------------------------------------------------------------

  // GET /api/employees/:id/repositories
  async list(actor: Actor, employeeId: string): Promise<EmployeeRepositories> {
    const orbitId = actor.command.orbitId;
    await this.employeeFound(orbitId, employeeId);
    await this.governance.authorize(actor, "employee.repositories.read", employeeId, { employee: employeeId });
    const view = await this.view(orbitId, employeeId);
    await this.audit.record(actor.governance, { type: "office.repositories.read", outcome: "done", data: { employeeId, count: view.repositories.length } });
    return view;
  }

  // POST /api/employees/:id/repositories/:repoId/sync -- every line of the repository the employee holds, synced with its
  // upstream now. Refused while its employee may not read it (or has left), while another claim holds a line, and when
  // there is no copy to sync into (no sandbox ready). A sync that could not run says so on its line (lastError).
  async syncNow(actor: Actor, employeeId: string, repositoryId: string): Promise<EmployeeRepositories> {
    const orbitId = actor.command.orbitId;
    const employment = await this.employeeFound(orbitId, employeeId);
    const lines = await this.linesOfRepository(orbitId, employeeId, repositoryId);
    await this.governance.authorize(actor, "employee.repositories.sync", employeeId, { employee: employeeId });
    if (LEFT.has(employment)) throw conflictWith("employee_left", "The employee has left the office: its repositories are kept as they were, never synced.");
    if (this.provider === null) throw new DomainError("unavailable", "repositories_unavailable", "No sandbox provider keeps employees' repositories here.");
    const s = await this.db.one("SELECT id, state FROM workforce.sandboxes WHERE account_id = $1 AND employee_id = $2", [orbitId, employeeId]);
    if (s === null || s.state !== "READY") throw conflictWith("sandbox_unavailable", `The employee's sandbox is ${s === null ? "not there" : String(s.state)}: its repositories cannot be synced now.`);
    const resolution = await this.access.ofEmployee(orbitId, employeeId);
    const ids: SandboxIds = { orbitId, employeeId, sandboxId: String(s.id) };
    for (const found of lines) {
      const held = this.heldOf(resolution, found.repositoryId);
      if (held === null || !readable(held.access) || !branchAllowed(held.access, found.branch)) throw conflictWith("access_revoked", `The employee may no longer read ${found.branch} of this repository: it is not synced (a person removes a quarantined copy).`);
      const line = found.state === "ACCESS_REVOKED" ? ((await this.move(actor.governance, found, { kind: "restored", cloned: found.upstream !== null }, "readable again when a person synced it")) ?? found) : found;
      const r = await this.syncLine(actor.governance, ids, line, held, 0, null);
      if (r.busy) throw conflictWith("repository_busy", "Another sync, promotion or removal of this repository is in progress: try again once it has ended.");
      if (r.refused) throw conflictWith("repository_not_syncable", `This line is ${r.line.state}: it is not synced.`);
      await this.governance.recorded(actor, "employee.repositories.sync", "employee_repository", line.id, r.line.version, `${line.branch}: ${r.line.state} at ${short(r.line.upstream)}${r.note === null ? "" : ` (${r.note})`}`);
    }
    return this.view(orbitId, employeeId);
  }

  // DELETE /api/employees/:id/repositories/:repoId -- the employee's copy of the repository (every line of it) removed from
  // its volume, verified, and its rows with it: a person's only. Refused while work of an assignment holds a clone of it
  // (its outcome not decided yet) and while another claim holds a line.
  async remove(actor: Actor, employeeId: string, repositoryId: string): Promise<EmployeeRepositories> {
    assertPerson(actor, "removes an employee's managed repository");
    const orbitId = actor.command.orbitId;
    await this.employeeFound(orbitId, employeeId);
    const lines = await this.linesOfRepository(orbitId, employeeId, repositoryId);
    await this.governance.authorize(actor, "employee.repositories.remove", employeeId, { employee: employeeId });
    const provider = this.provider;
    if (provider === null) throw new DomainError("unavailable", "repositories_unavailable", "No sandbox provider keeps employees' repositories here.");
    const held: Line[] = [];
    try {
      for (const line of lines) {
        const c = await this.claim(orbitId, line.id, "removal", 0);
        if (c.kind === "gone") continue;
        if (c.kind !== "claimed") throw conflictWith("repository_busy", "Another sync or promotion of this repository is in progress: try again once it has ended.");
        held.push(c.line);
      }
      const open = await this.db.one("SELECT count(*) AS n FROM workforce.assignment_repositories WHERE account_id = $1 AND employee_id = $2 AND managed_id = ANY($3::uuid[]) AND outcome IS NULL", [orbitId, employeeId, held.map((l) => l.id)]);
      if (Number(open?.n ?? 0) > 0) throw conflictWith("repository_in_use", "Work of an assignment holds a clone of this repository: it can be removed once that work has ended.");
      const s = await this.db.one("SELECT id FROM workforce.sandboxes WHERE account_id = $1 AND employee_id = $2", [orbitId, employeeId]);
      if (s !== null) {
        const r = await provider.removeRepository({ orbitId, employeeId, sandboxId: String(s.id) }, repositoryId);
        if (!r.gone) throw conflictWith("repository_in_use", `The copy was not removed: ${r.detail.slice(0, 300)}`);
      }
    } catch (err) {
      for (const l of held) await this.settleClaim(l, {}).catch(() => undefined);
      throw err;
    }
    await this.db.tx(async () => {
      await this.audit.holdChain(orbitId);
      for (const l of held) {
        const still = await this.db.one("SELECT id FROM workforce.employee_repositories WHERE account_id = $1 AND id = $2 AND claim = $3 FOR UPDATE", [orbitId, l.id, l.claim]);
        if (still === null) continue;
        await this.db.query("DELETE FROM workforce.employee_repository_versions WHERE account_id = $1 AND managed_id = $2", [orbitId, l.id]);
        await this.db.query("DELETE FROM workforce.assignment_repositories WHERE account_id = $1 AND managed_id = $2", [orbitId, l.id]);
        await this.db.query("DELETE FROM workforce.employee_repositories WHERE account_id = $1 AND id = $2", [orbitId, l.id]);
        await this.changed(actor.governance, l, "removed", l.claimedFrom ?? l.state, null, null, "removed by a person: its bytes and its record");
        await this.governance.recorded(actor, "employee.repositories.remove", "employee_repository", l.id, l.version, `${l.branch} (${l.claimedFrom ?? l.state})`);
      }
    });
    await this.measure(orbitId, employeeId);
    return this.view(orbitId, employeeId);
  }

  // ---- bringing one repository into an attempt ---------------------------------------------------------------------------

  // The repository handed to the attempt (null), or why it is not (said to its employee).
  private async bringIn(at: AttemptAt, r: AttemptRepository, resolution: EmployeeAccessResolution | null, pinned: Map<string, Pinned>, used: Set<string>, out: PreparedRepositories, told: string[]): Promise<string | null> {
    if (resolution === null || !resolution.holder.active) return "you may not use repositories now";
    const held = this.heldOf(resolution, r.repositoryId);
    if (held === null || !readable(held.access)) return "you may no longer read it";
    if (out.mounts.some((m) => m.id === r.repositoryId)) return "it is brought in once, at one branch";
    const branch = r.branch ?? held.entry.defaultBranch ?? (await this.mirror.defaultBranchOf(held.entry.source, held.entry.externalId));
    if (branch === null) return "the mission names no branch of it, and its source names no default branch";
    if (!branchAllowed(held.access, branch)) return `you may not read its branch ${branch}`;
    const ctx = systemCtx(at.orbitId, `run:${at.runId}`);
    let line = await this.ensureLine(at, r.repositoryId, branch);
    if (line.state === "ACCESS_REVOKED") line = (await this.move(ctx, line, { kind: "restored", cloned: line.upstream !== null }, "readable again when an attempt started", at.assignmentId)) ?? line;
    if (line.claimedFor === "removal") return "a person is removing its copy";
    const pin = pinned.get(line.id);
    let note: string | null = null;
    let leaf: string;
    let upstream: string | null;
    let local: string | null;
    if (pin !== undefined && pin.outcome !== "not_promoted") {
      // A later attempt of the assignment: the revision its first one was given, kept (its clone is in the work tree).
      if (!usable(line.state, line.upstream !== null)) return whyNot(line, null);
      ({ leaf, upstream, local } = pin);
    } else {
      const synced = await this.syncLine(ctx, { orbitId: at.orbitId, employeeId: at.employeeId, sandboxId: at.sandboxId }, line, held, WAIT_MS, at.assignmentId);
      line = synced.line;
      note = synced.note;
      if (!usable(line.state, line.upstream !== null) || line.claimedFor === "removal") return whyNot(line, note);
      leaf = pin?.leaf ?? leafOf(r.name, used);
      upstream = line.upstream;
      local = line.local;
      // Pinned for the assignment (a clone that went with a workspace that was not accepted is pinned anew).
      await this.db.query(
        `INSERT INTO workforce.assignment_repositories (account_id, assignment_id, managed_id, employee_id, leaf, branch, upstream_revision, local_revision, cloned_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, now())
         ON CONFLICT (account_id, assignment_id, managed_id) DO UPDATE SET upstream_revision = excluded.upstream_revision, local_revision = excluded.local_revision, cloned_at = excluded.cloned_at, outcome = NULL, reason = NULL, decided_at = NULL`,
        [at.orbitId, at.assignmentId, line.id, at.employeeId, leaf, line.branch, upstream, local],
      );
    }
    const aside = await this.asideOf(at.orbitId, line.id);
    out.mounts.push({ id: line.repositoryId, leaf });
    out.inputs.push({ name: `repos/${leaf}`, storePath: `${REPO_MOUNT_PREFIX}${line.repositoryId}/${leaf}`, repositoryId: line.repositoryId, branch: line.branch });
    out.clones.push({ id: line.repositoryId, leaf, branch: line.branch });
    const where = lineNote({ state: line.state, branch: line.branch, ahead: line.ahead, behind: line.behind, waiting: aside.length });
    told.push(`- /work/repos/${leaf}: ${r.fullName} at ${line.branch} -- upstream ${short(upstream)}, your local line ${short(local)}: ${where}${note === null ? "" : `. ${note}`}.`);
    for (const w of aside.slice(0, ASIDE_TOLD)) told.push(`  - accepted work kept aside: \`git fetch managed refs/orbit/accepted/${w.assignmentId}\` (commit ${short(w.commit)})`);
    return null;
  }

  // The line of the employee's copy of a repository at a branch, made (NOT_CLONED) the first time work brings it in.
  private async ensureLine(at: AttemptAt, repositoryId: string, branch: string): Promise<Line> {
    await this.db.query(
      `INSERT INTO workforce.employee_repositories (id, account_id, employee_id, repository_id, branch, state, created_by, first_assignment_id, created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, 'NOT_CLONED', $6, $7, now(), now()) ON CONFLICT (account_id, employee_id, repository_id, branch) DO NOTHING`,
      [randomUUID(), at.orbitId, at.employeeId, repositoryId, branch, `run:${at.runId}`, at.assignmentId],
    );
    const r = await this.db.one("SELECT * FROM workforce.employee_repositories WHERE account_id = $1 AND employee_id = $2 AND repository_id = $3 AND branch = $4", [at.orbitId, at.employeeId, repositoryId, branch]);
    if (r === null) throw new Error("its line could not be made");
    return lineOf(r);
  }

  // ---- a sync ------------------------------------------------------------------------------------------------------------

  // The line synced from its upstream: claimed (waiting `waitMs` for a claim another holds), the branch fetched into the
  // control plane's mirror, what the copy lacks packed and handed to the sandbox provider, and its answer settled.
  private async syncLine(ctx: GovernanceContext, ids: SandboxIds, line: Line, held: RepositoryAccess, waitMs: number, assignmentId: string | null): Promise<SyncResult> {
    const provider = this.provider;
    if (provider === null) return { line, note: "no sandbox provider keeps it", busy: false, refused: true };
    const c = await this.claim(line.orbitId, line.id, "sync", waitMs);
    if (c.kind === "gone") throw new Error("its line is gone");
    if (c.kind === "busy") return { line: c.line, note: "it was being changed by other work, and is handed over as it was", busy: true, refused: false };
    if (c.kind === "refused") return { line: c.line, note: null, busy: false, refused: true };
    const claimed = c.line;
    const entry = { id: held.entry.id, source: held.entry.source, externalId: held.entry.externalId };
    const max = this.settings.transferMiB * MiB;
    try {
      // A copy holding accepted work of its own needs the upstream's history to reach the revision that work stands on.
      const keeps = claimed.local !== null && claimed.local !== claimed.upstream;
      const taken = await this.mirror.take(line.orbitId, entry, line.branch, claimed.upstream, keeps, this.settings.depth, max);
      if (!taken.fetched) return await this.notSynced(ctx, claimed, `its upstream could not be fetched (${taken.reason})`, assignmentId);
      let packed = taken.packed;
      if (!packed.ok) return await this.notSynced(ctx, claimed, packed.reason, assignmentId);
      let answer = await provider.syncRepository(ids, entry.id, line.branch, this.settings.quotaMiB, packed.transfer);
      if (!answer.synced && answer.refusal === "disconnected" && claimed.upstream !== null) {
        // The copy does not hold what Orbit last recorded of it: what the mirror holds is sent whole, once.
        packed = await this.mirror.whole(line.orbitId, entry.id, taken.tip, max);
        if (!packed.ok) return await this.notSynced(ctx, claimed, packed.reason, assignmentId);
        answer = await provider.syncRepository(ids, entry.id, line.branch, this.settings.quotaMiB, packed.transfer);
      }
      if (answer.synced) return { line: await this.synced(ctx, claimed, answer, held, assignmentId), note: null, busy: false, refused: false };
      return await this.syncRefused(ctx, claimed, answer, assignmentId);
    } catch (err) {
      return this.notSynced(ctx, claimed, `its copy could not be asked (${messageOf(err)})`, assignmentId);
    }
  }

  // The sync's answer, settled: where the copy's two lines stand now, what the employee was let do when it was synced.
  private async synced(ctx: GovernanceContext, claimed: Line, answer: Extract<RepositorySynced, { synced: true }>, held: RepositoryAccess, assignmentId: string | null): Promise<Line> {
    const aside = await this.asideOf(claimed.orbitId, claimed.id);
    const state = nextState(claimed.state, { kind: "synced", state: aside.length > 0 ? "CONFLICTED" : answer.state }) ?? answer.state;
    const at = new Date().toISOString();
    const after = await this.db.tx(async () => {
      await this.audit.holdChain(claimed.orbitId);
      const s = await this.settleClaim(claimed, {
        state,
        upstream_revision: answer.upstream,
        local_revision: answer.local,
        ahead: answer.ahead,
        behind: answer.behind,
        shallow: answer.shallow > 0,
        storage_bytes: answer.bytes,
        authorized_mode: writable(held.access) ? "READ_WRITE" : "READ_ONLY",
        authorized_branches: held.access.branches.map((l) => l.join(",")),
        authorized_at: at,
        last_synced_at: at,
        last_error: null,
      });
      const before = claimed.claimedFrom ?? claimed.state;
      if (s.settled && (answer.created || answer.transferred || state !== before)) await this.changed(ctx, s.line, answer.created || before === "NOT_CLONED" ? "cloned" : "synced", before, s.line, assignmentId, answer.transferred ? "the upstream's new commits taken in" : "synced");
      return s.line;
    });
    await this.measure(claimed.orbitId, claimed.employeeId);
    return after;
  }

  // A sync the copy refused: an archived employee's (frozen) is archived; one with no room keeps the copy as it was (a
  // first one with nothing to keep has FAILED); anything else has FAILED, said why.
  private async syncRefused(ctx: GovernanceContext, claimed: Line, answer: Extract<RepositorySynced, { synced: false }>, assignmentId: string | null): Promise<SyncResult> {
    const why = `its copy refused it (${answer.refusal}): ${answer.reason}`.slice(0, 1000);
    if (answer.refusal === "frozen") {
      const s = await this.settleClaim(claimed, { state: "ARCHIVED", last_error: why });
      if (s.settled) await this.changed(ctx, s.line, "archived", claimed.claimedFrom ?? claimed.state, s.line, assignmentId, why);
      return { line: s.line, note: why, busy: false, refused: false };
    }
    if (answer.refusal === "quota") return this.notSynced(ctx, claimed, `the employee's repositories area has no room for it (${answer.reason})`, assignmentId);
    return this.failed(ctx, claimed, why, assignmentId);
  }

  // A sync that took nothing in: the copy as it was -- back to the state it was claimed from, said why; a first one, with
  // no copy to fall back on, has FAILED.
  private async notSynced(ctx: GovernanceContext, claimed: Line, why: string, assignmentId: string | null): Promise<SyncResult> {
    const back = claimed.claimedFrom;
    if (back === null || back === "NOT_CLONED") return this.failed(ctx, claimed, why, assignmentId);
    const state = nextState(claimed.state, { kind: "unsynced", back }) ?? back;
    const s = await this.settleClaim(claimed, { state, last_error: why.slice(0, 1000) });
    return { line: s.line, note: `${why}: it is handed over as it was last synced`, busy: false, refused: false };
  }

  private async failed(ctx: GovernanceContext, claimed: Line, why: string, assignmentId: string | null): Promise<SyncResult> {
    const state = nextState(claimed.state, { kind: "sync_failed" }) ?? "FAILED";
    const after = await this.db.tx(async () => {
      await this.audit.holdChain(claimed.orbitId);
      const s = await this.settleClaim(claimed, { state, last_error: why.slice(0, 1000) });
      if (s.settled) await this.changed(ctx, s.line, "failed", claimed.claimedFrom ?? claimed.state, s.line, assignmentId, why);
      return s.line;
    });
    return { line: after, note: why, busy: false, refused: false };
  }

  // ---- a promotion -------------------------------------------------------------------------------------------------------

  private async promoteOne(ctx: GovernanceContext, ids: SandboxIds, work: { assignmentId: string; missionId: string; handoffId: string | null; committer: { name: string; email: string } }, managedId: string, leaf: string, provider: SandboxProvider): Promise<void> {
    const c = await this.claim(ids.orbitId, managedId, "promotion", WAIT_MS);
    if (c.kind === "gone") return this.decide(ids.orbitId, work.assignmentId, managedId, "not_promoted", "its managed copy is gone");
    if (c.kind === "refused") return this.decide(ids.orbitId, work.assignmentId, managedId, "not_promoted", notPromotable(c.line));
    if (c.kind === "busy") throw new Error(`its managed copy of ${c.line.branch} is held by another ${c.line.claimedFor ?? "claim"}: it is asked again`);
    const claimed = c.line;
    // Decided meanwhile (another ask of the same publish settled it): nothing more.
    const open = await this.db.one("SELECT outcome FROM workforce.assignment_repositories WHERE account_id = $1 AND assignment_id = $2 AND managed_id = $3", [ids.orbitId, work.assignmentId, managedId]);
    if (open === null || open.outcome !== null) {
      await this.settleClaim(claimed, {});
      return;
    }
    const version = Number((await this.db.one("SELECT COALESCE(MAX(version), 0) + 1 AS v FROM workforce.employee_repository_versions WHERE account_id = $1 AND employee_id = $2 AND repository_id = $3", [ids.orbitId, ids.employeeId, claimed.repositoryId]))?.v ?? 1);
    const waiting = (await this.asideOf(ids.orbitId, managedId)).map((w) => w.commit);
    // A promotion that was not settled lets its claim go (the copy answers the same work again as `already`): the next try
    // asks again at once, never after the claim has gone stale.
    try {
      const answer = await provider.promoteRepository(ids, work.assignmentId, { id: claimed.repositoryId, leaf, branch: claimed.branch, version, waiting }, work.committer);
      await this.settlePromotion(ctx, claimed, work, version, answer);
    } catch (err) {
      await this.settleClaim(claimed, {}).catch(() => undefined);
      throw err;
    }
  }

  // The promotion's answer, settled in one transaction: its outcome on the assignment's clone, the version it made (and
  // the accepted work kept aside the local line holds now), and where the line stands -- the last only while the claim is
  // still the one it was asked for (a version and an outcome are facts of the copy, kept whatever moved the line since).
  private async settlePromotion(ctx: GovernanceContext, claimed: Line, work: { assignmentId: string; missionId: string; handoffId: string | null }, version: number, answer: RepositoryPromoted): Promise<void> {
    const orbitId = claimed.orbitId;
    await this.db.tx(async () => {
      await this.audit.holdChain(orbitId);
      const row = await this.db.one("SELECT outcome FROM workforce.assignment_repositories WHERE account_id = $1 AND assignment_id = $2 AND managed_id = $3 FOR UPDATE", [orbitId, work.assignmentId, claimed.id]);
      if (row === null || row.outcome !== null) {
        await this.settleClaim(claimed, {});
        return;
      }
      if (answer.refusal !== null) {
        await this.decide(orbitId, work.assignmentId, claimed.id, "not_promoted", `its copy refused the work (${answer.refusal}): ${answer.reason}`);
        await this.settleClaim(claimed, {});
        return;
      }
      if (answer.how === "nothing" || answer.commit === null) {
        await this.decide(orbitId, work.assignmentId, claimed.id, "nothing", answer.reason ?? "no commit beyond the copy's local line");
        await this.settleClaim(claimed, await this.factsOf(claimed, answer));
        return;
      }
      const at = new Date().toISOString();
      await this.db.query(
        `INSERT INTO workforce.employee_repository_versions (account_id, managed_id, employee_id, repository_id, version, assignment_id, mission_id, handoff_id, commit_id, previous, local_after, upstream, how, settled, at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15) ON CONFLICT (account_id, managed_id, assignment_id) DO NOTHING`,
        [orbitId, claimed.id, claimed.employeeId, claimed.repositoryId, version, work.assignmentId, work.missionId, work.handoffId, answer.commit, answer.previous, answer.local, answer.upstream, answer.how, answer.how !== "conflicted", at],
      );
      if (answer.settled.length > 0) await this.db.query("UPDATE workforce.employee_repository_versions SET settled = true WHERE account_id = $1 AND managed_id = $2 AND NOT settled AND commit_id = ANY($3::text[])", [orbitId, claimed.id, answer.settled]);
      const conflicted = answer.how === "conflicted";
      await this.decide(orbitId, work.assignmentId, claimed.id, conflicted ? "conflicted" : "promoted", conflicted ? "it does not merge cleanly into the copy's local line: kept aside, the line untouched" : null);
      const s = await this.settleClaim(claimed, await this.factsOf(claimed, answer));
      await this.changed(ctx, s.line, conflicted ? "conflicted" : "promoted", claimed.state, s.line, work.assignmentId, `accepted work: ${answer.how} (version ${version}, commit ${short(answer.commit)})`);
    });
  }

  // Where the line stands after a promotion: as the copy answers, CONFLICTED while accepted work is kept aside.
  private async factsOf(claimed: Line, answer: Extract<RepositoryPromoted, { refusal: null }>): Promise<Record<string, Param>> {
    const aside = await this.asideOf(claimed.orbitId, claimed.id);
    const state = nextState(claimed.state, { kind: "promoted", state: aside.length > 0 || answer.how === "conflicted" ? "CONFLICTED" : answer.state }) ?? claimed.state;
    return { state, local_revision: answer.local, upstream_revision: answer.upstream ?? claimed.upstream, ahead: answer.ahead, behind: answer.behind, storage_bytes: answer.bytes };
  }

  private async decide(orbitId: string, assignmentId: string, managedId: string, outcome: "promoted" | "conflicted" | "nothing" | "not_promoted", reason: string | null): Promise<void> {
    await this.db.query("UPDATE workforce.assignment_repositories SET outcome = $4, reason = $5, decided_at = now() WHERE account_id = $1 AND assignment_id = $2 AND managed_id = $3 AND outcome IS NULL", [orbitId, assignmentId, managedId, outcome, reason === null ? null : reason.slice(0, 1000)]);
  }

  // ---- claims ------------------------------------------------------------------------------------------------------------

  // A claim on the line for one thing, taken by a guarded update (the state a sync moves it to; a promotion and a removal
  // keep it); one another holds is waited for up to `waitMs`, and one nobody settled in time is taken back first.
  private async claim(orbitId: string, lineId: string, purpose: ClaimFor, waitMs: number): Promise<Claimed> {
    const deadline = Date.now() + waitMs;
    for (;;) {
      const line = await this.lineById(orbitId, lineId);
      if (line === null) return { kind: "gone" };
      if (line.claim !== null && this.isStale(line) && (await this.takeBack(line))) continue;
      if (line.claim === null) {
        const next = purpose === "sync" ? nextState(line.state, { kind: "sync" }) : purpose === "promotion" ? (promotable(line.state) ? line.state : null) : line.state;
        if (next === null) return { kind: "refused", line };
        const r = await this.db.one(
          `UPDATE workforce.employee_repositories SET state = $4, claim = $5, claimed_at = now(), claimed_for = $6, claimed_from = state, version = version + 1, updated_at = now()
            WHERE account_id = $1 AND id = $2 AND version = $3 AND claim IS NULL RETURNING *`,
          [orbitId, lineId, line.version, next, randomUUID(), purpose],
        );
        if (r !== null) return { kind: "claimed", line: lineOf(r) };
        continue;
      }
      if (Date.now() >= deadline) return { kind: "busy", line };
      await sleep(POLL_MS);
    }
  }

  // The line's claim settled: the columns given set and the claim cleared -- only while it is still the claim that was
  // asked for. The line as it is after (read again when the claim was lost).
  private async settleClaim(line: Line, set: Readonly<Record<string, Param>>): Promise<{ line: Line; settled: boolean }> {
    const columns = Object.keys(set);
    const assigned = columns.map((c, i) => `${c} = $${i + 4}, `).join("");
    const r = await this.db.one(
      `UPDATE workforce.employee_repositories SET ${assigned}claim = NULL, claimed_at = NULL, claimed_for = NULL, claimed_from = NULL, version = version + 1, updated_at = now()
        WHERE account_id = $1 AND id = $2 AND claim = $3 RETURNING *`,
      [line.orbitId, line.id, line.claim, ...columns.map((c) => set[c] as Param)],
    );
    if (r !== null) return { line: lineOf(r), settled: true };
    return { line: (await this.lineById(line.orbitId, line.id)) ?? line, settled: false };
  }

  private isStale(line: Line): boolean {
    return line.claimedAt !== null && Date.parse(line.claimedAt) < Date.now() - CLAIM_STALE_MINUTES * 60_000;
  }

  // A claim nobody settled, taken back (guarded by the database's own clock): a sync's line goes back to where it can be
  // synced again; a promotion's and a removal's keep their state.
  private async takeBack(line: Line): Promise<boolean> {
    const state = line.claimedFor === "sync" ? (nextState(line.state, { kind: "cut_short", cloned: line.upstream !== null }) ?? line.state) : line.state;
    const after = await this.db.tx(async () => {
      await this.audit.holdChain(line.orbitId);
      const r = await this.db.one(
        `UPDATE workforce.employee_repositories SET state = $4, claim = NULL, claimed_at = NULL, claimed_for = NULL, claimed_from = NULL, version = version + 1, updated_at = now()
          WHERE account_id = $1 AND id = $2 AND claim = $3 AND claimed_at < now() - interval '${CLAIM_STALE_MINUTES} minutes' RETURNING *`,
        [line.orbitId, line.id, line.claim, state],
      );
      if (r === null) return null;
      const taken = lineOf(r);
      if (state !== line.state) await this.changed(systemCtx(line.orbitId, `repository:${line.id}`), taken, "cut_short", line.state, taken, null, `a ${line.claimedFor ?? "claim"} nobody settled in ${CLAIM_STALE_MINUTES} minutes was taken back`);
      return taken;
    });
    if (after !== null) this.logger.warn(`A ${line.claimedFor ?? "claim"} of managed repository line ${line.id} nobody settled was taken back.`);
    return after !== null;
  }

  // ---- access and lifecycle ----------------------------------------------------------------------------------------------

  // A move the line's state allows (revoked, restored, stale), recorded -- guarded by the version read (null: it does not
  // apply, or the line moved meanwhile). A sync's or a promotion's claim goes with it (what it answers settles nothing
  // now); a person's removal keeps its own.
  private async move(ctx: GovernanceContext, line: Line, move: RepositoryMove, cause: string, assignmentId: string | null = null): Promise<Line | null> {
    const to = nextState(line.state, move);
    if (to === null) return null;
    return this.db.tx(async () => {
      await this.audit.holdChain(line.orbitId);
      const r = await this.db.one(
        `UPDATE workforce.employee_repositories
            SET state = $4,
                claim = CASE WHEN claimed_for = 'removal' THEN claim END, claimed_at = CASE WHEN claimed_for = 'removal' THEN claimed_at END,
                claimed_from = CASE WHEN claimed_for = 'removal' THEN claimed_from END, claimed_for = CASE WHEN claimed_for = 'removal' THEN claimed_for END,
                version = version + 1, updated_at = now()
          WHERE account_id = $1 AND id = $2 AND version = $3 RETURNING *`,
        [line.orbitId, line.id, line.version, to],
      );
      if (r === null) return null;
      const after = lineOf(r);
      await this.changed(ctx, after, move.kind, line.state, after, assignmentId, cause);
      return after;
    });
  }

  // Every line of the account held to what its employee may read now -- or, when a change names one employee, its own
  // lines and those of the temporary assistants it engaged: an assistant holds at most what its lead holds, so what moves
  // the lead's access moves theirs (the live attempts AccessWatch stops are chosen the same way: RunRepository.liveOf).
  private async revalidate(orbitId: string, employeeId: string | null, cause: string): Promise<void> {
    if (employeeId !== null && !isWorkforceId(employeeId)) return;
    const employees = (
      await this.db.query(
        `SELECT DISTINCT employee_id FROM workforce.employee_repositories
          WHERE account_id = $1 AND state <> 'ARCHIVED'
            AND ($2::uuid IS NULL OR employee_id = $2 OR employee_id IN (SELECT e.id FROM workforce.employees e WHERE e.account_id = $1 AND e.engaged_by = $2))
          ORDER BY employee_id`,
        [orbitId, employeeId],
      )
    ).map((r) => String(r.employee_id));
    for (const id of employees) await this.revalidateEmployee(orbitId, id, cause);
  }

  private async revalidateEmployee(orbitId: string, employeeId: string, cause: string): Promise<void> {
    if (!isWorkforceId(employeeId)) return;
    const e = await this.db.one("SELECT employment FROM workforce.employees WHERE account_id = $1 AND id = $2", [orbitId, employeeId]);
    if (e === null) return;
    if (LEFT.has(String(e.employment))) return this.archiveAll(orbitId, employeeId, `its employee was ${String(e.employment)}`, false);
    const lines = (await this.db.query("SELECT * FROM workforce.employee_repositories WHERE account_id = $1 AND employee_id = $2 AND state <> 'ARCHIVED' ORDER BY id", [orbitId, employeeId])).map(lineOf);
    if (lines.length === 0) return;
    // What its configuration lets it hold: a suspension takes nothing away for good (it starts no attempt meanwhile).
    const resolution = await this.access.ofEmployee(orbitId, employeeId, true);
    const ctx = systemCtx(orbitId, `access:${employeeId}`);
    for (const first of lines) {
      const held = this.heldOf(resolution, first.repositoryId);
      const allowed = held !== null && readable(held.access) && branchAllowed(held.access, first.branch);
      // Read again when it moved meanwhile (a sync settled, a claim taken): a few times, then the next check.
      for (let n = 0, line: Line | null = first; n < 3 && line !== null; n += 1) {
        if (line.state === "ARCHIVED" || allowed === (line.state !== "ACCESS_REVOKED")) break;
        const move: RepositoryMove = allowed ? { kind: "restored", cloned: line.upstream !== null } : { kind: "revoked" };
        if ((await this.move(ctx, line, move, cause)) !== null) break;
        line = await this.lineById(orbitId, line.id);
      }
    }
  }

  // An employee that left the office: each of its lines ARCHIVED (nothing moves one after), a claim on it let go but a
  // person's removal; `gone` -- its sandbox was deleted, and every copy with it.
  private async archiveAll(orbitId: string, employeeId: string, cause: string, gone: boolean): Promise<void> {
    const ctx = systemCtx(orbitId, `employee:${employeeId}`);
    await this.db.tx(async () => {
      await this.audit.holdChain(orbitId);
      const rows = await this.db.query(
        `UPDATE workforce.employee_repositories er
            SET state = 'ARCHIVED', storage_bytes = CASE WHEN $3 THEN 0 ELSE er.storage_bytes END, last_error = CASE WHEN $3 THEN $4 ELSE er.last_error END,
                claim = CASE WHEN er.claimed_for = 'removal' THEN er.claim END, claimed_at = CASE WHEN er.claimed_for = 'removal' THEN er.claimed_at END,
                claimed_from = CASE WHEN er.claimed_for = 'removal' THEN er.claimed_from END, claimed_for = CASE WHEN er.claimed_for = 'removal' THEN er.claimed_for END,
                version = er.version + 1, updated_at = now()
           FROM (SELECT id, state AS before FROM workforce.employee_repositories
                  WHERE account_id = $1 AND employee_id = $2 AND (state <> 'ARCHIVED' OR ($3 AND storage_bytes <> 0)) ORDER BY id FOR UPDATE) b
          WHERE er.account_id = $1 AND er.id = b.id RETURNING er.*, b.before`,
        [orbitId, employeeId, gone, "the copy went with its employee's sandbox"],
      );
      for (const r of rows) {
        const after = lineOf(r);
        await this.changed(ctx, after, gone ? "deleted" : "archived", String(r.before) as ManagedRepositoryState, after, null, cause);
      }
    });
    if (gone) await this.measure(orbitId, employeeId);
  }

  private async lifecycle(e: IntegrationEvent): Promise<void> {
    if (e.type === "EmployeeEmploymentChanged") {
      const employment = e.payload.employment;
      if (typeof employment === "string" && LEFT.has(employment)) await this.archiveAll(e.accountId, e.aggregateId, `its employee was ${employment}`, false);
      return;
    }
    const employeeId = e.payload.employeeId;
    if (e.type === "SandboxDeleted" && typeof employeeId === "string" && isWorkforceId(employeeId)) await this.archiveAll(e.accountId, employeeId, "its employee's sandbox was deleted", true);
  }

  // Claims nobody settled taken back, and every line held to its employee's access again (what no hook said).
  private async heartbeat(): Promise<void> {
    try {
      const stale = (await this.db.query(`SELECT * FROM workforce.employee_repositories WHERE claim IS NOT NULL AND claimed_at < now() - interval '${CLAIM_STALE_MINUTES} minutes' AND ${notDeleting("employee_repositories.account_id")} ORDER BY claimed_at LIMIT 100`)).map(lineOf);
      for (const line of stale) await this.takeBack(line);
      for (const r of await this.db.query(`SELECT DISTINCT account_id FROM workforce.employee_repositories WHERE state <> 'ARCHIVED' AND ${notDeleting("employee_repositories.account_id")}`)) await this.revalidate(String(r.account_id), null, "heartbeat");
    } catch (err) {
      this.logger.warn(`The managed repositories' heartbeat failed: ${messageOf(err)}`);
    }
  }

  // ---- reads -------------------------------------------------------------------------------------------------------------

  private async view(orbitId: string, employeeId: string): Promise<EmployeeRepositories> {
    const rows = await this.db.query(
      `SELECT er.*, c.source, c.full_name FROM workforce.employee_repositories er
         JOIN workforce.repository_catalog c ON c.account_id = er.account_id AND c.id = er.repository_id
        WHERE er.account_id = $1 AND er.employee_id = $2 ORDER BY lower(c.full_name), er.branch, er.id`,
      [orbitId, employeeId],
    );
    const versions = await this.db.query(
      `SELECT * FROM (SELECT v.*, row_number() OVER (PARTITION BY v.managed_id ORDER BY v.version DESC) AS k
                        FROM workforce.employee_repository_versions v WHERE v.account_id = $1 AND v.employee_id = $2) x
        WHERE k <= ${VERSIONS_SHOWN} ORDER BY managed_id, version DESC`,
      [orbitId, employeeId],
    );
    const byLine = new Map<string, ManagedRepositoryVersion[]>();
    for (const v of versions) byLine.set(String(v.managed_id), [...(byLine.get(String(v.managed_id)) ?? []), versionOf(v)]);
    // One copy per repository holds every line of it: what it takes is its newest line's word.
    const newest = new Map<string, Line>();
    const repositories: ManagedRepository[] = rows.map((r) => {
      const l = lineOf(r);
      const was = newest.get(l.repositoryId);
      if (was === undefined || l.updatedAt > was.updatedAt) newest.set(l.repositoryId, l);
      return {
        id: l.id,
        employeeId: l.employeeId,
        repositoryId: l.repositoryId,
        source: r.source === "azure" ? "azure" : "github",
        fullName: String(r.full_name),
        branch: l.branch,
        state: l.state,
        upstreamRevision: l.upstream,
        localRevision: l.local,
        ahead: l.ahead,
        behind: l.behind,
        shallow: l.shallow,
        storageBytes: l.bytes,
        authorization: { mode: l.authorizedMode, branches: l.authorizedBranches, at: l.authorizedAt },
        lastSyncedAt: l.lastSyncedAt,
        lastError: l.lastError,
        provenance: { createdBy: l.createdBy, firstAssignmentId: l.firstAssignmentId, createdAt: l.createdAt },
        versions: byLine.get(l.id) ?? [],
        version: l.version,
      };
    });
    const usedBytes = rows.length === 0 ? null : [...newest.values()].reduce((n, l) => n + l.bytes, 0);
    return { employeeId, quotaMiB: this.settings.quotaMiB, usedBytes, repositories };
  }

  private async lineById(orbitId: string, id: string): Promise<Line | null> {
    const r = await this.db.one("SELECT * FROM workforce.employee_repositories WHERE account_id = $1 AND id = $2", [orbitId, id]);
    return r === null ? null : lineOf(r);
  }

  private async pinnedOf(at: AttemptAt): Promise<Map<string, Pinned>> {
    const rows = await this.db.query("SELECT managed_id, leaf, upstream_revision, local_revision, outcome FROM workforce.assignment_repositories WHERE account_id = $1 AND assignment_id = $2 AND employee_id = $3", [at.orbitId, at.assignmentId, at.employeeId]);
    return new Map(rows.map((r) => [String(r.managed_id), { leaf: String(r.leaf), upstream: shaOrNull(r.upstream_revision), local: shaOrNull(r.local_revision), outcome: textOrNull(r.outcome) }]));
  }

  // Accepted work an earlier promotion could not merge into the line, oldest first.
  private async asideOf(orbitId: string, lineId: string): Promise<Aside[]> {
    const rows = await this.db.query(`SELECT assignment_id, commit_id FROM workforce.employee_repository_versions WHERE account_id = $1 AND managed_id = $2 AND NOT settled ORDER BY version LIMIT ${REPOSITORY_LIMITS.waiting}`, [orbitId, lineId]);
    return rows.map((r) => ({ assignmentId: String(r.assignment_id), commit: String(r.commit_id) }));
  }

  private heldOf(resolution: EmployeeAccessResolution | null, repositoryId: string): RepositoryAccess | null {
    return resolution?.map.repositories.find((x) => x.entry.id === repositoryId) ?? null;
  }

  // The employee's employment (404 when there is no such employee of the account).
  private async employeeFound(orbitId: string, employeeId: string): Promise<string> {
    const e = isWorkforceId(employeeId) ? await this.db.one("SELECT employment FROM workforce.employees WHERE account_id = $1 AND id = $2", [orbitId, employeeId]) : null;
    if (e === null) throw missing("Employee");
    return String(e.employment);
  }

  private async linesOfRepository(orbitId: string, employeeId: string, repositoryId: string): Promise<Line[]> {
    const rows = isWorkforceId(repositoryId) ? await this.db.query("SELECT * FROM workforce.employee_repositories WHERE account_id = $1 AND employee_id = $2 AND repository_id = $3 ORDER BY branch, id", [orbitId, employeeId, repositoryId]) : [];
    if (rows.length === 0) throw missing("Managed repository");
    return rows.map(lineOf);
  }

  // Who commits for the employee in its clones and its copy (a merge Orbit makes of accepted work): its name, and an
  // address of its own that reaches nobody.
  private committerOf(employeeId: string, name: string): { name: string; email: string } {
    const clean = [...name].filter((c) => c.charCodeAt(0) >= 0x20 && c.charCodeAt(0) !== 0x7f && c !== "<" && c !== ">").join("").trim().slice(0, 200);
    return { name: clean === "" ? "Orbit Web employee" : clean, email: `${employeeId}@employees.orbit-web.invalid` };
  }

  // One move of a line, recorded: revisions and states, never what the copy holds.
  private async changed(ctx: GovernanceContext, line: Line, transition: string, before: ManagedRepositoryState | null, after: Line | null, assignmentId: string | null, cause: string): Promise<void> {
    await this.audit.record(ctx, {
      type: "office.repository.changed",
      outcome: transition,
      data: { employeeId: line.employeeId, repositoryId: line.repositoryId, branch: line.branch, transition, before, after: after?.state ?? null, upstream: after?.upstream ?? line.upstream, local: after?.local ?? line.local, assignmentId, cause: redactSecrets(cause).slice(0, 300) },
    });
  }

  // What the employee's copies take together, kept beside its other areas (the account's storage counts it): each
  // repository once, by its newest line's word. A measurement that fails is logged, never its caller's failure.
  private async measure(orbitId: string, employeeId: string): Promise<void> {
    try {
      const r = await this.db.one(
        `SELECT COALESCE(SUM(b), 0) AS bytes FROM (SELECT DISTINCT ON (repository_id) storage_bytes AS b FROM workforce.employee_repositories
          WHERE account_id = $1 AND employee_id = $2 ORDER BY repository_id, updated_at DESC) x`,
        [orbitId, employeeId],
      );
      await this.resources.measured(orbitId, "repositories", employeeId, Math.ceil(Number(r?.bytes ?? 0) / MiB), STORAGE_LEVEL, STORAGE_EVIDENCE);
    } catch (err) {
      this.logger.warn(`Measuring the repositories of employee ${employeeId} failed: ${messageOf(err)}`);
    }
  }
}
