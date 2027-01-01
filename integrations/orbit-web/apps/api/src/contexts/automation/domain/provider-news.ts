// WHAT A PROVIDER'S EVENT SAYS OF ONE THING OF ITS (pure, 0.9.1): which issue, pull request, work item, check, workflow or
// build it is about, what happened to it, and how it stands since -- in words that are the same for GitHub and Azure DevOps.
// It is read from the event's body while that is there: a projection keeps what a rule can name, which is neither all of a
// pull request nor any field whose own name has a dot in it.
//
//   - THING names the object by ids its provider gives to nothing else, never by its number alone: #12 of one repository is
//     not #12 of another.
//   - SAYS is what happened. An event that says nothing anybody here looks for (a title edited, a label taken away) is still
//     the newest word on how its thing stands.
//   - A check, a workflow or a build is news once it has a result, and only where that is one: a run that was cancelled or
//     passed over says neither that it works nor that it does not.
//   - Whatever somebody outside wrote -- a title, a label, a name -- is text, of one line and of a length. No address of
//     theirs is kept: an address is built of names.
//   - What is not there, or is not what its provider says it is, is never guessed at.
import { instantOf, lineOf } from "../../shared/domain.js";
import { inside, placeOf } from "./event-place.js";

export type NewsKind = "issue" | "pull_request" | "work_item" | "check" | "workflow" | "build";
export type NewsOf = "opened" | "assigned" | "labelled" | "reopened" | "closed" | "updated" | "review_requested" | "changes_requested" | "changed" | "failed" | "passed";

export interface NewsPlace {
  // GitHub's owner; Azure DevOps's organization, and the project in it.
  owner: string;
  project: string | null;
  projectId: string | null;
  repository: string | null;
  repositoryId: string | null;
}

export interface ProviderNews {
  kind: NewsKind;
  thing: string;
  says: NewsOf[];
  // When it was so, by its provider's clock (null: that is not said).
  at: string | null;
  place: NewsPlace;
  // An issue's, a pull request's or a work item's.
  number: number | null;
  // What a check, a workflow or a build is called.
  name: string | null;
  title: string;
  url: string | null;
  // What it is and how it stands, in the provider's own words.
  type: string | null;
  state: string | null;
  // Whether there is anything left to do about it: it is not closed, not merged, and did not pass.
  open: boolean;
  labels: string[];
  // Whoever it is assigned to, by every name they are known by there.
  assignees: string[];
  // Whose review of a pull request is asked for and was not given.
  reviewers: string[];
  author: string | null;
  // Who did this.
  by: string | null;
  priority: number | null;
  severity: string | null;
  branch: string | null;
  base: string | null;
  commit: string | null;
  draft: boolean | null;
  fork: boolean | null;
  // The review that asks for changes, by its own id.
  review: string | null;
  // The pull requests a check, a workflow or a build ran for.
  pulls: number[];
  // Since when it is there, and since when it is in the state it is in.
  since: string | null;
  stateSince: string | null;
}

// What one event said, as it was kept: when that was so, and whether its source took it (a paused one keeps what is sent to
// it, and nothing comes of that).
export interface ToldOfThing {
  id: string;
  receivedAt: string;
  at: string;
  taken: boolean;
  causalDepth: number;
  correlationId: string | null;
  news: ProviderNews;
}

type Said = Pick<ProviderNews, "kind" | "thing" | "says" | "place" | "title" | "open"> & Partial<ProviderNews>;
const newsOfIt = (n: Said): ProviderNews => ({
  at: null, number: null, name: null, url: null, type: null, state: null, labels: [], assignees: [], reviewers: [], author: null, by: null, priority: null, severity: null,
  branch: null, base: null, commit: null, draft: null, fork: null, review: null, pulls: [], since: null, stateSince: null, ...n,
});

// ---- what a body says -----------------------------------------------------------------------------------------------

