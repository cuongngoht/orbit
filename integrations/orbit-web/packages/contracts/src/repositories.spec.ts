import assert from "node:assert/strict";
import { test } from "node:test";
import { isManagedRepositoryState, MANAGED_REPOSITORY_STATES, PROMOTION_OUTCOMES } from "./repositories.js";

test("a managed repository is in one of the ten states the release names, and nothing else", () => {
  assert.deepEqual([...MANAGED_REPOSITORY_STATES], ["NOT_CLONED", "CLONING", "READY", "SYNC_REQUIRED", "SYNCING", "LOCAL_CHANGES", "CONFLICTED", "ACCESS_REVOKED", "FAILED", "ARCHIVED"]);
  for (const s of MANAGED_REPOSITORY_STATES) assert.equal(isManagedRepositoryState(s), true);
  for (const v of ["ready", "DELETED", "", null, 3]) assert.equal(isManagedRepositoryState(v), false);
});

test("a promotion fast-forwards, merges, already held the work, or conflicts -- never a push", () => {
  assert.deepEqual([...PROMOTION_OUTCOMES], ["fast-forward", "merge", "already", "conflicted"]);
});
