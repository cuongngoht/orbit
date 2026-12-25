// AN EMPLOYEE'S MANAGED REPOSITORIES (0.8.2): its own copy of each repository the company registered that its work
// brought in, kept on its workforce volume across its missions -- one line per branch it was asked at. What the copy
// holds is the upstream's own history (its real commit ids, a bounded depth of it), the employee's ACCEPTED local work
// on top (promoted from the work trees a reviewer accepted), and every line it replaced, kept as a version. Nothing in
// it is pushed: a change reaches its source only as a pull request a person approves.
export const MANAGED_REPOSITORY_STATES = ["NOT_CLONED", "CLONING", "READY", "SYNC_REQUIRED", "SYNCING", "LOCAL_CHANGES", "CONFLICTED", "ACCESS_REVOKED", "FAILED", "ARCHIVED"] as const;
export type ManagedRepositoryState = (typeof MANAGED_REPOSITORY_STATES)[number];

export const isManagedRepositoryState = (v: unknown): v is ManagedRepositoryState => (MANAGED_REPOSITORY_STATES as readonly unknown[]).includes(v);

// How a promotion of accepted work ended: the local line fast-forwarded to it, merged with it (a merge commit of
// Orbit's), already held it (asked again), or could not take it without a conflict (the local line left as it was; the
// accepted commit kept beside it until a later line holds it).
export const PROMOTION_OUTCOMES = ["fast-forward", "merge", "already", "conflicted"] as const;
export type PromotionOutcome = (typeof PROMOTION_OUTCOMES)[number];

// One promotion of accepted work into a managed repository's local line.
export interface ManagedRepositoryVersion {
  version: number;
  assignmentId: string;
  missionId: string;
  // The hand-in the reviewer accepted (null: the work was accepted without one being named).
  handoffId: string | null;
  // The accepted commit (the work tree's branch when it was accepted).
  commit: string;
  // The local line before, and after (a conflicted promotion leaves it as it was).
  previous: string | null;
  local: string | null;
  // The upstream revision the local line was compared with.
  upstream: string | null;
  how: PromotionOutcome;
  // A conflicted promotion's commit is settled once a later local line holds it.
  settled: boolean;
  at: string;
}

export interface ManagedRepository {
  id: string;
  employeeId: string;
  // The company's catalog entry, as registered.
  repositoryId: string;
  source: "github" | "azure";
  fullName: string;
  branch: string;
  state: ManagedRepositoryState;
  // The upstream's own commit the copy last took in, and the employee's local line (both real commit ids).
  upstreamRevision: string | null;
  localRevision: string | null;
  // Accepted local commits the upstream does not hold; upstream commits the local line does not hold.
  ahead: number;
  behind: number;
  // The copy keeps a bounded depth of the upstream's history (true), never all of it.
  shallow: boolean;
  storageBytes: number;
  // What the access resolver let the employee do when the copy was last synced.
  authorization: { mode: "READ_ONLY" | "READ_WRITE" | null; branches: string[]; at: string | null };
  lastSyncedAt: string | null;
  lastError: string | null;
  // Where it came from: who first brought it in, for which work.
  provenance: { createdBy: string; firstAssignmentId: string | null; createdAt: string };
  // Newest first, at most 20.
  versions: ManagedRepositoryVersion[];
  version: number;
}

export interface EmployeeRepositories {
  employeeId: string;
  // The area every one of its managed repositories shares, and what they hold together (null: none made yet).
  quotaMiB: number;
  usedBytes: number | null;
  repositories: ManagedRepository[];
}
