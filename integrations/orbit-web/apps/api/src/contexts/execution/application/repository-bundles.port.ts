// AN ATTEMPT'S REPOSITORIES, as inputs: a snapshot of each repository its mission brings in (and its employee may still
// use), cloned by Orbit Web with the source's own sign-in and handed over as a git bundle -- read by the sandbox
// provider once, then released. Bound by the composition; with none bound, an attempt brings no repository.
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

export const REPOSITORY_BUNDLES = Symbol("REPOSITORY_BUNDLES");
export const REPO_BUNDLE_PREFIX = "repo-bundle:";

// How an attempt's manifest names the repository a bundle is a snapshot of (its `ref`): the catalog entry, then the
// branch -- read back by the access watch.
export const repositoryRef = (repositoryId: string, branch: string): string => `${repositoryId}@${branch}`;
export function repositoryOfRef(ref: string | null): { repositoryId: string; branch: string } | null {
  if (ref === null || ref.length < 38 || ref[36] !== "@" || !/^[0-9a-f-]{36}$/.test(ref.slice(0, 36))) return null;
  return { repositoryId: ref.slice(0, 36), branch: ref.slice(37) };
}

export interface RepositoryInputs {
  // `repositoryId` and `branch`: the company's repository it is a snapshot of, and the branch it was taken at -- what the
  // employee must still be let read while the attempt lives (the access watch reads them again).
  inputs: { name: string; storePath: string; source: AttemptRepository["source"]; repositoryId: string; branch: string }[];
  // What the employee is told: each bundle and how to open it, and each repository that could not be brought in, why.
  lines: string[];
}

export interface RepositoryBundles {
  prepare(orbitId: string, employeeId: string, runId: string, repositories: readonly AttemptRepository[]): Promise<RepositoryInputs>;
  read(storePath: string): Promise<Buffer>;
  release(runId: string): Promise<void>;
}
