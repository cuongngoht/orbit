// WHAT GOES ON IN THE FAKE GITHUB'S REPOSITORIES: issues and pull requests -- which share one line of numbers -- who each is
// with, whose review it asks for, and the reviews and events it has. A test changes them as people do at GitHub; they are
// answered as GitHub answers at version 2022-11-28, its clock to the second:
//   - a repository's issues include its pull requests;
//   - whoever reviews is dropped from the request, and only the review says so;
//   - an issue that was transferred answers as the one it became, and one that was deleted with 410;
//   - a pull request is opened of a branch that is there, onto one that is there, and one alone of each such two;
//   - while it is open GitHub makes a merge of the two to try it, and names that; once merged, the commit that merged it.
import { randomBytes } from "node:crypto";
import type { FakeGitHub, GitHubPerson, GitHubRepo, Route } from "./fake-github.js";
import type { Asked, Told } from "./fake-provider.js";

export interface GitHubMilestone {
  title: string;
  dueOn: string | null;
}

// A pull request's own part of its thread.
export interface GitHubPull {
  reviewers: Set<GitHubPerson>;
  teams: string[];
  draft: boolean;
  mergedAt: string | null;
  // The commit that merged it (null: it is not merged, or nobody said which).
  mergedAs: string | null;
  // GitHub has made the merge it tries it with (it does so in a moment of its own).
  tried: boolean;
  base: { ref: string; sha: string };
  // The repository its commits are in: its own, or a fork (null: deleted since).
  head: { ref: string; sha: string; repository: GitHubRepo | null };
  reviews: Record<string, unknown>[];
}

export interface GitHubThread {
  repository: GitHubRepo;
  number: number;
  title: string;
  // What it says (null: nothing).
  text: string | null;
  by: GitHubPerson;
  open: boolean;
  assignees: Set<GitHubPerson>;
  milestone: GitHubMilestone | null;
  type: string | null;
  createdAt: string;
  updatedAt: string;
  events: Record<string, unknown>[];
  gone: "deleted" | GitHubThread | null;
}

export interface GitHubPullThread extends GitHubThread {
  pull: GitHubPull;
}

export interface NewThread {
  by?: GitHubPerson;
  assignees?: GitHubPerson[];
  milestone?: GitHubMilestone | null;
  type?: string | null;
}

export interface NewPull extends NewThread {
  reviewers?: GitHubPerson[];
  teams?: string[];
  draft?: boolean;
  base?: string;
  // Its last commit (absent: one that is nowhere).
  head?: string;
  // The fork its commits are in.
  fork?: GitHubRepo;
}

const DELETED: Told = { status: 410, body: { message: "This issue was deleted", documentation_url: "https://docs.github.com/v3/issues/#get-an-issue", status: "410" } };
const NOT_FOUND: Told = { status: 404, body: { message: "Not Found", documentation_url: "https://docs.github.com/rest", status: "404" } };

const user = (p: GitHubPerson): Record<string, unknown> => ({ login: p.login, id: p.id, node_id: `U_${p.id}`, type: "User", site_admin: false });
const commit = (): string => randomBytes(20).toString("hex");
const isPull = (t: GitHubThread): t is GitHubPullThread => "pull" in t;
const invalid = (error: Record<string, unknown>): Told => ({ status: 422, body: { message: "Validation Failed", errors: [{ resource: "PullRequest", ...error }], documentation_url: "https://docs.github.com/rest/pulls/pulls#create-a-pull-request", status: "422" } });

// Whether a pull request is from the branch a list asks for (owner:branch; one GitHub does not understand asks for all).
function fromHead(a: Asked, t: GitHubPullThread): boolean {
  const [owner, ...branch] = (a.url.searchParams.get("head") ?? "").split(":");
  const { ref, repository } = t.pull.head;
  return branch.length === 0 || (repository?.owner === owner && ref === branch.join(":"));
}

