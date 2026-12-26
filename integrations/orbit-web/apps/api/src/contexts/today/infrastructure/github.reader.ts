// THE WORK OF ONE GITHUB REPOSITORY, for the person who asks: the open issues assigned to them, and the open pull requests
// that ask for their review by name. A request of a team they are in names nobody, and is not theirs.
//
// GitHub drops a reviewer from the request once they reviewed: a pull request that no longer asks for them was reviewed, or
// the request was withdrawn, and only its reviews say which. When a request was made is in the pull request's events.
import type { TodayStream } from "@orbit-web/contracts";
import type { GitHubApi, GitHubCall, GitHubEvent, GitHubIssue, GitHubMilestone, GitHubPage, GitHubPerson, GitHubPullRequest, GitHubRepositoryName } from "../../../infra/providers/github.api.js";
import { ProviderError } from "../../../infra/providers/transport.js";
import type { KnownObject, ProviderScope, ScopeReader, StreamPage } from "../application/provider.port.js";
import { inParallel } from "../application/provider-refusals.js";
import { factsOf, NO_CONVERSATION, type Facts, type Observation, type Settled, type Since, type Standing } from "../domain/observation.js";
import { githubRepositoryScope, objectKeyOf, objectNumberOf, scopeIdOf, sourceTitle, sourceUrl } from "../domain/scopes.js";
import { GONE, notRead } from "./not-read.js";

const PARALLEL = 4;
// How far back a pull request's events and reviews are read, from the newest: pages of a hundred.
const HISTORY_PAGES = 5;
// What happens to a person's place among a pull request's reviewers, in its events. Giving the review leaves none: GitHub
// only drops them from the request.
const REQUESTED = "review_requested";
const REQUESTS = [REQUESTED, "review_request_removed"];
// GitHub's clock and this server's need not agree to the second about a review and the round it answers.
const CLOCKS_APART_MS = 2 * 60_000;

export interface GitHubReaderAt {
  api: GitHubApi;
  profile: string;
  scope: ProviderScope;
  // The person who asks: their number, and their login as GitHub has it now.
  me: GitHubPerson;
  ask: GitHubCall;
}

const logins = (people: readonly GitHubPerson[]): string | null => (people.length === 0 ? null : people.map((p) => p.login).join(", "));
const dueOf = (m: GitHubMilestone | null): Pick<Facts, "dueAt" | "dueFrom"> => (m === null || m.dueOn === null ? { dueAt: null, dueFrom: null } : { dueAt: m.dueOn, dueFrom: `Milestone ${m.title}` });

export class GitHubScopeReader implements ScopeReader {
  readonly scope: ProviderScope;
  private readonly name: GitHubRepositoryName;

  constructor(private readonly at: GitHubReaderAt) {
    this.scope = at.scope;
    this.name = { owner: at.scope.organization, name: at.scope.name };
  }

  async page(stream: TodayStream, at: { cursor: string | null; etag: string | null }): Promise<StreamPage | null> {
    const page = at.cursor === null ? 1 : Number(at.cursor);
    return stream === "issues" ? this.issues(page, at.etag) : this.reviews(page, at.etag);
  }

  private async issues(page: number, etag: string | null): Promise<StreamPage | null> {
    const { api, profile, me, ask } = this.at;
    try {
      const read = await api.issuesOf(profile, this.name, me.login, page, etag, ask);
      return read === null ? null : this.paged(read, page, read.values.filter((i) => !i.isPullRequest && this.isMe(i.assignees)).map((i) => this.issueSaid(i, "mine", this.scope)));
    } catch (err) {
      // A repository whose issues are turned off has none: GitHub says they are gone, not that it may not be read.
      if (err instanceof ProviderError && err.status === GONE) return { found: [], next: null, etag: null };
      throw err;
    }
  }

  private async reviews(page: number, etag: string | null): Promise<StreamPage | null> {
    const { api, profile, ask } = this.at;
    const read = await api.pullRequestsOf(profile, this.name, page, etag, ask);
    return read === null ? null : this.paged(read, page, read.values.filter((p) => this.asksMe(p)).map((p) => this.pullRequestSaid(p, "mine")));
  }

  private paged(read: GitHubPage<unknown>, page: number, found: Observation[]): StreamPage {
    return { found, next: read.next === null ? null : String(read.next), etag: page === 1 && read.next === null ? read.etag : null };
  }

  // A pull request names its reviewers and not when each was asked: its events do.
  async since(stream: TodayStream, found: readonly Observation[]): Promise<Map<string, Since>> {
    if (stream !== "reviews") return new Map();
    const asked = await inParallel(found, PARALLEL, async (o) => [o.objectKey, await this.askedMe(objectNumberOf(o.objectKey))] as const);
    return new Map(asked.flatMap(([key, since]) => (since === null ? [] : [[key, since] as const])));
  }

  private async askedMe(number: number): Promise<Since | null> {
    const { api, profile, me, ask } = this.at;
    try {
      const mine = (await this.newest((page) => api.eventsOf(profile, this.name, number, page, ask))).filter((e) => e.reviewerId === me.id && REQUESTS.includes(e.event));
      const at = mine.findLastIndex((e) => e.event === REQUESTED);
      if (at === -1) return null;
      const last = mine[at] as GitHubEvent;
      const before = mine[at - 1];
      return { at: last.at, by: last.requestedBy, after: before === undefined ? null : { how: before.event === REQUESTED ? "reviewed" : "request_withdrawn", at: null } };
    } catch (err) {
      // Without its events the request is there all the same: when it was made is not known.
      notRead(err);
      return null;
    }
  }

