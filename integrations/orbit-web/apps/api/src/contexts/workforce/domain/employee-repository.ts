// THE LIFE OF A MANAGED REPOSITORY (0.8.2), pure: which state may follow which, and what a sync's or a promotion's answer
// makes of one. A line of an employee's managed repository is
//
//   NOT_CLONED ─sync─▶ CLONING ─synced─▶ READY | LOCAL_CHANGES | CONFLICTED
//   READY | LOCAL_CHANGES | CONFLICTED | SYNC_REQUIRED | FAILED ─sync─▶ SYNCING ─synced─▶ READY | LOCAL_CHANGES | CONFLICTED
//   CLONING | SYNCING ─failed─▶ FAILED (the copy kept as it was)          a claim cut short ─▶ NOT_CLONED | SYNC_REQUIRED
//   CLONING | SYNCING ─unsynced─▶ the state it was claimed from (the upstream could not be asked: the copy is as it was)
//   READY | LOCAL_CHANGES | CONFLICTED ─stale─▶ SYNC_REQUIRED             ACCESS_REVOKED ─restored─▶ NOT_CLONED | SYNC_REQUIRED
//   READY | LOCAL_CHANGES | CONFLICTED | SYNC_REQUIRED | FAILED ─promoted─▶ READY | LOCAL_CHANGES | CONFLICTED
//   any but ARCHIVED ─revoked─▶ ACCESS_REVOKED                            any ─archived─▶ ARCHIVED (nothing moves it after)
//
// READY: its local line is the upstream's. LOCAL_CHANGES: it holds accepted commits the upstream does not, and the
// upstream merges into them. CONFLICTED: the upstream (or an accepted work tree) does not merge into the local line
// cleanly -- nothing was overwritten, and the next attempt is told.
import type { ManagedRepositoryState } from "@orbit-web/contracts";

export type LineState = "READY" | "LOCAL_CHANGES" | "CONFLICTED";

export type RepositoryMove =
  // A sync is claimed: the upstream's new commits are about to be asked for.
  | { kind: "sync" }
  // The sync's answer: how the local line stands beside the upstream now.
  | { kind: "synced"; state: LineState }
  | { kind: "sync_failed" }
  // A sync that took nothing in, the copy as it was (the upstream could not be fetched, what it lacks did not fit): back to
  // the state it was claimed from.
  | { kind: "unsynced"; back: ManagedRepositoryState }
  // A claim nobody settled (its asker died): `cloned` -- the copy had taken an upstream in before.
  | { kind: "cut_short"; cloned: boolean }
  // What it holds is to be synced before it is used again (what Orbit knows of it may be behind the copy).
  | { kind: "stale" }
  // Its employee may read it again: `cloned` -- the copy had taken an upstream in before it was revoked.
  | { kind: "restored"; cloned: boolean }
  | { kind: "promoted"; state: LineState }
  | { kind: "revoked" }
  | { kind: "archived" };

const CLAIMED: readonly ManagedRepositoryState[] = ["CLONING", "SYNCING"];
const SETTLED: readonly ManagedRepositoryState[] = ["READY", "LOCAL_CHANGES", "CONFLICTED"];
const SYNCABLE: readonly ManagedRepositoryState[] = ["NOT_CLONED", ...SETTLED, "SYNC_REQUIRED", "FAILED"];

// The state a move takes a line to, or null when the move does not apply to it now (nothing changes then).
export function nextState(from: ManagedRepositoryState, move: RepositoryMove): ManagedRepositoryState | null {
  if (from === "ARCHIVED") return null;
  switch (move.kind) {
    case "archived":
      return "ARCHIVED";
    case "revoked":
      return from === "ACCESS_REVOKED" ? null : "ACCESS_REVOKED";
    case "sync":
      return SYNCABLE.includes(from) ? (from === "NOT_CLONED" ? "CLONING" : "SYNCING") : null;
    case "synced":
      return CLAIMED.includes(from) ? move.state : null;
    case "sync_failed":
      return CLAIMED.includes(from) ? "FAILED" : null;
    case "unsynced":
      return CLAIMED.includes(from) && SYNCABLE.includes(move.back) ? move.back : null;
    case "cut_short":
      return CLAIMED.includes(from) ? (move.cloned ? "SYNC_REQUIRED" : "NOT_CLONED") : null;
    case "stale":
      return SETTLED.includes(from) ? "SYNC_REQUIRED" : null;
    case "restored":
      return from === "ACCESS_REVOKED" ? (move.cloned ? "SYNC_REQUIRED" : "NOT_CLONED") : null;
    case "promoted":
      return SETTLED.includes(from) || from === "SYNC_REQUIRED" || from === "FAILED" ? move.state : null;
  }
}

// Whether a sync is in flight on the line.
export const claimed = (state: ManagedRepositoryState): boolean => CLAIMED.includes(state);

// Whether a sync may be claimed from the line's state, and whether accepted work may be promoted into it.
export const syncable = (state: ManagedRepositoryState): boolean => SYNCABLE.includes(state);
export const promotable = (state: ManagedRepositoryState): boolean => SETTLED.includes(state) || state === "SYNC_REQUIRED" || state === "FAILED";

// Whether an attempt may be handed its employee's copy as it is (`cloned`: the copy has taken an upstream in) -- read-only,
// its clone borrowing the copy's objects: never once its access is revoked or its employee archived. A copy that could
// not be synced now is still handed over, as it was, and the attempt told so.
export const usable = (state: ManagedRepositoryState, cloned: boolean): boolean => cloned && state !== "ACCESS_REVOKED" && state !== "ARCHIVED";

// What an attempt is told of the line it is handed, beyond where it is: `waiting` -- accepted work of earlier assignments
// that could not be merged into the local line, kept aside (the attempt is told how to fetch each).
export function lineNote(l: { state: ManagedRepositoryState; branch: string; ahead: number; behind: number; waiting: number }): string {
  const upstream = `\`upstream/${l.branch}\``;
  if (l.state === "CONFLICTED" && l.waiting > 0) return `accepted work of ${l.waiting} earlier assignment(s) could not be merged into its local line and is kept aside: nothing was overwritten -- fetch each (below), merge it into your branch, resolve the conflicts and commit (merge ${upstream} too where it does not merge cleanly)`;
  if (l.state === "CONFLICTED") return `its accepted local commits and the upstream do not merge cleanly: nothing was overwritten -- merge ${upstream} into your branch yourself, resolve the conflicts and commit`;
  if (l.state === "LOCAL_CHANGES") return `it holds ${l.ahead} accepted local commit(s) the upstream does not${l.behind > 0 ? `, and the upstream has ${l.behind} new commit(s): merge ${upstream} when your work needs them` : ""}`;
  return "its local line is the upstream's";
}
