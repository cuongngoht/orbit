// WHAT AN EMPLOYEE MAY ASK OF A CONNECTOR, from what it holds of the company's repositories (0.8.2). A connector is the
// installation's sign-in (GitHub's, Azure DevOps'); what an employee reaches through it is only what the resolver lets it
// hold of the REGISTERED repositories: a repository it may read; an Azure DevOps project's work items and wiki when it may
// read one of the project's repositories; a file at a branch its access lets (a tag or a commit only where no branch is
// named for it); a write only where it may write (READ_WRITE) -- a pull request from a branch it may write (never a
// protected one) onto a branch it may read. A connector's sign-in reaching more never widens any of this, and the
// account's policy still decides each ask.
import { ACCESS_CONNECTOR_LABELS, branchAllowed, type AccessConnector, type RepositoryCatalogEntry } from "@orbit-web/contracts";
import { readable, repositoryNamed, writable, type AccessMap, type RepositoryAccess } from "./effective-access.service.js";

export interface ConnectorTarget {
  owner: string;
  project: string | null;
  // A repository's name; absent: an Azure DevOps project as a whole.
  name?: string;
}

const eq = (a: string | null, b: string | null): boolean => (a ?? "").toLowerCase() === (b ?? "").toLowerCase();
const saidOf = (t: ConnectorTarget): string => (t.project === null ? `${t.owner}/${t.name ?? ""}` : t.name === undefined ? `The project ${t.owner}/${t.project}` : `${t.owner}/${t.project}/${t.name}`);
const branchesSaid = (r: RepositoryAccess): string => r.access.branches.map((list) => list.join(", ")).join(" and ");

// The repositories the company registered that a target names: the one, or (a project as a whole) those of the project.
export const registeredAt = (catalog: readonly RepositoryCatalogEntry[], connector: AccessConnector, t: ConnectorTarget): RepositoryCatalogEntry[] =>
  catalog.filter((e) => e.source === connector && eq(e.owner, t.owner) && eq(e.project, t.project) && (t.name === undefined || eq(e.name, t.name)));

// The company's repositories of one connector, and what the employee holds of each.
export const ofConnector = (map: AccessMap, connector: AccessConnector): RepositoryAccess[] => map.repositories.filter((r) => r.entry.source === connector);

// The repositories of an Azure DevOps project the employee holds at least `need` of.
const inProject = (map: AccessMap, connector: AccessConnector, t: ConnectorTarget, need: (r: RepositoryAccess) => boolean): RepositoryAccess[] =>
  ofConnector(map, connector).filter((r) => eq(r.entry.owner, t.owner) && eq(r.entry.project, t.project) && need(r));

// The repository a read names, or why it may not be read (a project: one of its repositories readable).
export function readOf(map: AccessMap, connector: AccessConnector, t: ConnectorTarget): { repository: RepositoryAccess | null; refusal: string | null } {
  const label = ACCESS_CONNECTOR_LABELS[connector];
  if (t.name === undefined) {
    return { repository: null, refusal: inProject(map, connector, t, (r) => readable(r.access)).length > 0 ? null : `${saidOf(t)} holds no repository of the company you may read on ${label}.` };
  }
  const r = repositoryNamed(map, connector, { owner: t.owner, project: t.project, name: t.name });
  if (r === null) return { repository: null, refusal: `${saidOf(t)} is not a repository the company registered: you may read only those on ${label}.` };
  return { repository: r, refusal: readable(r.access) ? null : `You may not read ${r.entry.fullName}.` };
}

// Why a file may not be read at a ref (null: it may). Where the employee's access names branches, the ref must be one of
// them (no ref: the repository's default branch) -- a tag or a commit could be anything's.
export function refRefusal(r: RepositoryAccess, ref: string | null): string | null {
  if (r.access.branches.length === 0) return null;
  const branch = ref ?? r.entry.defaultBranch;
  if (branch === null) return `You may read only some branches of ${r.entry.fullName} (${branchesSaid(r)}): name one.`;
  return branchAllowed(r.access, branch) ? null : `You may not read ${branch} of ${r.entry.fullName}: you may read ${branchesSaid(r)} (a branch, by its name).`;
}

// What a write proposes, as the write tools and their approvals name it.
export interface WriteAsk {
  connector: AccessConnector;
  operation: "comment" | "state" | "pull_request";
  // GitHub: the owner and the repository; Azure DevOps: the organization and the project (and, for a pull request, the
  // repository).
  owner: string;
  container: string;
  repository?: string;
  baseBranch?: string | null;
  headBranch?: string;
}

// The repository (or project) a write lands in.
export function writeTarget(w: WriteAsk): ConnectorTarget {
  if (w.connector === "github") return { owner: w.owner, project: null, name: w.container };
  return w.operation === "pull_request" ? { owner: w.owner, project: w.container, name: w.repository ?? "" } : { owner: w.owner, project: w.container };
}

// Why the employee may not make a write (null: it may, as far as what it holds goes -- the policy decides the rest).
export function writeRefusal(map: AccessMap, w: WriteAsk): string | null {
  const label = ACCESS_CONNECTOR_LABELS[w.connector];
  const t = writeTarget(w);
  if (t.name === undefined) return inProject(map, w.connector, t, (r) => writable(r.access)).length > 0 ? null : `${saidOf(t)} holds no repository of the company you may write to on ${label}.`;
  const r = repositoryNamed(map, w.connector, { owner: t.owner, project: t.project, name: t.name });
  if (r === null) return `${saidOf(t)} is not a repository the company registered: you may write only to those on ${label}.`;
  if (!writable(r.access)) return readable(r.access) ? `You may read ${r.entry.fullName}, not write to it.` : `You may not use ${r.entry.fullName}.`;
  if (w.operation !== "pull_request") return null;
  const head = w.headBranch ?? "";
  if (!branchAllowed(r.access, head, true)) {
    return r.access.protectedBranches.some((p) => branchAllowed({ mode: "READ_WRITE", branches: [[p]], protectedBranches: [] }, head)) ? `The branch ${head} of ${r.entry.fullName} is protected: nobody writes to it.` : `You may not write to ${head} of ${r.entry.fullName}${r.access.branches.length > 0 ? `: you may use ${branchesSaid(r)}` : ""}.`;
  }
  const base = w.baseBranch ?? r.entry.defaultBranch;
  if (base !== null && !branchAllowed(r.access, base)) return `You may not use ${base} of ${r.entry.fullName}${r.access.branches.length > 0 ? `: you may use ${branchesSaid(r)}` : ""}.`;
  return null;
}
