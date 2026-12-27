// A PULL REQUEST'S CHANGE, TAKEN WITH GIT through the sign-in the company's work uses (never the person's own that Today reads
// with). It runs in the control plane, on repositories of Orbit Web's own that hold commits and trees and no working copy:
// nothing of the change is ever checked out or run here.
//
// Its last commit is named by its id, so what comes is that commit or nothing. Where it left the branch it goes into is found
// on that branch as its repository has it now, because a provider's word for that may lag behind. History is fetched as deep
// as it takes and no deeper, and an answer is only given when no commit left out could change it.
//
// Two things a change could do to hide something are not possible here: its .gitattributes are not read (no branch is
// checked out, and HEAD names none), and no program of a diff or a filter runs.
import { existsSync } from "node:fs";
import { mkdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { isBranchName } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG, PROCESS_PORT } from "../../../core/tokens.js";
import { controlEnv, gitEnv } from "../../../infra/process/env.js";
import { succeeded, type BinaryResult, type ProcessPort, type RunResult } from "../../../infra/process/process.port.js";
import { redactSecrets } from "../../../infra/security/redact.js";
import { FETCH_ONLY_NAMED, GIT_HARDENING, gitSaid, SAFE_FETCH, transportOf } from "../../../modules/sources/safe-fetch.js";
import { SourcesService } from "../../../modules/sources/sources.module.js";
import { changeOf, patchesOf, type Change } from "../domain/change.js";
import { HANDOVER_LIMITS, textsTaken, textsWanted, tooLarge, type Commit, type TextWanted } from "../domain/handover.js";
import type { Why } from "../domain/review.js";
import { ReviewFiles } from "./review-files.js";

const SHA = /^[0-9a-f]{40}(?:[0-9a-f]{24})?$/;
// How many commits back each side is fetched, one after the other until the two meet.
const DEPTHS = [100, 400, 1600, 6400];
const DIFF = ["diff", "--no-ext-diff", "--no-textconv", "--no-color", "--find-renames", "-l1000", "--src-prefix=a/", "--dst-prefix=b/"];
const LIST_BYTES = 8 * 1024 * 1024;
// Whoever made these two commits is nobody: they only carry the two trees.
const NOBODY = { GIT_AUTHOR_NAME: "Orbit Web", GIT_AUTHOR_EMAIL: "orbit-web@localhost", GIT_AUTHOR_DATE: "2000-01-01T00:00:00Z", GIT_COMMITTER_NAME: "Orbit Web", GIT_COMMITTER_EMAIL: "orbit-web@localhost", GIT_COMMITTER_DATE: "2000-01-01T00:00:00Z" };

// A repository the company registered, for one account.
export interface ChangeRepository {
  orbitId: string;
  id: string;
  source: "github" | "azure";
  externalId: string;
}

// Why it could not be done, and whether that may pass by itself.
export interface NotTaken {
  ok: false;
  why: Why;
  passes: boolean;
}

export interface Compared {
  ok: true;
  // The branch's last commit, and where the change left it.
  baseSha: string;
  mergeBase: string;
  // The change's own commits: how many, and the last of them.
  count: number;
  commits: Commit[];
}

export interface TakenChange {
  ok: true;
  change: Change;
  patch: string;
  texts: { wanted: TextWanted; bytes: Buffer }[];
  // The repository before and after the change, as a file git clones from (null: not asked for, or too large).
  bundle: Buffer | null;
}

type Remote = Awaited<ReturnType<SourcesService["pushRemote"]>>;

const no = (code: string, words: string, passes: boolean): NotTaken => ({ ok: false, why: { code, words }, passes });
const notFetched = (how: string): NotTaken => no("not_fetched", `Its commits could not be fetched: ${how}`, true);

