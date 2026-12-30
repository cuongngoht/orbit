// GITHUB'S REST API, TYPED (version 2022-11-28): each method is one request (gh.transport.ts) with the sign-in of the
// profile it is given, and returns only the fields Orbit Web uses, each checked. An answer that does not hold what
// GitHub documents is refused (`invalid_answer`), never half read. People and repositories are told apart by GitHub's
// numeric ids: a login or a name may pass to somebody else.
import { Inject, Injectable } from "@nestjs/common";
import { isOwnerName, isRepoName } from "@orbit-web/contracts";
import { GhTransport } from "./gh.transport.js";
import { ProviderError, type ProviderAnswer, type ProviderRequest } from "./transport.js";

type Json = Record<string, unknown>;

export const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
export const text = (v: unknown): string | null => (typeof v === "string" && v.length > 0 ? v : null);
export const id = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
export const instant = (v: unknown): string | null => (typeof v === "string" && !Number.isNaN(Date.parse(v)) ? new Date(v).toISOString() : null);
export const sha = (v: unknown): string | null => (typeof v === "string" && /^[0-9a-f]{40,64}$/.test(v) ? v : null);

export const unreadable = (what: string): ProviderError => new ProviderError("github", `GitHub's answer about ${what} could not be read`, { problem: "invalid_answer" });

export interface GitHubUser {
  id: number;
  login: string;
  name: string | null;
  // What the sign-in was granted, as GitHub says it (null: GitHub does not say, as for a fine-grained token).
  scopes: string[] | null;
}

export interface GitHubRepository {
  id: number;
  owner: string;
  name: string;
  private: boolean;
  archived: boolean;
  // Whether this sign-in's person may push there (null: not said).
  canPush: boolean | null;
  defaultBranch: string | null;
}

export interface GitHubPage<T> {
  values: T[];
  // The page after this one, or null at the end; and the list's last (null: this one).
  next: number | null;
  last: number | null;
  // What the same page, unchanged, is recognised by.
  etag: string | null;
}

// Somebody named in an answer: the login is what is shown, the id who it is.
export interface GitHubPerson {
  id: number;
  login: string;
}

export interface GitHubMilestone {
  title: string;
  dueOn: string | null;
}

export interface GitHubIssue {
  number: number;
  title: string;
  open: boolean;
  // GitHub lists a repository's pull requests among its issues, and says so of each.
  isPullRequest: boolean;
  type: string | null;
  author: string | null;
  assignees: GitHubPerson[];
  milestone: GitHubMilestone | null;
  // The repository it is in now, by name: an issue may be transferred to another.
  repository: { owner: string; name: string };
  createdAt: string;
  updatedAt: string;
}

