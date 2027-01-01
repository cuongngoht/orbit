// WHAT GITHUB AND AZURE DEVOPS SEND A WEBHOOK, for tests: an event about something that is there in the fakes beside it, so that
// a webhook and a reading of Orbit Today's tell of the very same thing. The bodies hold the fields each of them sends, by
// their own names and in their own shapes (GitHub's as its published example payloads have them; Azure DevOps's as the
// samples of its service hooks do, builds in their newer form) -- with what somebody wrote in the text, none of which may
// be kept.
import type { AzureOrganization, AzurePerson, AzureRepo, AzureTeamProject } from "./fake-azure-devops.js";
import type { AzurePull, AzureWorkItem } from "./fake-azure-work.js";
import type { GitHubPerson, GitHubRepo } from "./fake-github.js";
import type { GitHubPullThread, GitHubThread } from "./fake-github-work.js";

export interface Said {
  event: string;
  body: Record<string, unknown>;
}
type Fields = Record<string, unknown>;

// ---- GitHub --------------------------------------------------------------------------------------------------------------

const web = (r: GitHubRepo): string => `https://github.com/${r.owner}/${r.name}`;
const user = (p: GitHubPerson): Fields => ({ login: p.login, id: p.id, type: "User" });
const repository = (r: GitHubRepo): Fields => ({ id: r.id, name: r.name, full_name: `${r.owner}/${r.name}`, private: r.private, owner: { login: r.owner }, html_url: web(r), default_branch: r.defaultBranch });

export interface OfGitHub {
  by?: GitHubPerson;
  labels?: string[];
  // What somebody wrote in it.
  text?: string;
}
const thread = (t: GitHubThread, o: OfGitHub): Fields => ({
  number: t.number, title: t.title, body: o.text ?? t.text, state: t.open ? "open" : "closed", user: user(t.by), assignees: [...t.assignees].map(user), labels: (o.labels ?? []).map((name) => ({ name })),
  created_at: t.createdAt, updated_at: t.updatedAt, closed_at: t.open ? null : t.updatedAt,
});
const by = (t: GitHubThread, o: OfGitHub): Fields => ({ repository: repository(t.repository), sender: user(o.by ?? t.by) });

export const ofIssue = (action: string, t: GitHubThread, o: OfGitHub = {}): Said => ({
  event: "issues", body: { action, ...by(t, o), issue: { ...thread(t, o), html_url: `${web(t.repository)}/issues/${t.number}`, type: t.type === null ? null : { name: t.type } } },
});
// (A pull request's page, and everything its event says of its two branches.)
const pullOf = (t: GitHubPullThread, o: OfGitHub): Fields => {
  const { head, base } = t.pull;
  return {
    ...thread(t, o), html_url: `${web(t.repository)}/pull/${t.number}`, draft: t.pull.draft, merged: t.pull.mergedAt !== null, merged_at: t.pull.mergedAt, requested_reviewers: [...t.pull.reviewers].map(user), requested_teams: t.pull.teams.map((slug) => ({ slug })),
    head: { ref: head.ref, sha: head.sha, repo: head.repository === null ? null : { id: head.repository.id, fork: head.repository !== t.repository } }, base: { ...base, repo: { id: t.repository.id } },
  };
};
export const ofPull = (action: string, t: GitHubPullThread, o: OfGitHub = {}): Said => ({ event: "pull_request", body: { action, number: t.number, ...by(t, o), pull_request: pullOf(t, o) } });
export const ofReview = (state: string, t: GitHubPullThread, o: OfGitHub & { id: number; at: Date }): Said => ({
  event: "pull_request_review", body: { action: "submitted", ...by(t, o), review: { id: o.id, state, body: o.text ?? "", user: user(o.by ?? t.by), submitted_at: o.at.toISOString(), commit_id: t.pull.head.sha }, pull_request: pullOf(t, {}) },
});

export interface Ran {
  name: string;
  conclusion: string;
  sha: string;
  branch?: string;
  at: Date;
  id: number;
}
const wholeSecond = (at: Date): string => `${at.toISOString().slice(0, 19)}Z`;
export const ofCheck = (r: GitHubRepo, x: Ran): Said => ({
  event: "check_run",
  body: {
    action: "completed", repository: repository(r), sender: { login: "github-actions[bot]", type: "Bot" },
    check_run: { id: x.id, name: x.name, head_sha: x.sha, status: "completed", conclusion: x.conclusion, started_at: wholeSecond(x.at), completed_at: wholeSecond(x.at), output: { title: x.conclusion, summary: "what the check wrote" }, check_suite: { head_branch: x.branch ?? r.defaultBranch }, pull_requests: [] },
  },
});
export const ofWorkflow = (r: GitHubRepo, x: Ran & { workflow: number }): Said => ({
  event: "workflow_run",
  body: {
    action: "completed", repository: repository(r), sender: { login: "github-actions[bot]", type: "Bot" }, workflow: { id: x.workflow, name: x.name },
    workflow_run: { id: x.id, name: x.name, workflow_id: x.workflow, head_branch: x.branch ?? r.defaultBranch, head_sha: x.sha, conclusion: x.conclusion, updated_at: wholeSecond(x.at), head_repository: { id: r.id }, pull_requests: [] },
  },
});

