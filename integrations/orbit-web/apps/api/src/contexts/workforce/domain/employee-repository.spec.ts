import assert from "node:assert/strict";
import { test } from "node:test";
import { MANAGED_REPOSITORY_STATES, type ManagedRepositoryState } from "@orbit-web/contracts";
import { claimed, lineNote, nextState, promotable, syncable, usable } from "./employee-repository.js";

test("a first use clones, a later one syncs, and the answer says how the local line stands", () => {
  assert.equal(nextState("NOT_CLONED", { kind: "sync" }), "CLONING");
  for (const s of ["READY", "LOCAL_CHANGES", "CONFLICTED", "SYNC_REQUIRED", "FAILED"] as const) assert.equal(nextState(s, { kind: "sync" }), "SYNCING", s);
  for (const s of ["CLONING", "SYNCING"] as const) {
    for (const line of ["READY", "LOCAL_CHANGES", "CONFLICTED"] as const) assert.equal(nextState(s, { kind: "synced", state: line }), line);
    assert.equal(nextState(s, { kind: "sync_failed" }), "FAILED");
  }
});

test("a sync in flight is never claimed twice, and an answer settles only a claim", () => {
  for (const s of ["CLONING", "SYNCING", "ACCESS_REVOKED", "ARCHIVED"] as const) assert.equal(nextState(s, { kind: "sync" }), null, s);
  for (const s of ["NOT_CLONED", "READY", "LOCAL_CHANGES", "CONFLICTED", "SYNC_REQUIRED", "FAILED", "ACCESS_REVOKED"] as const) {
    assert.equal(nextState(s, { kind: "synced", state: "READY" }), null, s);
    assert.equal(nextState(s, { kind: "sync_failed" }), null, s);
  }
});

test("a claim its asker never settled goes back to what the copy holds: never cloned, or to be synced", () => {
  assert.equal(nextState("CLONING", { kind: "cut_short", cloned: false }), "NOT_CLONED");
  assert.equal(nextState("SYNCING", { kind: "cut_short", cloned: true }), "SYNC_REQUIRED");
  assert.equal(nextState("READY", { kind: "cut_short", cloned: true }), null);
});

test("a sync that took nothing in leaves the line where it was claimed from, and only from a claim", () => {
  for (const back of ["NOT_CLONED", "READY", "LOCAL_CHANGES", "CONFLICTED", "SYNC_REQUIRED", "FAILED"] as const) {
    assert.equal(nextState("SYNCING", { kind: "unsynced", back }), back, back);
    assert.equal(nextState("CLONING", { kind: "unsynced", back }), back, back);
  }
  for (const back of ["CLONING", "SYNCING", "ACCESS_REVOKED", "ARCHIVED"] as const) assert.equal(nextState("SYNCING", { kind: "unsynced", back }), null, `never back to ${back}`);
  assert.equal(nextState("READY", { kind: "unsynced", back: "SYNC_REQUIRED" }), null, "no claim, nothing to go back from");
});

test("revocation quarantines from any state but archived, and only a restored access asks for a sync again", () => {
  for (const s of MANAGED_REPOSITORY_STATES) {
    const expected: ManagedRepositoryState | null = s === "ARCHIVED" || s === "ACCESS_REVOKED" ? null : "ACCESS_REVOKED";
    assert.equal(nextState(s, { kind: "revoked" }), expected, s);
  }
  assert.equal(nextState("ACCESS_REVOKED", { kind: "restored", cloned: true }), "SYNC_REQUIRED");
  assert.equal(nextState("ACCESS_REVOKED", { kind: "restored", cloned: false }), "NOT_CLONED");
  for (const s of MANAGED_REPOSITORY_STATES.filter((x) => x !== "ACCESS_REVOKED")) assert.equal(nextState(s, { kind: "restored", cloned: true }), null, `${s} was never revoked`);
  assert.equal(nextState("ACCESS_REVOKED", { kind: "stale" }), null, "a revoked copy waits for its access, not a sync");
  assert.equal(nextState("ACCESS_REVOKED", { kind: "sync" }), null, "a revoked copy is never fetched into");
  assert.equal(nextState("ACCESS_REVOKED", { kind: "promoted", state: "READY" }), null, "nor promoted into");
});

test("archived is final: nothing moves it", () => {
  for (const move of [{ kind: "sync" }, { kind: "stale" }, { kind: "revoked" }, { kind: "archived" }, { kind: "promoted", state: "READY" }] as const) assert.equal(nextState("ARCHIVED", move), null);
  for (const s of MANAGED_REPOSITORY_STATES.filter((x) => x !== "ARCHIVED")) assert.equal(nextState(s, { kind: "archived" }), "ARCHIVED");
});

test("accepted work is promoted only into a settled copy, never into one being synced", () => {
  for (const s of ["READY", "LOCAL_CHANGES", "CONFLICTED", "SYNC_REQUIRED", "FAILED"] as const) assert.equal(nextState(s, { kind: "promoted", state: "LOCAL_CHANGES" }), "LOCAL_CHANGES", s);
  for (const s of ["NOT_CLONED", "CLONING", "SYNCING"] as const) assert.equal(nextState(s, { kind: "promoted", state: "READY" }), null, s);
});

test("a copy is handed to an attempt once it holds an upstream, never revoked or archived; the note says what to do with a conflict", () => {
  // A copy that took an upstream in is never NOT_CLONED again (a revoked one comes back to be synced).
  assert.deepEqual(MANAGED_REPOSITORY_STATES.filter((s) => s !== "NOT_CLONED" && usable(s, true)), ["CLONING", "READY", "SYNC_REQUIRED", "SYNCING", "LOCAL_CHANGES", "CONFLICTED", "FAILED"]);
  assert.deepEqual(MANAGED_REPOSITORY_STATES.filter((s) => usable(s, false)), [], "nothing to hand over before a first sync");
  assert.deepEqual(MANAGED_REPOSITORY_STATES.filter(claimed), ["CLONING", "SYNCING"]);
  assert.deepEqual(MANAGED_REPOSITORY_STATES.filter(syncable), ["NOT_CLONED", "READY", "SYNC_REQUIRED", "LOCAL_CHANGES", "CONFLICTED", "FAILED"]);
  assert.deepEqual(MANAGED_REPOSITORY_STATES.filter(promotable), ["READY", "SYNC_REQUIRED", "LOCAL_CHANGES", "CONFLICTED", "FAILED"]);
  assert.match(lineNote({ state: "CONFLICTED", branch: "main", ahead: 1, behind: 2, waiting: 0 }), /nothing was overwritten -- merge `upstream\/main`/);
  // Accepted work kept aside is said as what it is, never as the upstream's conflict.
  const aside = lineNote({ state: "CONFLICTED", branch: "dev", ahead: 1, behind: 0, waiting: 2 });
  assert.match(aside, /accepted work of 2 earlier assignment\(s\).*kept aside: nothing was overwritten/);
  assert.match(aside, /`upstream\/dev`/);
  assert.match(lineNote({ state: "LOCAL_CHANGES", branch: "main", ahead: 2, behind: 3, waiting: 0 }), /2 accepted local commit\(s\).*3 new commit.*`upstream\/main`/);
  assert.doesNotMatch(lineNote({ state: "LOCAL_CHANGES", branch: "main", ahead: 2, behind: 0, waiting: 0 }), /new commit/);
  assert.match(lineNote({ state: "READY", branch: "main", ahead: 0, behind: 0, waiting: 0 }), /upstream's/);
});