const NAME = 200;
const TITLE = 300;
// How much of a list is looked through, and how many labels, people and requests are kept of it, each of what length.
const LISTED = 100;
const LABELS = { many: 40, max: 100 };
const PEOPLE = { many: 20, max: 150 };
const PULLS = 20;

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v.slice(0, LISTED) : []);
function text(v: unknown, max = NAME): string | null {
  const line = typeof v === "string" ? lineOf(v.slice(0, 4 * max), max) : "";
  return line === "" ? null : line;
}
const word = (v: unknown): string => (typeof v === "string" ? v.trim().toLowerCase() : "");
const count = (v: unknown): number | null => (typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : null);
const flag = (v: unknown): boolean | null => (typeof v === "boolean" ? v : null);
type Kept = typeof LABELS;
const each = (v: readonly unknown[], { many, max }: Kept): string[] => [...new Set(v.flatMap((x) => text(x, max) ?? []))].slice(0, many);
const named = (v: unknown, key: string, kept: Kept): string[] => each(list(v).map((x) => inside(x, key)), kept);
const labelsOf = (v: unknown): string[] => named(v, "name", LABELS);
const COMMIT = /^[0-9a-f]{40}([0-9a-f]{24})?$/;
const commitOf = (v: unknown): string | null => (COMMIT.test(word(v)) ? word(v) : null);
const when = (of: readonly unknown[], says: NewsOf): NewsOf[] => (of.length > 0 ? [says] : []);

// ---- keys ----------------------------------------------------------------------------------------------------------

// Which of all texts this is, in sixteen characters: told apart where its beginning does not (never a secret's digest).
function markOf(s: string): string {
  let h = 0xcbf29ce484222325n;
  for (const byte of new TextEncoder().encode(s)) h = BigInt.asUintN(64, (h ^ BigInt(byte)) * 0x100000001b3n);
  return h.toString(16).padStart(16, "0");
}
const KEY = 80;
// A name in a key: itself, or the beginning of a long one and which it is.
export const inKey = (name: string): string => (name.length <= KEY ? name : `${name.slice(0, KEY - 17).replace(/[\ud800-\udbff]$/, "")}~${markOf(name)}`);

export const githubThing = (kind: "issue" | "pull", repositoryId: string, number: number): string => `github:${kind}:${repositoryId}:${number}`;
export const azureWorkItem = (organization: string, number: number): string => `azure:work_item:${organization.toLowerCase()}:${number}`;
export const azurePull = (repositoryId: string, number: number): string => `azure:pull:${repositoryId}:${number}`;
const ranOn = (kind: "github:check" | "github:workflow" | "azure:build", where: string, branch: string, what: string): string => `${kind}:${where}:${inKey(branch)}:${inKey(what)}`;

// ---- GitHub --------------------------------------------------------------------------------------------------------

const at = (...parts: (string | number)[]): string => parts.map((p) => encodeURIComponent(p)).join("/");
const logins = (v: unknown): string[] => named(v, "login", PEOPLE);
// (An event that does not say how its thing stands is no word on it.)
const stateOf = (v: unknown): "open" | "closed" | null => (v === "open" || v === "closed" ? v : null);

function onGitHub(b: unknown): (NewsPlace & { repository: string; repositoryId: string }) | null {
  const { repositoryId } = placeOf("github", b);
  const [, owner, repository] = /^([^/\s]+)\/([^/\s]+)$/.exec(text(inside(b, "repository", "full_name")) ?? "") ?? [];
  return repositoryId === null || owner === undefined || repository === undefined ? null : { owner, project: null, projectId: null, repository, repositoryId };
}

const GONE = ["deleted", "transferred"];
type OfIssue = Pick<ProviderNews, "assignees" | "labels">;
// (Reopened, it is whoever's it was, and what it was called, once more.)
const ISSUE = new Map<string, (i: OfIssue) => NewsOf[]>([
  ["opened", (i) => ["opened", ...when(i.assignees, "assigned"), ...when(i.labels, "labelled")]],
  ["reopened", (i) => ["reopened", ...when(i.assignees, "assigned"), ...when(i.labels, "labelled")]],
  ["assigned", () => ["assigned"]],
  ["labeled", () => ["labelled"]],
  ["closed", () => ["closed"]],
  ["deleted", () => ["closed"]],
  ["transferred", () => ["closed"]],
]);

