// THE WORK OF ONE AZURE DEVOPS PROJECT OR REPOSITORY, for the person who asks -- by the id they have inside the
// organization (`member`), which is what its answers name people by.
//
// WORK ITEMS. What a state means is the process's to say, never its name's: each kind of work item gives every state a
// category, and one is open in Proposed, InProgress and Resolved, whatever a team called it. The query asks for the states
// open in some kind; each result is then held to its own kind, its project and its assignee.
//
// PULL REQUESTS. A reviewer's own entry says whether the review is still asked for: no vote yet. Any vote is a review
// given; a vote taken back asks again; and an entry that is gone, or was declined, is a request withdrawn. A group's entry
// names nobody.
import type { TodayStream } from "@orbit-web/contracts";
import { createHash } from "node:crypto";
import { PULL_REQUESTS_A_PAGE, WORK_ITEMS_A_PAGE, type AzureCall, type AzureDevOpsApi, type AzurePullRequest, type AzureRepository, type AzureWorkItem, type AzureWorkItemType } from "../../../infra/providers/azure-devops.api.js";
import type { KnownObject, ProviderScope, ScopeReader, StreamPage } from "../application/provider.port.js";
import { inParallel } from "../application/provider-refusals.js";
import { factsOf, NO_CONVERSATION, type Observation, type Settled, type Since, type Standing } from "../domain/observation.js";
import { azureProjectScope, objectKeyOf, objectNumberOf, organizationIdOf, scopeIdOf, sourceTitle, sourceUrl } from "../domain/scopes.js";
import { notRead } from "./not-read.js";

const PARALLEL = 4;
const OPEN = ["Proposed", "InProgress", "Resolved"];
const CLOSED = ["Completed", "Removed"];
// The fields a due date is kept in, the one that says so first.
const DUE = ["Microsoft.VSTS.Scheduling.DueDate", "Microsoft.VSTS.Scheduling.TargetDate"];

export interface AzureReaderAt {
  api: AzureDevOpsApi;
  profile: string;
  scope: ProviderScope;
  // The person's id inside the organization.
  member: string;
  ask: AzureCall;
  // Asks one organization, and tells "the sign-in ended" from "only this organization refuses it".
  inOrganization<T>(ask: () => Promise<T>): Promise<T>;
}

// ---- a project's work items -------------------------------------------------------------------------------------------

export class AzureProjectReader implements ScopeReader {
  readonly scope: ProviderScope;
  // The process's kinds of work item, asked once for a reading.
  private types: Promise<AzureWorkItemType[]> | null = null;
  // The scope of each other project a work item was found in, by its name.
  private readonly projects = new Map<string, Promise<string | null>>();

  constructor(private readonly at: AzureReaderAt) {
    this.scope = at.scope;
  }

  private kinds(): Promise<AzureWorkItemType[]> {
    const { api, profile, scope, ask, inOrganization } = this.at;
    return (this.types ??= inOrganization(() => api.workItemTypes(profile, scope.organization, scopeIdOf(scope.scopeKey), ask)));
  }

  async page(_: TodayStream, at: { cursor: string | null }): Promise<StreamPage | null> {
    const { api, profile, scope, ask, inOrganization } = this.at;
    const kinds = await this.kinds();
    const open = [...new Set(kinds.flatMap((k) => [...k.states].filter(([, category]) => OPEN.includes(category)).map(([name]) => name)))];
    if (open.length === 0) return { found: [], next: null, etag: null };
    const ids = await inOrganization(() => api.workItemIds(profile, scope.organization, scopeIdOf(scope.scopeKey), open, Number(at.cursor ?? "0"), ask));
    const items = await this.read(ids);
    const found = items.filter((w) => w.project === scope.name && this.standingOf(w, kinds) === "mine").map((w) => this.said(w, "mine", kinds));
    return { found, next: ids.length < WORK_ITEMS_A_PAGE ? null : String(ids.at(-1)), etag: null };
  }

  // A work item does not say when it was assigned.
  since(): Promise<Map<string, Since>> {
    return Promise.resolve(new Map());
  }

  // Asked for by id at the organization, whichever project each is in now.
  async settle(_: TodayStream, objects: readonly KnownObject[]): Promise<Settled[]> {
    const read = new Map((await this.read(objects.map((o) => objectNumberOf(o.objectKey)))).map((w) => [w.id, w]));
    const kinds = await this.kinds();
    return inParallel(objects, PARALLEL, async ({ objectKey }) => {
      const w = read.get(objectNumberOf(objectKey));
      if (w === undefined) return { objectKey, read: null, gone: "access_lost" };
      if (w.project === this.scope.name) return { objectKey, read: this.said(w, this.standingOf(w, kinds), kinds), movedTo: null };
      // In another project: still theirs or not is said here; what its state means, only by that project's own process.
      if (w.assignedTo?.id !== this.at.member) return { objectKey, read: this.said(w, "unassigned", kinds), movedTo: null };
      return { objectKey, read: this.said(w, "moved", kinds), movedTo: await this.projectNamed(w.project) };
    });
  }

  private async read(ids: number[]): Promise<AzureWorkItem[]> {
    const { api, profile, scope, ask, inOrganization } = this.at;
    // Only the dates its process keeps: a field nobody there knows is a request refused.
    const kept = new Set((await this.kinds()).flatMap((k) => [...k.fields.keys()]));
    return inOrganization(() => api.workItems(profile, scope.organization, ids, DUE.filter((f) => kept.has(f)), ask));
  }

