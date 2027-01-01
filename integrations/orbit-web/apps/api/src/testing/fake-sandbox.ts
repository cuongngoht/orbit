// A SANDBOX PROVIDER FOR TESTS: everything in memory -- a desk per employee (with its toolbox), a workspace per
// assignment, the files of each area -- and a model plane that is a FakeProcessPort the test scripts (the scripted
// employee below calls Orbit Web's real tool endpoint over HTTP with its run's token, as the real bridge would). What it
// attests is what the test sets (a shell by default). It isolates nothing: it is the logic's stand-in, never evidence of
// isolation (the container provider's own tests are).
import { EXPERIENCE_LIMITS, type DeskEntry, type EnforcementLevel, type ProtectionEvidence, type UsageView } from "@orbit-web/contracts";
import { EXPERIENCE_FILES_PER_READ, EXPERIENCE_FILES_PER_REMOVAL, type AreaState, type AttemptEvidence, type AttemptHandle, type AttemptSpec, type AttemptStatus, type DeskCleaned, type DeskCleanOrder, type DeskListing, type DeskRead, type ExecRequest, type ExecResult, type ExperienceFile, type ExperiencePut, type ExperienceRemoved, type FileEntry, type HostCapabilities, type ProvisionResult, type RepositoryClone, type RepositoryCloned, type RepositoryPromoted, type RepositoryPromotion, type RepositorySynced, type RepositoryTransfer, type SandboxIds, type SandboxProvider } from "../contexts/execution/application/sandbox.port.js";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { AllocatorError, CHANGED_PATHS, checkBranch, checkCommitter, checkExperienceContent, checkExperienceIds, checkPromotion, checkRepositoryClones, checkToolPath, checkTransfer, clonedOf, experienceRefused, FILE_ROOTS, FROZEN_REPOSITORIES, promotedOf, promotionRefused, promotionRefusalOf, syncedOf, syncRefused, syncRefusalOf, toolPath, cutShort, failedPublish, frozenDesk, KEPT_APART, movedSince, unreadableTree, type PublishRefusal, type PublishResult } from "../contexts/execution/infrastructure/sandbox/allocator-protocol.js";
import { checkId } from "../contexts/execution/infrastructure/sandbox/ids.js";
import { nodeScript, repositoryScript } from "../allocator/scripts/node-scripts.js";
import type { RuntimePull } from "../contexts/execution/infrastructure/sandbox/runtime-security-wire.js";
import { FakeProcessPort, type Call, type FakeChild, type SpawnScript } from "./fake-process.js";

interface Attempt {
  handle: AttemptHandle;
  spec: AttemptSpec;
  running: boolean;
  removed: boolean;
  oom: { modelPlane: boolean; toolPlane: boolean };
}

const HARD: EnforcementLevel = "HARD_ENFORCED";
const MiB = 1024 * 1024;

// The desk as a person sees it: what /work held is at its root ("work/x" is x), the toolbox under toolbox/.
const seen = (key: string): string => (key.startsWith("work/") ? key.slice("work/".length) : key);

// What a publish carries from a work tree to the desk (and so may take away from it): /work and /toolbox, but never the
// names production's sync leaves out at the top of the tree -- the handoff protocol's .orbit, its own staging, lost+found
// and an isolation check's canary.
const mirrored = (key: string): boolean => {
  if (key.startsWith("toolbox/")) return true;
  if (!key.startsWith("work/")) return false;
  const top = key.slice("work/".length).split("/")[0] as string;
  return ![".orbit", ".orbit-publish", "lost+found"].includes(top) && !/^\.orbit-canary-[0-9a-f]+$/.test(top);
};

// A desk named by what it holds: every file's path and the SHA-256 of its bytes, sorted.
const digestOf = (files: Map<string, Buffer>): string =>
  createHash("sha256")
    .update(
      [...files]
        .map(([key, b]) => JSON.stringify(["file", seen(key), createHash("sha256").update(b).digest("hex")]))
        .sort()
        .join("\n"),
    )
    .digest("hex");

