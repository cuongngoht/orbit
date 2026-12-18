import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { guardFactoryCreation, guardFactoryHandover } from "./factory-guard.js";

describe("Factory routing guard", () => {
  test("refuses Software Factory destination without matching transfer binding and refuses mismatched bindings", () => {
    const sfFacts = { departmentSystemKind: "SOFTWARE_FACTORY", employeeDepartmentSystemKind: "SOFTWARE_FACTORY" };
    const noBinding = guardFactoryCreation("acc-1", { departmentId: "d-sf", employeeId: "e-sf" }, sfFacts, null);
    assert.equal(noBinding.allowed, false);
    assert.equal(noBinding.code, "factory_transfer_required");

    const binding = {
      accountId: "acc-1",
      departmentId: "d-sf",
      employeeId: "e-sf",
      orderId: "ord-1",
      transferDecisionId: "dec-1",
      transferDigest: "a".repeat(64),
      requirementDigest: "b".repeat(64),
    };
    assert.equal(guardFactoryCreation("acc-1", { departmentId: "d-sf", employeeId: "e-sf" }, sfFacts, binding).allowed, true);
    assert.equal(guardFactoryCreation("acc-2", { departmentId: "d-sf", employeeId: "e-sf" }, sfFacts, binding).allowed, false);
    assert.equal(guardFactoryCreation("acc-1", { departmentId: "d-sf", employeeId: "e-other" }, sfFacts, binding).allowed, false);
    assert.equal(
      guardFactoryCreation("acc-1", { departmentId: "d-biz", employeeId: "e-biz" }, { departmentSystemKind: null, employeeDepartmentSystemKind: null }, binding).allowed,
      false,
    );
  });

  test("forbids handover into or out of Software Factory in both directions", () => {
    const biz = { departmentSystemKind: null, employeeDepartmentSystemKind: null };
    const sf = { departmentSystemKind: null, employeeDepartmentSystemKind: "SOFTWARE_FACTORY" };
    assert.equal(guardFactoryHandover(biz, biz).allowed, true);
    assert.equal(guardFactoryHandover(sf, biz).allowed, false);
    assert.equal(guardFactoryHandover(biz, sf).allowed, false);
    assert.equal(guardFactoryHandover(sf, sf).allowed, false);
  });
});
