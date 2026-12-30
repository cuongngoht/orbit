// A REAL GIT REPOSITORY in a folder of the moment, standing for one at its provider: what is fetched from it is fetched with
// git, over file://. Its commits are made one by one, and its branches are whatever a test points them at. A provider that
// stands before it asks it what its branches, its commits and its files are.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// A file's text, a symbolic link's target, or nothing (the file goes).
export type FileNow = string | Buffer | { link: string } | null;

// What stands at a path of a commit.
export interface GitEntry {
  path: string;
  blob: string;
  folder: boolean;
}

// What a fake provider asks of the repository it stands before (null: there is no such thing).
export type GitThere = Pick<GitRepository, "tipOf" | "commitOf" | "triedAs" | "contentAt">;

const ENV = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: "/dev/null", GIT_AUTHOR_NAME: "Rob", GIT_AUTHOR_EMAIL: "rob@example.com", GIT_COMMITTER_NAME: "Rob", GIT_COMMITTER_EMAIL: "rob@example.com" };

export class GitRepository {
  // The folder is `<root>/<name>.git`, as a GitHub address ends (ORBIT_WEB_GITHUB_URL=file://<root>).
  readonly root: string;
  readonly path: string;

  constructor(name = "octo/one", root?: string) {
    this.root = root ?? mkdtempSync(join(tmpdir(), "orbit-git-"));
    this.path = join(this.root, `${name}.git`);
    mkdirSync(this.path, { recursive: true });
    this.git("init", "--quiet", "--initial-branch=main", ".");
    this.git("config", "commit.gpgsign", "false");
    // Any commit it has may be asked for by its id, as GitHub and Azure Repos let one.
    this.git("config", "uploadpack.allowAnySHA1InWant", "true");
    this.git("config", "uploadpack.allowFilter", "true");
  }

  get url(): string {
    return pathToFileURL(this.path).href;
  }

  git(...args: string[]): string {
    return execFileSync("git", args, { cwd: this.path, env: ENV, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }).trim();
  }

  // A commit on a branch (made from `from`, or on nothing, when it is new): its id.
  commit(branch: string, files: Record<string, FileNow>, message = "A change", from?: string): string {
    this.to(branch, from);
    for (const [name, now] of Object.entries(files)) {
      const at = join(this.path, name);
      rmSync(at, { recursive: true, force: true });
      if (now === null) continue;
      mkdirSync(dirname(at), { recursive: true });
      if (typeof now === "object" && "link" in now) symlinkSync(now.link, at);
      else writeFileSync(at, now);
    }
    this.git("add", "--all", "--force", ".");
    this.git("commit", "--quiet", "--allow-empty", "--message", message);
    return this.tip("HEAD");
  }

  // Many empty commits at once.
  commits(branch: string, count: number): string {
    this.to(branch);
    const [tip, tree] = [this.tip("HEAD"), this.git("rev-parse", "HEAD^{tree}")];
    let at = tip;
    for (let i = 0; i < count; i += 1) at = this.git("commit-tree", tree, "-p", at, "-m", `${branch} ${i + 1}`);
    this.git("reset", "--quiet", "--hard", at);
    return at;
  }

  merge(into: string, from: string): string {
    this.to(into);
    this.git("merge", "--quiet", "--no-ff", "--message", `Merge ${from}`, from);
    return this.tip("HEAD");
  }

  tip(name: string): string {
    return this.git("rev-parse", "--verify", `${name}^{commit}`);
  }

  // The branch goes; a commit nothing names any more is still there, as at a provider, until it is collected.
  drop(branch: string): void {
    this.git("checkout", "--quiet", "--detach");
    this.git("branch", "--quiet", "-D", branch);
  }

  gone(): void {
    rmSync(this.root, { recursive: true, force: true });
  }

  // ---- what a provider that stands before it asks ------------------------------------------------------------------------------

  tipOf(branch: string): string | null {
    return this.said("rev-parse", "--verify", `refs/heads/${branch}^{commit}`);
  }

  commitOf(id: string): { tree: string; parents: string[] } | null {
    const all = this.said("rev-list", "--parents", "--max-count=1", id);
    return all === null ? null : { tree: this.git("rev-parse", `${id}^{tree}`), parents: all.split(" ").slice(1) };
  }

  // The merge a provider makes to try one commit on top of another, the same one each time (null: they do not go together).
  triedAs(base: string, head: string): string | null {
    const tree = this.said("merge-tree", "--write-tree", base, head);
    if (tree === null) return null;
    const at = { GIT_AUTHOR_DATE: "2026-01-05T08:00:00Z", GIT_COMMITTER_DATE: "2026-01-05T08:00:00Z" };
    return execFileSync("git", ["commit-tree", tree, "-p", base, "-p", head, "-m", `Merge ${head} into ${base}`], { cwd: this.path, env: { ...ENV, ...at }, encoding: "utf8" }).trim();
  }

  // A file, or everything right under a folder.
  contentAt(ref: string, path: string): GitEntry | GitEntry[] | null {
    const entries = (of: string): GitEntry[] => (this.said("ls-tree", ref, "--", of) ?? "").split("\n").filter(Boolean).map(entryOf);
    const [one] = entries(path);
    return one === undefined ? null : one.folder ? entries(`${path}/`) : one;
  }

  private said(...args: string[]): string | null {
    const r = spawnSync("git", args, { cwd: this.path, env: ENV, encoding: "utf8" });
    return r.status === 0 ? r.stdout.trim() : null;
  }

  private to(branch: string, from?: string): void {
    const known = this.git("for-each-ref", "--format=%(refname:short)", `refs/heads/${branch}`) !== "";
    if (known) this.git("checkout", "--quiet", "--force", branch);
    else if (from !== undefined) this.git("checkout", "--quiet", "--force", "-b", branch, from);
    else if (this.git("for-each-ref", "refs/heads") !== "") this.git("checkout", "--quiet", "--orphan", branch);
    else this.git("symbolic-ref", "HEAD", `refs/heads/${branch}`);
  }
}

function entryOf(line: string): GitEntry {
  const [what = "", path = ""] = line.split("\t");
  const [, type = "", blob = ""] = what.split(" ");
  return { path, blob, folder: type === "tree" };
}