  async settle(stream: TodayStream, objects: readonly KnownObject[]): Promise<Settled[]> {
    return inParallel(objects, PARALLEL, async (o) => {
      try {
        return stream === "issues" ? await this.issueNow(o.objectKey) : await this.pullRequestNow(o);
      } catch (err) {
        return { objectKey: o.objectKey, read: null, ...notRead(err) };
      }
    });
  }

  private async issueNow(objectKey: string): Promise<Settled> {
    const { api, profile, ask } = this.at;
    const issue = await api.issue(profile, this.name, objectNumberOf(objectKey), ask);
    const there = await this.whereNow(issue);
    const standing: Standing = !issue.open ? "closed" : !this.isMe(issue.assignees) ? "unassigned" : there === null ? "mine" : "moved";
    // Transferred, it has another number in another repository: there it is another object, which that repository's own
    // reading finds. This one keeps its key.
    return { objectKey, read: { ...this.issueSaid(issue, standing, there ?? this.scope), objectKey }, movedTo: null };
  }

  // The repository an issue is in now, when it is another one. A name alone does not say so: this repository may have been
  // renamed since it was opened.
  private async whereNow(issue: GitHubIssue): Promise<ProviderScope | null> {
    const { owner, name } = issue.repository;
    if (owner.toLowerCase() === this.name.owner.toLowerCase() && name.toLowerCase() === this.name.name.toLowerCase()) return null;
    const { api, profile, scope, ask } = this.at;
    const there = await api.repository(profile, owner, name, ask);
    return githubRepositoryScope(there.id) === scope.scopeKey ? null : { ...scope, scopeKey: githubRepositoryScope(there.id), organization: there.owner, name: there.name, archived: there.archived };
  }

  private async pullRequestNow(o: KnownObject): Promise<Settled> {
    const { api, profile, ask } = this.at;
    const pr = await api.pullRequest(profile, this.name, objectNumberOf(o.objectKey), ask);
    const standing: Standing = !pr.open ? "closed" : this.asksMe(pr) ? "mine" : o.roundStartedAt !== null && (await this.iReviewed(pr.number, o.roundStartedAt)) ? "reviewed" : "request_withdrawn";
    return { objectKey: o.objectKey, read: this.pullRequestSaid(pr, standing), movedTo: null };
  }

  private async iReviewed(number: number, since: string): Promise<boolean> {
    const { api, profile, me, ask } = this.at;
    const reviews = await this.newest((page) => api.reviewsOf(profile, this.name, number, page, ask));
    return reviews.some((r) => r.reviewerId === me.id && r.submittedAt !== null && Date.parse(r.submittedAt) >= Date.parse(since) - CLOCKS_APART_MS);
  }

  // The newest entries of a list GitHub gives the oldest first: its last pages, read from the end.
  private async newest<T>(read: (page: number) => Promise<GitHubPage<T>>): Promise<T[]> {
    const first = await read(1);
    const last = first.last ?? 1;
    const out: T[] = [];
    for (let page = last; page > 1 && page > last - HISTORY_PAGES; page -= 1) out.unshift(...(await read(page)).values);
    return last <= HISTORY_PAGES ? [...first.values, ...out] : out;
  }

  private isMe(people: readonly GitHubPerson[]): boolean {
    return people.some((p) => p.id === this.at.me.id);
  }

  private asksMe(pr: GitHubPullRequest): boolean {
    return githubRepositoryScope(pr.base.repositoryId) === this.scope.scopeKey && this.isMe(pr.requestedReviewers);
  }

  private issueSaid(i: GitHubIssue, standing: Standing, there: ProviderScope): Observation {
    const facts = factsOf({
      label: `#${i.number}`,
      title: i.title,
      url: `${sourceUrl(there)}/issues/${i.number}`,
      place: sourceTitle(there),
      itemType: i.type,
      providerState: i.open ? "open" : "closed",
      author: i.author,
      assignee: logins(i.assignees),
      ...dueOf(i.milestone),
      baseRef: null,
      baseSha: null,
      headSha: null,
      isDraft: null,
      isFork: null,
      ...NO_CONVERSATION,
      createdAt: i.createdAt,
      revision: i.updatedAt,
      order: Date.parse(i.updatedAt),
    });
    return { objectKey: objectKeyOf("issue", this.scope.scopeKey, i.number), kind: "issue", standing, facts };
  }

  private pullRequestSaid(p: GitHubPullRequest, standing: Standing): Observation {
    const facts = factsOf({
      label: `#${p.number}`,
      title: p.title,
      url: `${sourceUrl(this.scope)}/pull/${p.number}`,
      place: sourceTitle(this.scope),
      itemType: null,
      providerState: p.merged ? "merged" : p.open ? "open" : "closed",
      author: p.author,
      assignee: logins(p.requestedReviewers),
      ...dueOf(p.milestone),
      baseRef: p.base.ref,
      baseSha: p.base.sha,
      headSha: p.head.sha,
      isDraft: p.draft,
      isFork: p.head.repositoryId === null || String(p.head.repositoryId) !== scopeIdOf(this.scope.scopeKey),
      ...NO_CONVERSATION,
      createdAt: p.createdAt,
      revision: p.updatedAt,
      order: Date.parse(p.updatedAt),
    });
    return { objectKey: objectKeyOf("pull_request", this.scope.scopeKey, p.number), kind: "pull_request", standing, facts };
  }
}
