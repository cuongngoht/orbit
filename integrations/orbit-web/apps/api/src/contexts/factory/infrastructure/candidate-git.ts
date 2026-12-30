// A FACTORY CHANGE, MADE AND SENT WITH GIT on the control plane (ADR 0067 F8), through the sign-in the company's work uses.
//
// It is made in a repository of the moment that holds commits and trees and no working copy: nothing of the change is ever
// checked out or run here. The base branch is fetched as its repository has it now, the patch is put on it, and what comes
// must be the very tree that was verified -- on the very commit it was verified on. The commit's author, time and message are
// given, so the same proposal always makes the same commit (pull-request.ts says why that matters).
//
// IT IS SENT ONCE, AND ONLY AS A NEW BRANCH: git asks the repository to take the branch on condition that there is none of
// that name. A branch that is there already is never moved, whoever made it -- no force, no fast-forward.
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readdir, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import { Inject, Injectable } from "@nestjs/common";
import { isBranchName } from "@orbit-web/contracts";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG, PROCESS_PORT } from "../../../core/tokens.js";
import { controlEnv, gitEnv } from "../../../infra/process/env.js";
import { succeeded, type ProcessPort, type RunResult } from "../../../infra/process/process.port.js";
import { FETCH_ONLY_NAMED, GIT_HARDENING, gitSaid, SAFE_FETCH, transportOf } from "../../../modules/sources/safe-fetch.js";
import { isCommit, type PullRequestChange } from "../domain/pull-request.js";
import { touchedOf, type TouchedFile } from "../domain/touched.js";

const OUTPUT_BYTES = 8 * 1024 * 1024;
const MOMENT_MS = 2 * 3_600_000;
// How long one push may take. Longer than that, nobody knows what came of it.
export const PUSH_MS = 2 * 60_000;

const WHO = { GIT_AUTHOR_NAME: "Orbit Web", GIT_AUTHOR_EMAIL: "orbit-web@localhost", GIT_COMMITTER_NAME: "Orbit Web", GIT_COMMITTER_EMAIL: "orbit-web@localhost" };

export interface GitRemote {
  readonly url: string;
  readonly env: Record<string, string>;
  readonly helper: string[];
}

// What a change is made of, and what must come of it.
export interface Candidate {
  readonly baseBranch: string;
  readonly baseCommit: string;
  readonly tree: string;
  readonly patch: string;
  readonly message: string;
  // Its time: whole seconds are what git keeps.
  readonly at: string;
}

export interface MadeCandidate {
  readonly ok: true;
  readonly commit: string;
  readonly touched: TouchedFile[];
  readonly change: PullRequestChange;
  // Where it is, until it is let go.
  readonly dir: string;
  release(): Promise<void>;
}

// Why it could not be made. `moved`: the base branch is not where it was; `passes`: it may be asked again later.
export interface NotMade {
  readonly ok: false;
  readonly code: "base_moved" | "base_missing" | "not_fetched" | "does_not_apply" | "other_tree" | "changes_nothing";
  readonly why: string;
  readonly moved: boolean;
  readonly passes: boolean;
  // Where the base branch is now, when it moved.
  readonly baseNow: string | null;
}

export interface Tips {
  // The repository's default branch, as its own HEAD names it (null: it names none).
  readonly defaultBranch: string | null;
  readonly at: ReadonlyMap<string, string>;
}

export type Pushed =
  | { readonly what: "pushed" }
  // The repository did not take it, and says why.
  | { readonly what: "refused"; readonly why: string }
  // Nothing was sent.
  | { readonly what: "unsent"; readonly why: string }
  | { readonly what: "unknown"; readonly why: string };

// What git's own report (--porcelain) says of the one branch that was sent; null: it says nothing of it.
export function pushedOf(stdout: string, branch: string): { flag: string; words: string } | null {
  for (const line of stdout.split("\n")) {
    const [flag, refs, ...words] = line.split("\t");
    if (flag !== undefined && refs !== undefined && flag.trim().length <= 1 && refs.endsWith(`:refs/heads/${branch}`)) return { flag, words: words.join(" ").trim() };
  }
  return null;
}

// What git says when it never got as far as sending anything: it asks a repository what it has first. Of a sign-in that is
// not let in, or a repository that is not there for it, asking again changes nothing.
const NOT_LET_IN = /returned error: 40[134]|Authentication failed|could not read (?:Username|Password)|repository '[^']*' not found/i;
const NOT_REACHED = /fatal: unable to access/i;

const no = (code: NotMade["code"], why: string, o: { moved?: boolean; passes?: boolean; baseNow?: string } = {}): NotMade => ({ ok: false, code, why, moved: o.moved === true, passes: o.passes === true, baseNow: o.baseNow ?? null });

