// WHERE AN ATTEMPT'S INPUT BYTES COME FROM, for the sandbox provider -- and only what the attempt may read (ADR 0061 §9).
//
// The provider is handed, for every file of /input, a path that names the ATTEMPT (`attempt:<orbit>/<run>/<name>`), never
// a store's: the bytes are served only when that name is in the run's manifest (written before it started), the run is
// live, and what the manifest names is STILL what the attempt may read now -- the same grant that staged it, worked out
// again. Anything else is refused and recorded as a boundary violation of the account it named. What is read behind it:
// a mission's input, a research revision, a hand-in's artifact or a hand-in's summary (ResearchInputs), a file laid out for
// a confined mission (Work, through the port) -- of that account only. A repository an attempt was handed is in its manifest too (what the access watch holds it to), but it is a MOUNT
// of its employee's managed copy (managed-repositories.port.ts): never bytes served here.
import { Inject, Injectable } from "@nestjs/common";
import { contextOf } from "../../../modules/auth/principal.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { AttemptManifest } from "../infrastructure/attempt-manifest.js";
import { RunRepository } from "../infrastructure/runs.repository.js";
import { REPO_MOUNT_PREFIX } from "./managed-repositories.port.js";
import { MISSION_FILE_PREFIX, ResearchInputs } from "./research-inputs.js";
import { ATTEMPT_DATA, type AttemptData, type AttemptDataPort } from "./run-outcomes.port.js";

// One file of an attempt's /input, why it is there, and what gave it.
export interface StagedInput {
  name: string;
  // What is read behind it (a store's path: mission-input:, mission-file:, research-text:, research-object:, artifact:,
  // handoff-summary:;
  // repo-mount: names a mounted repository, never read here).
  storePath: string;
  origin: "mission" | "share" | "supervision" | "repository";
  // The share that gave it; a repository: the company's repository and its branch (repositoryRef); null: the mission's own,
  // supervision.
  ref: string | null;
  // What the employee is told of it.
  why: string;
}

const ATTEMPT_INPUT = /^attempt:([0-9a-f-]{36})\/([0-9a-f-]{36})\/([A-Za-z0-9._-]{1,160})$/;
const ACCOUNT_IN = /^[a-z-]+:([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\//;
const ARTIFACT_PATH = /^artifact:([0-9a-f-]{36})\/([0-9a-f]{64})$/;
const MISSION_FILE = /^mission-file:([0-9a-f-]{36})\/([0-9a-f-]{36})\/([A-Za-z0-9._-]{1,128})$/;
const LIVE = ["starting", "running"];

export const attemptInputPath = (orbitId: string, runId: string, name: string): string => `attempt:${orbitId}/${runId}/${name}`;

export class InputRefused extends Error {}

@Injectable()
export class AttemptInputs {
  constructor(
    @Inject(ResearchInputs) private readonly research: ResearchInputs,
    @Inject(AttemptManifest) private readonly manifest: AttemptManifest,
    @Inject(RunRepository) private readonly runs: RunRepository,
    @Inject(ATTEMPT_DATA) private readonly data: AttemptDataPort,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // What one attempt may read now, as the files of its /input (its repositories aside: `repositories` says whether they
  // still come with it).
  stagedOf(orbitId: string, data: Pick<AttemptData, "sources" | "handoffs" | "input" | "files">): StagedInput[] {
    return this.research.stagedOf(orbitId, data);
  }

  async read(storePath: string): Promise<Buffer> {
    const m = ATTEMPT_INPUT.exec(storePath);
    if (m === null) return this.refuse(ACCOUNT_IN.exec(storePath)?.[1] ?? null, null, storePath, "not an attempt's input");
    const [, orbitId, runId, name] = m as unknown as [string, string, string, string];
    const row = await this.manifest.get(orbitId, runId, name);
    const run = await this.runs.get(orbitId, runId);
    if (row === null || run === null || !LIVE.includes(run.state)) return this.refuse(orbitId, runId, storePath, "not in a live attempt's manifest");
    if ((await this.withdrawn(orbitId, run.assignmentId, [row])) !== null) return this.refuse(orbitId, runId, storePath, "no longer the attempt's to read");
    return this.behind(orbitId, runId, row.storePath);
  }

  // The first input of a manifest the attempt may no longer read (null: every one still may be).
  async withdrawn(orbitId: string, assignmentId: string, rows: readonly StagedInput[]): Promise<string | null> {
    const data = await this.data.of(orbitId, assignmentId);
    if (data === null) return rows[0]?.name ?? null;
    const now = new Set(this.stagedOf(orbitId, data).map((i) => `${i.name}\n${i.storePath}`));
    let supervised: Set<string> | null = null;
    for (const r of rows) {
      if (r.origin === "repository") {
        if (!data.repositories) return r.name;
        continue;
      }
      if (r.origin === "supervision") {
        const m = ARTIFACT_PATH.exec(r.storePath);
        if (m === null || m[1] !== orbitId) return r.name;
        if (supervised === null) supervised = await this.data.supervisedArtifactSha256s(orbitId, assignmentId);
        if (!supervised.has(m[2] as string)) return r.name;
        continue;
      }
      if (!now.has(`${r.name}\n${r.storePath}`)) return r.name;
    }
    return null;
  }

  // A repository is mounted, never served as a file of /input: asked for, it is refused like anything not an input.
  private behind(orbitId: string, runId: string, storePath: string): Promise<Buffer> {
    if (storePath.startsWith(REPO_MOUNT_PREFIX)) return this.refuse(orbitId, runId, storePath, "a repository is mounted, never read as an input");
    const file = storePath.startsWith(MISSION_FILE_PREFIX) ? MISSION_FILE.exec(storePath) : null;
    if (file !== null) return this.data.file(file[1] as string, file[2] as string, file[3] as string);
    return this.research.read(storePath);
  }

  private async refuse(orbitId: string | null, runId: string | null, storePath: string, why: string): Promise<never> {
    if (orbitId !== null) {
      const ctx = contextOf({ kind: "system", id: "attempt-inputs", accountId: orbitId }, runId === null ? "attempt-inputs" : `run:${runId}`);
      await this.audit.record(ctx, { type: "boundary.violation", outcome: "refused", reasonCodes: ["INPUT_NOT_AUTHORIZED"], ...(runId !== null ? { runId } : {}), data: { kind: "input_not_authorized", route: "sandbox.input", target: storePath.slice(0, 200) } }).catch(() => undefined);
    }
    throw new InputRefused(`The input is refused: ${why}.`);
  }
}
