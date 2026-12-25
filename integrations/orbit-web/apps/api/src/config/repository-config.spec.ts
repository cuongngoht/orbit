import assert from "node:assert/strict";
import { test } from "node:test";
import { REPOSITORY_DEFAULTS, repositorySettingsOf } from "./repository-config.js";

test("managed repositories default to a 4 GiB area, 50 commits of history and 64 MiB a sync", () => {
  assert.deepEqual(repositorySettingsOf({}), REPOSITORY_DEFAULTS);
  assert.deepEqual(REPOSITORY_DEFAULTS, { quotaMiB: 4096, depth: 50, transferMiB: 64 });
});

test("an operator's values are taken when they are whole numbers in range; a sync never carries more than 64 MiB", () => {
  assert.deepEqual(repositorySettingsOf({ ORBIT_WEB_EMPLOYEE_REPOSITORIES_MIB: "8192", ORBIT_WEB_REPOSITORY_DEPTH: "200", ORBIT_WEB_REPOSITORY_TRANSFER_MIB: "16" }), { quotaMiB: 8192, depth: 200, transferMiB: 16 });
  assert.equal(repositorySettingsOf({ ORBIT_WEB_REPOSITORY_TRANSFER_MIB: "256" }).transferMiB, 64);
  assert.deepEqual(repositorySettingsOf({ ORBIT_WEB_EMPLOYEE_REPOSITORIES_MIB: "a lot", ORBIT_WEB_REPOSITORY_DEPTH: "0", ORBIT_WEB_REPOSITORY_TRANSFER_MIB: "-1" }), REPOSITORY_DEFAULTS);
});
