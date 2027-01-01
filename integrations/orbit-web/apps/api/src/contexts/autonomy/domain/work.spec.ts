import assert from "node:assert/strict";
import { test } from "node:test";
import { checkCreateMission, noResources, RESPONSIBILITY_LIMITS, WORKFORCE_LIMITS, type ResponsibilityDocument } from "@orbit-web/contracts";
import { reasonOf, REASONS, type ReasonCode } from "./reasons.js";
import { workOf } from "./work.js";

const document: ResponsibilityDocument = {
  name: "Prepare a daily report", description: "For whoever asks.", objective: "Everybody knows where things stand.", kind: "report", trigger: { kind: "manual" }, sources: [], workTypes: [], conditions: { all: [] }, triage: { ai: false, question: "" },
  work: { instructions: "Say what was done.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Every open question is named"] },
  actions: ["workspace.execute"], resources: noResources(), verification: { by: "nobody", reviewerId: null, evidence: [] }, limits: { startsPerDay: 5, minutesPerAttempt: 60, openResults: 3 }, askBeforeStart: false,
  escalation: { to: "owner", afterHours: 24 }, notify: { findings: true, problems: true }, priority: 3, critical: false, independent: false, expiry: { at: null, afterStarts: null },
};
const TAM = "00000000-0000-4000-8000-000000000001";

test("its work is a mission for its own employee, said in its own words, and one no mission's check refuses", () => {
  const repositories = [{ source: "github" as const, id: "acme/tools", branch: null }];
  const m = workOf(TAM, document, repositories);
  assert.deepEqual([m.title, m.goal, m.target, m.whenBusy, m.priority], ["Prepare a daily report", "Everybody knows where things stand.\n\nSay what was done.", { kind: "employee", employeeId: TAM }, "reject", 3]);
  assert.deepEqual([m.deliverables, m.acceptanceCriteria, m.repositories], [document.work.deliverables, document.work.acceptanceCriteria, repositories]);
  assert.equal(checkCreateMission(m).ok, true);
});

test("the longest of everything it may say still fits a mission", () => {
  const of = (n: number): string => "x".repeat(n);
  const m = workOf(TAM, { ...document, name: of(RESPONSIBILITY_LIMITS.nameLength), objective: of(RESPONSIBILITY_LIMITS.objectiveLength), work: { ...document.work, instructions: of(4_000) } }, []);
  assert.ok(m.goal.length <= WORKFORCE_LIMITS.goalLength && (m.title ?? "").length <= WORKFORCE_LIMITS.titleLength);
  assert.equal(checkCreateMission(m).ok, true);
});

test("why something came to what it came to is one of a closed list, in a sentence, never longer than is kept", () => {
  for (const code of Object.keys(REASONS) as ReasonCode[]) assert.match(REASONS[code], /^[A-Z].*\.$/, code);
  assert.deepEqual(reasonOf("declined"), { code: "declined", words: REASONS.declined });
  assert.equal(reasonOf("start_failed", "x".repeat(900)).words.length, 500);
});