  private standingOf(w: AzureWorkItem, kinds: readonly AzureWorkItemType[]): Standing {
    const category = kinds.find((k) => k.name === w.type)?.states.get(w.state) ?? null;
    if (category !== null && CLOSED.includes(category)) return "closed";
    return w.assignedTo?.id === this.at.member ? "mine" : "unassigned";
  }

  // The scope a project of the organization is, by the name a work item gave of it (null: this person cannot see it).
  private projectNamed(name: string): Promise<string | null> {
    const { api, profile, scope, ask, inOrganization } = this.at;
    const known = this.projects.get(name);
    if (known !== undefined) return known;
    const asked = inOrganization(() => api.project(profile, scope.organization, name, ask))
      .then((p) => azureProjectScope(organizationIdOf(scope.scopeKey), p.id))
      .catch((err: unknown) => {
        notRead(err);
        return null;
      });
    this.projects.set(name, asked);
    return asked;
  }

  private said(w: AzureWorkItem, standing: Standing, kinds: readonly AzureWorkItemType[]): Observation {
    const there = { ...this.scope, name: w.project };
    const field = DUE.find((f) => w.dates.has(f));
    const facts = factsOf({
      label: `#${w.id}`,
      title: w.title,
      url: `${sourceUrl(there)}/_workitems/edit/${w.id}`,
      place: sourceTitle(there),
      itemType: w.type,
      providerState: w.state,
      author: w.createdBy,
      assignee: w.assignedTo?.name ?? null,
      dueAt: field === undefined ? null : (w.dates.get(field) as string),
      dueFrom: field === undefined ? null : kinds.find((k) => k.name === w.type)?.fields.get(field) || "Due date",
      baseRef: null,
      baseSha: null,
      headSha: null,
      isDraft: null,
      isFork: null,
      ...NO_CONVERSATION,
      createdAt: w.createdAt,
      revision: String(w.revision),
      order: w.revision,
    });
    return { objectKey: objectKeyOf("work_item", this.scope.scopeKey, w.id), kind: "work_item", standing, facts };
  }
}

// ---- a repository's pull requests -------------------------------------------------------------------------------------

export class AzureRepositoryReader implements ScopeReader {
  readonly scope: ProviderScope;

  constructor(
    private readonly at: AzureReaderAt,
    private readonly repository: AzureRepository,
  ) {
    this.scope = at.scope;
  }

  async page(_: TodayStream, at: { cursor: string | null }): Promise<StreamPage | null> {
    const { api, profile, scope, member, ask, inOrganization } = this.at;
    const skip = Number(at.cursor ?? "0");
    const read = await inOrganization(() => api.pullRequestsOf(profile, scope.organization, this.repository, member, skip, ask));
    return { found: read.filter((p) => this.standingOf(p) === "mine").map((p) => this.said(p, "mine")), next: read.length < PULL_REQUESTS_A_PAGE ? null : String(skip + read.length), etag: null };
  }

  // Neither does a pull request say when a reviewer was added to it.
  since(): Promise<Map<string, Since>> {
    return Promise.resolve(new Map());
  }

  async settle(_: TodayStream, objects: readonly KnownObject[]): Promise<Settled[]> {
    const { api, profile, scope, ask, inOrganization } = this.at;
    return inParallel(objects, PARALLEL, async ({ objectKey }) => {
      try {
        const p = await inOrganization(() => api.pullRequest(profile, scope.organization, this.repository, objectNumberOf(objectKey), ask));
        return { objectKey, read: this.said(p, this.standingOf(p)), movedTo: null };
      } catch (err) {
        return { objectKey, read: null, ...notRead(err) };
      }
    });
  }

  private standingOf(p: AzurePullRequest): Standing {
    if (p.status !== "active") return "closed";
    const mine = p.reviewers.find((r) => r.id === this.at.member && !r.group);
    if (mine === undefined || mine.declined) return "request_withdrawn";
    return mine.vote === 0 ? "mine" : "reviewed";
  }

  private said(p: AzurePullRequest, standing: Standing): Observation {
    const facts = factsOf({
      label: `!${p.id}`,
      title: p.title,
      url: `${sourceUrl(this.scope)}/pullrequest/${p.id}`,
      place: sourceTitle(this.scope),
      itemType: null,
      providerState: p.status,
      author: p.author,
      assignee: null,
      dueAt: null,
      dueFrom: null,
      baseRef: p.base.ref,
      baseSha: p.base.sha,
      headSha: p.head.sha,
      isDraft: p.draft,
      isFork: p.fromFork,
      ...NO_CONVERSATION,
      createdAt: p.createdAt,
      // Azure DevOps numbers no revisions of a pull request: what of it a person decides by is its revision here, and the
      // time each answer was asked orders them.
      revision: createHash("sha256").update(JSON.stringify([p.title, p.status, p.draft, p.base.ref, p.head.sha])).digest("hex").slice(0, 32),
      order: null,
    });
    return { objectKey: objectKeyOf("pull_request", this.scope.scopeKey, p.id), kind: "pull_request", standing, facts };
  }
}