export interface GitHubPullRequest {
  number: number;
  title: string;
  open: boolean;
  merged: boolean;
  draft: boolean;
  author: string | null;
  // The people whose review is asked for by name, and not given yet. A team's request names no person.
  requestedReviewers: GitHubPerson[];
  milestone: GitHubMilestone | null;
  base: { ref: string; sha: string; repositoryId: number };
  // The repository its commits are in (null: a fork that was deleted).
  head: { ref: string; sha: string; repositoryId: number | null };
  // Merged: the commit that merged it. Open: the one GitHub made to try the merge, which its own checks run on (null: it
  // has made none yet, or none can be made).
  mergeCommit: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GitHubReview {
  reviewerId: number | null;
  // Null: written and not submitted yet.
  submittedAt: string | null;
}

// One thing that happened to an issue or a pull request; of a review's request, whose review and who asked.
export interface GitHubEvent {
  event: string;
  at: string;
  reviewerId: number | null;
  requestedBy: string | null;
}

export function parseGitHubUser(body: unknown): Omit<GitHubUser, "scopes"> | null {
  if (!isRecord(body)) return null;
  const user = { id: id(body.id), login: text(body.login), name: text(body.name) };
  return user.id === null || user.login === null ? null : { id: user.id, login: user.login, name: user.name };
}

export function parseGitHubRepository(body: unknown): GitHubRepository | null {
  if (!isRecord(body) || !isRecord(body.owner)) return null;
  const key = id(body.id);
  const owner = text(body.owner.login);
  const name = text(body.name);
  if (key === null || owner === null || name === null) return null;
  return { id: key, owner, name, private: body.private === true, archived: body.archived === true, canPush: isRecord(body.permissions) ? body.permissions.push === true : null, defaultBranch: text(body.default_branch) };
}

function parsePerson(v: unknown): GitHubPerson | null {
  if (!isRecord(v)) return null;
  const key = id(v.id);
  const login = text(v.login);
  return key === null || login === null ? null : { id: key, login };
}

// A list of people, whole or not at all (undefined: GitHub did not say).
function peopleOf(v: unknown): GitHubPerson[] | null {
  if (!Array.isArray(v)) return null;
  const people = v.map(parsePerson);
  return people.some((p) => p === null) ? null : (people as GitHubPerson[]);
}

const loginOf = (v: unknown): string | null => (isRecord(v) ? text(v.login) : null);

function milestoneOf(v: unknown): GitHubMilestone | null {
  const title = isRecord(v) ? text(v.title) : null;
  return title === null ? null : { title, dueOn: instant((v as Json).due_on) };
}

export function parseGitHubIssue(v: unknown): GitHubIssue | null {
  if (!isRecord(v)) return null;
  const number = id(v.number);
  const title = text(v.title);
  const state = text(v.state);
  const assignees = peopleOf(v.assignees);
  const at = /\/repos\/([^/]+)\/([^/]+)$/.exec(text(v.repository_url) ?? "");
  const createdAt = instant(v.created_at);
  const updatedAt = instant(v.updated_at);
  if (number === null || title === null || state === null || assignees === null || at === null || createdAt === null || updatedAt === null) return null;
  return {
    number,
    title,
    open: state === "open",
    isPullRequest: isRecord(v.pull_request),
    type: isRecord(v.type) ? text(v.type.name) : null,
    author: loginOf(v.user),
    assignees,
    milestone: milestoneOf(v.milestone),
    repository: { owner: at[1] as string, name: at[2] as string },
    createdAt,
    updatedAt,
  };
}

// One side of a pull request: a branch, its commit, and the repository both are in.
function sideOf(v: unknown): { ref: string; sha: string; repositoryId: number | null } | null {
  if (!isRecord(v)) return null;
  const ref = text(v.ref);
  const commit = sha(v.sha);
  return ref === null || commit === null ? null : { ref, sha: commit, repositoryId: isRecord(v.repo) ? id(v.repo.id) : null };
}

export function parseGitHubPullRequest(v: unknown): GitHubPullRequest | null {
  if (!isRecord(v)) return null;
  const number = id(v.number);
  const title = text(v.title);
  const state = text(v.state);
  const requestedReviewers = peopleOf(v.requested_reviewers);
  const base = sideOf(v.base);
  const head = sideOf(v.head);
  const createdAt = instant(v.created_at);
  const updatedAt = instant(v.updated_at);
  if (number === null || title === null || state === null || requestedReviewers === null || createdAt === null || updatedAt === null) return null;
  if (base === null || base.repositoryId === null || head === null) return null;
  return {
    number,
    title,
    open: state === "open",
    merged: v.merged === true || instant(v.merged_at) !== null,
    draft: v.draft === true,
    author: loginOf(v.user),
    requestedReviewers,
    milestone: milestoneOf(v.milestone),
    base: { ...base, repositoryId: base.repositoryId },
    head,
    mergeCommit: sha(v.merge_commit_sha),
    createdAt,
    updatedAt,
  };
}

export function parseGitHubReview(v: unknown): GitHubReview | null {
  return isRecord(v) && text(v.state) !== null ? { reviewerId: isRecord(v.user) ? id(v.user.id) : null, submittedAt: instant(v.submitted_at) } : null;
}

export function parseGitHubEvent(v: unknown): GitHubEvent | null {
  if (!isRecord(v)) return null;
  const event = text(v.event);
  const at = instant(v.created_at);
  if (event === null || at === null) return null;
  return { event, at, reviewerId: isRecord(v.requested_reviewer) ? id(v.requested_reviewer.id) : null, requestedBy: loginOf(v.review_requester) };
}

const linkedPage = (link: string | undefined, rel: string): number | null => {
  const found = (link ?? "").split(",").find((l) => l.includes(`rel="${rel}"`));
  const page = found === undefined ? null : /[?&]page=(\d+)/.exec(found);
  return page === null ? null : Number(page[1]);
};

// The page GitHub's Link header names as next, and as the last.
export const nextPageOf = (link: string | undefined): number | null => linkedPage(link, "next");
export const lastPageOf = (link: string | undefined): number | null => linkedPage(link, "last");

// A list's page: every entry must be what it says it is. (`within`: the field of the answer the list is in, where GitHub
// says how many there are beside it.)
export function pageOf<T>(answer: ProviderAnswer, what: string, parse: (v: unknown) => T | null, within?: string): GitHubPage<T> {
  const list = within === undefined ? answer.body : isRecord(answer.body) ? answer.body[within] : null;
  if (!Array.isArray(list)) throw unreadable(what);
  const values = list.map(parse);
  if (values.some((v) => v === null)) throw unreadable(what);
  const link = answer.headers.get("link");
  return { values: values as T[], next: nextPageOf(link), last: lastPageOf(link), etag: answer.headers.get("etag") ?? null };
}

// repos/<owner>/<name>, of names GitHub could have given.
export function repositoryPath(owner: string, name: string): string {
  if (!isOwnerName(owner) || !isRepoName(name)) throw new ProviderError("github", `${owner}/${name} is not a GitHub repository's name`, { problem: "refused" });
  return `repos/${owner}/${name}`;
}

export type GitHubCall = Pick<ProviderRequest, "signal" | "timeoutMs" | "meter">;

// A repository, by the names it has now.
export interface GitHubRepositoryName {
  owner: string;
  name: string;
}

// A pull request to open, of a branch the repository has.
export interface NewGitHubPullRequest {
  title: string;
  body: string;
  head: string;
  base: string;
  draft: boolean;
}

@Injectable()
export class GitHubApi {
  constructor(@Inject(GhTransport) readonly transport: GhTransport) {}

