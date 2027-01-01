// AN ATTEMPT'S REPOSITORIES (0.8.2, P13): each repository its mission brings in that its employee may STILL read is its
// employee's own MANAGED copy -- kept across its missions, synced from the upstream by the control plane (the credential
// never leaves it), mounted read-only into the attempt, and cloned into its work tree (/work/repos/<leaf>) borrowing the
// copy's objects. Only work that was ACCEPTED, and only what was committed, is promoted into the copy afterwards; nothing
// is pushed anywhere. Bound by the composition (the workforce context keeps the copies); with none bound, an attempt
// brings no repository.

// A repository an attempt brings in, as its mission names it: a repository the company registered (its catalog entry),
// at a branch.
export interface AttemptRepository {
  // The company's catalog entry (workforce.repository_catalog).
  repositoryId: string;
  source: "github" | "azure";
  id: string;
  fullName: string;
  owner: string;
  project: string | null;
  name: string;
  // null: the repository's default branch.
  branch: string | null;
}

export const MANAGED_REPOSITORIES = Symbol("MANAGED_REPOSITORIES");

// How an attempt's manifest names a repository it was handed (its row's `storePath`): a mount, never bytes the input
// reader serves.
export const REPO_MOUNT_PREFIX = "repo-mount:";

// How an attempt's manifest names the repository a mount is a copy of (its `ref`): the catalog entry, then the branch --
// read back by the access watch.
export const repositoryRef = (repositoryId: string, branch: string): string => `${repositoryId}@${branch}`;
export function repositoryOfRef(ref: string | null): { repositoryId: string; branch: string } | null {
  if (ref === null || ref.length < 38 || ref[36] !== "@" || !/^[0-9a-f-]{36}$/.test(ref.slice(0, 36))) return null;
  return { repositoryId: ref.slice(0, 36), branch: ref.slice(37) };
}

// One attempt, as its repositories need it.
export interface AttemptAt {
  orbitId: string;
  employeeId: string;
  sandboxId: string;
  assignmentId: string;
  runId: string;
  // Its employee began the work by itself (0.9.1): nothing of it comes into their copies.
  own: boolean;
}

export interface PreparedRepositories {
  // Mounted read-only at /repos/<leaf>.git (AttemptSpec.repositories): the catalog entry and the leaf.
  mounts: { id: string; leaf: string }[];
  // Each one as a row of the attempt's manifest: what the access watch holds the attempt to while it lives.
  inputs: { name: string; storePath: string; repositoryId: string; branch: string }[];
  // What is cloned into the work tree once it is prepared (cloneInto).
  clones: { id: string; leaf: string; branch: string }[];
  // What the employee is told: each repository, where it stands and how to work in it; each that could not be brought
  // in, and why.
  lines: string[];
}

export interface ManagedRepositories {
  // Before the attempt starts: each repository held to what its employee may read now, its copy synced from the upstream
  // on the assignment's first attempt (a later attempt keeps the revision its first one was pinned to). Never throws for
  // a repository: one that cannot be brought in is said in `lines`.
  prepare(at: AttemptAt, repositories: readonly AttemptRepository[]): Promise<PreparedRepositories>;
  // Once the work tree is prepared: each clone made (one an earlier attempt made is kept), the employee its committer;
  // what the employee is told of each that could not be.
  cloneInto(at: AttemptAt, employeeName: string, prepared: PreparedRepositories): Promise<string[]>;
  // (0.9.0) The copy of a repository an attempt under way works in, synced with its upstream once more: the branch it goes
  // onto moved since the attempt was given it. Its clone is the attempt's own and is not touched: the attempt fetches what
  // came (`git fetch managed`) and brings it into its work itself. Null: it works in no clone of it, or it could not be synced.
  refresh(work: { orbitId: string; employeeId: string; assignmentId: string; runId: string }, repositoryId: string, branch: string): Promise<{ leaf: string; upstream: string } | null>;
  // An accepted assignment's committed work in its clones, promoted into its employee's copies -- before its workspace is
  // published and removed. Throws when the copies could not be asked (asked again); a refusal is an answer, settled.
  promoteAccepted(orbitId: string, employeeId: string, sandboxId: string, assignmentId: string): Promise<void>;
  // An assignment's workspace goes without its work being accepted (rejected, cancelled, failed, handed over, let go):
  // nothing of its clones is promoted, and that is recorded. Inside the caller's transaction.
  notPromoted(orbitId: string, employeeId: string, assignmentId: string, why: string): Promise<void>;
}