// git as the fake's employee runs it in a clone: no system or global configuration, no hook (its clone has none).
const gitIn = (cwd: string, args: string[]): string => {
  const r = spawnSync("git", args, { cwd, encoding: "utf8", env: { PATH: process.env.PATH ?? "/usr/bin:/bin", HOME: tmpdir(), GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", LANG: "C" } });
  if (r.status !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${r.stderr}`);
  return r.stdout.trim();
};

const usage = (): UsageView => ({ cpuSeconds: 1.5, memoryCurrentMiB: 120, memoryPeakMiB: 180, oomKilled: false, pidsPeak: 12, diskUsedMiB: 3, networkBytesIn: 0, networkBytesOut: 0, sampledAt: new Date().toISOString() });

export class FakeSandboxProvider implements SandboxProvider {
  readonly kind = "container" as const;
  readonly cli = new FakeProcessPort();
  // By sandbox id: the desk's files ("work/…", "toolbox/…"), its version, and the assignment whose publish made that
  // version with the answer it had (a retry gets it again, as production's version record keeps it).
  readonly desks = new Map<string, { version: number; files: Map<string, Buffer>; publishedBy: string | null; answer?: PublishResult }>();
  // By assignment id: the workspace's files ("/work/…", "/output/…", "/toolbox/…").
  readonly workspaces = new Map<string, Map<string, Buffer>>();
  // By assignment id: the desk version its workspace was made from (production's seededFromDeskVersion).
  readonly seeds = new Map<string, number>();
  // By assignment id: the sandbox its workspace belongs to (a clean is refused while one of the employee's is there).
  readonly workspaceOf = new Map<string, string>();
  // The workspaces of confined work, by assignment id: made empty, never published.
  readonly apart = new Set<string>();
  // By sandbox id: the quotas it was provisioned with, and what the cache holds (bytes).
  readonly quotas = new Map<string, { deskMiB: number; cacheMiB: number }>();
  readonly caches = new Map<string, number>();
  readonly cleans: { sandboxId: string; order: DeskCleanOrder; expected: number }[] = [];
  readonly attempts = new Map<string, Attempt>();
  readonly execs: { dispatchKey: string; argv: string[]; cwd: string | undefined }[] = [];
  // What the test controls.
  shell = true;
  // Runtime security (ADR 0063), as a test sets it: the backend the allocator runs (probe: a deployment where Orbit Web
  // says otherwise is a mismatch, 0.8.2), the host's prevention (probe), whether an enforced attempt's protection is
  // proven, and whether the gate refuses. Its evidence says backend "test": never production evidence.
  runtimeBackend: "tetragon" | "disabled" = "tetragon";
  runtimePrevention: "SUPPORTED" | "UNSUPPORTED" | "UNKNOWN" = "SUPPORTED";
  protectionHolds = true;
  refuseOpen = false;
  readonly opened = new Set<string>();
  // What the allocator's security plane would report: a test sets it, the security context pulls it (once each).
  runtimePulls: RuntimePull[] = [];
  stopped: string[] = [];
  // What the probe says the host has (a test resizes it).
  host = { cpuMillis: 4000, memoryMiB: 16384, storageMiB: 200_000 };
  // A publish, as a test controls it: work-tree keys ("work/…") the employee cannot read (production's sync refuses the
  // tree naming one); how many publishes fail before they do anything (an allocator that cannot be reached); how many
  // publish and then lose their answer (a crash between the publish and its record: a retry gets the answer again); how
  // many fail before they write the desk (refused, `failed`); how many are cut short while they write it (the desk holds
  // the tree, its version does not move, there is no answer: asked again, the same assignment's publish finishes it);
  // a gate every publish waits at first; and gates for one ask of one claim ("<assignment>#<claim>"), each taken by the
  // first ask of that claim. `publishes`: each publish asked, by assignment; `asked`: by assignment and claim.
  readonly unreadable = new Set<string>();
  publishFailures = 0;
  publishAnswersLost = 0;
  copyFails = 0;
  interrupted = 0;
  publishGate: Promise<void> | null = null;
  readonly publishHolds = new Map<string, Promise<void>>();
  readonly publishes: string[] = [];
  readonly asked: { assignmentId: string; claim: number }[] = [];
  // As production keeps them: by assignment id, the refusal its tree was last given and the claim it was given to (asked
  // again by that claim or an older one, the same answer -- never a second publish); by sandbox id, a publish cut short
  // while it wrote the desk (its .orbit/publishing.json: part of the tree on the desk); the sandboxes whose employee is
  // archived (their desks frozen).
  readonly answers = new Map<string, { claim: number; result: PublishResult }>();
  readonly markers = new Map<string, { assignment: string; phase: "writing" | "written"; changed: string[]; changedTotal: number }>();
  readonly archived = new Set<string>();
  // Whose each sandbox is, as it was provisioned (by sandbox id).
  private readonly owners = new Map<string, { orbitId: string; employeeId: string }>();
  provisionFailures = 0;
  findFails = false;
  // Attempts whose planes the allocator still reads back running after a stop (a stop that did not take).
  readsBackRunning = new Set<string>();
  // A gate every attempt's removal waits at first: an attempt whose CLI has ended is still ENDING -- its run not ended
  // yet -- until it opens, as one is while its planes are being removed.
  removeGate: Promise<void> | null = null;
  // How the provider reads an input's bytes from Orbit Web's own store (bound by the test to the real reader).
  readInput: ((storePath: string) => Promise<Buffer>) | null = null;
  // The handle is the attempt the command runs in: a test acts on THAT attempt (attemptOf), never on whichever runs first.
  exec_: (req: ExecRequest, handle: AttemptHandle) => ExecResult = (req) => ({ code: 0, signal: null, stdout: `ran: ${req.argv.slice(2).join(" ")}`, stderr: "", timedOut: false, truncated: false });

  async probe(): Promise<HostCapabilities> {
    return {
      provider: "container",
      runtime: { reachable: true, version: "fake", cgroup: "v2", detail: "in memory" },
      limits: { cpu: HARD, memory: HARD, pids: HARD, evidence: "fake" },
      storage: { mechanism: "none", areas: [], hostDiskProtection: HARD, evidence: "fake", probedAt: new Date().toISOString() } as never,
      host: { ...this.host },
      shellPossible: true,
      runtimeSecurity: { backend: this.runtimeBackend, backendVersion: "test", backendImage: "test", hostKind: "unknown", kernel: null, arch: null, floor: "disabled", sensor: this.runtimeBackend === "disabled" ? { state: "DISABLED", generation: null, since: null, version: null, image: null, detail: "No runtime security backend is configured on this host (fake)." } : { state: "HEALTHY", generation: "test", since: null, version: "test", image: "test", detail: "fake" }, capabilities: [{ capability: "prevent.exec", state: this.runtimeBackend === "disabled" ? "UNSUPPORTED" : this.runtimePrevention, detail: "fake", checkedAt: null }], resources: { cpuPercent: null, memoryMiB: null }, probedAt: new Date().toISOString() },
      probedAt: new Date().toISOString(),
    };
  }

  async provisionEmployee(ids: SandboxIds, quotas: { deskMiB: number; cacheMiB: number }): Promise<ProvisionResult> {
    if (this.provisionFailures > 0) {
      this.provisionFailures -= 1;
      throw new Error("the fake volume could not be made");
    }
    if (!this.desks.has(ids.sandboxId)) this.desks.set(ids.sandboxId, { version: 0, files: new Map(), publishedBy: null });
    this.owners.set(ids.sandboxId, { orbitId: ids.orbitId, employeeId: ids.employeeId });
    this.quotas.set(ids.sandboxId, { ...quotas });
    return {
      state: "READY",
      reason: null,
      areas: [
        { area: "desk", quotaMiB: quotas.deskMiB, level: HARD, evidence: "fake: an over-quota write was refused", usedMiB: 0 },
        { area: "cache", quotaMiB: quotas.cacheMiB, level: HARD, evidence: "fake: an over-quota write was refused", usedMiB: 0 },
      ],
    };
  }

  async archiveEmployee(ids: SandboxIds): Promise<void> {
    this.archived.add(ids.sandboxId);
  }

  // What the test controls: whether a deletion finds nothing left of the employee (false: an attempt's container stays).
  deleteGone = true;
  readonly deleted: SandboxIds[] = [];

  async deleteEmployee(ids: SandboxIds): Promise<{ gone: boolean; detail: string }> {
    this.deleted.push({ ...ids });
    if (this.deleteGone) this.kept.delete(ids.sandboxId);
    if (this.deleteGone && this.repoRoot !== null) rmSync(join(this.repoRoot, "repos", ids.sandboxId), { recursive: true, force: true });
    return this.deleteGone ? { gone: true, detail: "the fake sandbox is gone" } : { gone: false, detail: "1 container(s) of this employee's attempts still exist: they are removed first" };
  }

  // A whole company's removal, as a test controls it: an allocator that cannot be reached, or of an earlier release (the
  // error it gives), until the test takes it away. Refused while one of its attempts runs. Each that was asked for.
  deleteAccountFails: Error | null = null;
  readonly accountsDeleted: string[] = [];

  async deleteAccount(orbitId: string): Promise<{ gone: boolean; detail: string }> {
    this.accountsDeleted.push(orbitId);
    if (this.deleteAccountFails !== null) throw this.deleteAccountFails;
    const live = [...this.attempts.values()].filter((a) => a.spec.orbitId === orbitId && !a.removed).length;
    if (live > 0) return { gone: false, detail: `${live} container(s) of this company's attempts still exist: they are removed first` };
    const sandboxes = this.sandboxesOf(orbitId);
    for (const id of sandboxes) {
      for (const assignmentId of [...this.workspaceOf].filter(([, s]) => s === id).map(([a]) => a)) await this.removeWorkspace({ orbitId, employeeId: "", sandboxId: id }, assignmentId);
      for (const kept of [this.desks, this.quotas, this.kept, this.caches, this.markers, this.archived, this.owners]) kept.delete(id);
      if (this.repoRoot !== null) rmSync(join(this.repoRoot, "repos", id), { recursive: true, force: true });
    }
    return { gone: true, detail: `${sandboxes.length} desk(s) are gone` };
  }

  // The sandboxes an account has here, by what they were provisioned for.
  sandboxesOf(orbitId: string): string[] {
    return [...this.owners].filter(([, o]) => o.orbitId === orbitId).map(([id]) => id);
  }

  async measure(ids: SandboxIds): Promise<AreaState[]> {
    const quotas = this.quotas.get(ids.sandboxId);
    if (quotas === undefined) throw new AllocatorError("not_found", "no such sandbox");
    const deskBytes = [...(this.desks.get(ids.sandboxId)?.files.values() ?? []), ...(this.kept.get(ids.sandboxId)?.values() ?? [])].reduce((n, b) => n + b.length, 0);
    const mib = (bytes: number): number => Math.round((bytes / MiB) * 100) / 100;
    return [
      { area: "desk", quotaMiB: quotas.deskMiB, level: HARD, evidence: "fake: measured", usedMiB: mib(deskBytes) },
      ...(quotas.cacheMiB > 0 ? [{ area: "cache" as const, quotaMiB: quotas.cacheMiB, level: HARD, evidence: "fake: measured", usedMiB: mib(this.caches.get(ids.sandboxId) ?? 0) }] : []),
    ];
  }

  async prepareWorkspace(ids: SandboxIds, assignmentId: string, scratchMiB: number, apart = false): Promise<AreaState> {
    if (this.workspaces.has(assignmentId) && this.apart.has(assignmentId) !== apart) throw new AllocatorError("conflict", "the assignment's workspace was made otherwise");
    if (!this.workspaces.has(assignmentId)) {
      if (apart) this.apart.add(assignmentId);
      const desk = this.desks.get(ids.sandboxId);
      const files = new Map<string, Buffer>();
      if (!apart) for (const [p, b] of desk?.files ?? []) files.set(`/${p}`, Buffer.from(b));
      this.workspaces.set(assignmentId, files);
      this.workspaceOf.set(assignmentId, ids.sandboxId);
      this.seeds.set(assignmentId, desk?.version ?? 0);
    }
    return { area: "scratch", quotaMiB: scratchMiB, level: HARD, evidence: "fake", usedMiB: 0 };
  }

  // As production publishes (allocator.ts, node-scripts.ts syncScript): only a tree made from the desk as it is now; the
  // desk then MIRRORS it -- what left the tree leaves the desk, the protocol's own names at the top of /work never reach
  // it -- within the desk's quota as the staging holds it (what the desk holds now and every changed file's bytes,
  // together); the answer names the desk by a digest of what it holds, and a retry gets its answer again. A refusal is
  // given again to its claim and to any older one; a newer claim is tried afresh. A frozen desk takes nothing.
  async publishWorkspace(ids: SandboxIds, assignmentId: string, expectedDeskVersion: number, claim: number): Promise<PublishResult> {
    this.publishes.push(assignmentId);
    this.asked.push({ assignmentId, claim });
    const hold = this.publishHolds.get(`${assignmentId}#${claim}`);
    if (hold !== undefined) {
      this.publishHolds.delete(`${assignmentId}#${claim}`);
      await hold;
    }
    if (this.publishGate !== null) await this.publishGate;
    if (this.publishFailures > 0) {
      this.publishFailures -= 1;
      throw new Error("the allocator could not be reached");
    }
    const r = this.publishNow(ids, assignmentId, expectedDeskVersion, claim);
    if (r.published && this.publishAnswersLost > 0) {
      this.publishAnswersLost -= 1;
      throw new Error("the allocator's answer was lost");
    }
    return r;
  }

  private publishNow(ids: SandboxIds, assignmentId: string, expectedDeskVersion: number, claim: number): PublishResult {
    const desk = this.desks.get(ids.sandboxId);
    const refused = (refusal: PublishRefusal, reason: string): PublishResult => ({ published: false, deskVersion: desk?.version ?? 0, changed: [], changedTotal: 0, reason, refusal, digest: null });
    if (desk === undefined) return refused("no_workspace", "this employee has no desk");
    if (desk.publishedBy === assignmentId && desk.answer !== undefined) return { ...desk.answer, changed: [...desk.answer.changed] };
    const ws = this.workspaces.get(assignmentId);
    const seeded = this.seeds.get(assignmentId);
    if (ws === undefined || seeded === undefined) return refused("no_workspace", "this assignment has no workspace");
    if (this.apart.has(assignmentId)) return refused("no_workspace", KEPT_APART);
    const answered = this.answers.get(assignmentId);
    if (answered !== undefined && answered.claim >= claim) return { ...answered.result, changed: [] };
    const marker = this.markers.get(ids.sandboxId);
    if (this.archived.has(ids.sandboxId)) return refused("failed", frozenDesk(marker?.assignment === assignmentId ? marker.phase : null));
    const kept = (refusal: PublishRefusal, reason: string): PublishResult => {
      const result = refused(refusal, reason);
      this.answers.set(assignmentId, { claim, result });
      return { ...result };
    };
    if (desk.version !== expectedDeskVersion) return kept("moved", `the desk is at version ${desk.version}, not ${expectedDeskVersion}: it changed after this assignment's workspace was prepared`);
    if (seeded !== desk.version) return kept("moved", movedSince(seeded, desk.version));
    const tree = new Map([...ws].map(([p, b]) => [p.slice(1), b] as const).filter(([key]) => mirrored(key)));
    const denied = [...tree.keys()].find((key) => this.unreadable.has(key));
    const changed = [...tree].filter(([key, b]) => !desk.files.get(key)?.equals(b)).map(([key]) => key);
    const removed = [...desk.files.keys()].filter((key) => mirrored(key) && !tree.has(key));
    const bytes = (keys: Iterable<string>, from: Map<string, Buffer>): number => [...keys].reduce((n, k) => n + (from.get(k)?.length ?? 0), 0);
    const quotaMiB = this.quotas.get(ids.sandboxId)?.deskMiB ?? Number.MAX_SAFE_INTEGER;
    const fits = bytes(desk.files.keys(), desk.files) + bytes(changed, tree) <= quotaMiB * MiB;
    const write = (keys: string[]): void => {
      for (const key of removed) desk.files.delete(key);
      for (const key of keys) desk.files.set(key, Buffer.from(tree.get(key) as Buffer));
    };
    // A publish of this tree cut short while it wrote the desk: part of it is there, so it is finished -- and when it
    // cannot be, no answer, saying why (a refusal would let a tree go that is half on the desk).
    if (marker?.assignment === assignmentId) {
      if (denied !== undefined) throw new Error(cutShort({ cause: "unreadable", detail: `${seen(denied)}: EACCES` }));
      if (!fits) throw new Error(cutShort({ cause: "quota", detail: "EDQUOT" }));
      write(changed);
      return this.recorded(ids, desk, assignmentId, marker.changed, marker.changedTotal);
    }
    if (denied !== undefined) return kept("unreadable", unreadableTree(`${seen(denied)}: EACCES`));
    if (!fits) return kept("quota", `the desk's quota (${quotaMiB} MiB) cannot hold the work tree: nothing was published`);
    if (this.copyFails > 0) {
      this.copyFails -= 1;
      return kept("failed", failedPublish("EIO"));
    }
    const all = [...changed, ...removed].sort();
    if (this.interrupted > 0) {
      // Cut short while it wrote the desk: what went away gone, the first half of what changed in place, its marker left.
      this.interrupted -= 1;
      write([...changed].sort().slice(0, Math.floor(changed.length / 2)));
      this.markers.set(ids.sandboxId, { assignment: assignmentId, phase: "writing", changed: all.slice(0, CHANGED_PATHS), changedTotal: all.length });
      throw new Error("the publish was cut short while it wrote the desk");
    }
    write(changed);
    return this.recorded(ids, desk, assignmentId, all.slice(0, CHANGED_PATHS), all.length);
  }

  // The desk's new version, made by this assignment's tree: recorded with its answer, and the marker of any publish cut
  // short gone (this one's, or another tree's this one mirrored over).
  private recorded(ids: SandboxIds, desk: { version: number; files: Map<string, Buffer>; publishedBy: string | null; answer?: PublishResult }, assignmentId: string, changed: string[], changedTotal: number): PublishResult {
    desk.version += 1;
    desk.publishedBy = assignmentId;
    desk.answer = { published: true, deskVersion: desk.version, changed: [...changed], changedTotal, reason: null, refusal: null, digest: digestOf(desk.files) };
    this.markers.delete(ids.sandboxId);
    return { ...desk.answer, changed: [...desk.answer.changed] };
  }

  async removeWorkspace(_ids: SandboxIds, assignmentId: string): Promise<{ gone: boolean; detail: string }> {
    this.workspaces.delete(assignmentId);
    this.workspaceOf.delete(assignmentId);
    this.apart.delete(assignmentId);
    this.seeds.delete(assignmentId);
    this.cloned.delete(assignmentId);
    if (this.repoRoot !== null) rmSync(this.workTree(assignmentId), { recursive: true, force: true });
    return { gone: true, detail: "removed" };
  }

  // ---- (0.8.2) an employee's managed repositories ------------------------------------------------------------------------
  // Made by the real repository program (node-scripts.ts repositoryScript) with real git, in a folder of this fake's own: a
  // test sees real commit ids, packs and promotions. Each repository is repos/<sandbox>/<id>/repo.git, each workspace's
  // clones work/<assignment>/repos/<leaf>. What a test controls: syncs that give no answer (an outage), and the clones'
  // commits (commitInClone, as an employee's shell would make them). Every call is recorded, a sync with its pack's size.
  private repoRoot: string | null = null;
  repositorySyncOutages = 0;
  // A sync's pack: its size, and how many objects it carries (its header says; 0 for an empty one).
  readonly repositoryCalls: { op: "sync" | "clone" | "promote" | "remove"; sandboxId: string; id: string | null; assignmentId: string | null; packBytes: number | null; packObjects: number | null }[] = [];
  // By assignment id: the clones its work tree was given (production's workspace record).
  readonly cloned = new Map<string, RepositoryClone[]>();

  get repositoryRoot(): string {
    this.repoRoot ??= mkdtempSync(join(tmpdir(), "orbit-fake-repos-"));
    return this.repoRoot;
  }

  managedRepository(sandboxId: string, repositoryId: string): string {
    return join(this.repositoryRoot, "repos", checkId(sandboxId, "sandboxId"), checkId(repositoryId, "repositoryId"), "repo.git");
  }

  workTree(assignmentId: string): string {
    return join(this.repositoryRoot, "work", checkId(assignmentId, "assignmentId"));
  }

  clonePath(assignmentId: string, leaf: string): string {
    return join(this.workTree(assignmentId), "repos", leaf);
  }

  // Files written into a clone and committed there, as the employee would in its shell (the clone's own identity).
  commitInClone(assignmentId: string, leaf: string, files: Record<string, string>, message: string): string {
    const dir = this.clonePath(assignmentId, leaf);
    for (const [path, content] of Object.entries(files)) {
      mkdirSync(dirname(join(dir, path)), { recursive: true });
      writeFileSync(join(dir, path), content);
    }
    gitIn(dir, ["add", "-A"]);
    gitIn(dir, ["commit", "-q", "-m", message]);
    return gitIn(dir, ["rev-parse", "HEAD"]);
  }

  // The folder this fake keeps its repositories in, removed (a test's end).
  disposeRepositories(): void {
    if (this.repoRoot !== null) rmSync(this.repoRoot, { recursive: true, force: true });
    this.repoRoot = null;
  }

  private repositoryRun(op: string, args: Record<string, unknown>, stdin: Buffer | null = null): { code: number | null; out: string; said: string } {
    const r = spawnSync(process.execPath, ["-e", nodeScript(repositoryScript), op, JSON.stringify({ ...args, tmp: tmpdir() })], { encoding: "utf8", input: stdin ?? "", maxBuffer: 256 * MiB });
    return { code: r.status, out: r.stdout, said: r.stderr };
  }

  async syncRepository(ids: SandboxIds, repositoryId: string, branch: string, _quotaMiB: number, transferIn: RepositoryTransfer): Promise<RepositorySynced> {
    checkBranch(branch);
    const transfer = checkTransfer(transferIn);
    this.repositoryCalls.push({ op: "sync", sandboxId: ids.sandboxId, id: repositoryId, assignmentId: null, packBytes: transfer.pack.length, packObjects: transfer.pack.length >= 12 ? transfer.pack.readUInt32BE(8) : 0 });
    if (this.repositorySyncOutages > 0) {
      this.repositorySyncOutages -= 1;
      throw new AllocatorError("unavailable", "the fake allocator does not answer");
    }
    if (this.archived.has(ids.sandboxId)) return syncRefused("frozen", FROZEN_REPOSITORIES);
    const area = dirname(this.managedRepository(ids.sandboxId, repositoryId));
    mkdirSync(area, { recursive: true });
    const created = !existsSync(join(area, "repo.git"));
    const r = this.repositoryRun("sync", { area, branch }, Buffer.concat([Buffer.from(`${JSON.stringify({ tip: transfer.tip, shallow: transfer.shallow })}\n`), transfer.pack]));
    const refused = syncRefusalOf(r.code, r.said);
    if (refused !== null) return syncRefused(refused.refusal, refused.reason);
    if (r.code !== 0) throw new Error(`the fake's sync failed (${r.code}): ${r.said}`);
    return syncedOf(r.out, created);
  }

  async cloneRepositories(ids: SandboxIds, assignmentId: string, repositoriesIn: readonly RepositoryClone[], committer: { name: string; email: string }): Promise<RepositoryCloned[]> {
    const repositories = checkRepositoryClones(repositoriesIn);
    checkCommitter(committer);
    this.repositoryCalls.push({ op: "clone", sandboxId: ids.sandboxId, id: null, assignmentId, packBytes: null, packObjects: null });
    if (!this.workspaces.has(assignmentId)) throw new AllocatorError("conflict", "the assignment's workspace was not prepared");
    const made = repositories.filter((r) => existsSync(this.managedRepository(ids.sandboxId, r.id)));
    const missing: RepositoryCloned[] = repositories.filter((r) => !made.includes(r)).map((r) => ({ leaf: r.leaf, cloned: false, head: null, upstream: null, reason: "the managed repository was never synced" }));
    if (made.length === 0) return missing;
    this.cloned.set(assignmentId, [...(this.cloned.get(assignmentId) ?? []).filter((h) => !made.some((m) => m.id === h.id || m.leaf === h.leaf)), ...made]);
    mkdirSync(this.workTree(assignmentId), { recursive: true });
    const r = this.repositoryRun("clone", { work: this.workTree(assignmentId), repos: made.map((m) => ({ repo: this.managedRepository(ids.sandboxId, m.id), leaf: m.leaf, branch: m.branch })), name: committer.name, email: committer.email });
    if (r.code !== 0) throw new Error(`the fake's clone failed (${r.code}): ${r.said}`);
    return [...clonedOf(r.out), ...missing];
  }

  async promoteRepository(ids: SandboxIds, assignmentId: string, promotionIn: RepositoryPromotion, committer: { name: string; email: string }): Promise<RepositoryPromoted> {
    const p = checkPromotion(promotionIn);
    checkCommitter(committer);
    this.repositoryCalls.push({ op: "promote", sandboxId: ids.sandboxId, id: p.id, assignmentId, packBytes: null, packObjects: null });
    if (this.archived.has(ids.sandboxId)) return promotionRefused("frozen", FROZEN_REPOSITORIES);
    const repo = this.managedRepository(ids.sandboxId, p.id);
    if (!existsSync(repo)) return promotionRefused("no_repository", "the managed repository is not there");
    if (!(this.cloned.get(assignmentId) ?? []).some((r) => r.id === p.id && r.leaf === p.leaf)) return promotionRefused("no_workspace", "the assignment's work tree holds no clone of the repository");
    const r = this.repositoryRun("promote", { repo, clone: this.clonePath(assignmentId, p.leaf), branch: p.branch, assignment: assignmentId, version: p.version, name: committer.name, email: committer.email, waiting: p.waiting });
    const refused = promotionRefusalOf(r.code, r.said);
    if (refused !== null) return promotionRefused(refused.refusal, refused.reason);
    if (r.code !== 0) throw new Error(`the fake's promotion failed (${r.code}): ${r.said}`);
    return promotedOf(r.out);
  }

  async removeRepository(ids: SandboxIds, repositoryId: string): Promise<{ gone: boolean; detail: string }> {
    this.repositoryCalls.push({ op: "remove", sandboxId: ids.sandboxId, id: repositoryId, assignmentId: null, packBytes: null, packObjects: null });
    if (this.archived.has(ids.sandboxId)) return { gone: false, detail: "the employee is archived and its sandbox frozen: its managed repositories go when the employee is deleted" };
    const running = [...this.attempts.values()].filter((a) => a.running && !a.removed && a.spec.sandboxId === ids.sandboxId);
    if (running.length > 0) return { gone: false, detail: `${running.length} container(s) of this employee's attempts exist: the repository is removed once they are gone` };
    for (const [assignmentId, clones] of this.cloned) if (this.workspaceOf.get(assignmentId) === ids.sandboxId && clones.some((c) => c.id === repositoryId)) return { gone: false, detail: `the workspace of assignment ${assignmentId} holds a clone of it: the repository is removed once that workspace is gone` };
    rmSync(dirname(this.managedRepository(ids.sandboxId, repositoryId)), { recursive: true, force: true });
    return { gone: true, detail: "the managed repository is gone (read back)" };
  }

  // ---- a person looking into the desk, and cleaning it up -----------------------------------------------------------

  private deskOf(ids: SandboxIds) {
    const desk = this.desks.get(ids.sandboxId);
    if (desk === undefined) throw new AllocatorError("not_found", "no such sandbox");
    return desk;
  }

  async listDesk(ids: SandboxIds, dir: string, maxEntries: number): Promise<DeskListing> {
    const desk = this.deskOf(ids);
    const prefix = dir === "" ? "" : `${dir}/`;
    const children = new Map<string, DeskEntry>();
    for (const [key, bytes] of desk.files) {
      const path = seen(key);
      if (!path.startsWith(prefix)) continue;
      const [name, ...deeper] = path.slice(prefix.length).split("/") as [string, ...string[]];
      const e = children.get(name) ?? { name, path: `${prefix}${name}`, type: deeper.length > 0 ? "dir" : "file", bytes: 0, files: 0, modifiedAt: "2026-11-23T00:00:00.000Z", target: null };
      children.set(name, { ...e, bytes: e.bytes + bytes.length, files: e.files + 1 });
    }
    if (dir !== "" && children.size === 0) throw new AllocatorError("not_found", `listing ${dir}: it is not in the desk`);
    const entries = [...children.values()].sort((x, y) => y.bytes - x.bytes || (x.name < y.name ? -1 : 1));
    return { deskVersion: desk.version, entries: entries.slice(0, maxEntries), truncated: entries.length > maxEntries, bytes: entries.reduce((n, e) => n + e.bytes, 0), files: entries.reduce((n, e) => n + e.files, 0) };
  }

  async readDesk(ids: SandboxIds, path: string, maxBytes: number): Promise<DeskRead> {
    const desk = this.deskOf(ids);
    const key = [...desk.files.keys()].find((k) => seen(k) === path);
    if (key === undefined) throw new AllocatorError("not_found", `reading ${path}: it is not in the desk`);
    const bytes = desk.files.get(key) as Buffer;
    return { deskVersion: desk.version, bytes: bytes.length, data: bytes.subarray(0, maxBytes), truncated: bytes.length > maxBytes, modifiedAt: "2026-11-23T00:00:00.000Z" };
  }

  // What the test controls: a clean the allocator refuses (conflict) for a reason of its own.
  cleanRefusal: string | null = null;

  async cleanDesk(ids: SandboxIds, order: DeskCleanOrder, expected: number): Promise<DeskCleaned> {
    const desk = this.deskOf(ids);
    this.cleans.push({ sandboxId: ids.sandboxId, order, expected });
    if (this.cleanRefusal !== null) throw new AllocatorError("conflict", this.cleanRefusal);
    const held = [...this.workspaceOf].find(([assignmentId, sandboxId]) => sandboxId === ids.sandboxId && !this.apart.has(assignmentId));
    if (held !== undefined) throw new AllocatorError("conflict", `a workspace of this employee's work still exists (assignment ${held[0]}): what it holds could still reach the desk`);
    if (desk.version !== expected) throw new AllocatorError("conflict", `the desk is at version ${desk.version}, not ${expected}: accepted work reached it since it was read`);
    const goes = (path: string): boolean => (order.empty ? !path.startsWith("toolbox/") : order.remove.some((r) => path === r || path.startsWith(`${r}/`)));
    const gone = [...desk.files.keys()].filter((k) => goes(seen(k)));
    for (const k of gone) desk.files.delete(k);
    const cacheEmptied = order.cache && (this.quotas.get(ids.sandboxId)?.cacheMiB ?? 0) > 0;
    if (cacheEmptied) this.caches.set(ids.sandboxId, 0);
    const missing = order.remove.filter((r) => !gone.some((k) => seen(k) === r || seen(k).startsWith(`${r}/`)));
    return { removed: gone.length, paths: order.empty ? [...new Set(gone.map((k) => seen(k).split("/")[0] as string))] : order.remove.filter((r) => !missing.includes(r)), missing, cacheEmptied, deskVersion: desk.version };
  }

  // ---- (0.8.2) the notes an employee keeps, in its desk's area beside its files ------------------------------------
  // What the test reads and controls: each sandbox's kept notes by experience id (write one to tamper with it, or to
  // leave one that is too large); the desks with no room for a note (by sandbox id); the calls naming a note that fail,
  // by its experience id -- how many more, and how: as an allocator that cannot be reached (`unavailable`), or as one
  // that answered with a failure (`internal`); what a write reads back as (a write whose read-back differs); what a read
  // answers (an answer whose digest is not its bytes'); a write of a note held, once asked, until the test lets it go
  // (to move its note meanwhile), by its experience id; and every call, in order. As the allocator, a sandbox is named
  // by its account and employee too: another's ids find no such sandbox. An archived employee's desk takes no note and
  // loses none, as production's frozen desk.
  readonly kept = new Map<string, Map<string, Buffer>>();
  readonly noRoom = new Set<string>();
  readonly experienceFailures = new Map<string, { times: number; code: "unavailable" | "internal" }>();
  readsBackAs: ((experienceId: string, content: Buffer) => Buffer) | null = null;
  readsAs: ((file: ExperienceFile) => ExperienceFile) | null = null;
  readonly putHeld = new Map<string, Promise<void>>();
  readonly experienceCalls: { op: "put" | "read" | "remove"; sandboxId: string; ids: string[] }[] = [];

  private keptOf(ids: SandboxIds, op: "put" | "read" | "remove", experienceIds: string[]): Map<string, Buffer> {
    this.deskOf(ids);
    const owner = this.owners.get(ids.sandboxId);
    if (owner !== undefined && (owner.orbitId !== ids.orbitId || owner.employeeId !== ids.employeeId)) throw new AllocatorError("not_found", "no such sandbox");
    this.experienceCalls.push({ op, sandboxId: ids.sandboxId, ids: experienceIds });
    for (const id of experienceIds) {
      const failing = this.experienceFailures.get(id);
      if (failing === undefined || failing.times <= 0) continue;
      failing.times -= 1;
      throw new AllocatorError(failing.code, failing.code === "unavailable" ? "the fake allocator cannot be reached" : "the fake allocator failed");
    }
    const kept = this.kept.get(ids.sandboxId) ?? new Map<string, Buffer>();
    this.kept.set(ids.sandboxId, kept);
    return kept;
  }

  async putExperience(ids: SandboxIds, experienceId: string, content: Buffer): Promise<ExperiencePut> {
    const id = checkId(experienceId, "experienceId");
    const bytes = checkExperienceContent(content, EXPERIENCE_LIMITS.fileBytes);
    const kept = this.keptOf(ids, "put", [id]);
    const held = this.putHeld.get(id);
    if (held !== undefined) await held;
    if (this.archived.has(ids.sandboxId)) return experienceRefused("frozen");
    if (this.noRoom.has(ids.sandboxId)) return experienceRefused("quota");
    const back = Buffer.from(this.readsBackAs?.(id, bytes) ?? bytes);
    kept.set(id, back);
    return { written: true, bytes: back.length, digest: createHash("sha256").update(back).digest("hex") };
  }

  async readExperience(ids: SandboxIds, experienceIds: readonly string[]): Promise<ExperienceFile[]> {
    const wanted = checkExperienceIds(experienceIds, EXPERIENCE_FILES_PER_READ);
    const kept = this.keptOf(ids, "read", wanted);
    return wanted.map((id) => {
      const data = kept.get(id);
      if (data === undefined) return { id, data: null, bytes: 0, digest: null, tooLarge: false };
      if (data.length > EXPERIENCE_LIMITS.fileBytes) return { id, data: null, bytes: data.length, digest: null, tooLarge: true };
      const file: ExperienceFile = { id, data: Buffer.from(data), bytes: data.length, digest: createHash("sha256").update(data).digest("hex"), tooLarge: false };
      return this.readsAs?.(file) ?? file;
    });
  }

  async removeExperience(ids: SandboxIds, experienceIds: readonly string[]): Promise<ExperienceRemoved> {
    const wanted = checkExperienceIds(experienceIds, EXPERIENCE_FILES_PER_REMOVAL);
    const kept = this.keptOf(ids, "remove", wanted);
    if (this.archived.has(ids.sandboxId)) return { removed: [], frozen: true };
    return { removed: wanted.filter((id) => kept.delete(id)), frozen: false };
  }

  async startAttempt(spec: AttemptSpec): Promise<AttemptHandle> {
    const prior = this.attempts.get(spec.dispatchKey);
    if (prior !== undefined && !prior.removed) return prior.handle;
    for (const r of spec.repositories ?? []) if (!existsSync(this.managedRepository(spec.sandboxId, r.id))) throw new AllocatorError("conflict", `the managed repository ${r.id} was never synced: it cannot be mounted`);
    const handle: AttemptHandle = {
      runId: spec.runId,
      dispatchKey: spec.dispatchKey,
      toolPlane: `tool-${spec.dispatchKey}`,
      modelPlane: `model-${spec.dispatchKey}`,
      provider: "container",
      createdAt: new Date().toISOString(),
      modelPlaneHome: "/connection",
      modelPlaneCwd: "/run",
      bridgeCommand: { command: "node", args: ["/opt/orbit-web/bridge/main.js"] },
      protection: this.protectionOf(spec),
    };
    this.attempts.set(spec.dispatchKey, { handle, spec, running: true, removed: false, oom: { modelPlane: false, toolPlane: false } });
    const files = this.files(handle);
    for (const i of spec.inputs) {
      if (this.readInput === null) throw new Error("this fake provider was given inputs but no way to read them");
      files.set(`/input/${i.name}`, await this.readInput(i.storePath));
    }
    return handle;
  }

  async find(dispatchKey: string): Promise<AttemptStatus | null> {
    if (this.findFails) throw new Error("the fake allocator does not answer");
    const a = this.attempts.get(dispatchKey);
    if (a !== undefined && this.readsBackRunning.has(dispatchKey)) return { handle: a.handle, toolPlaneRunning: true, modelPlaneRunning: true, oomKilled: a.oom };
    if (a === undefined || a.removed) return null;
    return { handle: a.handle, toolPlaneRunning: a.running, modelPlaneRunning: a.running, oomKilled: a.oom };
  }

  async attest(handle: AttemptHandle, given?: AttemptSpec): Promise<AttemptEvidence> {
    const at = new Date().toISOString();
    const spec = this.attempt(handle).spec;
    // Mirror the real allocator's tool_plane_mounts check: every managed repository mounted at startAttempt must also
    // appear in the spec passed to attest, otherwise attestation fails closed and refuses the shell.
    const startedRepos = (spec.repositories ?? []).map((r) => `${r.id}:${r.leaf}`).sort();
    const attestedRepos = given === undefined ? startedRepos : (given.repositories ?? []).map((r) => `${r.id}:${r.leaf}`).sort();
    const missingFromAttest = (spec.repositories ?? []).filter((r) => !attestedRepos.includes(`${r.id}:${r.leaf}`));
    const extraInAttest = (given?.repositories ?? []).filter((r) => !startedRepos.includes(`${r.id}:${r.leaf}`));
    const mountProblems = [
      ...missingFromAttest.map((r) => `an unexpected mount at /repos/${r.leaf}.git`),
      ...extraInAttest.map((r) => `/repos/${r.leaf}.git is not mounted`),
    ];
    if (mountProblems.length > 0) {
      const detail = `tool_plane_mounts: ${mountProblems.join("; ")}`;
      return {
        attestation: {
          provider: "container",
          state: "failed",
          shell: false,
          detail: `the shell is refused -- ${detail}`,
          checks: [
            { name: "fake", ok: true, detail: null },
            { name: "tool_plane_mounts", ok: false, detail },
          ],
          checkedAt: at,
        },
        applied: { cpuMillis: spec.resources.cpuMillis, memoryMiB: spec.resources.memoryMiB, pidsLimit: spec.resources.pidsLimit, readBackAt: at },
        observed: { cpuQuota: `${spec.resources.cpuMillis * 100} 100000`, memoryLimit: String(spec.resources.memoryMiB * 1024 * 1024), pidsMax: String(spec.resources.pidsLimit), storage: [{ area: "scratch", level: HARD, evidence: "fake" }], at },
      };
    }
    return {
      attestation: { provider: "container", state: "attested", shell: this.shell, detail: this.shell ? "Isolated from Orbit Web and every other attempt (fake)." : "No shell in this attempt (fake).", checks: [{ name: "fake", ok: true, detail: null }], checkedAt: at },
      applied: { cpuMillis: spec.resources.cpuMillis, memoryMiB: spec.resources.memoryMiB, pidsLimit: spec.resources.pidsLimit, readBackAt: at },
      observed: { cpuQuota: `${spec.resources.cpuMillis * 100} 100000`, memoryLimit: String(spec.resources.memoryMiB * 1024 * 1024), pidsMax: String(spec.resources.pidsLimit), storage: [{ area: "scratch", level: HARD, evidence: "fake" }], at },
    };
  }

  protectionOf(spec: AttemptSpec): ProtectionEvidence {
    const mode = spec.runtimeSecurity?.mode ?? "disabled";
    const state = mode === "disabled" ? "UNREGISTERED" : mode === "observe" ? "OBSERVING" : this.protectionHolds ? "VERIFIED" : "UNKNOWN";
    const at = new Date().toISOString();
    return { backend: "test", backendVersion: "test", hostKind: "unknown", hostId: null, bootId: null, requestedMode: mode, mode, controls: spec.runtimeSecurity?.controls ?? [], policy: mode === "disabled" ? null : `orbit-a-test-${spec.dispatchKey}`, digest: null, planes: [], checks: [{ name: "fake", ok: state !== "UNKNOWN", detail: null }], state, detail: state === "UNKNOWN" ? "the fake's protection does not hold" : "fake", verifiedAt: state === "VERIFIED" ? at : null, freshUntil: state === "VERIFIED" ? new Date(Date.now() + 60_000).toISOString() : null, sensorGeneration: "test" };
  }

  async runtimeSecurityPull(): Promise<RuntimePull | null> {
    return this.runtimePulls.shift() ?? null;
  }

  async open(handle: AttemptHandle): Promise<{ protection: ProtectionEvidence | null }> {
    if (this.refuseOpen) throw new AllocatorError("conflict", "runtime_protection_not_established: the fake's gate refuses");
    this.opened.add(handle.dispatchKey);
    const p = handle.protection ?? null;
    return { protection: p === null ? null : { ...p, state: p.state === "VERIFIED" ? "PROTECTED" : p.state } };
  }

  modelPlane(): FakeProcessPort {
    return this.cli;
  }

  // The attempt a scripted CLI belongs to, by the run token its bridge was given (ToolCaller.bridge.token): attempts of
  // different employees may run side by side, so "the first one running" is not this one.
  attemptOfRun(runToken: string): Attempt | undefined {
    return [...this.attempts.values()].find((a) => a.spec.bridge.runToken === runToken);
  }

  async exec(handle: AttemptHandle, req: ExecRequest): Promise<ExecResult> {
    this.execs.push({ dispatchKey: handle.dispatchKey, argv: req.argv, cwd: req.cwd });
    return this.exec_(req, handle);
  }

  // The file tools are held to the areas the real providers hold them to (one declaration): what a real tool plane
  // refuses, the fake refuses too, so a disagreement between the tool door and the sandbox fails a test here.
  // A file larger than its reader allows is refused unread, as the real tool planes refuse it -- never cut short.
  // A file a test says is larger than what it holds -- a sparse one, whose holes cost no disk -- is listed and read at
  // that size, as the real tool planes stat it (by the path a tool names it by, in every workspace).
  readonly apparentSizes = new Map<string, number>();

  // A folder is no file: reading one is refused, as there.
  async readFile(handle: AttemptHandle, path: string, maxBytes: number): Promise<Buffer | null> {
    checkToolPath(path);
    const files = this.files(handle, path);
    const b = files.get(path);
    if (b === undefined && [...files.keys()].some((p) => p.startsWith(`${path}/`))) throw new AllocatorError("bad_request", "not a file");
    const size = this.apparentSizes.get(path) ?? b?.length ?? 0;
    if (b !== undefined && size > maxBytes) throw new AllocatorError("file_too_large", `the file is larger than allowed (${size} bytes)`);
    return b === undefined ? null : b;
  }

  async writeFile(handle: AttemptHandle, path: string, bytes: Buffer): Promise<void> {
    checkToolPath(path, { write: true });
    this.files(handle, path).set(path, Buffer.from(bytes));
  }

  // What the real tool planes list (FileEntry): the folder's own entries -- one holding more as a "dir", never what lies
  // deeper -- each path relative to its AREA's root, a file at the size it is stat'ed at. A file is not a folder.
  // Where the fake differs (its files are a map of paths, so it holds no empty folder and no link): a folder nothing is
  // in does not exist here, while there an empty one lists nothing; a symbolic link is never listed here, while there
  // it is listed as what it is and never followed. The sandbox tier holds those against the real planes.
  async list(handle: AttemptHandle, dir: string, maxEntries: number): Promise<FileEntry[]> {
    const abs = checkToolPath(dir);
    const root = FILE_ROOTS.find((r) => abs === r || abs.startsWith(`${r}/`)) as string;
    // Kept by the path a tool was given (/toolbox/x), held as the real path rule places it (/work/toolbox/x).
    const files = [...this.files(handle, abs)].map(([p, b]) => [toolPath(p) ?? p, b] as const);
    if (files.some(([p]) => p === abs)) throw new AllocatorError("bad_request", "not a directory");
    const here = new Map<string, FileEntry>();
    for (const [p, b] of files) {
      if (!p.startsWith(`${abs}/`)) continue;
      const [name, ...deeper] = p.slice(abs.length + 1).split("/");
      const path = `${abs}/${name as string}`.slice(root.length + 1);
      here.set(path, deeper.length > 0 ? { path, type: "dir", size: 0 } : { path, type: "file", size: this.apparentSizes.get(p) ?? b.length });
    }
    if (here.size === 0 && abs !== root) throw new AllocatorError("not_found", `${dir} does not exist`);
    return [...here.values()].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)).slice(0, maxEntries);
  }

  async usage(): Promise<{ modelPlane: UsageView | null; toolPlane: UsageView | null }> {
    return { modelPlane: usage(), toolPlane: usage() };
  }

  async stop(handle: AttemptHandle): Promise<void> {
    const a = this.attempts.get(handle.dispatchKey);
    if (a !== undefined) a.running = false;
  }

  async remove(handle: AttemptHandle): Promise<{ gone: boolean; detail: string }> {
    if (this.removeGate !== null) await this.removeGate;
    const a = this.attempts.get(handle.dispatchKey);
    if (a !== undefined) {
      a.running = false;
      a.removed = true;
    }
    return { gone: true, detail: "removed" };
  }

  // By team room id: the files of a mission's team room ("/team/..."), shared by every attempt of that mission.
  readonly rooms = new Map<string, Map<string, Buffer>>();

  // The workspace of the attempt's assignment -- and its mission's team room under /team.
  private files(handle: AttemptHandle, path = ""): Map<string, Buffer> {
    const a = this.attempt(handle);
    if (path === "/team" || path.startsWith("/team/")) {
      const id = a.spec.teamRoom?.id;
      if (id === undefined) throw new Error("this attempt has no team room");
      let room = this.rooms.get(id);
      if (room === undefined) {
        room = new Map();
        this.rooms.set(id, room);
      }
      return room;
    }
    let ws = this.workspaces.get(a.spec.assignmentId);
    if (ws === undefined) {
      ws = new Map();
      this.workspaces.set(a.spec.assignmentId, ws);
    }
    return ws;
  }

  private attempt(handle: AttemptHandle): Attempt {
    const a = this.attempts.get(handle.dispatchKey);
    if (a === undefined) throw new Error(`no attempt ${handle.dispatchKey}`);
    return a;
  }
}

// ---- the scripted employee -----------------------------------------------------------------------------------------

export interface ToolCaller {
  call(name: string, args: Record<string, unknown>): Promise<{ text: string; isError: boolean }>;
  prompt: string;
  args: string[];
  // The bridge's connection as the model plane was given it (a test may knock on other doors with the run's token).
  bridge: { url: string; token: string };
  child: FakeChild;
}

// What the scripted CLI does once started: the tool calls of one attempt (through Orbit Web's real tool endpoint).
export type EmployeeScript = (tools: ToolCaller) => Promise<void>;

// The bridge's connection, as the model plane's MCP config names it.
function bridgeOf(args: string[]): { url: string; token: string } {
  const i = args.indexOf("--mcp-config");
  const config = JSON.parse(args[i + 1] ?? "{}") as { mcpServers?: Record<string, { env?: Record<string, string> }> };
  const env = config.mcpServers?.orbit_tools?.env ?? {};
  return { url: env.ORBIT_TOOL_URL ?? "", token: env.ORBIT_RUN_TOKEN ?? "" };
}

// A Claude Code stand-in that speaks its stream-json, reports the init line Orbit Web expects (or `init` given), calls
// the tools the script asks through the tool endpoint, and ends with a result line.
export function scriptedEmployee(script: EmployeeScript, o: { init?: (tools: string[], prompt: string) => Record<string, unknown> | undefined; exitCode?: number } = {}): SpawnScript {
  return (child: FakeChild, call: Call) => {
    let prompt = "";
    // Like a real CLI: a signal ends it (what it had not done yet is never done).
    child.onSignal((signal) => child.exit(null, signal));
    child.onInput((t) => (prompt += t));
    child.onInputClosed(() => {
      void (async () => {
        const bridge = bridgeOf(call.args);
        const tools = ["TodoWrite", "mcp__orbit_tools__list_files", "mcp__orbit_tools__read_file", "mcp__orbit_tools__write_file", "mcp__orbit_tools__edit_file", "mcp__orbit_tools__shell", "mcp__orbit_tools__submit_handoff", "mcp__orbit_tools__ask_question"];
        const model = call.args[call.args.indexOf("--model") + 1] ?? "unknown";
        child.line(o.init?.(tools, prompt) ?? { type: "system", subtype: "init", session_id: "fake-session", model, tools, mcp_servers: [{ name: "orbit_tools", status: "connected" }], plugins: [], claude_code_version: "2.1.330" });
        // A model plane the worker refused (its init line) is killed before it acts.
        await new Promise((r) => setImmediate(r));
        if (child.signals.length > 0) return;
        let n = 0;
        const caller: ToolCaller = {
          prompt,
          args: call.args,
          bridge,
          child,
          call: async (name, args) => {
            n += 1;
            child.line({ type: "assistant", message: { content: [{ type: "tool_use", id: `t${n}`, name: `mcp__orbit_tools__${name}`, input: args }] } });
            const res = await fetch(`${bridge.url}/call`, { method: "POST", headers: { "content-type": "application/json", "x-orbit-run-token": bridge.token, "x-orbit-web": "1" }, body: JSON.stringify({ name, arguments: args }) });
            const body = (await res.json()) as { text?: string; isError?: boolean; error?: { message?: string } };
            return res.status === 200 ? { text: String(body.text ?? ""), isError: body.isError === true } : { text: String(body.error?.message ?? res.status), isError: true };
          },
        };
        try {
          await script(caller);
          child.line({ type: "result", subtype: "success", is_error: false, total_cost_usd: 0.0123, num_turns: n + 1, duration_ms: 1500, result: "done" });
          child.exit(o.exitCode ?? 0);
        } catch (err) {
          child.stderr(String(err));
          child.exit(1);
        }
      })();
    });
  };
}