  // Who the sign-in is.
  async me(profile: string, o: GitHubCall = {}): Promise<GitHubUser> {
    const a = await this.transport.send(profile, { target: "user", ...o });
    const user = parseGitHubUser(a.body);
    if (user === null) throw unreadable("the signed-in user");
    const granted = a.headers.get("x-oauth-scopes");
    return { ...user, scopes: granted === undefined ? null : granted.split(",").map((s) => s.trim()).filter((s) => s !== "") };
  }

  // The repositories the person owns, collaborates on or reaches through an organization, a hundred a page.
  async repositories(profile: string, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubRepository>> {
    const a = await this.transport.send(profile, { target: `user/repos?affiliation=owner,collaborator,organization_member&sort=full_name&per_page=100&page=${page}`, ...o });
    return pageOf(a, "your repositories", parseGitHubRepository);
  }

  // One repository, by name. A renamed one answers under its new name: compare ids.
  async repository(profile: string, owner: string, name: string, o: GitHubCall = {}): Promise<GitHubRepository> {
    const a = await this.transport.send(profile, { target: repositoryPath(owner, name), ...o });
    const found = parseGitHubRepository(a.body);
    if (found === null) throw unreadable(`${owner}/${name}`);
    return found;
  }

  // ---- issues and pull requests ----------------------------------------------------------------------------------------

  // The repository's open issues assigned to `login`, a hundred a page, the oldest first (a new one joins the end). Null:
  // the page `etag` names, unchanged.
  async issuesOf(profile: string, r: GitHubRepositoryName, login: string, page: number, etag: string | null, o: GitHubCall = {}): Promise<GitHubPage<GitHubIssue> | null> {
    const target = `${repositoryPath(r.owner, r.name)}/issues?state=open&assignee=${encodeURIComponent(login)}&sort=created&direction=asc&per_page=100&page=${page}`;
    const a = await this.transport.send(profile, { target, etag, ...o });
    return a.status === 304 ? null : pageOf(a, `the issues of ${r.owner}/${r.name}`, parseGitHubIssue);
  }

  // Its open pull requests, whoever reviews them: GitHub lists none by reviewer.
  async pullRequestsOf(profile: string, r: GitHubRepositoryName, page: number, etag: string | null, o: GitHubCall = {}): Promise<GitHubPage<GitHubPullRequest> | null> {
    const target = `${repositoryPath(r.owner, r.name)}/pulls?state=open&sort=created&direction=asc&per_page=100&page=${page}`;
    const a = await this.transport.send(profile, { target, etag, ...o });
    return a.status === 304 ? null : pageOf(a, `the pull requests of ${r.owner}/${r.name}`, parseGitHubPullRequest);
  }

  // One issue. Transferred, GitHub answers with where it is now: compare its repository.
  async issue(profile: string, r: GitHubRepositoryName, number: number, o: GitHubCall = {}): Promise<GitHubIssue> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/issues/${number}`, ...o });
    const found = parseGitHubIssue(a.body);
    if (found === null) throw unreadable(`${r.owner}/${r.name}#${number}`);
    return found;
  }

