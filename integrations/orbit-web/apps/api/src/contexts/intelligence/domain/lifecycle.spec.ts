import assert from "node:assert/strict";
import { test } from "node:test";
import { canQuarantine, canRestore, canRetire, checkRestore, departureReason, DESK_DELETED_RETIRED, DESK_FROZEN_RETIRED, EMPLOYEE_LEFT_RETIRED, ownerQuarantineReason, ownerRestoreReason, ownerRetireReason } from "./lifecycle.js";

test("moderation state guards allow only valid transitions", () => {
  assert.equal(canQuarantine("active"), true);
  assert.equal(canQuarantine("published"), true);
  assert.equal(canQuarantine("accepted"), false);
  assert.equal(canQuarantine("quarantined"), false);
  assert.equal(canQuarantine("retired"), false);

  assert.equal(canRetire("accepted"), true);
  assert.equal(canRetire("published"), true);
  assert.equal(canRetire("active"), true);
  assert.equal(canRetire("quarantined"), true);
  assert.equal(canRetire("retired"), false);
  assert.equal(canRetire("invalid"), false);
  assert.equal(canRetire("discarded"), false);

  assert.equal(canRestore("quarantined"), true);
  assert.equal(canRestore("retired"), false);
  assert.equal(canRestore("active"), false);
});

test("checkRestore verifies state, employment, desk and grants", () => {
  assert.deepEqual(checkRestore({ state: "quarantined", employment: "active", sandbox: "READY", ungranted: [] }), { ok: true });
  assert.deepEqual(checkRestore({ state: "quarantined", employment: "probation", sandbox: "PROVISIONING", ungranted: [] }), { ok: true });
  assert.equal(checkRestore({ state: "active", employment: "active", sandbox: "READY", ungranted: [] }).ok, false);
  const left = checkRestore({ state: "quarantined", employment: "archived", sandbox: "READY", ungranted: [] });
  assert.equal(left.ok ? "" : left.code, "employee_left");
  const deleted = checkRestore({ state: "quarantined", employment: "active", sandbox: "DELETED", ungranted: [] });
  assert.equal(deleted.ok ? "" : deleted.code, "desk_deleted");
  const frozen = checkRestore({ state: "quarantined", employment: "active", sandbox: "ARCHIVED", ungranted: [] });
  assert.equal(frozen.ok ? "" : frozen.code, "desk_frozen");
  const revoked = checkRestore({ state: "quarantined", employment: "active", sandbox: "READY", ungranted: ["connector:github"] });
  assert.equal(revoked.ok ? "" : revoked.code, "grants_not_held");
});

test("departureReason and owner reasons format clearly", () => {
  assert.equal(departureReason("archived", "ARCHIVED"), EMPLOYEE_LEFT_RETIRED);
  assert.equal(departureReason("active", "DELETED"), DESK_DELETED_RETIRED);
  assert.equal(departureReason("active", "ARCHIVED"), DESK_FROZEN_RETIRED);
  assert.equal(departureReason("active", "READY"), null);
  assert.match(ownerQuarantineReason("outdated"), /Quarantined by a person of the account: outdated/);
  assert.match(ownerRetireReason("replaced manually"), /Retired by a person of the account: replaced manually/);
  assert.match(ownerRestoreReason("grant restored"), /Restored by a person of the account: grant restored/);
});
