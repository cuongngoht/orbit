// THE CONTROL PLANE'S MIRRORS OF THE COMPANY'S REPOSITORIES (0.8.2): <data.control>/repo-mirrors/<account>/<catalog id>.git,
// bare, written by the control plane alone and never mounted anywhere. Everything that needs a repository's sign-in
// happens here: a branch is fetched through its source's own credential helper, a bounded depth of its history
// (`--depth`), only the branch asked, no tag, no submodule, every object checked as it arrives, no hook, no system or
// global configuration. What an employee's copy lacks is then PACKED from the mirror -- the upstream's own commits, never
// one of ours -- and handed to its sandbox provider as bytes: the credential never leaves this plane.
//
// A fetch of the last `depth` commits CUTS the mirror's history there, even below commits it held: a copy holding accepted
// work on a revision the branch has since moved `depth` commits or more past would be handed a line sharing no commit
// with its own. For such a copy the mirror is fetched deeper -- twice the depth, then four times, a bounded number of
// times -- until the branch's history reaches the copy's base again. One sync's fetch, deepening and pack are ONE turn on
// the mirror, so another copy's fetch never cuts the history in between.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { isBranchName } from "@orbit-web/contracts";
import type { AppConfig } from "../../config/config.js";
import type { RepositoryTransfer } from "../../contexts/execution/application/sandbox.port.js";
import { APP_CONFIG, PROCESS_PORT } from "../../core/tokens.js";
import { controlEnv, gitEnv } from "../../infra/process/env.js";
import { succeeded, type ProcessPort, type RunResult } from "../../infra/process/process.port.js";
import { redactSecrets } from "../../infra/security/redact.js";
import { GitGateway } from "../changes/git.gateway.js";
import { SourcesService } from "../sources/sources.module.js";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// Never a fetch of tags, submodules or anything but the ref named, every object checked as it arrives, and over https
// alone -- but from a source the operator named as a directory (ORBIT_WEB_GITHUB_URL=file:///…), fetched as one.
const SAFE_FETCH = ["-c", "transfer.fsckObjects=true", "-c", "fetch.fsckObjects=true", "-c", "protocol.allow=never", "-c", "protocol.https.allow=always", "-c", "submodule.recurse=false", "-c", "fetch.recurseSubmodules=false", "-c", "gc.auto=0", "-c", "maintenance.auto=false"];
const transportOf = (url: string): string[] => (url.startsWith("file:///") ? ["-c", "protocol.file.allow=always"] : []);
const HARDENING = ["-c", "core.fsmonitor=false", "-c", "core.hooksPath=/dev/null"];

const said = (r: RunResult): string => redactSecrets((r.stderr || r.stdout).trim().split("\n").slice(-2).join(" ")).slice(0, 300) || `git exited ${String(r.code)}`;

// How much deeper, at most, a mirror is fetched so a copy's base is in its branch's history again: twice the depth, then
// four times, ... this many times (with the default depth of 50, at most 12,800 commits deep) -- never further.
const REACH_STEPS = 8;

// Where a branch stands at its source, as the mirror took it in; or why it could not be taken.
type Fetched = { ok: true; tip: string } | { ok: false; reason: string };

// What one sync carries, or why it carries nothing.
export type Packed = { ok: true; transfer: RepositoryTransfer; commits: number } | { ok: false; reason: string; tooLarge: boolean };

// What one sync takes from the mirror: the branch's tip as its source has it now and what the copy lacks of it; or why
// the branch could not be fetched.
export type Taken = { fetched: true; tip: string; packed: Packed } | { fetched: false; reason: string };

type Remote = Awaited<ReturnType<SourcesService["pushRemote"]>>;

export interface MirrorEntry {
  // The company's catalog entry, and the repository as its source names it.
  id: string;
  source: "github" | "azure";
  externalId: string;
}