function issueOf(b: unknown): ProviderNews | null {
  const place = onGitHub(b);
  const issue = inside(b, "issue");
  const number = count(inside(issue, "number"));
  const action = word(inside(b, "action"));
  const state = GONE.includes(action) ? action : stateOf(inside(issue, "state"));
  if (place === null || number === null || state === null) return null;
  const [assignees, labels] = [logins(inside(issue, "assignees")), labelsOf(inside(issue, "labels"))];
  return newsOfIt({
    kind: "issue", thing: githubThing("issue", place.repositoryId, number), says: ISSUE.get(action)?.({ assignees, labels }) ?? [], place, number, assignees, labels,
    // (One that went away is not said to have been touched: it went when that was told.)
    at: GONE.includes(action) ? null : instantOf(inside(issue, "updated_at")),
    title: text(inside(issue, "title"), TITLE) ?? `#${number}`, url: `https://github.com/${at(place.owner, place.repository)}/issues/${number}`, type: text(inside(issue, "type", "name")),
    state, open: state === "open",
    author: text(inside(issue, "user", "login")), by: text(inside(b, "sender", "login")), since: instantOf(inside(issue, "created_at")), stateSince: instantOf(inside(issue, "closed_at")),
  });
}

const openedFor = (reviewers: readonly string[]): NewsOf[] => ["opened", ...when(reviewers, "review_requested")];
const PULL = new Map<string, (reviewers: readonly string[]) => NewsOf[]>([
  ["opened", openedFor],
  ["reopened", openedFor],
  ["ready_for_review", openedFor],
  // (Whose review is still asked for is asked for it of what is there now.)
  ["synchronize", (r) => ["updated", ...when(r, "review_requested")]],
  ["review_requested", () => ["review_requested"]],
]);

function pullOf(b: unknown): ProviderNews | null {
  const place = onGitHub(b);
  const pull = inside(b, "pull_request");
  const number = count(inside(pull, "number"));
  const state = stateOf(inside(pull, "state"));
  if (place === null || number === null || state === null) return null;
  const from = inside(pull, "head", "repo", "id");
  const reviewers = [...logins(inside(pull, "requested_reviewers")), ...named(inside(pull, "requested_teams"), "slug", PEOPLE)].slice(0, PEOPLE.many);
  const open = state === "open";
  return newsOfIt({
    kind: "pull_request", thing: githubThing("pull", place.repositoryId, number), says: open ? (PULL.get(word(inside(b, "action")))?.(reviewers) ?? []) : ["closed"], place, number, reviewers,
    at: instantOf(inside(pull, "updated_at")), title: text(inside(pull, "title"), TITLE) ?? `#${number}`, url: `https://github.com/${at(place.owner, place.repository)}/pull/${number}`,
    state: inside(pull, "merged") === true ? "merged" : state, open, labels: labelsOf(inside(pull, "labels")), assignees: logins(inside(pull, "assignees")), author: text(inside(pull, "user", "login")), by: text(inside(b, "sender", "login")),
    branch: text(inside(pull, "head", "ref")), base: text(inside(pull, "base", "ref")), commit: commitOf(inside(pull, "head", "sha")), draft: flag(inside(pull, "draft")), fork: count(from) === null || String(from) !== place.repositoryId,
    since: instantOf(inside(pull, "created_at")), stateSince: instantOf(inside(pull, "closed_at")),
  });
}
function reviewOf(b: unknown): ProviderNews | null {
  const pull = pullOf(b);
  if (pull === null) return null;
  const review = count(inside(b, "review", "id"));
  const asks = pull.open && inside(b, "action") === "submitted" && word(inside(b, "review", "state")) === "changes_requested" && review !== null;
  return { ...pull, says: asks ? ["changes_requested"] : pull.open ? [] : ["closed"], review: asks ? String(review) : null, by: text(inside(b, "review", "user", "login")) ?? pull.by };
}

