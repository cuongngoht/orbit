// A REAL GIT REPOSITORY in a folder of the moment, standing for one at its provider: what is fetched from it is fetched with
// git, over file://. Its commits are made one by one, and its branches are whatever a test points them at.
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { pathToFileURL } from "node:url";

// A file's text, a symbolic link's target, or nothing (the file goes).
export type FileNow = string | Buffer | { link: string } | null;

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

  private to(branch: string, from?: string): void {
    const known = this.git("for-each-ref", "--format=%(refname:short)", `refs/heads/${branch}`) !== "";
    if (known) this.git("checkout", "--quiet", "--force", branch);
    else if (from !== undefined) this.git("checkout", "--quiet", "--force", "-b", branch, from);
    else if (this.git("for-each-ref", "refs/heads") !== "") this.git("checkout", "--quiet", "--orphan", branch);
    else this.git("symbolic-ref", "HEAD", `refs/heads/${branch}`);
  }
}
