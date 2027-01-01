// NOBODY BEGINS ANYTHING BY THEMSELVES UNTIL SOMEBODY SAYS SO (0.9.1, ADR 0069), on the whole application: an employee
// hired, a department's manager and the CEO appointed, and the Software Factory's engineer -- made as an owner makes them --
// have no profile, no responsibility and no yes, whatever their department or their template is.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { standingOf } from "../../src/contexts/autonomy/domain/profile.js";
import { AutonomyProfilesRepository } from "../../src/contexts/autonomy/infrastructure/profiles.repository.js";
import { AcceptanceOffice } from "../../src/testing/acceptance-office.js";
import type { Harness } from "../../src/testing/harness.js";

describe("a company as it is made", () => {
  const office = new AcceptanceOffice();
  let h: Harness;
  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.appointed("Chi");
    await office.factoryOfAn();
  });
  after(() => office.shut());

  test("everybody in it is OFF: the CEO, the managers, who works for them and the Factory's engineer", async () => {
    const accountId = office.an.b.accountId ?? "";
    const repo = h.app.get(AutonomyProfilesRepository);
    const everybody = await repo.employees(accountId);
    assert.deepEqual(new Set(everybody.map((e) => e.role)), new Set(["ceo", "manager", null]));
    assert.ok(everybody.some((e) => e.factory));
    assert.ok(everybody.length >= 5, String(everybody.length));
    const profiles = await repo.all(accountId);
    for (const e of everybody) assert.equal(standingOf(profiles.get(e.id) ?? null, e, false, Date.now()).state, "off", e.name);
    for (const t of ["profiles", "responsibilities", "authorizations", "occurrences"]) assert.equal(Number((await h.sql(`SELECT count(*) AS n FROM autonomy.${t}`))[0]?.n), 0, t);
  });
});
