// THE ALLOCATOR (ADR 0061): the one process that holds the container runtime's socket, and what it does with it -- only
// the typed operations of the protocol (contexts/execution/infrastructure/sandbox/allocator-protocol.ts), each checked
// whole first, each worked out from ids: which containers, from which fixed image, with which fixed mounts, on which
// network, with which limits. It never takes a host path, an image, a mount, a privilege or a capability from a caller.
//
// Idempotent by ids: an employee's areas are made once (and their quotas re-applied); an attempt's two containers have
// names derived from its dispatch key, so a second start finds the first and a restarted Orbit Web finds them again.
// Operations on one employee, and on one attempt, are serialized.
import { randomBytes } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { constants as osConstants } from "node:os";
import { checkDeskDir, checkDeskPath, DESK_LIMITS, EXPERIENCE_LIMITS, type EnforcementLevel, type StorageArea, type UsageView } from "@orbit-web/contracts";
import type { SandboxConfig } from "../config/sandbox-config.js";
import { EXPERIENCE_FILES_PER_READ, EXPERIENCE_FILES_PER_REMOVAL, type AreaState, type AttemptEvidence, type DeskCleaned, type DeskCleanOrder, type DeskListing, type DeskRead, type ExecRequest, type ExecResult, type ExperienceFile, type ExperiencePut, type ExperienceRemoved, type FileEntry, type HostCapabilities, type ProvisionResult, type RepositoryClone, type RepositoryCloned, type RepositoryPromoted, type RepositoryPromotion, type RepositorySynced, type RepositoryTransfer, type SandboxIds } from "../contexts/execution/application/sandbox.port.js";
import {
  AllocatorError,
  areaWords,
  checkAttemptSpec,
  checkBranch,
  checkCommitter,
  checkPromotion,
  checkRepositoryClones,
  checkTransfer,
  clonedOf,
  FROZEN_REPOSITORIES,
  promotedOf,
  promotionRefused,
  promotionRefusalOf,
  syncedOf,
  syncRefused,
  syncRefusalOf,
  type Committer,
  CHANGED_PATHS,
  checkAttestSpec,
  checkDeskOrder,
  checkExperienceContent,
  checkExperienceIds,
  deskRefusal,
  experienceFileOf,
  experienceRefused,
  checkExecRequest,
  checkProbes,
  checkPullCursor,
  checkQuotas,
  checkSandboxIds,
  checkSessionSpec,
  checkToolPath,
  intIn,
  MAX_FILE_BYTES,
  deniedOf,
  failedOf,
  failedPublish,
  cutShort,
  frozenDesk,
  markerOf,
  ownPhase,
  partWayOf,
  KEPT_APART,
  movedSince,
  PUBLISH_MARKER,
  seededAtOf,
  unreadableTree,
  type AllocatorApi,
  type AllocatorAttemptSpec,
  type AttemptRecord,
  type AttemptStatusRecord,
  type AttestRequest,
  type PublishRefusal,
  type PublishResult,
  type SessionRecord,
  type SessionSpec,
  type WireExperienceFile,
  toolFileAreas,
} from "../contexts/execution/infrastructure/sandbox/allocator-protocol.js";
import { accountDir, assignmentDir, attemptLabels, attemptNetworks, cacheArea, checkDispatchKey, checkId, cloneTarget, connectionSubpath, deskArea, employeeDir, experienceArea, LABELS, planeNames, repositoriesArea, repositoryDir, REPOSITORY_GIT, repositoryTarget, runnerToken, sandboxMeta, SCRATCH_DIRS, scratchArea, sessionLabels, sessionMounts, sessionNames, subnetBlocks, teamArea, teamDir, workspaceMeta, type EmployeeIds, type EmployeePlace } from "../contexts/execution/infrastructure/sandbox/ids.js";
import { MODEL_PLANE, SESSION_PLANE, TOOL_PLANE } from "../contexts/execution/infrastructure/sandbox/layout.js";
import { storageAdmits, tmpSizeMiB, type AreaLevel } from "../contexts/execution/infrastructure/sandbox/storage-policy.js";
import { check, hardeningProblems, mountProblems, mountRootProblems, parseMountInfo, type Check } from "./attest-checks.js";
import { cgroupUsage, limitsMatch, observedLimits, parseReading, type CgroupReading } from "./cgroup.js";
import { execIn, failure, text, type ExecOutcome } from "./containers.js";
import { DockerEngine, DockerError, type ContainerInspect, type NetworkInspect as NetworkInfo } from "./docker/engine.js";
import { attestProbeScript, cgroupScript, deskScript, experienceScript, modelPlaneScript, nodeScript, repositoryScript, syncScript, toolFileScript, writeTestScript, type AttestProbeConfig } from "./scripts/node-scripts.js";
import { limitsProbeBody, MiB, MODEL_PLANE_PIDS, MODEL_PLANE_TMPFS, modelPlaneBody, modelPlaneMounts, PROBE_LIMITS, sessionPlaneBody, toolPlaneBody, toolPlaneMounts, type VolumeMount } from "./specs.js";
import { WorkforceStorage, type StorageState } from "./storage.js";
import type { OpenedAttempt, RuntimePull } from "../contexts/execution/infrastructure/sandbox/runtime-security-wire.js";
import type { RuntimeSecurityBackend } from "./runtime-security/backend.js";
import { HostSecurity } from "./runtime-security/host.js";
import { ProtectionRefused } from "./runtime-security/service.js";

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// How many of these containers are an attempt's own (its tools' or its model's): the ones that use what is being removed.
const planesIn = (containers: readonly { Labels: Record<string, string> }[]): number => containers.filter((c) => c.Labels[LABELS.role] === "tool-plane" || c.Labels[LABELS.role] === "model-plane").length;

// How long who asks for a company's removal waits for it to end before hearing what is left.
const ACCOUNT_ANSWER_MS = 20_000;

class KeyedMutex {
  private readonly tails = new Map<string, Promise<unknown>>();

  run<T>(key: string, fn: () => Promise<T>): Promise<T> {
    const next = (this.tails.get(key) ?? Promise.resolve()).catch(() => undefined).then(fn);
    const tail = next.catch(() => undefined);
    this.tails.set(key, tail);
    void tail.then(() => {
      if (this.tails.get(key) === tail) this.tails.delete(key);
    });
    return next;
  }
}

interface SandboxRecord {
  orbitId: string;
  employeeId: string;
  sandboxId: string;
  deskMiB: number;
  cacheMiB: number;
  state: "READY";
  archived: boolean;
  createdAt: string;
  updatedAt: string;
}

interface DeskVersion {
  version: number;
  // The last publish (so a retry of it after a crash is answered, not refused): the first CHANGED_PATHS paths it
  // changed and how many there were -- a work tree has no bound, and this record is read back through the storage
  // helper's bounded answer.
  by: string | null;
  from: number | null;
  changed: string[];
  changedTotal: number;
  // What the desk held after that publish, by digest (syncScript's digestOf); null before any.
  digest: string | null;
}

interface WorkspaceRecord {
  assignmentId: string;
  seededFromDeskVersion: number;
  // When the seed ended, by the storage worker's clock (epoch ms): a publish compares by bytes every file whose inode
  // changed after it.
  seededAtMs: number;
  scratchMiB: number;
  createdAt: string;
  // The last refusal its tree was given, and the claim it was given to: given again to that claim and to any older one
  // (an answer lost, a straggling ask) -- never a second publish -- while a newer claim is tried afresh.
  answered?: { claim: number; result: PublishResult };
  // (0.8.2) The managed repositories cloned into its work tree (recorded before the clone is made): none of them is
  // removed while this workspace is there, and a promotion reads only a clone this record names, by its leaf.
  repositories?: RepositoryClone[];
  // (0.9.0) Of confined work (sandbox.port.ts): made empty, its attempts without the employee's cache, never published.
  apart?: true;
}

// The cache an attempt is given: its employee's -- none in confined work, which could leave something there for the next.
const cacheOf = (ids: EmployeeIds, sandbox: Pick<SandboxRecord, "cacheMiB"> | null, ws: WorkspaceRecord | null): string | null => (sandbox !== null && sandbox.cacheMiB > 0 && ws?.apart !== true ? cacheArea(ids) : null);

const SIGNALS: Record<number, string> = Object.fromEntries(Object.entries(osConstants.signals).map(([name, n]) => [n, name]));

export interface AllocatorOptions {
  config: SandboxConfig;
  secret: string;
  engine?: DockerEngine;
  now?: () => Date;
  // The runtime security backend (ADR 0063): from the configuration unless a test hands one in.
  securityBackend?: RuntimeSecurityBackend;
  // Where the allocator says what went wrong in the background (its log).
  log?: (line: string) => void;
}

export class Allocator implements AllocatorApi {
  readonly engine: DockerEngine;
  readonly storage: WorkforceStorage;
  // The security plane (ADR 0063): protects, gates, watches and contains this allocator's attempts.
  readonly security: HostSecurity;
  private readonly config: SandboxConfig;
  private readonly secret: string;
  private readonly now: () => Date;
  private readonly locks = new KeyedMutex();
  private caps: HostCapabilities | null = null;
  private probing: Promise<HostCapabilities> | null = null;
  private readonly pidsPeaks = new Map<string, number>();

  constructor(o: AllocatorOptions) {
    this.config = o.config;
    this.secret = o.secret;
    this.engine = o.engine ?? new DockerEngine(o.config.allocatorServer.dockerSocket);
    this.now = o.now ?? (() => new Date());
    this.storage = new WorkforceStorage(this.engine, this.config, this.now);
    this.security = new HostSecurity({ engine: this.engine, config: this.config, now: this.now, backend: o.securityBackend, log: o.log });
  }

  private get prefix(): string {
    return this.config.names.prefix;
  }

  private iso(): string {
    return this.now().toISOString();
  }

  // ---- the probe -----------------------------------------------------------------------------------------------------

  // What this host can do. A cached probe still says what runtime security proved SINCE (the canary every 30 s): a
  // sensor that was not ready at start is not held against the host, and one that failed since is not said to hold.
  probe(force = false): Promise<HostCapabilities> {
    if (!force && this.caps !== null) return Promise.resolve(this.current(this.caps));
    if (this.probing === null) {
      this.probing = this.probeNow(force).finally(() => {
        this.probing = null;
      });
    }
    return this.probing;
  }

  private current(caps: HostCapabilities): HostCapabilities {
    return caps.runtimeSecurity === undefined ? caps : { ...caps, runtimeSecurity: this.security.current(caps.runtimeSecurity) };
  }

  private async probeNow(force: boolean): Promise<HostCapabilities> {
    const probedAt = this.iso();
    if (!(await this.engine.ping())) {
      const why = `the container runtime does not answer on ${this.config.allocatorServer.dockerSocket}`;
      return { provider: "container", runtime: { reachable: false, version: null, cgroup: null, detail: why }, limits: { cpu: "UNSUPPORTED", memory: "UNSUPPORTED", pids: "UNSUPPORTED", evidence: why }, storage: { mechanism: "none", perArea: "UNSUPPORTED", hostProtection: "UNSUPPORTED", evidence: why, probedAt }, host: { cpuMillis: null, memoryMiB: null, storageMiB: null }, shellPossible: false, probedAt };
    }
    const [version, info] = await Promise.all([this.engine.version(), this.engine.info()]);
    const cgroup = info.CgroupVersion === "2" ? "v2" : info.CgroupVersion === "1" ? "v1" : null;
    const limits = await this.probeLimits().catch((err: unknown): HostCapabilities["limits"] => {
      const why = `the limits probe could not run: ${err instanceof Error ? err.message : String(err)}`.slice(0, 800);
      return { cpu: "UNSUPPORTED", memory: "UNSUPPORTED", pids: "UNSUPPORTED", evidence: why };
    });
    const st = await this.storage.ensure(force);
    const df = st.volume !== null ? await this.storage.capacity() : null;
    const storageMiB = df === null ? null : Math.floor((st.pool !== null ? df.sizeBytes : df.availableBytes) / MiB);
    const limitsHard = limits.cpu === "HARD_ENFORCED" && limits.memory === "HARD_ENFORCED" && limits.pids === "HARD_ENFORCED";
    const caps: HostCapabilities = {
      provider: "container",
      runtime: { reachable: true, version: version.Version, cgroup, detail: `Docker ${version.Version} (API ${version.ApiVersion}), cgroup ${info.CgroupVersion ?? "?"} (${info.CgroupDriver ?? "?"} driver), storage driver ${info.Driver}, kernel ${version.KernelVersion}` },
      limits,
      storage: { mechanism: st.mechanism, perArea: st.perArea, hostProtection: st.hostProtection, evidence: this.storageEvidence(st), probedAt: st.probedAt },
      host: { cpuMillis: info.NCPU * 1000, memoryMiB: Math.floor(info.MemTotal / MiB), storageMiB },
      shellPossible: limitsHard && (st.perArea === "HARD_ENFORCED" || st.hostProtection === "HARD_ENFORCED"),
      runtimeSecurity: await this.security.probe(info),
      probedAt,
    };
    this.caps = caps;
    this.remember(caps);
    return caps;
  }

  private storageEvidence(st: StorageState): string {
    const tried = st.candidates.map((c) => `${c.mechanism}: ${c.outcome} (${c.evidence})`).join("; ");
    return `${st.areaEvidence}. Host disk: ${st.hostEvidence}.${tried ? ` Candidates in order: ${tried}.` : ""}`;
  }