const RESULTS: Record<"github" | "azure", { failed: readonly string[]; passed: readonly string[] }> = {
  github: { failed: ["failure", "timed_out", "startup_failure"], passed: ["success"] },
  azure: { failed: ["failed"], passed: ["succeeded"] },
};
function resultOf(of: keyof typeof RESULTS, v: unknown): { says: NewsOf[]; state: string; open: boolean } | null {
  const state = word(v);
  const failed = RESULTS[of].failed.includes(state);
  return failed || RESULTS[of].passed.includes(state) ? { says: [failed ? "failed" : "passed"], state, open: failed } : null;
}
const pullsOf = (v: unknown): number[] => list(v).flatMap((x) => count(inside(x, "number")) ?? []).slice(0, PULLS);

function checkOf(b: unknown): ProviderNews | null {
  const place = onGitHub(b);
  const run = inside(b, "check_run");
  const result = inside(b, "action") === "completed" ? resultOf("github", inside(run, "conclusion")) : null;
  const [name, commit, id] = [text(inside(run, "name"), 1_000), commitOf(inside(run, "head_sha")), count(inside(run, "id"))];
  if (place === null || result === null || name === null || commit === null) return null;
  const branch = text(inside(run, "check_suite", "head_branch"), 300);
  return newsOfIt({
    kind: "check", ...result, thing: ranOn("github:check", place.repositoryId, branch ?? `@${commit}`, name), place, name: lineOf(name, NAME), title: lineOf(name, TITLE), url: id === null ? null : `https://github.com/${at(place.owner, place.repository)}/runs/${id}`,
    at: instantOf(inside(run, "completed_at")), branch: text(branch), commit, pulls: pullsOf(inside(run, "pull_requests")), by: text(inside(b, "sender", "login")), since: instantOf(inside(run, "started_at")),
  });
}

function workflowOf(b: unknown): ProviderNews | null {
  const place = onGitHub(b);
  const run = inside(b, "workflow_run");
  const result = inside(b, "action") === "completed" ? resultOf("github", inside(run, "conclusion")) : null;
  const [workflow, commit, id] = [count(inside(run, "workflow_id")), commitOf(inside(run, "head_sha")), count(inside(run, "id"))];
  if (place === null || result === null || workflow === null || commit === null) return null;
  const from = count(inside(run, "head_repository", "id"));
  const fork = from !== null && String(from) !== place.repositoryId;
  const name = text(inside(b, "workflow", "name")) ?? text(inside(run, "name")) ?? `workflow ${workflow}`;
  const branch = text(inside(run, "head_branch"), 300) ?? `@${commit}`;
  return newsOfIt({
    // (Somebody's fork has branches of the same names.)
    kind: "workflow", ...result, thing: ranOn("github:workflow", place.repositoryId, fork ? `${branch}@${from}` : branch, String(workflow)), place, name, title: name, url: id === null ? null : `https://github.com/${at(place.owner, place.repository)}/actions/runs/${id}`,
    at: instantOf(inside(run, "updated_at")), branch: text(inside(run, "head_branch")), commit, fork, pulls: pullsOf(inside(run, "pull_requests")), by: text(inside(b, "sender", "login")), since: instantOf(inside(run, "run_started_at")) ?? instantOf(inside(run, "created_at")),
  });
}

// ---- Azure DevOps --------------------------------------------------------------------------------------------------