@Injectable()
export class CandidateGit {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(PROCESS_PORT) private readonly process: ProcessPort,
  ) {}

  // Where the repository's branches stand now, asked once: its default branch, and those of `branches` that are there.
  // Throws when it could not be asked (`signal`: or not in the time there is).
  async tips(remote: GitRemote, branches: readonly string[], signal?: AbortSignal): Promise<Tips> {
    await mkdir(this.root(), { recursive: true, mode: 0o700 });
    const refs = branches.map((b) => `refs/heads/${b}`);
    const r = await this.git(this.root(), [...remote.helper, ...SAFE_FETCH, ...transportOf(remote.url), "ls-remote", "--symref", "--", remote.url, "HEAD", ...refs], { env: remote.env, signal });
    if (!succeeded(r)) throw new Error(`the repository could not be read: ${gitSaid(r)}`);
    const lines = r.stdout.split("\n").map((l) => l.split("\t"));
    const head = lines.find(([what, name]) => name === "HEAD" && what?.startsWith("ref: refs/heads/"))?.[0];
    return {
      defaultBranch: head === undefined ? null : head.slice("ref: refs/heads/".length),
      // (A name git was asked for matches the end of others.)
      at: new Map(lines.flatMap(([sha, ref]) => (ref !== undefined && refs.includes(ref) && isCommit(sha) ? [[ref.slice("refs/heads/".length), sha] as const] : []))),
    };
  }

  // The change as one commit on its base, in a repository of the moment. Whoever asks lets it go.
  async make(remote: GitRemote, c: Candidate): Promise<MadeCandidate | NotMade> {
    const dir = await this.scratch();
    const release = (): Promise<void> => rm(dir, { recursive: true, force: true });
    try {
      const made = await this.made(dir, remote, c);
      if (made.ok) return { ...made, dir, release };
      await release();
      return made;
    } catch (err) {
      await release();
      throw err;
    }
  }

  private async made(dir: string, remote: GitRemote, c: Candidate): Promise<Omit<MadeCandidate, "dir" | "release"> | NotMade> {
    await this.sure(dir, ["init", "--bare", "--quiet", "--template=", "."]);
    const fetched = await this.git(dir, [...remote.helper, ...SAFE_FETCH, ...transportOf(remote.url), "fetch", ...FETCH_ONLY_NAMED, "--depth=1", "--", remote.url, `+refs/heads/${c.baseBranch}:refs/orbit/base`], { env: remote.env, timeoutMs: this.config.limits.cloneTimeoutMs });
    if (!succeeded(fetched)) return /couldn't find remote ref/.test(fetched.stderr) ? no("base_missing", `${c.baseBranch} is not in the repository any more`, { moved: true }) : no("not_fetched", `${c.baseBranch} could not be fetched: ${gitSaid(fetched)}`, { passes: true });
    const base = (await this.sure(dir, ["rev-parse", "--verify", "refs/orbit/base^{commit}"])).stdout.trim();
    if (base !== c.baseCommit) return no("base_moved", `${c.baseBranch} is at ${base.slice(0, 12)} now, and the change was verified on ${c.baseCommit.slice(0, 12)}`, { moved: true, baseNow: base });

    const index = { ...this.plainEnv(), GIT_INDEX_FILE: join(dir, "orbit.index") };
    await this.sure(dir, ["read-tree", base], { env: index });
    const applied = await this.git(dir, ["apply", "--cached", "--whitespace=nowarn", "-"], { env: index, input: c.patch });
    if (!succeeded(applied)) return no("does_not_apply", `the patch does not apply to ${c.baseBranch} at ${base.slice(0, 12)}: ${gitSaid(applied)}`);
    const tree = (await this.sure(dir, ["write-tree"], { env: index })).stdout.trim();
    if (tree !== c.tree) return no("other_tree", `the patch makes the tree ${tree.slice(0, 12)}, and ${c.tree.slice(0, 12)} is what was verified`);

    const seconds = `${Math.floor(Date.parse(c.at) / 1000)} +0000`;
    const env = { ...this.plainEnv(), ...WHO, GIT_AUTHOR_DATE: seconds, GIT_COMMITTER_DATE: seconds };
    const commit = (await this.sure(dir, ["-c", "commit.gpgsign=false", "commit-tree", tree, "-p", base, "-F", "-"], { env, input: c.message })).stdout.trim();
    const touched = touchedOf((await this.sure(dir, ["diff-tree", "-r", "-z", "--raw", "--no-renames", "--no-abbrev", base, commit])).stdout);
    if (touched.length === 0) return no("changes_nothing", `it changes nothing in ${c.baseBranch}`);
    return { ok: true, commit, touched, change: await this.changeOf(dir, base, commit) };
  }

  private async changeOf(dir: string, base: string, commit: string): Promise<PullRequestChange> {
    const diff = ["-c", "core.quotePath=false", "diff-tree", "--no-ext-diff", "--no-textconv", "--no-color", "--no-commit-id"];
    const stat = await this.sure(dir, [...diff, "--stat=120", base, commit]);
    const short = await this.sure(dir, [...diff, "--shortstat", base, commit]);
    const n = (re: RegExp): number => Number(re.exec(short.stdout)?.[1] ?? 0);
    return { files: n(/(\d+)\s+file/), insertions: n(/(\d+)\s+insertion/), deletions: n(/(\d+)\s+deletion/), diffstat: stat.stdout.trimEnd().slice(0, 4000) };
  }

  // Sends the commit as a branch that is not there yet, once. (Its name becomes a part of what git is told to do: what is no
  // branch's name is never put there.)
  async push(remote: GitRemote, made: Pick<MadeCandidate, "dir" | "commit">, branch: string): Promise<Pushed> {
    if (!isBranchName(branch)) return { what: "refused", why: `"${branch}" is no name git takes for a branch` };
    const r = await this.git(
      made.dir,
      [...remote.helper, ...SAFE_FETCH, ...transportOf(remote.url), "push", "--porcelain", "--no-verify", "--recurse-submodules=no", `--force-with-lease=refs/heads/${branch}:`, "--", remote.url, `${made.commit}:refs/heads/${branch}`],
      { env: remote.env, timeoutMs: PUSH_MS },
    );
    if (r.spawnError !== null) return { what: "unsent", why: `git could not be started (${r.spawnError})` };
    const said = pushedOf(r.stdout, branch);
    // A new branch, or one that stands at this very commit already.
    if (said !== null && (said.flag === "*" || said.flag === "=") && succeeded(r)) return { what: "pushed" };
    if (said?.flag === "!" && /^\[(remote )?rejected\]/.test(said.words)) return { what: "refused", why: refusedWords(said.words, r) };
    if (said === null && !r.timedOut && r.signal === null) {
      if (NOT_LET_IN.test(r.stderr)) return { what: "refused", why: `the sign-in the company's work uses may not push there (${gitSaid(r)})` };
      if (NOT_REACHED.test(r.stderr)) return { what: "unsent", why: gitSaid(r) };
    }
    return { what: "unknown", why: r.timedOut ? "it took too long to answer" : gitSaid(r) };
  }

  // What a stopped process left of its moments.
  async sweep(): Promise<void> {
    for (const name of await readdir(this.root()).catch((): string[] => [])) {
      const at = join(this.root(), name);
      const made = await stat(at).catch(() => null);
      if (made !== null && Date.now() - made.mtimeMs > MOMENT_MS) await rm(at, { recursive: true, force: true });
    }
  }

  // ---- git itself ------------------------------------------------------------------------------------------------------------

  private root(): string {
    return join(this.config.data.control, "factory-candidates");
  }

  private async scratch(): Promise<string> {
    const dir = join(this.root(), randomUUID());
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  // The control plane's home, and no credential.
  private plainEnv(): Record<string, string> {
    return gitEnv(this.config, controlEnv(this.config));
  }

  private git(cwd: string, args: string[], o: { env?: Record<string, string>; input?: string; timeoutMs?: number; signal?: AbortSignal } = {}): Promise<RunResult> {
    const { env = this.plainEnv(), timeoutMs = this.config.limits.commandTimeoutMs, input, signal } = o;
    return this.process.run(this.config.binaries.git, [...GIT_HARDENING, ...args], { cwd, env, timeoutMs, maxOutputBytes: OUTPUT_BYTES, ...(input === undefined ? {} : { input }), ...(signal === undefined ? {} : { signal }) });
  }

  // One that must work: a step in a repository of Orbit Web's own.
  private async sure(cwd: string, args: string[], o: { env?: Record<string, string>; input?: string } = {}): Promise<RunResult> {
    const r = await this.git(cwd, args, o);
    if (!succeeded(r) || r.truncated) throw new Error(`git could not make the change: ${gitSaid(r)}`);
    return r;
  }
}

// Why a repository did not take a branch, in words a person can act on.
function refusedWords(words: string, r: RunResult): string {
  const remote = r.stderr.split("\n").filter((l) => l.startsWith("remote:")).map((l) => l.slice("remote:".length).trim()).filter((l) => l !== "").join(" ");
  if (/without ['"`]?workflow['"`]? scope/i.test(`${words} ${remote}`)) return "GitHub's sign-in here may not change files under .github/workflows: it lacks the `workflow` scope. Reconnect GitHub in Settings → Connectors, or leave those files out of the change";
  if (/stale info/.test(words)) return "a branch of that name is there already";
  return `${words}${remote === "" ? "" : ` (${remote.slice(0, 240)})`}`;
}

export const patchDigestOf = (patch: string): string => createHash("sha256").update(patch).digest("hex");
