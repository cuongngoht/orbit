import assert from "node:assert/strict";
import { test } from "node:test";
import {
  checkCreateKeyResult,
  checkCreateObjective,
  checkCreateProposal,
  checkDecideProposal,
  checkMeasureKeyResult,
  checkUpdateObjective,
} from "./objectives.js";

const DEPT = "d1000000-0000-4000-8000-000000000001";
const EMP = "e1000000-0000-4000-8000-000000000001";

test("checkCreateObjective enforces scope/department pairing, cadence, and bounded fields", () => {
  const company = checkCreateObjective({ title: "Raise delivery quality", scope: "company" });
  assert.equal(company.ok, true);
  if (company.ok) {
    assert.equal(company.value.state, "active");
    assert.equal(company.value.cadence, "manual");
    assert.equal(company.value.departmentId, null);
  }

  const badDept = checkCreateObjective({ title: "Dept goal", scope: "department" });
  assert.equal(badDept.ok, false);

  const badCompany = checkCreateObjective({ title: "Co goal", scope: "company", departmentId: DEPT });
  assert.equal(badCompany.ok, false);

  const okDept = checkCreateObjective({ title: "Dept goal", scope: "department", departmentId: DEPT, ownerEmployeeId: EMP, cadence: "weekly", targetAt: "2027-01-01T00:00:00Z" });
  assert.equal(okDept.ok, true);
});

test("checkUpdateObjective rejects empty patch and unknown fields", () => {
  assert.equal(checkUpdateObjective({}).ok, false);
  assert.equal(checkUpdateObjective({ unknown: 1 }).ok, false);
  const ok = checkUpdateObjective({ state: "achieved", cadence: "daily" });
  assert.equal(ok.ok, true);
});

test("checkCreateKeyResult validates direction, start/target ordering, and weight", () => {
  const good = checkCreateKeyResult({ title: "90% first-pass acceptance", metricKind: "first_pass_rate", startValue: 50, targetValue: 90, unit: "%" });
  assert.equal(good.ok, true);

  assert.equal(checkCreateKeyResult({ title: "Equal", metricKind: "manual", startValue: 10, targetValue: 10 }).ok, false);
  assert.equal(checkCreateKeyResult({ title: "Wrong dir", metricKind: "manual", direction: "increase", startValue: 50, targetValue: 20 }).ok, false);
  assert.equal(checkCreateKeyResult({ title: "Decrease ok", metricKind: "manual", direction: "decrease", startValue: 50, targetValue: 20 }).ok, true);
  assert.equal(checkMeasureKeyResult({ value: 75.5 }).ok, true);
  assert.equal(checkMeasureKeyResult({ value: Number.NaN }).ok, false);
});

test("checkCreateProposal and checkDecideProposal enforce targets, deliverables and rejection reasons", () => {
  const prop = checkCreateProposal({
    title: "Audit handoff templates",
    goal: "Review recurring rework causes and publish a checklist.",
    rationale: "First-pass acceptance is below target.",
    target: { kind: "employee", employeeId: EMP },
    deliverables: [{ name: "checklist.md" }],
    acceptanceCriteria: ["Covers top 5 rework causes"],
  });
  assert.equal(prop.ok, true);

  assert.equal(checkCreateProposal({ title: "Bad", goal: "x", rationale: "y", target: { kind: "employee", employeeId: "not-uuid" } }).ok, false);
  assert.equal(checkDecideProposal({ decision: "accept" }).ok, true);
  assert.equal(checkDecideProposal({ decision: "reject" }).ok, false);
  assert.equal(checkDecideProposal({ decision: "reject", reason: "Not prioritized this quarter" }).ok, true);
});