export class GitHubWork {
  private readonly threads: GitHubThread[] = [];
  // Repositories whose issues are turned off.
  readonly issuesOff = new Set<GitHubRepo>();

  constructor(private readonly at: FakeGitHub) {}

  readonly routes: [string, RegExp, Route][] = [
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/issues$/, (a, m, me) => this.at.inRepository(m, me, (r) => this.issues(a, r))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)$/, (_a, m, me) => this.one(m, me, (t) => ({ status: 200, body: this.issueBody(t) }))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/issues\/(\d+)\/events$/, (a, m, me) => this.one(m, me, (t) => this.at.paged(a, t.events))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/pulls$/, (a, m, me) => this.at.inRepository(m, me, (r) => this.at.paged(a, this.listed(a, r).filter(isPull).filter((t) => fromHead(a, t)).map((t) => this.pullBody(t))))],
    ["POST", /^\/repos\/([^/]+)\/([^/]+)\/pulls$/, (a, m, me) => this.at.inRepository(m, me, (r) => this.opened(a, r, me))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)$/, (_a, m, me) => this.one(m, me, (t) => (isPull(t) ? { status: 200, body: { ...this.pullBody(t), merged: t.pull.mergedAt !== null, mergeable: t.pull.tried ? true : null } } : NOT_FOUND))],
    ["GET", /^\/repos\/([^/]+)\/([^/]+)\/pulls\/(\d+)\/reviews$/, (a, m, me) => this.one(m, me, (t) => (isPull(t) ? this.at.paged(a, t.pull.reviews) : NOT_FOUND))],
  ];

  // ---- what people do ------------------------------------------------------------------------------------------------

  issue(repository: GitHubRepo, title: string, o: NewThread = {}): GitHubThread {
    const now = this.now();
    const t: GitHubThread = { repository, number: this.numberIn(repository), title, text: null, by: o.by ?? this.somebody(), open: true, assignees: new Set(o.assignees), milestone: o.milestone ?? null, type: o.type ?? null, createdAt: now, updatedAt: now, events: [], gone: null };
    this.threads.push(t);
    for (const p of t.assignees) this.happened(t, "assigned", t.by, { assignee: user(p) });
    return t;
  }

  pullRequest(repository: GitHubRepo, title: string, o: NewPull = {}): GitHubPullThread {
    const pull: GitHubPull = { reviewers: new Set(), teams: o.teams ?? [], draft: o.draft ?? false, mergedAt: null, mergedAs: null, tried: true, base: { ref: o.base ?? repository.defaultBranch, sha: commit() }, head: { ref: `change-${this.threads.length + 1}`, sha: o.head ?? commit(), repository: o.fork ?? repository }, reviews: [] };
    const t = Object.assign(this.issue(repository, title, o), { pull });
    for (const p of o.reviewers ?? []) this.request(t, p);
    return t;
  }

  edit(t: GitHubThread, o: Partial<Pick<GitHubThread, "title" | "milestone" | "type">>): void {
    Object.assign(t, o);
    this.touched(t);
  }

  assign(t: GitHubThread, person: GitHubPerson): void {
    t.assignees.add(person);
    this.happened(t, "assigned", t.by, { assignee: user(person) });
  }

  unassign(t: GitHubThread, person: GitHubPerson): void {
    t.assignees.delete(person);
    this.happened(t, "unassigned", t.by, { assignee: user(person) });
  }

  // Asks for a person's review; their earlier one stays given.
  request(t: GitHubPullThread, person: GitHubPerson, by: GitHubPerson = t.by): void {
    t.pull.reviewers.add(person);
    this.happened(t, "review_requested", by, { review_requester: user(by), requested_reviewer: user(person) });
  }

  withdraw(t: GitHubPullThread, person: GitHubPerson, by: GitHubPerson = t.by): void {
    t.pull.reviewers.delete(person);
    this.happened(t, "review_request_removed", by, { review_requester: user(by), requested_reviewer: user(person) });
  }

  // A review given: the person is dropped from the request, and no event says so.
  review(t: GitHubPullThread, person: GitHubPerson, state = "APPROVED"): void {
    t.pull.reviewers.delete(person);
    this.touched(t);
    t.pull.reviews.push({ id: this.at.next(), user: user(person), body: "", state, submitted_at: t.updatedAt, commit_id: t.pull.head.sha });
  }

  // Another commit on its branch. Returns it.
  push(t: GitHubPullThread, sha = commit()): string {
    t.pull.head.sha = sha;
    this.touched(t);
    return t.pull.head.sha;
  }

  retarget(t: GitHubPullThread, branch: string): void {
    t.pull.base = { ref: branch, sha: commit() };
    this.happened(t, "base_ref_changed", t.by);
  }

  // (`as`: the commit that merged it.)
  close(t: GitHubThread, merged = false, as: string | null = null): void {
    t.open = false;
    this.happened(t, "closed", t.by);
    if (merged && isPull(t)) {
      Object.assign(t.pull, { mergedAt: t.updatedAt, mergedAs: as });
      this.happened(t, "merged", t.by);
    }
  }

  reopen(t: GitHubThread): void {
    t.open = true;
    this.happened(t, "reopened", t.by);
  }

  // Moves an issue to another repository, where it gets a number of its own.
  transfer(t: GitHubThread, to: GitHubRepo): GitHubThread {
    const there: GitHubThread = { ...t, repository: to, number: this.numberIn(to), updatedAt: this.now() };
    this.threads.push(there);
    t.gone = there;
    return there;
  }

  remove(t: GitHubThread): void {
    t.gone = "deleted";
  }

  // The pull requests of one repository, in the order they were opened.
  pullsOf(repository: GitHubRepo): GitHubPullThread[] {
    return this.threads.filter(isPull).filter((t) => t.repository === repository);
  }

  // ---- how GitHub answers ----------------------------------------------------------------------------------------------

  private opened(a: Asked, r: GitHubRepo, me: GitHubPerson): Told {
    const { title, body, head, base, draft } = a.body as { title: string; body?: string; head: string; base: string; draft?: boolean };
    const [headAt, baseAt] = [head, base].map((branch) => this.at.git(r)?.tipOf(branch) ?? null) as [string | null, string | null];
    if (headAt === null) return invalid({ field: "head", code: "invalid" });
    if (baseAt === null) return invalid({ field: "base", code: "invalid" });
    if (headAt === baseAt) return invalid({ code: "custom", message: `No commits between ${base} and ${head}` });
    if (this.pullsOf(r).some((t) => t.open && t.pull.head.ref === head && t.pull.base.ref === base)) return invalid({ code: "custom", message: `A pull request already exists for ${r.owner}:${head}.` });
    const t = this.pullRequest(r, title, { by: me, draft: draft === true, base, head: headAt });
    t.text = body ?? null;
    t.pull.head.ref = head;
    t.pull.base.sha = baseAt;
    return { status: 201, body: this.pullBody(t) };
  }

  private now = (): string => this.at.now().toISOString().replace(/\.\d{3}Z$/, "Z");

  private numberIn(r: GitHubRepo): number {
    return this.threads.filter((t) => t.repository === r).length + 1;
  }

  private somebody(): GitHubPerson {
    return [...this.at.people.values()].find((p) => p.login === "somebody") ?? this.at.person("somebody");
  }

  private touched(t: GitHubThread): void {
    t.updatedAt = this.now();
  }

  private happened(t: GitHubThread, event: string, by: GitHubPerson, more: Record<string, unknown> = {}): void {
    this.touched(t);
    t.events.push({ id: this.at.next(), actor: user(by), event, commit_id: null, created_at: t.updatedAt, ...more });
  }

  // The thread a path names, as somebody who reads its repository sees it.
  private one(m: RegExpExecArray, me: GitHubPerson, then: (t: GitHubThread) => Told): Told {
    return this.at.inRepository(m, me, (r) => {
      const t = this.threads.find((x) => x.repository === r && x.number === Number(m[3]));
      if (t === undefined) return NOT_FOUND;
      if (t.gone === "deleted") return DELETED;
      if (t.gone === null) return then(t);
      return t.gone.repository.readers.has(me.id) || !t.gone.repository.private ? then(t.gone) : NOT_FOUND;
    });
  }

  private issues(a: Asked, r: GitHubRepo): Told {
    if (this.issuesOff.has(r)) return { status: 410, body: { message: "Issues has been disabled in this repository.", documentation_url: "https://docs.github.com/v3/issues/", status: "410" } };
    const assignee = a.url.searchParams.get("assignee");
    return this.at.paged(a, this.listed(a, r).filter((t) => assignee === null || [...t.assignees].some((p) => p.login === assignee)).map((t) => this.issueBody(t)));
  }

  private listed(a: Asked, r: GitHubRepo): GitHubThread[] {
    const q = a.url.searchParams;
    const state = q.get("state") ?? "open";
    const list = this.threads.filter((t) => t.repository === r && t.gone === null && (state === "all" || t.open === (state === "open"))).sort((x, y) => x.createdAt.localeCompare(y.createdAt) || x.number - y.number);
    return q.get("direction") === "asc" ? list : list.reverse();
  }

  private milestoneBody(m: GitHubMilestone | null): Record<string, unknown> | null {
    return m === null ? null : { id: 1, number: 1, title: m.title, state: "open", due_on: m.dueOn };
  }

  private common(t: GitHubThread, kind: "issues" | "pull"): Record<string, unknown> {
    const { owner, name } = t.repository;
    return { id: t.repository.id * 10_000 + t.number, number: t.number, state: t.open ? "open" : "closed", title: t.title, body: t.text, user: user(t.by), assignees: [...t.assignees].map(user), milestone: this.milestoneBody(t.milestone), created_at: t.createdAt, updated_at: t.updatedAt, html_url: `https://github.com/${owner}/${name}/${kind}/${t.number}` };
  }

  private issueBody(t: GitHubThread): Record<string, unknown> {
    const { owner, name } = t.repository;
    const url = `https://api.github.com/repos/${owner}/${name}`;
    return { ...this.common(t, "issues"), repository_url: url, comments: 0, ...(t.type === null ? {} : { type: { id: 1, name: t.type } }), ...(isPull(t) ? { pull_request: { url: `${url}/pulls/${t.number}`, merged_at: t.pull.mergedAt } } : {}) };
  }

  // The merge GitHub names of it. (What it says of the branch it goes onto may be a moment old; its own commit is not.)
  private mergeOf(t: GitHubPullThread): string | null {
    const [git, p] = [this.at.git(t.repository), t.pull];
    if (p.mergedAt !== null) return p.mergedAs;
    const base = git?.tipOf(p.base.ref) ?? null;
    return git === null || base === null || !t.open || !p.tried ? null : git.triedAs(base, p.head.sha);
  }

  private pullBody(t: GitHubPullThread): Record<string, unknown> {
    if (t.open && t.pull.head.repository === t.repository) t.pull.head.sha = this.at.git(t.repository)?.tipOf(t.pull.head.ref) ?? t.pull.head.sha;
    const side = (ref: string, sha: string, r: GitHubRepo | null): Record<string, unknown> => ({ label: `${r?.owner ?? "unknown"}:${ref}`, ref, sha, repo: r === null ? null : { id: r.id, name: r.name, full_name: `${r.owner}/${r.name}`, fork: r !== t.repository } });
    const { base, head, reviewers, teams, draft, mergedAt } = t.pull;
    return { ...this.common(t, "pull"), draft, merged_at: mergedAt, merge_commit_sha: this.mergeOf(t), requested_reviewers: [...reviewers].map(user), requested_teams: teams.map((name) => ({ id: 1, name, slug: name })), base: side(base.ref, base.sha, t.repository), head: side(head.ref, head.sha, head.repository) };
  }
}