@Injectable()
export class ChangeGit {
  // One turn at a time on each repository of commits (this process alone writes the control plane's data).
  private readonly turns = new Map<string, Promise<unknown>>();

  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(SourcesService) private readonly sources: SourcesService,
    @Inject(PROCESS_PORT) private readonly process: ProcessPort,
    @Inject(ReviewFiles) private readonly files: ReviewFiles,
  ) {}

  // Where these branches stand now (a branch that is not there is left out).
  async tips(r: ChangeRepository, branches: readonly string[]): Promise<{ ok: true; tips: Map<string, string> } | NotTaken> {
    const named = branches.filter((b) => isBranchName(b)).map((b) => `refs/heads/${b}`);
    const remote = await this.remoteOf(r);
    if ("ok" in remote) return remote;
    const { path, gone } = await this.files.scratch(r.orbitId);
    try {
      const listed = await this.run(path, [...remote.helper, ...SAFE_FETCH, ...transportOf(remote.url), "ls-remote", "--heads", "--", remote.url, ...named], remote.env);
      if (!succeeded(listed)) return notFetched(gitSaid(listed));
      const lines = listed.stdout.split("\n").map((l) => l.split("\t"));
      return { ok: true, tips: new Map(lines.flatMap(([sha, ref]) => (ref !== undefined && named.includes(ref) && SHA.test(sha ?? "") ? [[ref.slice("refs/heads/".length), sha as string]] : []))) };
    } finally {
      await gone();
    }
  }

  // Where a change left the branch it goes into, as both are now.
  async compare(r: ChangeRepository, headSha: string, branch: string): Promise<Compared | NotTaken> {
    if (!SHA.test(headSha) || !isBranchName(branch)) return no("not_fetched", "Its commit or its branch has no name git takes.", false);
    const dir = this.files.repositoryOf(r.orbitId, r.id);
    return this.inTurn(dir, async () => {
      const remote = await this.remoteOf(r);
      if ("ok" in remote) return remote;
      const made = await this.made(dir);
      if (made !== null) return made;
      for (const depth of DEPTHS) {
        // Commits alone, where the repository's server can leave the rest out.
        const fetched = await this.fetch(dir, remote, [`--depth=${depth}`, "--filter=tree:0"], [`+${headSha}:refs/orbit/head`, `+refs/heads/${branch}:refs/orbit/base`]);
        if (!succeeded(fetched)) return this.unfetched(fetched, branch);
        const met = await this.meeting(dir);
        if (met !== null) return met;
        if (!existsSync(join(dir, "shallow"))) return no("no_common_commit", `It shares no commit with ${branch}, so there is nothing to compare it with.`, false);
      }
      return no("no_common_commit", `It left ${branch} more than ${DEPTHS.at(-1)?.toLocaleString("en-US")} commits ago, which is further back than Orbit looks.`, false);
    });
  }

  // The change between the two, whole: its files, its patch, the texts there is room for and, asked for, the repository.
  async take(r: ChangeRepository, v: { mergeBase: string; headSha: string }, withRepository: boolean): Promise<TakenChange | NotTaken> {
    const remote = await this.remoteOf(r);
    if ("ok" in remote) return remote;
    const { path, gone } = await this.files.scratch(r.orbitId);
    try {
      const made = await this.made(path);
      if (made !== null) return made;
      const fetched = await this.fetch(path, remote, ["--depth=1"], [`+${v.mergeBase}:refs/orbit/before`, `+${v.headSha}:refs/orbit/after`]);
      if (!succeeded(fetched)) return this.unfetched(fetched, null);
      const list = await this.read(path, [...DIFF, "--raw", "--numstat", "-z", "--no-abbrev", "refs/orbit/before", "refs/orbit/after"], "", LIST_BYTES);
      if (list.truncated) return this.sized(Number.POSITIVE_INFINITY, 0);
      const change = changeOf(list.stdout.toString("utf8"));
      if (change.files.length === 0) return no("nothing_to_review", "It changes nothing in the branch it goes into.", false);
      if (tooLarge(change.files.length, 0) !== null) return this.sized(change.files.length, 0);
      const shown = await this.read(path, [...DIFF, "--patch", "refs/orbit/before", "refs/orbit/after"], "", HANDOVER_LIMITS.diffBytes + 1);
      if (shown.truncated || tooLarge(0, shown.stdout.length) !== null) return this.sized(0, null);
      const patch = shown.stdout.toString("utf8");
      // The two answers are held to one another here, not when a draft comes.
      patchesOf(change.files, patch);
      return { ok: true, change, patch, texts: await this.texts(path, textsWanted(change.files)), bundle: withRepository ? await this.bundle(path) : null };
    } finally {
      await gone();
    }
  }

  // ---- the steps -----------------------------------------------------------------------------------------------------------

  private sized(files: number, bytes: number | null): NotTaken {
    const why = tooLarge(files, bytes) as Why;
    return { ok: false, why: Number.isFinite(files) ? why : { ...why, words: `The change touches far more than the ${HANDOVER_LIMITS.files} files one review is about.` }, passes: false };
  }

  private async remoteOf(r: ChangeRepository): Promise<Remote | NotTaken> {
    try {
      return await this.sources.pushRemote(r.source, r.externalId);
    } catch (err) {
      return notFetched(`the sign-in the company's work uses does not list the repository (${redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 300)})`);
    }
  }

  private async made(dir: string): Promise<NotTaken | null> {
    if (existsSync(join(dir, "HEAD"))) return null;
    await mkdir(dir, { recursive: true, mode: 0o700 });
    const r = await this.run(dir, ["init", "--bare", "--quiet", "--template=", "."]);
    return succeeded(r) ? null : notFetched(`its folder could not be made (${gitSaid(r)})`);
  }

  private fetch(dir: string, remote: Remote, options: string[], refs: string[]): Promise<RunResult> {
    return this.run(dir, [...remote.helper, ...SAFE_FETCH, ...transportOf(remote.url), "fetch", ...FETCH_ONLY_NAMED, ...options, "--", remote.url, ...refs], remote.env, this.config.limits.cloneTimeoutMs);
  }

  private unfetched(r: RunResult, branch: string | null): NotTaken {
    if (/not our ref/.test(r.stderr)) return no("version_gone", "Its repository does not have this commit any more.", false);
    if (branch !== null && /couldn't find remote ref/.test(r.stderr)) return no("base_missing", `The branch it goes into, ${branch}, is not in its repository now.`, true);
    return notFetched(gitSaid(r));
  }

  // Where the two meet, when what was fetched proves it (null: it does not reach far enough back).
  private async meeting(dir: string): Promise<Compared | NotTaken | null> {
    const met = await this.run(dir, ["merge-base", "refs/orbit/base", "refs/orbit/head"]);
    const mergeBase = met.stdout.trim();
    if (met.code === 1) return null;
    if (!succeeded(met) || !SHA.test(mergeBase)) return notFetched(gitSaid(met));
    // Commits above it whose own parents were left out: one of those may be where they meet as well, and later.
    const above = await this.run(dir, ["rev-list", "refs/orbit/base", "refs/orbit/head", `^${mergeBase}`]);
    if (!succeeded(above)) return notFetched(gitSaid(above));
    const cut = new Set((await readFile(join(dir, "shallow"), "utf8").catch(() => "")).split("\n").filter((l) => SHA.test(l)));
    if (above.stdout.split("\n").some((c) => cut.has(c))) return null;
    const tip = await this.run(dir, ["rev-parse", "--verify", "--quiet", "refs/orbit/base^{commit}"]);
    const range = `${mergeBase}..refs/orbit/head`;
    const counted = await this.run(dir, ["rev-list", "--count", range]);
    const log = await this.run(dir, ["log", "-z", `--max-count=${HANDOVER_LIMITS.commits}`, "--format=%H%x09%cI%x09%s", range]);
    const baseSha = tip.stdout.trim();
    if (!succeeded(tip) || !SHA.test(baseSha) || !succeeded(counted) || !succeeded(log)) return notFetched(gitSaid(succeeded(counted) ? log : counted));
    const commits = log.stdout.split("\0").filter(Boolean).map((l) => {
      const [sha, at, ...subject] = l.split("\t");
      return { sha: String(sha), at: String(at), subject: subject.join(" ") };
    });
    return { ok: true, baseSha, mergeBase, count: Number(counted.stdout.trim()), commits };
  }

  private async texts(dir: string, wanted: readonly TextWanted[]): Promise<TakenChange["texts"]> {
    if (wanted.length === 0) return [];
    const ids = [...new Set(wanted.map((w) => w.id))];
    const sized = await this.read(dir, ["cat-file", "--batch-check"], `${ids.join("\n")}\n`, LIST_BYTES);
    const sizes = new Map(sized.stdout.toString("utf8").split("\n").flatMap((l) => {
      const [id, type, size] = l.split(" ");
      return id !== undefined && type === "blob" ? [[id, Number(size)] as const] : [];
    }));
    const taken = textsTaken(wanted, sizes);
    const from = [...new Set(taken.map((w) => w.id))];
    if (from.length === 0) return [];
    const out = await this.read(dir, ["cat-file", "--batch"], `${from.join("\n")}\n`, HANDOVER_LIMITS.textsBytes * 2);
    const bytes = new Map<string, Buffer>();
    let at = 0;
    for (const id of from) {
      const start = out.stdout.indexOf(10, at) + 1;
      const size = sizes.get(id) as number;
      bytes.set(id, out.stdout.subarray(start, start + size));
      at = start + size + 1;
    }
    return taken.map((w) => ({ wanted: w, bytes: bytes.get(w.id) as Buffer }));
  }

  // The two trees as two commits of nobody's, so a clone of it shows the change and nothing of who made it.
  private async bundle(dir: string): Promise<Buffer | null> {
    const env = { ...this.plainEnv(), ...NOBODY };
    const commit = async (from: string, message: string, parent: string | null): Promise<string> => {
      const r = await this.run(dir, ["-c", "commit.gpgsign=false", "commit-tree", ...(parent === null ? [] : ["-p", parent]), "-m", message, `${from}^{tree}`], env);
      if (!succeeded(r) || !SHA.test(r.stdout.trim())) throw new Error(`the repository could not be handed over: ${gitSaid(r)}`);
      return r.stdout.trim();
    };
    const before = await commit("refs/orbit/before", "Before the change", null);
    const after = await commit("refs/orbit/after", "The change", before);
    for (const [name, sha] of [["before", before], ["change", after]] as const) {
      const r = await this.run(dir, ["update-ref", `refs/heads/${name}`, sha]);
      if (!succeeded(r)) throw new Error(`the repository could not be handed over: ${gitSaid(r)}`);
    }
    const out = await this.binary(dir, ["bundle", "create", "--quiet", "-", "refs/heads/before", "refs/heads/change"], "", HANDOVER_LIMITS.bundleBytes + 1);
    if (out.truncated || out.stdout.length > HANDOVER_LIMITS.bundleBytes) return null;
    return this.whole(out).stdout;
  }

  // ---- git itself ------------------------------------------------------------------------------------------------------------

  private async run(cwd: string, args: string[], env = this.plainEnv(), timeoutMs = this.config.limits.commandTimeoutMs): Promise<RunResult> {
    return this.answered(await this.process.run(this.config.binaries.git, [...GIT_HARDENING, ...args], { cwd, env, timeoutMs, maxOutputBytes: LIST_BYTES }));
  }

  private async binary(cwd: string, args: string[], input: string, maxOutputBytes: number): Promise<BinaryResult> {
    const r = await this.process.runBinary(this.config.binaries.git, [...GIT_HARDENING, "-c", "core.quotePath=false", "-c", "diff.external=", ...args], { cwd, env: this.plainEnv(), input, timeoutMs: this.config.limits.cloneTimeoutMs, maxOutputBytes });
    return r.truncated ? r : this.answered(r);
  }

  // One that something stopped before it was through -- its server stops, the machine has no memory left -- says nothing of
  // what it was asked: it is asked again.
  private answered<T extends { signal: string | null; timedOut: boolean }>(r: T): T {
    if (r.signal !== null && !r.timedOut) throw new Error(`git was stopped by ${r.signal}`);
    return r;
  }

  private async read(cwd: string, args: string[], input: string, maxOutputBytes: number): Promise<BinaryResult> {
    const r = await this.binary(cwd, args, input, maxOutputBytes);
    return r.truncated ? r : this.whole(r);
  }

  private whole(r: BinaryResult): BinaryResult {
    if (r.code !== 0 || r.spawnError !== null || r.timedOut) throw new Error(`git could not read the change: ${redactSecrets(r.stderr.trim()).slice(-300)}`);
    return r;
  }

  // Git on a repository of Orbit Web's own: the control plane's home, and no credential.
  private plainEnv(): Record<string, string> {
    return gitEnv(this.config, controlEnv(this.config));
  }

  private inTurn<T>(key: string, work: () => Promise<T>): Promise<T> {
    const next = (this.turns.get(key) ?? Promise.resolve()).catch(() => undefined).then(work);
    this.turns.set(key, next);
    next
      .finally(() => {
        if (this.turns.get(key) === next) this.turns.delete(key);
      })
      .catch(() => undefined);
    return next;
  }
}