const ORGANIZATION = /^https?:\/\/(?:[^/@\s]*@)?(?:dev\.azure\.com\/([^/?#\s]+)|([a-z0-9][a-z0-9-]*)\.visualstudio\.com)(?:[/?#]|$)/i;
function organizationAt(v: unknown): string | null {
  const m = typeof v === "string" ? ORGANIZATION.exec(v.slice(0, 2_000)) : null;
  const name = m?.[1] ?? m?.[2] ?? null;
  return name === null || !/^[A-Za-z0-9][A-Za-z0-9-]{0,99}$/.test(name) ? null : name;
}
// Its name stands in no field of its own: only in the addresses of what the event is about.
function organizationOf(b: unknown): string | null {
  const r = inside(b, "resource");
  const links = inside(r, "_links");
  const hrefs = typeof links === "object" && links !== null ? Object.values(links).slice(0, 20).map((l) => inside(l, "href")) : [];
  const bases = ["account", "collection", "project"].map((c) => inside(b, "resourceContainers", c, "baseUrl"));
  for (const v of [inside(r, "url"), inside(r, "repository", "url"), inside(r, "repository", "remoteUrl"), ...hrefs, ...bases]) {
    const name = organizationAt(v);
    if (name !== null) return name;
  }
  return null;
}

// Somebody there, by what they are called and by the address they sign in with (older events say both in one text).
function personOf(v: unknown): string[] {
  const whole = typeof v === "string" ? v.slice(0, 1_000) : null;
  const m = whole === null ? null : /^(.*?)\s*<([^<>]+)>\s*$/.exec(whole);
  const names = whole === null ? [inside(v, "displayName"), inside(v, "uniqueName")] : m === null ? [whole] : [m[1], m[2]];
  return names.flatMap((n) => text(n) ?? []).filter((n) => !n.startsWith("vstfs:"));
}
const refOf = (v: unknown): string | null => text(typeof v === "string" ? v.replace(/^refs\/heads\//, "").replace(/^refs\//, "") : null, 300);

const FIELD = {
  title: "System.Title", type: "System.WorkItemType", state: "System.State", project: "System.TeamProject", tags: "System.Tags", assigned: "System.AssignedTo", author: "System.CreatedBy", by: "System.ChangedBy", created: "System.CreatedDate", changed: "System.ChangedDate",
  priority: "Microsoft.VSTS.Common.Priority", severity: "Microsoft.VSTS.Common.Severity", closed: "Microsoft.VSTS.Common.ClosedDate", stateSince: "Microsoft.VSTS.Common.StateChangeDate",
} as const;
type Field = keyof typeof FIELD;
// What a state that is over is called where nobody changed the names; a project of its own words says it by the day it closed.
const OVER = ["closed", "done", "completed", "removed"];
const isOver = (state: unknown, closed: string | null, since: string | null): boolean => OVER.includes(word(state)) || (closed !== null && (since === null || Date.parse(closed) >= Date.parse(since)));

// A work item's fields as an event has them, and what of them it changed.
class WorkItemFields {
  private readonly changes: unknown;
  private readonly now: unknown;

  constructor(resource: unknown, private readonly updated: boolean) {
    this.changes = updated ? inside(resource, "fields") : undefined;
    this.now = updated ? inside(resource, "revision", "fields") : inside(resource, "fields");
  }

  private change(f: Field): unknown {
    return inside(this.changes, FIELD[f]);
  }
  is(f: Field): unknown {
    const c = this.change(f);
    return typeof c === "object" && c !== null ? inside(c, "newValue") : inside(this.now, FIELD[f]);
  }
  was(f: Field): unknown {
    const c = this.change(f);
    return typeof c === "object" && c !== null ? inside(c, "oldValue") : this.is(f);
  }
  // (A first value is no change of anything.)
  changed(f: Field): boolean {
    return this.updated && this.is(f) !== undefined && this.was(f) !== undefined && JSON.stringify(this.is(f)) !== JSON.stringify(this.was(f));
  }
}

function numberOf(r: unknown, updated: boolean): number | null {
  if (!updated) return count(inside(r, "id"));
  return count(inside(r, "workItemId")) ?? count(inside(r, "revision", "id")) ?? count(Number(/\/workItems\/(\d{1,10})(?:\/|$)/i.exec(String(inside(r, "url")))?.[1]));
}

function itemSays(event: string, f: WorkItemFields, open: boolean, assignees: readonly string[]): NewsOf[] {
  if (event === "workitem.created") return ["opened", ...when(assignees, "assigned")];
  if (event === "workitem.restored") return ["reopened", ...when(assignees, "assigned")];
  if (event === "workitem.deleted") return ["closed"];
  if (event !== "workitem.updated") return [];
  const changed = f.changed("state");
  const wasOpen = !isOver(f.was("state"), instantOf(f.was("closed")), instantOf(f.was("stateSince")));
  const anew = changed && open && !wasOpen;
  const isOf = (v: unknown): string => personOf(v).at(-1) ?? "";
  const given = assignees.length > 0 && isOf(f.was("assigned")) !== isOf(f.is("assigned"));
  return [...(changed ? (["changed"] as const) : []), ...(anew ? (["reopened"] as const) : changed && !open ? (["closed"] as const) : []), ...(given || (anew && assignees.length > 0) ? (["assigned"] as const) : [])];
}

function workItemOf(b: unknown, event: string): ProviderNews | null {
  const r = inside(b, "resource");
  const updated = event === "workitem.updated";
  const f = new WorkItemFields(r, updated);
  const [owner, number, project] = [organizationOf(b), numberOf(r, updated), text(f.is("project"))];
  if (owner === null || number === null) return null;
  const gone = event === "workitem.deleted";
  const [state, stateSince, priority] = [text(f.is("state")), instantOf(f.is("stateSince")), count(f.is("priority"))];
  const open = !gone && !isOver(state, instantOf(f.is("closed")), stateSince);
  const assignees = each(personOf(f.is("assigned")), PEOPLE);
  return newsOfIt({
    kind: "work_item", thing: azureWorkItem(owner, number), says: itemSays(event, f, open, assignees), place: { owner, project, projectId: placeOf("azure_devops", b).projectId, repository: null, repositoryId: null }, number,
    at: gone ? instantOf(inside(b, "createdDate")) : (instantOf(f.is("changed")) ?? instantOf(inside(b, "createdDate"))), title: text(f.is("title"), TITLE) ?? `#${number}`, url: project === null ? null : `https://dev.azure.com/${at(owner, project)}/_workitems/edit/${number}`,
    type: text(f.is("type")), state: gone ? "deleted" : state, open, labels: each(typeof f.is("tags") === "string" ? String(f.is("tags")).split(";") : [], LABELS), assignees, author: personOf(f.is("author"))[0] ?? null, by: personOf(f.is("by"))[0] ?? null,
    priority, severity: text(f.is("severity")), since: instantOf(f.is("created")), stateSince,
  });
}

function azurePullOf(b: unknown, event: string): ProviderNews | null {
  const r = inside(b, "resource");
  const { repositoryId, projectId } = placeOf("azure_devops", b);
  const [owner, number] = [organizationOf(b), count(inside(r, "pullRequestId"))];
  if (owner === null || number === null || repositoryId === null) return null;
  const [project, repository] = [text(inside(r, "repository", "project", "name")), text(inside(r, "repository", "name"))];
  const open = word(inside(r, "status")) === "active";
  // (Somebody whose vote is 0 was asked and has not said anything.)
  const reviewers = each(list(inside(r, "reviewers")).filter((x) => inside(x, "vote") === 0 && inside(x, "hasDeclined") !== true).flatMap(personOf), PEOPLE);
  const told: NewsOf[] = event === "git.pullrequest.created" ? ["opened"] : event === "git.pullrequest.updated" ? ["updated"] : [];
  return newsOfIt({
    kind: "pull_request", thing: azurePull(repositoryId, number), says: open ? [...told, ...(told.length > 0 ? when(reviewers, "review_requested") : [])] : ["closed"], place: { owner, project, projectId, repository, repositoryId }, number, reviewers,
    at: instantOf(inside(b, "createdDate")), title: text(inside(r, "title"), TITLE) ?? `!${number}`, url: project === null || repository === null ? null : `https://dev.azure.com/${at(owner, project)}/_git/${at(repository)}/pullrequest/${number}`,
    state: text(inside(r, "status")), open, labels: labelsOf(inside(r, "labels")), author: personOf(inside(r, "createdBy"))[0] ?? null, branch: text(refOf(inside(r, "sourceRefName"))), base: text(refOf(inside(r, "targetRefName"))),
    commit: commitOf(inside(r, "lastMergeSourceCommit", "commitId")), draft: flag(inside(r, "isDraft")), fork: typeof inside(r, "forkSource") === "object" && inside(r, "forkSource") !== null, since: instantOf(inside(r, "creationDate")), stateSince: instantOf(inside(r, "closedDate")),
  });
}

// Which branch and commit a build was of: said on their own, or (the event's first form) in one text, LG:<ref>:<commit>.
function builtFrom(r: unknown): { branch: string | null; commit: string | null } {
  const old = /^[A-Z]+:(.+):([0-9a-f]{40})$/i.exec(text(inside(r, "sourceGetVersion"), 400) ?? "");
  return { branch: refOf(inside(r, "sourceBranch")) ?? refOf(old?.[1]), commit: commitOf(inside(r, "sourceVersion")) ?? commitOf(old?.[2]) };
}

function buildOf(b: unknown): ProviderNews | null {
  const r = inside(b, "resource");
  // (Its first form has the result where its second says that it is completed.)
  const result = resultOf("azure", inside(r, "result") ?? inside(r, "status"));
  const [owner, definition, id] = [organizationOf(b), count(inside(r, "definition", "id")), count(inside(r, "id"))];
  if (result === null || owner === null || definition === null) return null;
  const { repositoryId, projectId } = placeOf("azure_devops", b);
  const project = text(inside(r, "project", "name")) ?? text(inside(r, "definition", "project", "name"));
  const { branch, commit } = builtFrom(r);
  const name = text(inside(r, "definition", "name")) ?? `pipeline ${definition}`;
  const pull = count(Number(/^pull\/(\d{1,10})\//.exec(branch ?? "")?.[1]));
  return newsOfIt({
    kind: "build", ...result, thing: ranOn("azure:build", owner.toLowerCase(), branch ?? "", String(definition)), place: { owner, project, projectId, repository: text(inside(r, "repository", "name")) ?? text(inside(r, "repository", "id")), repositoryId }, name, title: name,
    url: id === null || (project ?? projectId) === null ? null : `https://dev.azure.com/${at(owner, (project ?? projectId) as string)}/_build/results?buildId=${id}`, at: instantOf(inside(r, "finishTime")) ?? instantOf(inside(b, "createdDate")), branch: text(branch), commit,
    pulls: pull === null ? [] : [pull], by: personOf(inside(r, "requestedFor"))[0] ?? null, since: instantOf(inside(r, "startTime")),
  });
}

// ---- which event is which -------------------------------------------------------------------------------------------

const READ: Record<"github" | "azure_devops", ReadonlyMap<string, (body: unknown, event: string) => ProviderNews | null>> = {
  github: new Map([["issues", issueOf], ["pull_request", pullOf], ["pull_request_review", reviewOf], ["check_run", checkOf], ["workflow_run", workflowOf]]),
  azure_devops: new Map<string, (body: unknown, event: string) => ProviderNews | null>([
    ...["created", "updated", "commented", "deleted", "restored"].map((x) => [`workitem.${x}`, workItemOf] as const),
    ...["created", "updated", "merged"].map((x) => [`git.pullrequest.${x}`, azurePullOf] as const),
    ["build.complete", buildOf],
  ]),
};

// Where it happened, as whoever watches a place asks for it: a repository of GitHub's, a project of Azure DevOps's, by its name.
export const areaNamed = (provider: "github" | "azure_devops", owner: string, name: string): string => `${provider === "github" ? "github" : "azure"}:${owner}/${name}`.toLowerCase().slice(0, 500);
// (null: it does not say.)
export function areaOf(provider: "github" | "azure_devops", { place }: ProviderNews): string | null {
  const name = provider === "github" ? place.repository : place.project;
  return name === null ? null : areaNamed(provider, place.owner, name);
}

// (null: it is about none of these, or does not say about which.)
export const newsOf = (provider: "github" | "azure_devops", event: string, body: unknown): ProviderNews | null => READ[provider].get(event)?.(body, event) ?? null;