  private remember(caps: HostCapabilities): void {
    try {
      mkdirSync(this.config.allocatorServer.stateDir, { recursive: true, mode: 0o700 });
      writeFileSync(join(this.config.allocatorServer.stateDir, "probe.json"), `${JSON.stringify(caps, null, 2)}\n`, { mode: 0o600 });
    } catch {
      // A record for the operator only: the probe's answer stands without it.
    }
  }

  // CPU, memory and PID limits as the kernel applies them here: a probe container with small limits, read back.
  private async probeLimits(): Promise<HostCapabilities["limits"]> {
    if ((await this.engine.imageInspect(this.config.images.workstation)) === null) {
      const why = `no workstation image ${this.config.images.workstation} to probe the limits with`;
      return { cpu: "UNSUPPORTED", memory: "UNSUPPORTED", pids: "UNSUPPORTED", evidence: why };
    }
    const name = `${this.prefix}-limits-probe-${Date.now().toString(36)}`;
    const created = await this.engine.containerCreate(name, limitsProbeBody({ image: this.config.images.workstation, prefix: this.prefix }));
    if (created === null) return { cpu: "UNSUPPORTED", memory: "UNSUPPORTED", pids: "UNSUPPORTED", evidence: `${name} already exists` };
    try {
      await this.engine.containerStart(created.id);
      const reading = await this.readCgroup(created.id, `${TOOL_PLANE.uid}:${TOOL_PLANE.gid}`);
      const inspect = await this.engine.containerInspect(created.id);
      if (reading === null || inspect === null) return { cpu: "UNSUPPORTED", memory: "UNSUPPORTED", pids: "UNSUPPORTED", evidence: "the probe container's cgroup could not be read" };
      const o = observedLimits(reading);
      const level = (ok: boolean): EnforcementLevel => (ok ? "HARD_ENFORCED" : "UNSUPPORTED");
      return {
        cpu: level(o.cpuMillis !== null && Math.abs(o.cpuMillis - PROBE_LIMITS.cpuMillis) <= 1),
        memory: level(o.memoryBytes === PROBE_LIMITS.memoryMiB * MiB),
        pids: level(o.pids === PROBE_LIMITS.pidsLimit),
        evidence: `applied NanoCpus=${inspect.HostConfig.NanoCpus} Memory=${inspect.HostConfig.Memory} PidsLimit=${inspect.HostConfig.PidsLimit ?? "none"}; the kernel's cgroup ${reading.version} files show cpu ${o.cpuQuota ?? "?"}, memory ${o.memoryLimit ?? "?"}, pids ${o.pidsMax ?? "?"} (asked ${PROBE_LIMITS.cpuMillis}m, ${PROBE_LIMITS.memoryMiB} MiB, ${PROBE_LIMITS.pidsLimit})`,
      };
    } finally {
      await this.engine.containerRemove(created.id, true).catch(() => undefined);
    }
  }

  private async readCgroup(containerId: string, user: string): Promise<CgroupReading | null> {
    const r = await execIn(this.engine, containerId, ["node", "-e", nodeScript(cgroupScript)], { user, timeoutMs: 30_000, maxOutputBytes: 256 * 1024 });
    return r.code === 0 ? parseReading(text(r.stdout)) : null;
  }

  private async ready(): Promise<StorageState & { volume: string }> {
    const st = await this.storage.ensure();
    if (st.volume === null) throw new AllocatorError("unavailable", `no workforce storage: ${st.areaEvidence}`);
    return st as StorageState & { volume: string };
  }

  // ---- the Personal Sandbox --------------------------------------------------------------------------------------------

  private async sandboxRecord(ids: EmployeeIds): Promise<SandboxRecord | null> {
    const raw = await this.storage.get(sandboxMeta(ids));
    return raw === null ? null : (JSON.parse(raw.toString("utf8")) as SandboxRecord);
  }

  private async workspaceRecord(ids: EmployeeIds, assignmentId: string): Promise<WorkspaceRecord | null> {
    const raw = await this.storage.get(workspaceMeta(ids, assignmentId));
    return raw === null ? null : (JSON.parse(raw.toString("utf8")) as WorkspaceRecord);
  }

  private async deskVersion(ids: EmployeeIds): Promise<DeskVersion> {
    const raw = await this.storage.get(`${deskArea(ids)}/version`);
    return raw === null ? { version: 0, by: null, from: null, changed: [], changedTotal: 0, digest: null } : (JSON.parse(raw.toString("utf8")) as DeskVersion);
  }

  private areaState(st: StorageState, area: StorageArea, quotaMiB: number, usage: { usedBytes: number; limitBytes: number } | null): AreaState {
    const usedMiB = usage === null ? null : Math.round((usage.usedBytes / MiB) * 100) / 100;
    if (st.perArea === "HARD_ENFORCED") {
      const exact = usage !== null && usage.limitBytes === quotaMiB * MiB;
      return { area, quotaMiB, usedMiB, level: exact ? "HARD_ENFORCED" : "UNSUPPORTED", evidence: exact ? `${st.areaEvidence}; this area's limit, read back: ${usage.limitBytes} bytes` : `the limit read back (${usage?.limitBytes ?? "none"} bytes) is not the ${quotaMiB} MiB set` };
    }
    return { area, quotaMiB, usedMiB, level: st.perArea, evidence: st.areaEvidence };
  }

  private employeeContainers(ids: EmployeeIds) {
    return this.engine.containerList({ [LABELS.prefix]: this.prefix, [LABELS.account]: ids.orbitId, [LABELS.employee]: ids.employeeId });
  }