// ---- Azure DevOps --------------------------------------------------------------------------------------------------------

const person = (p: AzurePerson): Fields => ({ displayName: p.name, uniqueName: p.upn, id: p.id });
const at = (o: AzureOrganization): string => `https://dev.azure.com/${o.name}`;
const containers = (o: AzureOrganization, p: AzureTeamProject): Fields => ({ collection: { id: o.id }, account: { id: o.id }, project: { id: p.id } });

const fieldsOf = (w: AzureWorkItem, changedAt: Date): Fields => ({
  "System.TeamProject": w.project.name, "System.WorkItemType": w.type, "System.State": w.state, "System.Title": w.title, "System.CreatedDate": w.createdAt, "System.CreatedBy": person(w.by), "System.ChangedDate": changedAt.toISOString(), "System.ChangedBy": person(w.by),
  ...(w.assignedTo === null ? {} : { "System.AssignedTo": person(w.assignedTo) }), "System.Description": "<p>what somebody wrote in it</p>", "Microsoft.VSTS.Common.Priority": 2, "Microsoft.VSTS.Common.StateChangeDate": changedAt.toISOString(),
});
export const ofNewItem = (w: AzureWorkItem, when: Date): Said => ({
  event: "workitem.created", body: { createdDate: when.toISOString(), resourceContainers: containers(w.organization, w.project), resource: { id: w.id, rev: w.rev, fields: fieldsOf(w, when), url: `${at(w.organization)}/_apis/wit/workItems/${w.id}` } },
});
// What an update says: each field it changed with what it was (nothing: it was not there) and is, and the whole of it now.
export const ofItem = (w: AzureWorkItem, when: Date, was: Fields): Said => {
  const now = fieldsOf(w, when);
  const url = `${at(w.organization)}/_apis/wit/workItems/${w.id}`;
  const fields = Object.fromEntries(Object.entries(was).map(([k, v]) => [k, { ...(v === undefined ? {} : { oldValue: v }), ...(now[k] === undefined ? {} : { newValue: now[k] }) }]));
  return { event: "workitem.updated", body: { createdDate: when.toISOString(), resourceContainers: containers(w.organization, w.project), resource: { id: w.rev, workItemId: w.id, rev: w.rev, fields, url: `${url}/updates/${w.rev}`, revision: { id: w.id, rev: w.rev, fields: now, url: `${url}/revisions/${w.rev}` } } } };
};
export const ofAzurePull = (what: "created" | "updated" | "merged", p: AzurePull, when: Date): Said => ({
  event: `git.pullrequest.${what}`,
  body: {
    createdDate: when.toISOString(), resourceContainers: containers(p.organization, p.project),
    resource: {
      repository: { id: p.repository.id, name: p.repository.name, url: `${at(p.organization)}/_apis/git/repositories/${p.repository.id}`, project: { id: p.project.id, name: p.project.name } }, pullRequestId: p.id, status: p.status, createdBy: person(p.by), creationDate: p.createdAt, title: p.title, description: p.description,
      sourceRefName: `refs/heads/${p.head.ref}`, targetRefName: `refs/heads/${p.base.ref}`, lastMergeSourceCommit: { commitId: p.head.sha }, isDraft: p.draft,
      reviewers: p.reviewers.map((r) => (r.person === null ? { displayName: "A group", uniqueName: "vstfs:///x", vote: r.vote, isContainer: true } : { ...person(r.person), vote: r.vote, hasDeclined: r.declined })),
    },
  },
});
export const ofBuild = (o: AzureOrganization, p: AzureTeamProject, r: AzureRepo, x: { id: number; definition: { id: number; name: string }; result: string; sha: string; branch?: string; at: Date; by: AzurePerson }): Said => ({
  event: "build.complete",
  body: {
    createdDate: x.at.toISOString(), resourceContainers: containers(o, p),
    resource: {
      id: x.id, buildNumber: String(x.id), status: "completed", result: x.result, finishTime: x.at.toISOString(), definition: { ...x.definition, project: { id: p.id, name: p.name } }, project: { id: p.id, name: p.name }, sourceBranch: `refs/heads/${x.branch ?? r.defaultBranch}`, sourceVersion: x.sha,
      repository: { id: r.id, type: "TfsGit", name: r.name }, requestedFor: person(x.by), url: `${at(o)}/${p.id}/_apis/build/Builds/${x.id}`,
    },
  },
});