@Injectable()
export class RepositoryMirror {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(GitGateway) private readonly git: GitGateway,
    @Inject(PROCESS_PORT) private readonly process: ProcessPort,
  ) {}

  // One turn at a time on each mirror (this process alone writes the control plane's data).
  private readonly turns = new Map<string, Promise<unknown>>();

  // The repository's default branch, as its source lists it now (null: it names none, or no longer lists it).
  async defaultBranchOf(source: MirrorEntry["source"], externalId: string): Promise<string | null> {
    try {
      const b = (await this.sources.authorized(source, externalId)).defaultBranch;
      return typeof b === "string" && isBranchName(b) && b !== "HEAD" ? b : null;
    } catch {
      return null;
    }
  }

  path(orbitId: string, repositoryId: string): string {
    if (!UUID.test(orbitId) || !UUID.test(repositoryId)) throw new Error("a mirror is named by its account and catalog entry");
    return join(this.config.data.control, "repo-mirrors", orbitId, `${repositoryId}.git`);
  }

  // What a copy lacks of the branch as its source has it now, in one turn on the mirror. `have`: the upstream revision
  // the copy last took in (null: none). `keeps`: the copy holds accepted work of its own on `have`, so the branch's
  // history must reach `have` again (above); a copy that only follows the upstream takes the new tip whatever lies
  // between, and nothing deeper is fetched for it.
  async take(orbitId: string, entry: MirrorEntry, branch: string, have: string | null, keeps: boolean, depth: number, maxBytes: number): Promise<Taken> {
    return this.inTurn(this.path(orbitId, entry.id), async (): Promise<Taken> => {
      const fetched = await this.fetch(orbitId, entry, branch, depth, keeps ? have : null);
      if (!fetched.ok) return { fetched: false, reason: fetched.reason };
      return { fetched: true, tip: fetched.tip, packed: await this.pack(orbitId, entry.id, fetched.tip, have, maxBytes) };
    });
  }

  // Everything the mirror holds of `tip`'s history: for a copy that does not hold what Orbit last recorded of it.
  async whole(orbitId: string, repositoryId: string, tip: string, maxBytes: number): Promise<Packed> {
    return this.inTurn(this.path(orbitId, repositoryId), () => this.pack(orbitId, repositoryId, tip, null, maxBytes));
  }

  // The branch, fetched through the source's own sign-in into the mirror: what it lacks of the last `depth` commits --
  // and, to reach `reach`, deeper.
  private async fetch(orbitId: string, entry: MirrorEntry, branch: string, depth: number, reach: string | null): Promise<Fetched> {
    if (!isBranchName(branch) || branch === "HEAD") return { ok: false, reason: `${branch} is not a branch name` };
    const dir = this.path(orbitId, entry.id);
    if (!existsSync(dir)) {
      mkdirSync(join(dir, ".."), { recursive: true, mode: 0o700 });
      const made = await this.git.controlGit(join(dir, ".."), ["init", "--bare", "--quiet", "--template=", `${entry.id}.git`], this.plainEnv());
      if (!succeeded(made)) return { ok: false, reason: `its mirror could not be made (${said(made)})` };
    }
    let remote: Remote;
    try {
      remote = await this.sources.pushRemote(entry.source, entry.externalId);
    } catch (err) {
      return { ok: false, reason: `its source no longer lists it (${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 300)})` };
    }
    const r = await this.fetchAt(dir, remote, branch, depth);
    if (!succeeded(r)) return { ok: false, reason: `it could not be fetched (${said(r)})` };
    const tip = await this.git.controlGit(dir, ["rev-parse", "--verify", "--quiet", `refs/heads/${branch}^{commit}`], this.plainEnv(), this.config.limits.commandTimeoutMs);
    const sha = tip.stdout.trim();
    if (!succeeded(tip) || !SHA.test(sha)) return { ok: false, reason: `its branch ${branch} named no commit after the fetch` };
    if (reach !== null && SHA.test(reach) && reach !== sha) await this.reach(dir, remote, branch, sha, reach, depth);
    return { ok: true, tip: sha };
  }

  // The branch's last `depth` commits, fetched: only what the mirror lacks of them crosses.
  private fetchAt(dir: string, remote: Remote, branch: string, depth: number): Promise<RunResult> {
    return this.git.controlGit(dir, [...remote.helper, ...SAFE_FETCH, ...transportOf(remote.url), "fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head", `--depth=${depth}`, "--", remote.url, `+refs/heads/${branch}:refs/heads/${branch}`], remote.env);
  }

  // Deeper until `tip`'s history and `reach` share a commit again: twice the depth, then four times, ... Stopped once
  // they do, once a deeper fetch brings no older commit (the branch's whole history is here: `reach` was rewritten away
  // upstream), or after REACH_STEPS. A base not reached is packed as before: the copy's work then does not merge on the
  // upstream it is handed (CONFLICTED), and nothing of it is overwritten.
  private async reach(dir: string, remote: Remote, branch: string, tip: string, reach: string, depth: number): Promise<void> {
    for (let step = 1; step <= REACH_STEPS; step += 1) {
      if (succeeded(await this.git.controlGit(dir, ["merge-base", reach, tip], this.plainEnv(), this.config.limits.commandTimeoutMs))) return;
      const before = await this.lengthOf(dir, tip);
      if (!succeeded(await this.fetchAt(dir, remote, branch, depth * 2 ** step)) || (await this.lengthOf(dir, tip)) <= before) return;
    }
  }

  // How many commits of `tip`'s history the mirror holds (to its boundary).
  private async lengthOf(dir: string, tip: string): Promise<number> {
    const r = await this.git.controlGit(dir, ["rev-list", "--count", tip], this.plainEnv(), this.config.limits.commandTimeoutMs);
    const n = Number(r.stdout.trim());
    return succeeded(r) && Number.isSafeInteger(n) ? n : -1;
  }

  // What an employee's copy lacks to hold `tip`, given what it holds (`have`: the upstream revision it last took in;
  // null, or one the mirror does not hold: everything the mirror holds of `tip`'s history). The pack is never thin: it
  // stands on what the copy holds alone. `shallow`: the commits at the mirror's boundary that the pack carries.
  private async pack(orbitId: string, repositoryId: string, tip: string, have: string | null, maxBytes: number): Promise<Packed> {
    if (!SHA.test(tip) || (have !== null && !SHA.test(have))) return { ok: false, reason: "a revision is not a commit id", tooLarge: false };
    // Nothing new: an empty pack (the copy's provider still checks that it holds the tip).
    if (have === tip) return { ok: true, transfer: { tip, shallow: [], pack: Buffer.alloc(0) }, commits: 0 };
    const dir = this.path(orbitId, repositoryId);
    const env = this.plainEnv();
    const known = have !== null && succeeded(await this.git.controlGit(dir, ["cat-file", "-e", `${have}^{commit}`], env, this.config.limits.commandTimeoutMs));
    const revs = `${tip}\n${known ? `^${have}\n` : ""}`;
    const packed = await this.process.runBinary(this.config.binaries.git, [...HARDENING, "pack-objects", "--revs", "--stdout", "--quiet"], { cwd: dir, env, input: revs, timeoutMs: this.config.limits.cloneTimeoutMs, maxOutputBytes: maxBytes + 1 });
    if (packed.truncated || packed.stdout.length > maxBytes) return { ok: false, reason: `what it lacks is more than one sync may carry (${Math.round(maxBytes / 1048576)} MiB)`, tooLarge: true };
    if (packed.code !== 0 || packed.spawnError !== null || packed.timedOut) return { ok: false, reason: `its pack could not be made (${redactSecrets(packed.stderr.trim()).slice(-300)})`, tooLarge: false };
    const listed = await this.process.run(this.config.binaries.git, [...HARDENING, "rev-list", "--stdin"], { cwd: dir, env, input: revs, timeoutMs: this.config.limits.commandTimeoutMs, maxOutputBytes: 8 * 1024 * 1024 });
    if (!succeeded(listed)) return { ok: false, reason: `its commits could not be listed (${said(listed)})`, tooLarge: false };
    const commits = new Set(listed.stdout.split("\n").filter((l) => SHA.test(l)));
    return { ok: true, transfer: { tip, shallow: this.shallowOf(dir).filter((c) => commits.has(c)), pack: packed.stdout }, commits: commits.size };
  }

  // The commits at the mirror's boundary (its history goes no deeper).
  private shallowOf(dir: string): string[] {
    try {
      return readFileSync(join(dir, "shallow"), "utf8").split("\n").filter((l) => SHA.test(l));
    } catch {
      return [];
    }
  }

  // Git on the mirror alone (no remote): the control plane's HOME, no credential.
  private plainEnv(): Record<string, string> {
    return gitEnv(this.config, controlEnv(this.config));
  }

  private inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const before = this.turns.get(key) ?? Promise.resolve();
    const next = before.catch(() => undefined).then(work);
    this.turns.set(key, next);
    next
      .finally(() => {
        if (this.turns.get(key) === next) this.turns.delete(key);
      })
      .catch(() => undefined);
    return next;
  }
}