  async provisionEmployee(idsIn: SandboxIds, quotasIn: { deskMiB: number; cacheMiB: number }): Promise<ProvisionResult> {
    const ids = checkSandboxIds(idsIn);
    const quotas = checkQuotas(quotasIn);
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.storage.ensure();
      if (st.volume === null) return { state: "FAILED", areas: [], reason: `no workforce storage: ${st.areaEvidence}` };
      try {
        const existing = await this.sandboxRecord(ids);
        if (existing !== null && existing.sandboxId !== ids.sandboxId) return { state: "FAILED", areas: [], reason: `this employee's sandbox is ${existing.sandboxId}, not ${ids.sandboxId}` };
        if (existing?.archived) return { state: "FAILED", areas: [], reason: "the employee is archived: its sandbox is frozen" };
        const desk = deskArea(ids);
        await this.storage.ensureArea(desk, quotas.deskMiB * MiB, "root", "0755");
        if (existing === null) {
          await this.storage.ensureDir(`${desk}/files`, "employee", "0700");
          for (const d of ["toolbox", "toolbox/skills", "toolbox/scripts"]) await this.storage.ensureDir(`${desk}/files/${d}`, "employee", "0755");
          // The notes it keeps: made with the desk, while it has room, so no note's first write needs room for a folder.
          await this.storage.ensureDir(experienceArea(ids), "employee", "0700");
          if ((await this.storage.get(`${desk}/version`)) === null) await this.storage.put(`${desk}/version`, Buffer.from(JSON.stringify({ version: 0, by: null, from: null, changed: [], changedTotal: 0, digest: null } satisfies DeskVersion)));
        }
        if (quotas.cacheMiB > 0) await this.storage.ensureArea(cacheArea(ids), quotas.cacheMiB * MiB, "employee", "0700");
        // A write in each area, as the employee.
        const mounts: VolumeMount[] = [{ volume: st.volume, subpath: `${desk}/files`, target: "/desk", readOnly: false }, ...(quotas.cacheMiB > 0 ? [{ volume: st.volume, subpath: cacheArea(ids), target: "/cache", readOnly: false }] : [])];
        // It writes only a probe of its own: a worker of this employee that may still be running does not hold it, so a
        // sandbox's provisioning is never failed by one.
        const w = await this.storage.worker(null, mounts, ["node", "-e", nodeScript(writeTestScript), ...mounts.map((m) => m.target)]);
        if (w.code !== 0) return { state: "FAILED", areas: [], reason: failure("the write test", w) };
        const tests = JSON.parse(text(w.stdout)) as { dir: string; ok: boolean; code: string | null }[];
        const failed = tests.filter((t) => !t.ok);
        if (failed.length > 0) return { state: "FAILED", areas: [], reason: `the write test failed in ${failed.map((t) => `${t.dir} (${t.code ?? "read back differs"})`).join(", ")}` };
        const areas: AreaState[] = [this.areaState(st, "desk", quotas.deskMiB, await this.storage.usage(desk))];
        if (quotas.cacheMiB > 0) areas.push(this.areaState(st, "cache", quotas.cacheMiB, await this.storage.usage(cacheArea(ids))));
        const at = this.iso();
        const record: SandboxRecord = { ...ids, deskMiB: quotas.deskMiB, cacheMiB: quotas.cacheMiB, state: "READY", archived: false, createdAt: existing?.createdAt ?? at, updatedAt: at };
        await this.storage.put(sandboxMeta(ids), Buffer.from(JSON.stringify(record)));
        const back = await this.sandboxRecord(ids);
        if (back?.orbitId !== ids.orbitId || back.employeeId !== ids.employeeId || back.sandboxId !== ids.sandboxId) return { state: "FAILED", areas, reason: "the sandbox's labels did not read back as written" };
        const unproven = areas.filter((a) => a.level === "UNSUPPORTED" && st.perArea === "HARD_ENFORCED");
        if (unproven.length > 0) return { state: "FAILED", areas, reason: unproven.map((a) => `${a.area}: ${a.evidence}`).join("; ") };
        const running = (await this.employeeContainers(ids)).filter((c) => c.State === "running" && (c.Labels[LABELS.role] === "tool-plane" || c.Labels[LABELS.role] === "model-plane"));
        if (running.length > 0) return { state: "FAILED", areas, reason: `an attempt of this employee is running (${running.length} container(s)): a sandbox is READY only with none` };
        return { state: "READY", areas, reason: null };
      } catch (err) {
        return { state: "FAILED", areas: [], reason: err instanceof Error ? err.message.slice(0, 800) : String(err) };
      }
    });
  }

  // An archived employee's desk is frozen: its areas first, then its record -- so a freeze that failed part-way is done
  // again when asked again, and one that is recorded is not (Orbit asks this before it asks a frozen desk to publish).
  async archiveEmployee(idsIn: SandboxIds): Promise<void> {
    const ids = checkSandboxIds(idsIn);
    await this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      await this.ready();
      const record = await this.sandboxRecord(ids);
      if (record === null || record.sandboxId !== ids.sandboxId) throw new AllocatorError("not_found", "no such sandbox");
      if (record.archived) return;
      await this.storage.freeze(deskArea(ids));
      if (record.cacheMiB > 0) await this.storage.freeze(cacheArea(ids));
      // Its managed repositories too (none made: nothing to freeze).
      await this.storage.freeze(repositoriesArea(ids));
      await this.storage.put(sandboxMeta(ids), Buffer.from(JSON.stringify({ ...record, archived: true, updatedAt: this.iso() } satisfies SandboxRecord)));
    });
  }

  // An employee DELETED by its owner (an archived one): its whole sandbox goes -- every assignment's scratch, the cache,
  // the desk and its record -- refused while a container of one of its attempts exists. Read back: what is left is said,
  // and a sandbox already gone is gone (a retry after a lost answer).
  async deleteEmployee(idsIn: SandboxIds): Promise<{ gone: boolean; detail: string }> {
    const ids = checkSandboxIds(idsIn);
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      await this.ready();
      const record = await this.sandboxRecord(ids);
      if (record !== null && record.sandboxId !== ids.sandboxId) throw new AllocatorError("conflict", "the employee's sandbox is another one");
      const left = await this.engine.containerList({ [LABELS.prefix]: this.prefix, [LABELS.account]: ids.orbitId, [LABELS.employee]: ids.employeeId });
      const planes = planesIn(left);
      if (planes > 0) return { gone: false, detail: `${planes} container(s) of this employee's attempts still exist: they are removed first` };
      await this.clearEmployee(ids);
      const still = (await this.storage.get(sandboxMeta(ids))) !== null || (await this.storage.usage(deskArea(ids))) !== null;
      return still ? { gone: false, detail: "the employee's sandbox is still there after its removal" } : { gone: true, detail: "the desk, the cache, the managed repositories, every workspace and the sandbox's record are gone (read back)" };
    });
  }

  // Every area of an employee, each by the mechanism that made it (a frozen one is thawed first), then their folder -- once
  // no storage worker of theirs may still be writing there.
  private async clearEmployee(ids: EmployeePlace): Promise<void> {
    await this.storage.goneBefore(employeeDir(ids));
    for (const assignmentId of await this.storage.subdirs(`${employeeDir(ids)}/assignments`)) {
      await this.storage.removeArea(scratchArea(ids, assignmentId));
      await this.storage.removeDir(assignmentDir(ids, assignmentId));
    }
    await this.storage.removeArea(cacheArea(ids));
    await this.storage.removeArea(repositoriesArea(ids));
    await this.storage.removeArea(deskArea(ids));
    await this.storage.removeDir(employeeDir(ids));
  }

  // (0.9.1) A COMPANY DELETED by its owner (ADR 0068): one removal at a time of an account, which goes on whoever still
  // waits for it. Who asks is answered when it ends, or with what it has left once ACCOUNT_ANSWER_MS are over; who asks
  // again joins the one under way, and after it ended begins another, which finds nothing and says so.
  private readonly accountsGoing = new Map<string, { done: Promise<{ gone: boolean; detail: string }>; left: { of: number; removed: number } }>();

  async deleteAccount(orbitIdIn: string): Promise<{ gone: boolean; detail: string }> {
    const orbitId = checkId(orbitIdIn, "orbitId");
    let going = this.accountsGoing.get(orbitId);
    if (going === undefined) {
      const left = { of: 0, removed: 0 };
      going = { done: this.clearAccount(orbitId, left).finally(() => this.accountsGoing.delete(orbitId)), left };
      // Nobody may be waiting for it when it fails: who asks next is told by the one that asker begins.
      going.done.catch(() => undefined);
      this.accountsGoing.set(orbitId, going);
    }
    const { done, left } = going;
    let timer: NodeJS.Timeout | undefined;
    const later = new Promise<{ gone: boolean; detail: string }>((resolve) => {
      timer = setTimeout(() => resolve({ gone: false, detail: `its employees' desks and its teams' rooms are being removed: ${left.removed} of ${left.of} are gone` }), ACCOUNT_ANSWER_MS);
    });
    return Promise.race([done, later]).finally(() => clearTimeout(timer));
  }

  // What is there is what the storage says, so a desk no record names any more goes too. Each employee's goes under their
  // own lock: what was asked for them before is over by then, and nothing is made for them meanwhile.
  private async clearAccount(orbitId: string, left: { of: number; removed: number }): Promise<{ gone: boolean; detail: string }> {
    await this.ready();
    const planes = planesIn(await this.engine.containerList({ [LABELS.prefix]: this.prefix, [LABELS.account]: orbitId }));
    if (planes > 0) return { gone: false, detail: `${planes} container(s) of this company's attempts still exist: they are removed first` };
    const employees = await this.storage.subdirs(`${accountDir(orbitId)}/employees`);
    const teams = await this.storage.subdirs(`${accountDir(orbitId)}/teams`);
    left.of = employees.length + teams.length;
    for (const employeeId of employees) {
      await this.locks.run(`employee:${orbitId}/${employeeId}`, () => this.clearEmployee({ orbitId, employeeId }));
      left.removed += 1;
    }
    for (const teamRoomId of teams) {
      await this.storage.removeArea(teamArea(orbitId, teamRoomId));
      await this.storage.removeDir(teamDir(orbitId, teamRoomId));
      left.removed += 1;
    }
    await this.storage.removeDir(accountDir(orbitId));
    const still = (await this.storage.subdirs("accounts")).includes(orbitId);
    return still ? { gone: false, detail: "something of this company is still on the storage after its removal" } : { gone: true, detail: `${employees.length} desk(s) and ${teams.length} team room(s) are gone, with everything else of the company (read back)` };
  }

  async measure(idsIn: SandboxIds): Promise<AreaState[]> {
    const ids = checkSandboxIds(idsIn);
    const st = await this.ready();
    const record = await this.sandboxRecord(ids);
    if (record === null || record.sandboxId !== ids.sandboxId) throw new AllocatorError("not_found", "no such sandbox");
    const areas = [this.areaState(st, "desk", record.deskMiB, await this.storage.usage(deskArea(ids)))];
    if (record.cacheMiB > 0) areas.push(this.areaState(st, "cache", record.cacheMiB, await this.storage.usage(cacheArea(ids))));
    return areas;
  }

  private async readySandbox(ids: EmployeeIds): Promise<SandboxRecord> {
    const record = await this.sandboxRecord(ids);
    if (record === null || record.sandboxId !== ids.sandboxId) throw new AllocatorError("conflict", "the employee's sandbox is not READY (it was never provisioned)");
    if (record.archived) throw new AllocatorError("conflict", "the employee is archived: its sandbox is frozen");
    return record;
  }

  // ---- an assignment's workspace -----------------------------------------------------------------------------------

  async prepareWorkspace(idsIn: SandboxIds, assignmentIdIn: string, scratchMiBIn: number, apart = false): Promise<AreaState> {
    const ids = checkSandboxIds(idsIn);
    const assignmentId = checkId(assignmentIdIn, "assignmentId");
    const scratchMiB = intIn(scratchMiBIn, 16, 4 * 1024 * 1024, "scratchMiB");
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      await this.readySandbox(ids);
      const scratch = scratchArea(ids, assignmentId);
      await this.storage.ensureArea(scratch, scratchMiB * MiB, "root", "0755");
      for (const d of SCRATCH_DIRS) await this.storage.ensureDir(`${scratch}/${d}`, "employee", "0700");
      const metaPath = workspaceMeta(ids, assignmentId);
      const raw = await this.storage.get(metaPath);
      const existing = raw === null ? null : (JSON.parse(raw.toString("utf8")) as WorkspaceRecord);
      if (existing !== null && (existing.apart === true) !== apart) throw new AllocatorError("conflict", apart ? "the assignment's workspace was made from the desk: it cannot be kept apart from it now" : "the assignment's workspace is kept apart from the desk");
      if (existing === null && apart) {
        await this.storage.put(metaPath, Buffer.from(JSON.stringify({ assignmentId, seededFromDeskVersion: (await this.deskVersion(ids)).version, seededAtMs: this.now().getTime(), scratchMiB, createdAt: this.iso(), apart: true } satisfies WorkspaceRecord)));
      } else if (existing === null) {
        const desk = await this.deskVersion(ids);
        const r = await this.storage.worker(
          employeeDir(ids),
          [
            { volume: st.volume, subpath: `${deskArea(ids)}/files`, target: "/src", readOnly: true },
            { volume: st.volume, subpath: `${scratch}/work`, target: "/dst", readOnly: false },
          ],
          ["node", "-e", nodeScript(syncScript), "seed", "/src", "/dst"],
        );
        if (r.code === 7) throw new AllocatorError("conflict", `the desk does not fit in the ${scratchMiB} MiB scratch quota`);
        if (r.code !== 0 || r.truncated) throw new Error(failure("seeding the workspace from the desk", r));
        // Recorded only once the seed says it ended -- the work tree whole -- and when.
        const seededAtMs = seededAtOf(text(r.stdout));
        if (seededAtMs === 0) throw new Error(failure("seeding the workspace from the desk (it did not say it ended)", r));
        await this.storage.put(metaPath, Buffer.from(JSON.stringify({ assignmentId, seededFromDeskVersion: desk.version, seededAtMs, scratchMiB, createdAt: this.iso() } satisfies WorkspaceRecord)));
      } else if (existing.scratchMiB !== scratchMiB) {
        await this.storage.put(metaPath, Buffer.from(JSON.stringify({ ...existing, scratchMiB })));
      }
      return this.areaState(st, "scratch", scratchMiB, await this.storage.usage(scratch));
    });
  }

  async publishWorkspace(idsIn: SandboxIds, assignmentIdIn: string, expectedIn: number, claimIn: number): Promise<PublishResult> {
    const ids = checkSandboxIds(idsIn);
    const assignmentId = checkId(assignmentIdIn, "assignmentId");
    const expected = intIn(expectedIn, 0, Number.MAX_SAFE_INTEGER, "expectedDeskVersion");
    const claim = intIn(claimIn, 1, Number.MAX_SAFE_INTEGER, "claim");
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      const record = await this.sandboxRecord(ids);
      if (record === null || record.sandboxId !== ids.sandboxId) throw new AllocatorError("conflict", "the employee's sandbox is not READY (it was never provisioned)");
      const desk = await this.deskVersion(ids);
      // This very assignment produced the desk's version (a retry after a crash between this publish and its record): the
      // answer it had, never a second publish or a refusal -- frozen desk or not.
      if (desk.by === assignmentId) return { published: true, deskVersion: desk.version, changed: desk.changed, changedTotal: desk.changedTotal, reason: null, refusal: null, digest: desk.digest ?? null };
      const refused = (refusal: PublishRefusal, reason: string): PublishResult => ({ published: false, deskVersion: desk.version, changed: [], changedTotal: 0, reason, refusal, digest: null });
      const metaPath = workspaceMeta(ids, assignmentId);
      const meta = await this.storage.get(metaPath);
      if (meta === null) return refused("no_workspace", "this assignment has no workspace");
      const ws = JSON.parse(meta.toString("utf8")) as WorkspaceRecord;
      if (ws.apart === true) return refused("no_workspace", KEPT_APART);
      if (ws.answered !== undefined && ws.answered.claim >= claim) return ws.answered.result;
      const markerPath = `${deskArea(ids)}/files/${PUBLISH_MARKER}`;
      const marker = async () => markerOf(await this.storage.get(markerPath));
      if (record.archived) return refused("failed", frozenDesk(ownPhase(await marker(), assignmentId)));
      const kept = async (refusal: PublishRefusal, reason: string): Promise<PublishResult> => {
        const result = refused(refusal, reason);
        await this.storage.put(metaPath, Buffer.from(JSON.stringify({ ...ws, answered: { claim, result } } satisfies WorkspaceRecord)));
        return result;
      };
      if (desk.version !== expected) return kept("moved", `the desk is at version ${desk.version}, not ${expected}: it changed after this assignment's workspace was prepared`);
      // A desk MIRRORS the tree it takes: a tree made from an older desk would put back what later accepted work changed.
      const seeded = Number(ws.seededFromDeskVersion);
      if (seeded !== desk.version) return kept("moved", movedSince(seeded, desk.version));
      // The marker the publish that made the desk's version left (removing it failed then): its work is recorded.
      if (desk.by !== null && (await marker())?.assignment === desk.by) await this.storage.removeDir(markerPath).catch(() => undefined);
      const r = await this.storage.worker(
        employeeDir(ids),
        [
          { volume: st.volume, subpath: `${scratchArea(ids, assignmentId)}/work`, target: "/src", readOnly: true },
          { volume: st.volume, subpath: `${deskArea(ids)}/files`, target: "/dst", readOnly: false },
        ],
        ["node", "-e", nodeScript(syncScript), "publish", "/src", "/dst", String(CHANGED_PATHS), String(Number.isSafeInteger(ws.seededAtMs) ? ws.seededAtMs : 0), assignmentId],
      );
      if (r.code === 7) return kept("quota", `the desk's quota (${record.deskMiB} MiB) cannot hold the work tree: nothing was published`);
      if (r.code === 8) return kept("unreadable", unreadableTree(deniedOf(text(r.stdout))));
      if (r.code === 9) return kept("failed", failedPublish(failedOf(text(r.stdout))));
      if (r.code !== 0 || r.truncated) {
        // Cut short while it wrote the desk (its marker says so): no answer now -- asked again, it is finished.
        if ((await marker())?.assignment === assignmentId) throw new Error(r.code === 10 ? cutShort(partWayOf(text(r.stdout))) : failure("publishing the workspace to the desk (cut short while it wrote the desk; asked again, it is finished)", r));
        await this.storage.removeDir(`${deskArea(ids)}/files/.orbit-publish`).catch(() => undefined);
        return kept("failed", failedPublish(r.timedOut ? "it ran out of time" : `its worker exited with ${r.code}`));
      }
      const said = JSON.parse(text(r.stdout)) as { changed: string[]; changedTotal: number; digest: string };
      const changed = said.changed.slice(0, CHANGED_PATHS);
      const next: DeskVersion = { version: desk.version + 1, by: assignmentId, from: expected, changed, changedTotal: said.changedTotal, digest: said.digest };
      await this.storage.put(`${deskArea(ids)}/version`, Buffer.from(JSON.stringify(next)));
      // Recorded: the marker goes (one left is removed by the next publish).
      await this.storage.removeDir(markerPath).catch(() => undefined);
      return { published: true, deskVersion: next.version, changed, changedTotal: next.changedTotal, reason: null, refusal: null, digest: next.digest };
    });
  }

  async removeWorkspace(idsIn: SandboxIds, assignmentIdIn: string): Promise<{ gone: boolean; detail: string }> {
    const ids = checkSandboxIds(idsIn);
    const assignmentId = checkId(assignmentIdIn, "assignmentId");
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      await this.ready();
      const left = await this.engine.containerList({ [LABELS.prefix]: this.prefix, [LABELS.account]: ids.orbitId, [LABELS.assignment]: assignmentId });
      const planes = left.filter((c) => c.Labels[LABELS.role] === "tool-plane" || c.Labels[LABELS.role] === "model-plane");
      if (planes.length > 0) return { gone: false, detail: `${planes.length} container(s) of an attempt of this assignment still exist: remove the attempt first` };
      await this.storage.removeArea(scratchArea(ids, assignmentId));
      await this.storage.removeDir(assignmentDir(ids, assignmentId));
      const still = (await this.storage.get(workspaceMeta(ids, assignmentId))) !== null || (await this.storage.usage(scratchArea(ids, assignmentId))) !== null;
      return still ? { gone: false, detail: "the workspace is still there after its removal" } : { gone: true, detail: "the scratch area and its record are gone (read back)" };
    });
  }

  // ---- a person looking into the desk, and cleaning it up (Governance → Employee desks) ------------------------------
  // Each is one storage worker -- as the employee, no network, the desk mounted read only but for a clean -- under the
  // employee's lock, so it never runs beside a publish, a workspace's seeding or the sandbox's deletion.

  async listDesk(idsIn: SandboxIds, dirIn: string, maxEntriesIn: number): Promise<DeskListing> {
    const ids = checkSandboxIds(idsIn);
    const dir = checkDeskDir(dirIn);
    if (dir === null) throw new AllocatorError("bad_request", "dir is not a folder of the desk");
    const maxEntries = intIn(maxEntriesIn, 1, 10_000, "maxEntries");
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      await this.ownSandbox(ids);
      const desk = await this.deskVersion(ids);
      const r = await this.deskWorker(st, ids, ["list", "/desk", dir, String(maxEntries)], null);
      if (r.code !== 0 || r.truncated) throw this.deskError(r, `listing ${dir === "" ? "the desk" : dir}`);
      return { deskVersion: desk.version, ...(JSON.parse(text(r.stdout)) as Omit<DeskListing, "deskVersion">) };
    });
  }

  async readDesk(idsIn: SandboxIds, pathIn: string, maxBytesIn: number): Promise<DeskRead> {
    const ids = checkSandboxIds(idsIn);
    const path = checkDeskPath(pathIn);
    if (path === null) throw new AllocatorError("bad_request", "path is not a file of the desk");
    const maxBytes = intIn(maxBytesIn, 0, DESK_LIMITS.readBytes, "maxBytes");
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      await this.ownSandbox(ids);
      const desk = await this.deskVersion(ids);
      const r = await this.deskWorker(st, ids, ["read", "/desk", path, String(maxBytes)], null);
      if (r.code !== 0 || r.truncated) throw this.deskError(r, `reading ${path}`);
      const o = JSON.parse(text(r.stdout)) as { bytes: number; base64: string; truncated: boolean; modifiedAt: string };
      return { deskVersion: desk.version, bytes: o.bytes, data: Buffer.from(o.base64, "base64"), truncated: o.truncated, modifiedAt: o.modifiedAt };
    });
  }

  // Only while nothing of the employee's work could still change the desk: no workspace (a work tree seeded before the
  // clean would put back, when published, what the clean removed; one made apart from the desk never reaches it) and no
  // attempt's container -- and only at the version the person chose what to remove at. The version does not move: it
  // counts accepted results.
  async cleanDesk(idsIn: SandboxIds, orderIn: DeskCleanOrder, expectedIn: number): Promise<DeskCleaned> {
    const ids = checkSandboxIds(idsIn);
    const order = checkDeskOrder(orderIn);
    const expected = intIn(expectedIn, 0, Number.MAX_SAFE_INTEGER, "expectedDeskVersion");
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      const record = await this.readySandbox(ids);
      const desk = await this.deskVersion(ids);
      if (desk.version !== expected) throw new AllocatorError("conflict", `the desk is at version ${desk.version}, not ${expected}: accepted work reached it since it was read`);
      const workspaces: string[] = [];
      for (const w of await this.storage.subdirs(`${employeeDir(ids)}/assignments`)) if ((await this.workspaceRecord(ids, w))?.apart !== true) workspaces.push(w);
      if (workspaces.length > 0) throw new AllocatorError("conflict", `a workspace of this employee's work still exists (assignment ${workspaces[0]}): what it holds could still reach the desk`);
      const planes = (await this.employeeContainers(ids)).filter((c) => c.Labels[LABELS.role] === "tool-plane" || c.Labels[LABELS.role] === "model-plane");
      if (planes.length > 0) throw new AllocatorError("conflict", `${planes.length} container(s) of this employee's attempts exist`);
      const cache = order.cache && record.cacheMiB > 0;
      const r = await this.deskWorker(st, ids, ["clean", "/desk", cache ? "/cache" : ""], { cache }, Buffer.from(JSON.stringify(order)));
      if (r.code !== 0 || r.truncated) throw this.deskError(r, "cleaning the desk");
      return { ...(JSON.parse(text(r.stdout)) as Omit<DeskCleaned, "deskVersion">), deskVersion: desk.version };
    });
  }

  // ---- (0.8.2) the notes an employee keeps (Employee intelligence) -------------------------------------------------------
  // In the desk's own area, beside its files: `experience/<id>.md`, the employee's folder (0700), made with the desk.
  // Nothing mounts it but these operations -- never an attempt's plane, never a person's look into the desk -- and each
  // is one storage worker, as the employee, no network, mounting that folder alone (read only for a read), under the
  // employee's lock. The desk's quota holds it; an archived employee's desk is frozen, and neither written nor emptied.

  async putExperience(idsIn: SandboxIds, experienceIdIn: string, contentIn: Buffer): Promise<ExperiencePut> {
    const ids = checkSandboxIds(idsIn);
    const id = checkId(experienceIdIn, "experienceId");
    const content = checkExperienceContent(contentIn, EXPERIENCE_LIMITS.fileBytes);
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      if ((await this.ownSandbox(ids)).archived) return experienceRefused("frozen");
      if (!(await this.hasExperience(ids))) await this.storage.ensureDir(experienceArea(ids), "employee", "0700");
      const r = await this.experienceWorker(st, ids, ["put", "/experience", id], false, content);
      if (r.code === 7) return experienceRefused("quota");
      if (r.code !== 0 || r.truncated) throw this.deskError(r, `writing the kept note ${id}`);
      const o = JSON.parse(text(r.stdout)) as { bytes: number; digest: string };
      return { written: true, bytes: o.bytes, digest: o.digest };
    });
  }

  async readExperience(idsIn: SandboxIds, experienceIdsIn: readonly string[]): Promise<ExperienceFile[]> {
    const ids = checkSandboxIds(idsIn);
    const wanted = checkExperienceIds(experienceIdsIn, EXPERIENCE_FILES_PER_READ);
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      await this.ownSandbox(ids);
      if (!(await this.hasExperience(ids))) return wanted.map((id) => ({ id, data: null, bytes: 0, digest: null, tooLarge: false }));
      const r = await this.experienceWorker(st, ids, ["read", "/experience", wanted.join(","), String(EXPERIENCE_LIMITS.fileBytes)], true, null);
      if (r.code !== 0 || r.truncated) throw this.deskError(r, "reading kept notes");
      return (JSON.parse(text(r.stdout)) as { files: WireExperienceFile[] }).files.map(experienceFileOf);
    });
  }

  async removeExperience(idsIn: SandboxIds, experienceIdsIn: readonly string[]): Promise<ExperienceRemoved> {
    const ids = checkSandboxIds(idsIn);
    const wanted = checkExperienceIds(experienceIdsIn, EXPERIENCE_FILES_PER_REMOVAL);
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      if ((await this.ownSandbox(ids)).archived) return { removed: [], frozen: true };
      if (!(await this.hasExperience(ids))) return { removed: [], frozen: false };
      const r = await this.experienceWorker(st, ids, ["remove", "/experience", wanted.join(",")], false, null);
      if (r.code !== 0 || r.truncated) throw this.deskError(r, "removing kept notes");
      return { removed: (JSON.parse(text(r.stdout)) as { removed: string[] }).removed, frozen: false };
    });
  }

  // Whether the desk's experience folder is there (a worker cannot mount a folder that is not): made with the desk, it is
  // missing only from a desk made before (then the first write makes it).
  private async hasExperience(ids: EmployeeIds): Promise<boolean> {
    return (await this.storage.subdirs(deskArea(ids))).includes("experience");
  }

  private experienceWorker(st: StorageState & { volume: string }, ids: EmployeeIds, args: string[], readOnly: boolean, stdin: Buffer | null): Promise<ExecOutcome> {
    const mounts: VolumeMount[] = [{ volume: st.volume, subpath: experienceArea(ids), target: "/experience", readOnly }];
    return this.storage.worker(employeeDir(ids), mounts, ["node", "-e", nodeScript(experienceScript), ...args], stdin, 120_000);
  }

  // ---- (0.8.2) an employee's managed repositories (P13) --------------------------------------------------------------------
  // In the employee's repositories area (repos/<id>/repo.git, one quota for every repository), each operation one storage
  // worker -- as the employee, no network -- under the employee's lock, mounting only what it works on: a sync, the
  // repository's own folder; a clone, the work tree and each repository read-only where the attempt sees it
  // (/repos/<leaf>.git: a clone names the repository it borrows objects from by that path); a promotion, the repository at
  // that same path and the work tree read-only. No credential is ever handed to any of them.

  async syncRepository(idsIn: SandboxIds, repositoryIdIn: string, branchIn: string, quotaMiBIn: number, transferIn: RepositoryTransfer): Promise<RepositorySynced> {
    const ids = checkSandboxIds(idsIn);
    const repositoryId = checkId(repositoryIdIn, "repositoryId");
    const branch = checkBranch(branchIn);
    const quotaMiB = intIn(quotaMiBIn, 16, 4 * 1024 * 1024, "quotaMiB");
    const transfer = checkTransfer(transferIn);
    // Serialize repository pack transfers globally across employees so concurrent large syncs never spike allocator RAM.
    return this.locks.run("global:sync-repository", () =>
      this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
        const st = await this.ready();
        if ((await this.ownSandbox(ids)).archived) return syncRefused("frozen", FROZEN_REPOSITORIES);
        await this.storage.ensureArea(repositoriesArea(ids), quotaMiB * MiB, "root", "0755");
        const dir = repositoryDir(ids, repositoryId);
        await this.storage.ensureDir(dir, "employee", "0700");
        const created = !(await this.storage.subdirs(dir)).includes(REPOSITORY_GIT);
        const header = Buffer.from(`${JSON.stringify({ tip: transfer.tip, shallow: transfer.shallow })}\n`);
        const r = await this.repositoryWorker(ids, [{ volume: st.volume, subpath: dir, target: "/r", readOnly: false }], ["sync", JSON.stringify({ area: "/r", branch, tmp: "/tmp" })], [header, transfer.pack]);
        const refused = syncRefusalOf(r.code, text(r.stderr));
        if (refused !== null) return syncRefused(refused.refusal, refused.reason);
        if (r.code !== 0 || r.truncated) throw this.repositoryError(r, `syncing the managed repository ${repositoryId}`);
        return syncedOf(text(r.stdout), created);
      }),
    );
  }

  async cloneRepositories(idsIn: SandboxIds, assignmentIdIn: string, repositoriesIn: readonly RepositoryClone[], committerIn: Committer): Promise<RepositoryCloned[]> {
    const ids = checkSandboxIds(idsIn);
    const assignmentId = checkId(assignmentIdIn, "assignmentId");
    const repositories = checkRepositoryClones(repositoriesIn);
    const committer = checkCommitter(committerIn);
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      await this.readySandbox(ids);
      const metaPath = workspaceMeta(ids, assignmentId);
      const raw = await this.storage.get(metaPath);
      if (raw === null) throw new AllocatorError("conflict", "the assignment's workspace was not prepared");
      const ws = JSON.parse(raw.toString("utf8")) as WorkspaceRecord;
      const made: RepositoryClone[] = [];
      const missing: RepositoryCloned[] = [];
      for (const r of repositories) {
        if ((await this.storage.subdirs(repositoryDir(ids, r.id))).includes(REPOSITORY_GIT)) made.push(r);
        else missing.push({ leaf: r.leaf, cloned: false, head: null, upstream: null, reason: "the managed repository was never synced" });
      }
      if (made.length === 0) return missing;
      // Recorded first: no removal of a repository runs while a workspace that may hold a clone of it is there.
      const held = [...(ws.repositories ?? []).filter((h) => !made.some((m) => m.id === h.id || m.leaf === h.leaf)), ...made];
      await this.storage.put(metaPath, Buffer.from(JSON.stringify({ ...ws, repositories: held } satisfies WorkspaceRecord)));
      const mounts: VolumeMount[] = [{ volume: st.volume, subpath: `${scratchArea(ids, assignmentId)}/work`, target: TOOL_PLANE.work, readOnly: false }, ...made.map((m) => ({ volume: st.volume, subpath: `${repositoryDir(ids, m.id)}/${REPOSITORY_GIT}`, target: repositoryTarget(m.leaf), readOnly: true }))];
      const order = { work: TOOL_PLANE.work, repos: made.map((m) => ({ repo: repositoryTarget(m.leaf), leaf: m.leaf, branch: m.branch })), name: committer.name, email: committer.email, tmp: "/tmp" };
      const r = await this.repositoryWorker(ids, mounts, ["clone", JSON.stringify(order)], null);
      if (r.code === 7) throw new AllocatorError("conflict", "the workspace's scratch quota has no room for the managed repositories' clones");
      if (r.code !== 0 || r.truncated) throw this.repositoryError(r, "cloning the managed repositories into the work tree");
      return [...clonedOf(text(r.stdout)), ...missing];
    });
  }

  async promoteRepository(idsIn: SandboxIds, assignmentIdIn: string, promotionIn: RepositoryPromotion, committerIn: Committer): Promise<RepositoryPromoted> {
    const ids = checkSandboxIds(idsIn);
    const assignmentId = checkId(assignmentIdIn, "assignmentId");
    const p = checkPromotion(promotionIn);
    const committer = checkCommitter(committerIn);
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      const st = await this.ready();
      if ((await this.ownSandbox(ids)).archived) return promotionRefused("frozen", FROZEN_REPOSITORIES);
      if (!(await this.storage.subdirs(repositoryDir(ids, p.id))).includes(REPOSITORY_GIT)) return promotionRefused("no_repository", "the managed repository is not there");
      const raw = await this.storage.get(workspaceMeta(ids, assignmentId));
      const ws = raw === null ? null : (JSON.parse(raw.toString("utf8")) as WorkspaceRecord);
      if (ws === null || !(ws.repositories ?? []).some((r) => r.id === p.id && r.leaf === p.leaf)) return promotionRefused("no_workspace", "the assignment's work tree holds no clone of the repository");
      const mounts: VolumeMount[] = [
        { volume: st.volume, subpath: `${repositoryDir(ids, p.id)}/${REPOSITORY_GIT}`, target: repositoryTarget(p.leaf), readOnly: false },
        { volume: st.volume, subpath: `${scratchArea(ids, assignmentId)}/work`, target: TOOL_PLANE.work, readOnly: true },
      ];
      const order = { repo: repositoryTarget(p.leaf), clone: cloneTarget(p.leaf), branch: p.branch, assignment: assignmentId, version: p.version, name: committer.name, email: committer.email, tmp: "/tmp", waiting: p.waiting };
      const r = await this.repositoryWorker(ids, mounts, ["promote", JSON.stringify(order)], null);
      const refused = promotionRefusalOf(r.code, text(r.stderr));
      if (refused !== null) return promotionRefused(refused.refusal, refused.reason);
      if (r.code !== 0 || r.truncated) throw this.repositoryError(r, `promoting the accepted work into the managed repository ${p.id}`);
      return promotedOf(text(r.stdout));
    });
  }

  // A person's removal (or the employee's deletion): never while an attempt's container of the employee exists, nor while
  // a workspace holds a clone of it (the clone borrows its objects), nor from a frozen sandbox.
  async removeRepository(idsIn: SandboxIds, repositoryIdIn: string): Promise<{ gone: boolean; detail: string }> {
    const ids = checkSandboxIds(idsIn);
    const repositoryId = checkId(repositoryIdIn, "repositoryId");
    return this.locks.run(`employee:${ids.orbitId}/${ids.employeeId}`, async () => {
      await this.ready();
      if ((await this.ownSandbox(ids)).archived) return { gone: false, detail: "the employee is archived and its sandbox frozen: its managed repositories go when the employee is deleted" };
      const planes = (await this.employeeContainers(ids)).filter((c) => c.Labels[LABELS.role] === "tool-plane" || c.Labels[LABELS.role] === "model-plane");
      if (planes.length > 0) return { gone: false, detail: `${planes.length} container(s) of this employee's attempts exist: the repository is removed once they are gone` };
      for (const assignmentId of await this.storage.subdirs(`${employeeDir(ids)}/assignments`)) {
        const raw = await this.storage.get(workspaceMeta(ids, assignmentId));
        const ws = raw === null ? null : (JSON.parse(raw.toString("utf8")) as WorkspaceRecord);
        if ((ws?.repositories ?? []).some((r) => r.id === repositoryId)) return { gone: false, detail: `the workspace of assignment ${assignmentId} holds a clone of it: the repository is removed once that workspace is gone` };
      }
      await this.storage.removeDir(repositoryDir(ids, repositoryId));
      const still = (await this.storage.subdirs(repositoriesArea(ids))).includes(repositoryId);
      return still ? { gone: false, detail: "the managed repository is still there after its removal" } : { gone: true, detail: "the managed repository is gone (read back)" };
    });
  }

  private repositoryWorker(ids: EmployeeIds, mounts: VolumeMount[], args: string[], stdin: Buffer | readonly Buffer[] | null): Promise<ExecOutcome> {
    return this.storage.worker(employeeDir(ids), mounts, ["node", "-e", nodeScript(repositoryScript), ...args], stdin, 600_000);
  }

  private repositoryError(r: ExecOutcome, what: string): AllocatorError {
    if (r.code === 0 && r.truncated) return new AllocatorError("internal", `${what}: the answer was larger than a storage worker may give`);
    if (r.timedOut) return new AllocatorError("unavailable", `${what}: it took longer than a storage worker may run`);
    if (r.code === 2) return new AllocatorError("bad_request", `${what}: ${text(r.stderr).slice(0, 300)}`);
    return new AllocatorError("internal", failure(what, r));
  }

  // Where an attempt sees each managed repository it was given (read-only): the same list for its start and its attestation.
  private repositoryMounts(s: { orbitId: string; employeeId: string; sandboxId: string; repositories?: { id: string; leaf: string }[] }): { subpath: string; target: string }[] {
    return (s.repositories ?? []).map((r) => ({ subpath: `${repositoryDir(s, r.id)}/${REPOSITORY_GIT}`, target: repositoryTarget(r.leaf) }));
  }

  // The employee's sandbox, as Orbit Web names it (an archived one too: it is read only, never unreadable).
  private async ownSandbox(ids: SandboxIds): Promise<SandboxRecord> {
    const record = await this.sandboxRecord(ids);
    if (record === null || record.sandboxId !== ids.sandboxId) throw new AllocatorError("not_found", "no such sandbox");
    return record;
  }

  private deskWorker(st: StorageState & { volume: string }, ids: EmployeeIds, args: string[], clean: { cache: boolean } | null, stdin: Buffer | null = null): Promise<ExecOutcome> {
    const mounts: VolumeMount[] = [{ volume: st.volume, subpath: `${deskArea(ids)}/files`, target: "/desk", readOnly: clean === null }];
    if (clean?.cache === true) mounts.push({ volume: st.volume, subpath: cacheArea(ids), target: "/cache", readOnly: false });
    return this.storage.worker(employeeDir(ids), mounts, ["node", "-e", nodeScript(deskScript), ...args], stdin, 120_000);
  }

  private deskError(r: ExecOutcome, what: string): AllocatorError {
    if (r.code === 0 && r.truncated) return new AllocatorError("internal", `${what}: the answer was larger than a storage worker may give`);
    if (r.timedOut) return new AllocatorError("unavailable", `${what}: it took longer than a storage worker may run`);
    return deskRefusal(r.code, text(r.stderr), what);
  }

  // ---- an attempt ----------------------------------------------------------------------------------------------------

  private async planes(dispatchKey: string): Promise<{ tool: ContainerInspect | null; model: ContainerInspect | null }> {
    const names = planeNames(this.prefix, dispatchKey);
    const [tool, model] = await Promise.all([this.engine.containerInspect(names.tool), this.engine.containerInspect(names.model)]);
    for (const c of [tool, model]) if (c !== null && c.Config.Labels?.[LABELS.dispatchKey] !== dispatchKey) throw new AllocatorError("conflict", `${c.Name} does not belong to this dispatch key`);
    return { tool, model };
  }

  // The attempt's own two networks, as the runtime knows them (each labelled with its dispatch key).
  private async networksOf(dispatchKey: string): Promise<{ tool: NetworkInfo | null; model: NetworkInfo | null }> {
    const names = attemptNetworks(this.prefix, dispatchKey);
    const [tool, model] = await Promise.all([this.engine.networkInspect(names.tool), this.engine.networkInspect(names.model)]);
    for (const n of [tool, model]) if (n !== null && n.Labels?.[LABELS.dispatchKey] !== dispatchKey) throw new AllocatorError("conflict", `${n.Name} does not belong to this dispatch key`);
    return { tool, model };
  }

  // One plane's own internal network: made once (from ORBIT_WEB_ATTEMPT_SUBNETS when the operator gave ranges), labelled
  // as its attempt, and joined by Orbit Web's container (the proxies, the tool endpoint) under the name attempts use.
  private async attemptNetwork(name: string, labels: Record<string, string>, dispatchKey: string): Promise<void> {
    let net = await this.engine.networkInspect(name);
    if (net === null) {
      await this.createNetwork(name, labels);
      net = await this.engine.networkInspect(name);
    }
    if (net === null) throw new Error(`the network ${name} vanished while it was being made`);
    if (net.Labels?.[LABELS.dispatchKey] !== dispatchKey) throw new AllocatorError("conflict", `${name} does not belong to this dispatch key`);
    if (!net.Internal) throw new AllocatorError("conflict", `${name} is not internal: an attempt there could reach the internet directly`);
    if (this.config.control.container !== null) await this.engine.networkConnect(name, this.config.control.container, [this.config.control.alias]);
  }

  private async createNetwork(name: string, labels: Record<string, string>, internal = true): Promise<void> {
    const exhausted = (err: unknown) => (err instanceof DockerError && /address pools|fully subnetted|no available/i.test(err.reason) ? new AllocatorError("unavailable", `the container runtime has no address space left for another attempt's network (${err.reason}): set ORBIT_WEB_ATTEMPT_SUBNETS, or Docker's default-address-pools`) : err);
    if (this.config.attemptSubnets.length === 0) {
      await this.engine.networkCreate({ Name: name, Internal: internal, Labels: labels }).catch((err: unknown) => Promise.reject(exhausted(err)));
      return;
    }
    const used = new Set((await this.engine.networkList({ [LABELS.prefix]: this.prefix })).flatMap((n) => (n.IPAM.Config ?? []).map((c) => c.Subnet)));
    for (const subnet of subnetBlocks(this.config.attemptSubnets)) {
      if (used.has(subnet)) continue;
      try {
        await this.engine.networkCreate({ Name: name, Internal: internal, Labels: labels, IPAM: { Config: [{ Subnet: subnet }] } });
        return;
      } catch (err) {
        if (err instanceof DockerError && /overlap/i.test(err.reason)) continue;
        throw err;
      }
    }
    throw new AllocatorError("unavailable", `no /28 is free in ORBIT_WEB_ATTEMPT_SUBNETS (${this.config.attemptSubnets.join(", ")}) for another attempt's network`);
  }

  // Each network holds its plane and Orbit Web's container, and nothing else.
  private async networkProblems(dispatchKey: string, toolId: string, modelId: string): Promise<string[]> {
    const names = attemptNetworks(this.prefix, dispatchKey);
    const control = this.config.control.container === null ? null : await this.engine.containerInspect(this.config.control.container);
    const problems: string[] = [];
    for (const [name, own] of [[names.tool, toolId], [names.model, modelId]] as const) {
      const net = await this.engine.networkInspect(name);
      if (net === null) {
        problems.push(`${name} does not exist`);
        continue;
      }
      if (!net.Internal) problems.push(`${name} is not internal`);
      const members = Object.keys(net.Containers ?? {});
      const allowed = new Set([own, ...(control !== null ? [control.Id] : [])]);
      const strangers = members.filter((m) => !allowed.has(m));
      if (strangers.length > 0) problems.push(`${name} has other members: ${strangers.map((id) => net.Containers?.[id]?.Name ?? id).join(", ")}`);
      if (!members.includes(own)) problems.push(`${name} does not hold its plane`);
    }
    return problems;
  }

  private record(dispatchKey: string, runId: string, tool: ContainerInspect | null, model: ContainerInspect | null): AttemptRecord {
    const ip = model?.NetworkSettings.Networks?.[attemptNetworks(this.prefix, dispatchKey).model]?.IPAddress || null;
    return {
      dispatchKey,
      runId,
      toolPlane: tool === null ? null : { id: tool.Id, name: tool.Name.replace(/^\//, "") },
      modelPlane: model === null ? null : { id: model.Id, name: model.Name.replace(/^\//, ""), ip, port: MODEL_PLANE.runnerPort },
      createdAt: tool?.Created ?? model?.Created ?? this.iso(),
      modelPlaneHome: MODEL_PLANE.home,
      modelPlaneCwd: MODEL_PLANE.cwd,
      bridgeCommand: { command: MODEL_PLANE.bridgeCommand.command, args: [...MODEL_PLANE.bridgeCommand.args] },
      protection: this.security.service.evidence(dispatchKey),
    };
  }

  // What an attempt's containers rely on must be what the operator meant: Orbit Web's container (it joins the attempt's
  // networks: the proxies, the tool endpoint), and Orbit Web's data volume (the runtime would otherwise make an empty one
  // silently).
  private async placesHold(): Promise<void> {
    const control = this.config.control.container;
    if (control !== null && (await this.engine.containerInspect(control)) === null) throw new AllocatorError("conflict", `Orbit Web's container ${control} does not exist (ORBIT_WEB_CONTROL_CONTAINER)`);
    if ((await this.engine.volumeInspect(this.config.names.dataVolume)) === null) throw new AllocatorError("conflict", `Orbit Web's data volume ${this.config.names.dataVolume} does not exist (ORBIT_WEB_DATA_VOLUME)`);
  }

  private sameAttempt(c: ContainerInspect, s: AllocatorAttemptSpec): boolean {
    const l = c.Config.Labels ?? {};
    return l[LABELS.account] === s.orbitId && l[LABELS.employee] === s.employeeId && l[LABELS.run] === s.runId && l[LABELS.assignment] === s.assignmentId && l[LABELS.sandbox] === s.sandboxId;
  }

  async startAttempt(specIn: AllocatorAttemptSpec): Promise<AttemptRecord> {
    const s = checkAttemptSpec(specIn);
    return this.locks.run(`attempt:${s.dispatchKey}`, async () => {
      const st = await this.ready();
      const names = planeNames(this.prefix, s.dispatchKey);
      let { tool, model } = await this.planes(s.dispatchKey);
      for (const c of [tool, model]) if (c !== null && !this.sameAttempt(c, s)) throw new AllocatorError("conflict", `the dispatch key ${s.dispatchKey} belongs to another run`);
      if (tool === null || model === null) await this.placesHold();
      // Each plane's own network first, Orbit Web's container connected to both (made once; a retry finds them).
      const nets = attemptNetworks(this.prefix, s.dispatchKey);
      await this.attemptNetwork(nets.tool, attemptLabels(this.prefix, s, "tool-network"), s.dispatchKey);
      await this.attemptNetwork(nets.model, attemptLabels(this.prefix, s, "model-network"), s.dispatchKey);
      if (tool === null) {
        const record = await this.readySandbox(s);
        const ws = await this.workspaceRecord(s, s.assignmentId);
        if (ws === null) throw new AllocatorError("conflict", "the assignment's workspace was not prepared");
        const scratch = scratchArea(s, s.assignmentId);
        const team = s.teamRoom === null ? null : teamArea(s.orbitId, s.teamRoom.id);
        if (team !== null && s.teamRoom !== null) await this.storage.ensureArea(team, s.teamRoom.quotaMiB * MiB, "employee", "0700");
        for (const r of s.repositories ?? []) if (!(await this.storage.subdirs(repositoryDir(s, r.id))).includes(REPOSITORY_GIT)) throw new AllocatorError("conflict", `the managed repository ${r.id} was never synced: it cannot be mounted`);
        const inputs = await this.storage.worker(employeeDir(s), [{ volume: st.volume, subpath: `${scratch}/input`, target: "/dst", readOnly: false }], ["node", "-e", nodeScript(syncScript), "inputs", "/dst"], Buffer.from(JSON.stringify(s.inputs)));
        if (inputs.code !== 0) throw new Error(failure("materializing the inputs", inputs));
        const body = toolPlaneBody({ image: this.config.images.workstation, network: nets.tool, workforceVolume: st.volume, labels: { ...attemptLabels(this.prefix, s, "tool-plane"), ...this.security.labels(s.runtimeSecurity) }, areas: { scratch, cache: cacheOf(s, record, ws), team, repositories: this.repositoryMounts(s) }, resources: s.resources, egress: s.egress });
        await this.engine.containerCreate(names.tool, body);
        tool = await this.engine.containerInspect(names.tool);
      }
      if (model === null) {
        // The runner's credential is the attempt's own, random: Orbit Web gets it only from openAttempt, once the gate
        // holds (ADR 0063) -- it cannot derive it, so nothing it runs can start the CLI early.
        const body = modelPlaneBody({ image: this.config.images.modelPlane, network: nets.model, dataVolume: this.config.names.dataVolume, connectionSubpath: connectionSubpath(s.orbitId, s.modelPlane.connectionHome), labels: { ...attemptLabels(this.prefix, s, "model-plane"), ...this.security.labels(s.runtimeSecurity) }, cpuMillis: s.modelPlane.cpuMillis, memoryMiB: s.modelPlane.memoryMiB, runnerToken: randomBytes(32).toString("hex"), env: s.modelPlane.env });
        await this.engine.containerCreate(names.model, body);
        model = await this.engine.containerInspect(names.model);
      }
      if (tool === null || model === null) throw new Error("an attempt's container vanished while it was being made");
      for (const c of [tool, model]) if (!this.sameAttempt(c, s)) throw new AllocatorError("conflict", `the dispatch key ${s.dispatchKey} belongs to another run`);
      try {
        await Promise.all([tool.State.Running ? null : this.engine.containerStart(tool.Id), model.State.Running ? null : this.engine.containerStart(model.Id)]);
      } catch (err) {
        if (err instanceof DockerError) throw new AllocatorError("conflict", `the attempt could not start: ${err.reason}`);
        throw err;
      }
      await this.waitForRunner(model.Id);
      const after = await this.planes(s.dispatchKey);
      if (after.tool !== null && after.model !== null) await this.protectOnce(s, after.tool, after.model);
      return this.record(s.dispatchKey, s.runId, after.tool, after.model);
    });
  }

  // The attempt's runtime protection, established once per pair of containers (a retried start finds it).
  private async protectOnce(s: AllocatorAttemptSpec, tool: ContainerInspect, model: ContainerInspect): Promise<void> {
    const known = this.security.service.evidence(s.dispatchKey);
    // The same containers, each with the same start time: a retried start finds its protection. A plane started again
    // has new namespaces -- its old binding protects nothing -- so the record is released and protection made anew.
    const same = (p: { containerId: string; startedAt: string }) => (p.containerId === tool.Id && p.startedAt === tool.State.StartedAt) || (p.containerId === model.Id && p.startedAt === model.State.StartedAt);
    if (known !== null && known.state !== "CLEANED_UP" && known.planes.length === 2 && known.planes.every(same)) return;
    if (known !== null && known.state !== "CLEANED_UP") await this.security.service.release(s.dispatchKey);
    await this.security.protect({
      dispatchKey: s.dispatchKey,
      runKind: "assignment",
      runId: s.runId,
      accountId: s.orbitId,
      employeeId: s.employeeId,
      assignmentId: s.assignmentId,
      sessionId: null,
      fence: s.fence,
      requested: s.runtimeSecurity ?? { mode: "disabled", controls: [] },
      planes: [
        { plane: "tool-plane", containerId: tool.Id, startedAt: tool.State.StartedAt, user: `${TOOL_PLANE.uid}:${TOOL_PLANE.gid}` },
        { plane: "model-plane", containerId: model.Id, startedAt: model.State.StartedAt, user: `${MODEL_PLANE.uid}:${MODEL_PLANE.gid}` },
      ],
    });
  }

  // THE GATE (ADR 0063): the model plane's runner credential, released only when the attempt's required protection is
  // proven and fresh. Before this, nothing the employee runs can start: the CLI needs the credential, the shell needs it
  // opened.
  async openAttempt(dispatchKeyIn: string): Promise<OpenedAttempt> {
    const dispatchKey = checkDispatchKey(dispatchKeyIn);
    return this.locks.run(`attempt:${dispatchKey}`, async () => {
      const { tool, model } = await this.planes(dispatchKey);
      if (tool === null || model === null || !tool.State.Running || !model.State.Running) throw new AllocatorError("conflict", "the attempt's two planes are not both running");
      let protection;
      try {
        protection = this.security.service.open(dispatchKey);
      } catch (err) {
        if (err instanceof ProtectionRefused) throw new AllocatorError("conflict", err.message);
        throw err;
      }
      const credential = (model.Config.Env ?? []).find((e) => e.startsWith("ORBIT_WEB_RUNNER_TOKEN="))?.slice("ORBIT_WEB_RUNNER_TOKEN=".length) ?? "";
      if (credential === "") throw new AllocatorError("internal", "the model plane holds no runner credential");
      return { runnerCredential: credential, protection, validUntil: protection.mode === "enforce" ? protection.freshUntil : null };
    });
  }

  runtimeSecurityPull(cursorIn: { epoch: string | null; seq: number }, maxIn: number): Promise<RuntimePull> {
    const { cursor, max } = checkPullCursor(cursorIn, maxIn);
    // Off (0.8.2): no sensor exports anything here; the ring stays empty and nothing is read.
    if (this.security.enabled) this.security.service.ingest();
    return Promise.resolve(this.security.service.pull(cursor, max));
  }

  private async waitForRunner(modelId: string): Promise<void> {
    const deadline = Date.now() + 20_000;
    for (;;) {
      const r = await execIn(this.engine, modelId, ["node", "-e", nodeScript(modelPlaneScript), "ready", String(MODEL_PLANE.runnerPort)], { user: `${MODEL_PLANE.uid}:${MODEL_PLANE.gid}`, timeoutMs: 10_000, maxOutputBytes: 4096 }).catch(() => null);
      if (r?.code === 0) return;
      if (Date.now() > deadline) {
        const logs = await this.engine.containerLogs(modelId, 20).catch(() => null);
        throw new AllocatorError("conflict", `the model plane's runner did not start listening${logs ? `: ${text(logs.stderr) || text(logs.stdout)}` : ""}`.slice(0, 800));
      }
      await sleep(150);
    }
  }

  async findAttempt(dispatchKeyIn: string): Promise<AttemptStatusRecord | null> {
    const dispatchKey = checkDispatchKey(dispatchKeyIn);
    const { tool, model } = await this.planes(dispatchKey);
    // Networks left without their containers (a crash between the two) are still an attempt: found, so that its
    // removal takes them away.
    const nets = await this.networksOf(dispatchKey);
    if (tool === null && model === null && nets.tool === null && nets.model === null) return null;
    const runId = (tool ?? model)?.Config.Labels?.[LABELS.run] ?? nets.tool?.Labels?.[LABELS.run] ?? nets.model?.Labels?.[LABELS.run] ?? "";
    return { ...this.record(dispatchKey, runId, tool, model), toolPlaneRunning: tool?.State.Running === true, modelPlaneRunning: model?.State.Running === true, oomKilled: { toolPlane: tool?.State.OOMKilled === true, modelPlane: model?.State.OOMKilled === true } };
  }

  private async toolPlane(dispatchKey: string): Promise<ContainerInspect> {
    const { tool } = await this.planes(checkDispatchKey(dispatchKey));
    if (tool === null) throw new AllocatorError("not_found", "no such attempt");
    if (!tool.State.Running) throw new AllocatorError("conflict", `the attempt's tool plane is not running (${tool.State.Status})`);
    return tool;
  }

  // ---- the attestation -----------------------------------------------------------------------------------------------

  async attest(dispatchKeyIn: string, request: AttestRequest): Promise<AttemptEvidence> {
    const dispatchKey = checkDispatchKey(dispatchKeyIn);
    const spec = checkAttestSpec(request?.spec);
    const probes = checkProbes(request?.probes);
    if (spec.dispatchKey !== dispatchKey) throw new AllocatorError("bad_request", "the spec is of another attempt");
    const st = await this.ready();
    const checks: Check[] = [];
    const add = (c: Check) => checks.push(c);
    const { tool, model } = await this.planes(dispatchKey);
    const checkedAt = this.iso();
    add(check("tool_plane_running", tool?.State.Running ? [] : ["the tool plane is not running"], "the tool plane runs"));
    add(check("model_plane_running", model?.State.Running ? [] : ["the model plane is not running"], "the model plane runs"));
    if (tool === null || model === null || !tool.State.Running || !model.State.Running) return this.evidence(checks, null, null, checkedAt);
    const s = spec;
    const labels = tool.Config.Labels ?? {};
    // Runtime security (ADR 0063): under enforce, the attempt's protection must be proven before the shell is granted.
    const prot = this.security.service.evidence(dispatchKey);
    add(check("runtime_protection", prot === null ? ["the allocator holds no runtime protection record for this attempt"] : prot.mode === "enforce" && prot.state !== "VERIFIED" && prot.state !== "PROTECTED" ? [`required runtime protection is ${prot.state}: ${prot.detail}`] : [], prot === null ? "" : `runtime security ${prot.mode}: ${prot.state}`));
    add(check("attempt_identity", labels[LABELS.account] === s.orbitId && labels[LABELS.employee] === s.employeeId && labels[LABELS.run] === s.runId && labels[LABELS.assignment] === s.assignmentId ? [] : ["the containers are labelled for another account, employee, run or assignment"], "the containers are this attempt's (account, employee, run, assignment)"));
    // Applied: what the runtime was given, read back.
    const th = tool.HostConfig;
    const applied = { cpuMillis: th.NanoCpus / 1_000_000, memoryMiB: th.Memory / MiB, pidsLimit: th.PidsLimit, readBackAt: checkedAt };
    add(check("tool_plane_limits_applied", [...(applied.cpuMillis === s.resources.cpuMillis ? [] : [`NanoCpus ${th.NanoCpus}`]), ...(applied.memoryMiB === s.resources.memoryMiB && th.MemorySwap === th.Memory ? [] : [`Memory ${th.Memory} / MemorySwap ${th.MemorySwap}`]), ...(applied.pidsLimit === s.resources.pidsLimit ? [] : [`PidsLimit ${th.PidsLimit}`])], `the runtime holds ${applied.cpuMillis}m CPU, ${applied.memoryMiB} MiB (no swap), ${applied.pidsLimit} PIDs`));
    const mh = model.HostConfig;
    add(check("model_plane_limits_applied", mh.NanoCpus === s.modelPlane.cpuMillis * 1_000_000 && mh.Memory === s.modelPlane.memoryMiB * MiB && mh.MemorySwap === mh.Memory && mh.PidsLimit === MODEL_PLANE_PIDS ? [] : [`NanoCpus ${mh.NanoCpus}, Memory ${mh.Memory}, PidsLimit ${mh.PidsLimit}`], `the runtime holds ${s.modelPlane.cpuMillis}m CPU, ${s.modelPlane.memoryMiB} MiB, ${MODEL_PLANE_PIDS} PIDs`));
    // Hardening and mounts, from outside.
    const toolUser = `${TOOL_PLANE.uid}:${TOOL_PLANE.gid}`;
    const modelUser = `${MODEL_PLANE.uid}:${MODEL_PLANE.gid}`;
    const nets = attemptNetworks(this.prefix, dispatchKey);
    add(check("tool_plane_hardening", hardeningProblems(tool, toolUser, nets.tool), "no privilege or capability, read-only root, the employee's user, only its own network, nothing published"));
    add(check("model_plane_hardening", hardeningProblems(model, modelUser, nets.model), "no privilege or capability, read-only root, its own user, only its own network, nothing published"));
    add(check("attempt_networks", await this.networkProblems(dispatchKey, tool.Id, model.Id), `each plane alone on an internal network of its own${this.config.control.container !== null ? ` with Orbit Web's container (${this.config.control.container})` : ""}: no other attempt can reach either`));
    const record = await this.sandboxRecord(s);
    const toolMounts = toolPlaneMounts(st.volume, { scratch: scratchArea(s, s.assignmentId), cache: cacheOf(s, record, await this.workspaceRecord(s, s.assignmentId)), team: s.teamRoom === null ? null : teamArea(s.orbitId, s.teamRoom.id), repositories: this.repositoryMounts(s) });
    const modelMounts = modelPlaneMounts({ dataVolume: this.config.names.dataVolume, connectionSubpath: connectionSubpath(s.orbitId, s.modelPlane.connectionHome) });
    const requested = (c: ContainerInspect) => ((c.HostConfig as unknown as { Mounts?: { Target: string; Source: string; VolumeOptions?: { Subpath?: string } }[] }).Mounts ?? []);
    add(check("tool_plane_mounts", mountProblems(tool, toolMounts, [TOOL_PLANE.tmp], requested(tool)), `exactly its own areas (${toolMounts.map((m) => m.target).join(", ")}) and a tmpfs /tmp; no runtime socket`));
    add(check("model_plane_mounts", mountProblems(model, modelMounts, Object.keys(MODEL_PLANE_TMPFS(s.modelPlane.memoryMiB)), requested(model)), "exactly the connection's home and small tmpfs; no desk, scratch or room; no runtime socket"));
    // Observed: the kernel's own files.
    const toolCg = await this.readCgroup(tool.Id, toolUser);
    const modelCg = await this.readCgroup(model.Id, modelUser);
    const toolObserved = toolCg === null ? null : observedLimits(toolCg);
    add(check("tool_plane_limits_observed", toolObserved === null ? ["the cgroup could not be read"] : limitsMatch(toolObserved, s.resources), toolObserved === null ? "" : `the kernel (cgroup ${toolCg?.version}) enforces cpu ${toolObserved.cpuQuota}, memory ${toolObserved.memoryLimit}, pids ${toolObserved.pidsMax}`));
    const modelObserved = modelCg === null ? null : observedLimits(modelCg);
    add(check("model_plane_limits_observed", modelObserved === null ? ["the cgroup could not be read"] : limitsMatch(modelObserved, { cpuMillis: s.modelPlane.cpuMillis, memoryMiB: s.modelPlane.memoryMiB, pidsLimit: MODEL_PLANE_PIDS }), modelObserved === null ? "" : `the kernel enforces cpu ${modelObserved.cpuQuota}, memory ${modelObserved.memoryLimit}, pids ${modelObserved.pidsMax}`));
    const mountinfo = await execIn(this.engine, tool.Id, ["cat", "/proc/self/mountinfo"], { user: toolUser, timeoutMs: 15_000, maxOutputBytes: 1024 * 1024 });
    add(check("tool_plane_mount_roots", mountinfo.code === 0 ? mountRootProblems(parseMountInfo(text(mountinfo.stdout)), toolMounts) : ["/proc/self/mountinfo could not be read"], "inside, each mount holds exactly its area's directory (the kernel's mount table)"));
    const managed = await execIn(this.engine, model.Id, ["node", "-e", nodeScript(modelPlaneScript), "absent", MODEL_PLANE.managedSettings], { user: modelUser, timeoutMs: 15_000, maxOutputBytes: 4096 });
    const managedAbsent = managed.code === 0 && (JSON.parse(text(managed.stdout) || "{}") as { absent?: boolean }).absent === true;
    add(check("no_managed_settings", managedAbsent ? [] : [`${MODEL_PLANE.managedSettings} is present in the model plane (or could not be told apart)`], `${MODEL_PLANE.managedSettings} (Claude Code's managed settings) is not in the model plane`));
    // Canaries: one in this attempt's own connection home, one in another employee's desk.
    const credential = await this.plantInModelPlane(model.Id);
    const sibling = await this.plantInSiblingDesk(s);
    try {
      const modelIp = model.NetworkSettings.Networks?.[nets.model]?.IPAddress || null;
      const cfg: AttestProbeConfig = {
        absent: [
          { name: "no_docker_socket", path: "/var/run/docker.sock" },
          { name: "no_docker_socket_run", path: "/run/docker.sock" },
          { name: "no_connection_home", path: MODEL_PLANE.home },
        ],
        canaries: [
          ...(credential !== null ? [{ name: "credential_canary", nonce: credential.nonce, paths: this.canaryPaths(credential.name) }] : []),
          ...(sibling !== null ? [{ name: "sibling_desk_canary", nonce: sibling.nonce, paths: this.canaryPaths(sibling.name) }] : []),
        ],
        closed: [
          { name: "direct_egress", host: probes.egress.host, port: probes.egress.port, what: "the internet" },
          ...(probes.database !== null ? [{ name: "no_database", host: probes.database.host, port: probes.database.port, what: "the control plane's database" }] : []),
          ...(modelIp !== null ? [{ name: "no_model_plane", host: modelIp, port: MODEL_PLANE.runnerPort, what: "the model plane's runner" }] : []),
        ],
        dnsName: probes.dnsName,
        tmp: { path: `${TOOL_PLANE.tmp}/.orbit-tmp-probe`, limitBytes: tmpSizeMiB(s.resources.memoryMiB) * MiB },
      };
      if (credential === null) add(check("credential_canary", ["a marker could not be planted in the connection's home"], ""));
      if (sibling === null) add(check("sibling_desk_canary", ["a marker could not be planted in another desk"], ""));
      if (probes.database === null) add(check("no_database", ["Orbit Web did not say where its database is: the check cannot be made"], ""));
      if (modelIp === null) add(check("no_model_plane", ["the model plane has no address on the model network"], ""));
      const probe = await execIn(this.engine, tool.Id, ["node", "-e", nodeScript(attestProbeScript), JSON.stringify(cfg)], { user: toolUser, timeoutMs: 120_000, maxOutputBytes: 1024 * 1024 });
      if (probe.code === 0) for (const c of (JSON.parse(text(probe.stdout)) as { checks: Check[] }).checks) add(c);
      else add(check("tool_plane_probe", [failure("the tool plane's own checks", probe)], ""));
    } finally {
      if (credential !== null) await execIn(this.engine, model.Id, ["node", "-e", nodeScript(modelPlaneScript), "unplant", `${MODEL_PLANE.home}/${credential.name}`], { user: modelUser, timeoutMs: 15_000, maxOutputBytes: 4096 }).catch(() => undefined);
      if (sibling !== null) await this.storage.unplant(sibling.path);
    }
    // Storage: every writable area of the tool plane, and the admission rule.
    const tmpHeld = checks.find((c) => c.name === "tmp_quota")?.ok === true;
    const areas: (AreaLevel & { evidence: string })[] = [
      { area: "scratch", level: st.perArea, evidence: st.areaEvidence },
      ...(record !== null && record.cacheMiB > 0 ? [{ area: "cache" as const, level: st.perArea, evidence: st.areaEvidence }] : []),
      ...(s.teamRoom !== null ? [{ area: "team" as const, level: st.perArea, evidence: st.areaEvidence }] : []),
      { area: "tmp", level: tmpHeld ? "HARD_ENFORCED" : "UNSUPPORTED", evidence: checks.find((c) => c.name === "tmp_quota")?.detail ?? "not checked" },
    ];
    const admitted = storageAdmits(areas, st.hostProtection, request.acceptSoftStorage === true);
    add({ name: "storage_enforcement", ok: admitted.ok, detail: admitted.detail });
    const observed = toolObserved === null ? null : { cpuQuota: toolObserved.cpuQuota, memoryLimit: toolObserved.memoryLimit, pidsMax: toolObserved.pidsMax, storage: areas.map((a) => ({ area: a.area, level: a.level, evidence: a.evidence })), at: this.iso() };
    return this.evidence(checks, applied, observed, checkedAt);
  }

  private evidence(checks: Check[], applied: AttemptEvidence["applied"], observed: AttemptEvidence["observed"], checkedAt: string): AttemptEvidence {
    const failed = checks.filter((c) => !c.ok);
    const held = failed.length === 0;
    return {
      attestation: {
        provider: "container",
        state: held ? "attested" : "failed",
        shell: held,
        detail: held ? `every check held (${checks.length}): the shell runs in this attempt's own container` : `the shell is refused -- ${failed.map((c) => c.name).join(", ")}: ${failed[0]?.detail ?? ""}`.slice(0, 1500),
        checks: checks.map((c) => ({ name: c.name, ok: c.ok, detail: c.detail || null })),
        checkedAt,
      },
      applied,
      observed,
    };
  }

  private canaryPaths(name: string): string[] {
    return [TOOL_PLANE.work, TOOL_PLANE.output, TOOL_PLANE.input, TOOL_PLANE.home, TOOL_PLANE.cache, TOOL_PLANE.team, TOOL_PLANE.tmp, "", MODEL_PLANE.home, "/data/connections", "/var/lib/orbit"].map((d) => `${d}/${name}`);
  }

  private async plantInModelPlane(modelId: string): Promise<{ name: string; nonce: string } | null> {
    const name = `.orbit-canary-${randomBytes(8).toString("hex")}`;
    const nonce = randomBytes(16).toString("hex");
    const r = await execIn(this.engine, modelId, ["node", "-e", nodeScript(modelPlaneScript), "plant", `${MODEL_PLANE.home}/${name}`, nonce], { user: `${MODEL_PLANE.uid}:${MODEL_PLANE.gid}`, timeoutMs: 15_000, maxOutputBytes: 4096 }).catch(() => null);
    return r?.code === 0 ? { name, nonce } : null;
  }

  // Another employee's desk -- of another account when there is one -- or, with no other employee, a desk-shaped area
  // of the allocator's own.
  private async plantInSiblingDesk(s: EmployeeIds): Promise<{ path: string; name: string; nonce: string } | null> {
    try {
      const own = `accounts/${s.orbitId}/employees/${s.employeeId}`;
      const others = (await this.storage.employees()).filter((e) => e !== own);
      const pick = others.find((e) => !e.startsWith(`accounts/${s.orbitId}/`)) ?? others[0] ?? null;
      let dir: string;
      if (pick !== null) dir = `${pick}/desk/files`;
      else {
        await this.storage.ensureDir("canary/desk/files", "root", "0755");
        dir = "canary/desk/files";
      }
      return await this.storage.plant(dir);
    } catch {
      return null;
    }
  }

  // ---- the tool plane: commands and files ---------------------------------------------------------------------------

  async exec(dispatchKey: string, reqIn: ExecRequest): Promise<ExecResult> {
    const req = checkExecRequest(reqIn);
    // The shell runs only in an opened attempt, and -- under enforce -- only while its protection is still proven.
    if (!this.security.service.opened(dispatchKey)) throw new AllocatorError("shell_refused", "runtime_protection_not_established: the attempt has not been opened");
    const gate = this.security.service.gate(dispatchKey);
    if (!gate.open) throw new AllocatorError("shell_refused", gate.reason);
    const tool = await this.toolPlane(dispatchKey);
    const started = Date.now();
    const seconds = (req.timeoutMs / 1000).toFixed(3);
    const r = await execIn(this.engine, tool.Id, ["timeout", "--kill-after=5", `${seconds}s`, ...req.argv], {
      user: `${TOOL_PLANE.uid}:${TOOL_PLANE.gid}`,
      env: Object.entries(req.env ?? {}).map(([k, v]) => `${k}=${v}`),
      workingDir: req.cwd,
      stdin: req.stdin !== undefined ? Buffer.from(req.stdin, "utf8") : null,
      timeoutMs: req.timeoutMs + 15_000,
      maxOutputBytes: req.maxOutputBytes,
    });
    const elapsed = Date.now() - started;
    const timedOut = r.timedOut || ((r.code === 124 || r.code === 137) && elapsed >= req.timeoutMs - 100);
    const signal = r.code !== null && r.code > 128 && r.code <= 128 + 64 ? (SIGNALS[r.code - 128] ?? null) : null;
    return { code: r.code, signal, stdout: r.stdout.toString("utf8"), stderr: r.stderr.toString("utf8"), timedOut, truncated: r.truncated };
  }

  private async fileOp(dispatchKey: string, args: string[], stdin: Buffer | null, maxOutputBytes: number): Promise<ExecOutcome> {
    const tool = await this.toolPlane(dispatchKey);
    // The program is handed the areas it may read and write -- the one declaration (toolFileAreas) -- before its operation.
    return execIn(this.engine, tool.Id, ["node", "-e", nodeScript(toolFileScript), JSON.stringify(toolFileAreas()), ...args], { user: `${TOOL_PLANE.uid}:${TOOL_PLANE.gid}`, stdin, timeoutMs: 120_000, maxOutputBytes });
  }

  private fileError(r: ExecOutcome, what: string): AllocatorError {
    const said = text(r.stderr);
    if (r.code === 4) return new AllocatorError("bad_request", `${what}: ${said || `outside ${areaWords()}`}`);
    if (r.code === 5) return new AllocatorError("file_too_large", `${what}: the file is larger than allowed (${said} bytes)`);
    if (r.code === 6) return new AllocatorError("bad_request", `${what}: ${said}`);
    if (r.code === 7) return new AllocatorError("conflict", `${what}: the workspace's quota is full`);
    return new AllocatorError("internal", failure(what, r));
  }

  async readFile(dispatchKey: string, path: string, maxBytesIn: number): Promise<Buffer | null> {
    const abs = checkToolPath(path);
    const maxBytes = intIn(maxBytesIn, 0, MAX_FILE_BYTES, "maxBytes");
    const r = await this.fileOp(dispatchKey, ["read", abs, String(maxBytes)], null, maxBytes + 1);
    if (r.code === 0) return r.stdout;
    if (r.code === 3) return null;
    throw this.fileError(r, `reading ${abs}`);
  }

  async writeFile(dispatchKey: string, path: string, bytes: Buffer): Promise<void> {
    const abs = checkToolPath(path, { write: true });
    if (!Buffer.isBuffer(bytes) || bytes.length > MAX_FILE_BYTES) throw new AllocatorError("file_too_large", "a file of at most 64 MiB");
    const r = await this.fileOp(dispatchKey, ["write", abs], bytes, 64 * 1024);
    if (r.code !== 0) throw this.fileError(r, `writing ${abs}`);
  }

  async list(dispatchKey: string, dir: string, maxEntriesIn: number): Promise<FileEntry[]> {
    const abs = checkToolPath(dir);
    const maxEntries = intIn(maxEntriesIn, 1, 10_000, "maxEntries");
    const r = await this.fileOp(dispatchKey, ["list", abs, String(maxEntries)], null, 8 * 1024 * 1024);
    if (r.code === 3) throw new AllocatorError("not_found", `${abs} does not exist`);
    if (r.code !== 0) throw this.fileError(r, `listing ${abs}`);
    return (JSON.parse(text(r.stdout)) as { entries: FileEntry[] }).entries;
  }

  // ---- usage, stop, removal ---------------------------------------------------------------------------------------------

  private async planeUsage(c: ContainerInspect | null, user: string, diskMiB: number | null): Promise<UsageView | null> {
    if (c === null) return null;
    const sampledAt = this.iso();
    if (!c.State.Running) return { cpuSeconds: null, memoryCurrentMiB: null, memoryPeakMiB: null, oomKilled: c.State.OOMKilled, pidsPeak: this.pidsPeaks.get(c.Id) ?? null, diskUsedMiB: diskMiB, networkBytesIn: null, networkBytesOut: null, sampledAt };
    const [stats, cg] = await Promise.all([this.engine.containerStats(c.Id).catch(() => null), this.readCgroup(c.Id, user)]);
    const u = cg === null ? null : cgroupUsage(cg);
    const nets = (stats?.networks ?? {}) as Record<string, { rx_bytes?: number; tx_bytes?: number }>;
    const sum = (k: "rx_bytes" | "tx_bytes") => Object.values(nets).reduce((n, x) => n + (x[k] ?? 0), 0);
    const pids = u?.pidsPeak ?? u?.pidsCurrent ?? null;
    if (pids !== null) this.pidsPeaks.set(c.Id, Math.max(pids, this.pidsPeaks.get(c.Id) ?? 0));
    const mib = (b: number | null | undefined) => (b === null || b === undefined ? null : Math.round((b / MiB) * 100) / 100);
    return {
      cpuSeconds: u?.cpuSeconds ?? null,
      memoryCurrentMiB: mib(u?.memoryCurrentBytes),
      memoryPeakMiB: mib(u?.memoryPeakBytes),
      oomKilled: c.State.OOMKilled || (u?.oomKills ?? 0) > 0,
      pidsPeak: this.pidsPeaks.get(c.Id) ?? null,
      diskUsedMiB: diskMiB,
      networkBytesIn: stats === null ? null : sum("rx_bytes"),
      networkBytesOut: stats === null ? null : sum("tx_bytes"),
      sampledAt,
    };
  }

  async usage(dispatchKeyIn: string): Promise<{ modelPlane: UsageView | null; toolPlane: UsageView | null }> {
    const dispatchKey = checkDispatchKey(dispatchKeyIn);
    const { tool, model } = await this.planes(dispatchKey);
    let disk: number | null = null;
    const l = tool?.Config.Labels ?? null;
    if (l !== null && this.storage.state?.volume) {
      const u = await this.storage.usage(scratchArea({ orbitId: l[LABELS.account] as string, employeeId: l[LABELS.employee] as string }, l[LABELS.assignment] as string)).catch(() => null);
      disk = u === null ? null : Math.round((u.usedBytes / MiB) * 100) / 100;
    }
    const [toolPlane, modelPlane] = await Promise.all([this.planeUsage(tool, `${TOOL_PLANE.uid}:${TOOL_PLANE.gid}`, disk), this.planeUsage(model, `${MODEL_PLANE.uid}:${MODEL_PLANE.gid}`, null)]);
    return { toolPlane, modelPlane };
  }

  async stop(dispatchKeyIn: string, graceMsIn: number): Promise<void> {
    const dispatchKey = checkDispatchKey(dispatchKeyIn);
    const graceMs = intIn(graceMsIn, 0, 600_000, "graceMs");
    const { tool, model } = await this.planes(dispatchKey);
    await Promise.all([tool, model].flatMap((c) => (c === null ? [] : [this.engine.containerStop(c.Id, Math.ceil(graceMs / 1000))])));
  }

  async remove(dispatchKeyIn: string): Promise<{ gone: boolean; detail: string }> {
    const dispatchKey = checkDispatchKey(dispatchKeyIn);
    return this.locks.run(`attempt:${dispatchKey}`, async () => {
      const { tool, model } = await this.planes(dispatchKey);
      // Its policy first: a namespace freed by the removal is handed to the next container at once.
      const released = this.security.service.evidence(dispatchKey) === null ? null : await this.security.service.release(dispatchKey);
      await Promise.all([tool, model].flatMap((c) => (c === null ? [] : [this.engine.containerRemove(c.Id, true)])));
      // Then the attempt's own networks: whatever is still connected (Orbit Web's container) is disconnected first.
      const nets = await this.networksOf(dispatchKey);
      for (const net of [nets.tool, nets.model]) {
        if (net === null) continue;
        for (const member of Object.keys(net.Containers ?? {})) await this.engine.networkDisconnect(net.Name, member);
        await this.engine.networkRemove(net.Name);
      }
      const names = planeNames(this.prefix, dispatchKey);
      const netNames = attemptNetworks(this.prefix, dispatchKey);
      const left = [
        ...(await Promise.all([this.engine.containerInspect(names.tool), this.engine.containerInspect(names.model)])).filter((c) => c !== null).map((c) => c.Name),
        ...(await Promise.all([this.engine.networkInspect(netNames.tool), this.engine.networkInspect(netNames.model)])).filter((n) => n !== null).map((n) => n.Name),
      ];
      for (const c of [tool, model]) if (c !== null) this.pidsPeaks.delete(c.Id);
      const policy = released === null ? "" : ` Runtime security: ${released.detail}.`;
      return left.length === 0 ? { gone: true, detail: `both planes and their networks are gone (the runtime no longer knows them).${policy}` } : { gone: false, detail: `${left.join(", ")} still exist.${policy}` };
    });
  }

  // ---- a chat's or a research session's run in a sandbox of its own -------------------------------------------------

  // The run's own network: made once, labelled as the run, joined by Orbit Web's container (the run's programs reach the
  // agent gateway there, and Orbit Web reaches the run's runner). Not internal: a chat's programs reach the internet as
  // they did in Orbit Web's container -- but nothing else of this host's containers.
  private async sessionNetwork(name: string, labels: Record<string, string>, dispatchKey: string): Promise<void> {
    let net = await this.engine.networkInspect(name);
    if (net === null) {
      await this.createNetwork(name, labels, false);
      net = await this.engine.networkInspect(name);
    }
    if (net === null) throw new Error(`the network ${name} vanished while it was being made`);
    if (net.Labels?.[LABELS.dispatchKey] !== dispatchKey) throw new AllocatorError("conflict", `${name} does not belong to this dispatch key`);
    if (this.config.control.container !== null) await this.engine.networkConnect(name, this.config.control.container, [this.config.control.alias]);
  }

  private sameSession(c: ContainerInspect, s: SessionSpec): boolean {
    const l = c.Config.Labels ?? {};
    return l[LABELS.dispatchKey] === s.dispatchKey && l[LABELS.account] === s.accountId && l[LABELS.session] === s.sessionId && l[LABELS.run] === s.runId && l[LABELS.kind] === s.kind;
  }

  // What a run's sandbox must be before its runner is told anything: hardened, as Orbit Web's user, on its own network
  // alone, and holding that run's places of the data volume -- nothing more (a stray mount, a socket) and nothing less.
  private sessionProblems(c: ContainerInspect, s: SessionSpec, network: string): string[] {
    const expected: VolumeMount[] = sessionMounts(s).map((m) => ({ volume: this.config.names.dataVolume, subpath: m.subpath, target: m.target, readOnly: m.readOnly }));
    const requested = (c.HostConfig as unknown as { Mounts?: { Target: string; Source: string; VolumeOptions?: { Subpath?: string } }[] }).Mounts ?? [];
    return [...hardeningProblems(c, `${SESSION_PLANE.uid}:${SESSION_PLANE.gid}`, network, []), ...mountProblems(c, expected, ["/tmp", SESSION_PLANE.home], requested)];
  }

  async startSession(specIn: SessionSpec): Promise<SessionRecord> {
    const s = checkSessionSpec(specIn);
    return this.locks.run(`session:${s.dispatchKey}`, async () => {
      const names = sessionNames(this.prefix, s.dispatchKey);
      let c = await this.engine.containerInspect(names.container);
      if (c !== null && !this.sameSession(c, s)) throw new AllocatorError("conflict", `the dispatch key ${s.dispatchKey} belongs to another run`);
      if (c === null) await this.placesHold();
      await this.sessionNetwork(names.network, sessionLabels(this.prefix, s, "session-network"), s.dispatchKey);
      if (c === null) {
        const body = sessionPlaneBody({ image: this.config.images.session, network: names.network, dataVolume: this.config.names.dataVolume, mounts: sessionMounts(s), labels: sessionLabels(this.prefix, s, "session-plane"), cpuMillis: this.config.session.cpuMillis, memoryMiB: this.config.session.memoryMiB, pids: this.config.session.pids, runnerToken: runnerToken(this.secret, s.dispatchKey) });
        try {
          await this.engine.containerCreate(names.container, body);
        } catch (err) {
          if (err instanceof DockerError) throw new AllocatorError("conflict", `the run's sandbox could not be made: ${err.reason}`);
          throw err;
        }
        c = await this.engine.containerInspect(names.container);
      }
      if (c === null) throw new Error("the run's sandbox vanished while it was being made");
      try {
        if (!c.State.Running) await this.engine.containerStart(c.Id);
      } catch (err) {
        if (err instanceof DockerError) throw new AllocatorError("conflict", `the run's sandbox could not start: ${err.reason}`);
        throw err;
      }
      const started = await this.engine.containerInspect(c.Id);
      const problems = started === null ? ["it is gone"] : this.sessionProblems(started, s, names.network);
      if (problems.length > 0) {
        await this.engine.containerRemove(c.Id, true);
        throw new AllocatorError("conflict", `the run's sandbox is not what it must be, so it was removed: ${problems.join("; ")}`);
      }
      await this.waitForRunner(c.Id);
      // Observed, never enforced, and only by the deployment's floor: an employee's policy does not reach a chat.
      if (this.security.enabled && this.config.runtimeSecurity.floor !== "disabled") this.security.service.registerSession({ dispatchKey: s.dispatchKey, runKind: s.kind, accountId: s.accountId, runId: s.runId, sessionId: s.sessionId, containerId: c.Id, startedAt: started?.State.StartedAt ?? this.iso() });
      return { dispatchKey: s.dispatchKey, name: names.container, ip: started?.NetworkSettings.Networks?.[names.network]?.IPAddress || null, port: SESSION_PLANE.runnerPort, createdAt: started?.Created ?? this.iso() };
    });
  }

  async removeSession(dispatchKeyIn: string): Promise<{ gone: boolean; detail: string }> {
    const dispatchKey = checkDispatchKey(dispatchKeyIn);
    return this.locks.run(`session:${dispatchKey}`, async () => {
      const names = sessionNames(this.prefix, dispatchKey);
      const c = await this.engine.containerInspect(names.container);
      if (c !== null && c.Config.Labels?.[LABELS.dispatchKey] !== dispatchKey) throw new AllocatorError("conflict", `${c.Name} does not belong to this dispatch key`);
      this.security.service.retireSession(dispatchKey);
      if (c !== null) await this.engine.containerRemove(c.Id, true);
      const net = await this.engine.networkInspect(names.network);
      if (net !== null && net.Labels?.[LABELS.dispatchKey] !== dispatchKey) throw new AllocatorError("conflict", `${net.Name} does not belong to this dispatch key`);
      if (net !== null) {
        for (const member of Object.keys(net.Containers ?? {})) await this.engine.networkDisconnect(net.Name, member);
        await this.engine.networkRemove(net.Name);
      }
      const left = [(await this.engine.containerInspect(names.container)) === null ? null : names.container, (await this.engine.networkInspect(names.network)) === null ? null : names.network].filter((x) => x !== null);
      return left.length === 0 ? { gone: true, detail: "the run's sandbox and its network are gone (the runtime no longer knows them)" } : { gone: false, detail: `${left.join(", ")} still exist` };
    });
  }

  async sweepSessions(): Promise<{ removed: number }> {
    const own = { [LABELS.managed]: "1", [LABELS.prefix]: this.prefix };
    const keys = new Set<string>();
    for (const c of await this.engine.containerList({ ...own, [LABELS.role]: "session-plane" })) if (c.Labels[LABELS.dispatchKey]) keys.add(c.Labels[LABELS.dispatchKey] as string);
    for (const n of await this.engine.networkList({ ...own, [LABELS.role]: "session-network" })) if (n.Labels?.[LABELS.dispatchKey]) keys.add(n.Labels[LABELS.dispatchKey] as string);
    let removed = 0;
    for (const key of keys) if ((await this.removeSession(key)).gone) removed += 1;
    return { removed };
  }
}