  async pullRequest(profile: string, r: GitHubRepositoryName, number: number, o: GitHubCall = {}): Promise<GitHubPullRequest> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/pulls/${number}`, ...o });
    const found = parseGitHubPullRequest(a.body);
    if (found === null) throw unreadable(`${r.owner}/${r.name}#${number}`);
    return found;
  }

  // The newest hundred pull requests of one branch of the repository's own, whatever became of them. (GitHub passes over a
  // branch it cannot make out, and lists everybody's: each is looked at again.)
  async pullRequestsFrom(profile: string, r: GitHubRepositoryName & { id: number }, branch: string, o: GitHubCall = {}): Promise<GitHubPullRequest[]> {
    const target = `${repositoryPath(r.owner, r.name)}/pulls?state=all&head=${encodeURIComponent(`${r.owner}:${branch}`)}&sort=created&direction=desc&per_page=100`;
    const a = await this.transport.send(profile, { target, ...o });
    return pageOf(a, `the pull requests of ${r.owner}/${r.name} from ${branch}`, parseGitHubPullRequest).values.filter((p) => p.head.ref === branch && p.head.repositoryId === r.id);
  }

  // Opens one. (An answer that cannot be read says nothing of whether it was opened.)
  async openPullRequest(profile: string, r: GitHubRepositoryName, p: NewGitHubPullRequest, o: GitHubCall = {}): Promise<GitHubPullRequest> {
    const a = await this.transport.send(profile, { method: "POST", target: `${repositoryPath(r.owner, r.name)}/pulls`, body: { title: p.title, body: p.body, head: p.head, base: p.base, draft: p.draft }, ...o });
    const opened = parseGitHubPullRequest(a.body);
    if (opened === null) throw new ProviderError("github", `GitHub's answer about the pull request of ${p.head} could not be read`, { problem: "invalid_answer", mayHaveHappened: true });
    return opened;
  }

  // The reviews given of a pull request, the oldest first.
  async reviewsOf(profile: string, r: GitHubRepositoryName, number: number, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubReview>> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/pulls/${number}/reviews?per_page=100&page=${page}`, ...o });
    return pageOf(a, `the reviews of ${r.owner}/${r.name}#${number}`, parseGitHubReview);
  }

  // What happened to an issue or a pull request, the oldest first.
  async eventsOf(profile: string, r: GitHubRepositoryName, number: number, page: number, o: GitHubCall = {}): Promise<GitHubPage<GitHubEvent>> {
    const a = await this.transport.send(profile, { target: `${repositoryPath(r.owner, r.name)}/issues/${number}/events?per_page=100&page=${page}`, ...o });
    return pageOf(a, `the events of ${r.owner}/${r.name}#${number}`, parseGitHubEvent);
  }
}
