import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { contextOf, CONTEXT_LIMITS, labelOf, labelsOf, NO_LABELS, searchWords, tsQueryOf, type ContextFacts, type ContextLabels, type DepartmentFact } from "./context.js";
import { intentBlocks, planShapeProblem, readIntent, routeOf } from "./intent.js";
import { planProblems, type PlanFacts } from "./plan.js";
import { readAnswer } from "./proposal.js";

const labels: ContextLabels = {
  records: { R1: { id: "rec-1", title: "Q3 close", acceptedAt: "2026-10-02T10:00:00.000Z" } },
  missions: { M1: { id: "mis-1", title: "Launch plan", state: "open" } },
  departments: { D1: { id: "dep-fin", name: "Finance" }, D2: { id: "dep-eng", name: "Engineering" }, D3: { id: "dep-mkt", name: "Marketing" } },
  repositories: { G1: { request: { source: "github", id: "octo/app", branch: null }, fullName: "octo/app" } },
  work: { W1: { key: "item:00000000-0000-4000-8000-000000000001" }, W2: { key: "orbit:decision:00000000-0000-4000-8000-000000000002" } },
};

const block = (o: unknown): string => `\`\`\`orbit-intent\n${JSON.stringify(o)}\n\`\`\``;
const mission = (o: Record<string, unknown> = {}): string => `\`\`\`orbit-mission\n${JSON.stringify({ title: "Launch", goal: "Launch the product.", deliverables: ["launch.md"], ...o })}\n\`\`\``;

describe("what the CEO decided its answer is (intent.ts)", () => {
  test("no block, or one that does not read, is an answer only -- and says why it did not read", () => {
    assert.equal(readIntent(null, labels).kind, "DIRECT_ANSWER");
    const broken = readIntent("{not json", labels);
    assert.equal(broken.kind, "DIRECT_ANSWER");
    assert.match(broken.notes[0] ?? "", /did not read/);
    assert.match(readIntent(JSON.stringify({ intent: "TAKE_OVER_THE_COMPANY" }), labels).notes[0] ?? "", /not a decision the CEO can make/);
    assert.equal(readIntent(JSON.stringify({ intent: "clarification required", question: "Which quarter?" }), labels).question, "Which quarter?", "a kind is read whatever its case and spacing");
  });

  test("labels map to what the turn gave -- never to anything else -- and an unknown one is left out with a note", () => {
    const i = readIntent(JSON.stringify({ intent: "RETRIEVE_EXISTING_RECORD", records: ["[R1]", "R9", "r1"], missions: ["M1"] }), labels);
    assert.deepEqual(i.records, [{ label: "R1", id: "rec-1", title: "Q3 close", acceptedAt: "2026-10-02T10:00:00.000Z", href: "#/ceo/desk/records/rec-1" }]);
    assert.deepEqual(i.missions.map((m) => [m.label, m.href]), [["M1", "#/office/mission/mis-1"]]);
    assert.ok(i.notes.some((n) => /R9 is not a record the CEO was given/.test(n)));
    assert.equal(labelOf("D12", "D"), "D12");
    assert.equal(labelOf("D1", "R"), null, "a department's label never names a record");
    assert.equal(labelOf("../etc", "R"), null);
    assert.deepEqual(labelsOf("garbage"), NO_LABELS);
  });

  test("what waits for the owner is named by its key, never by a title; one the turn did not give is left out", () => {
    const i = readIntent(JSON.stringify({ intent: "DIRECT_ANSWER", work: ["W1", "[w2]", "W1", "W3"] }), labels);
    assert.deepEqual(i.work, [{ label: "W1", key: "item:00000000-0000-4000-8000-000000000001" }, { label: "W2", key: "orbit:decision:00000000-0000-4000-8000-000000000002" }]);
    assert.deepEqual(i.notes, ["W3 is not a part of your day the CEO was given: it was left out."]);
    assert.deepEqual(readIntent(JSON.stringify({ intent: "DIRECT_ANSWER", work: ["W1"] }), NO_LABELS).work, [], "without the owner's day there is nothing to name");
    assert.deepEqual(labelsOf({ records: {}, work: { W1: { key: "item:x" } } }).work, { W1: { key: "item:x" } });
  });

  test("a follow-up names the mission it follows; an operational change is a person's, on its page; the CEO cannot invent a kind of change", () => {
    const follow = readIntent(JSON.stringify({ intent: "FOLLOW_UP_EXISTING_MISSION", missions: [] }), labels);
    assert.match(follow.notes.join(" "), /did not name/);
    const action = readIntent(JSON.stringify({ intent: "OPERATIONAL_ACTION_PROPOSAL", action: { kind: "budget", summary: "Allow 4 runs at once." } }), labels);
    assert.deepEqual(action.action, { kind: "budget", summary: "Allow 4 runs at once.", page: "Settings → Compute & storage", href: "#/settings/compute" });
    const grant = readIntent(JSON.stringify({ intent: "OPERATIONAL_ACTION_PROPOSAL", action: { kind: "grant_myself_admin", summary: "x" } }), labels);
    assert.equal(grant.action, null);
    assert.match(grant.notes.join(" "), /not a change a person makes in Orbit/);
  });

  test("a plan must read as written: one department, or several -- each once, each with its own contribution and deliverable", () => {
    const dept = (d: string, contribution = `Work of ${d}`, deliverable = `${d}.md`) => ({ department: d, contribution, deliverable });
    const single = readIntent(JSON.stringify({ intent: "SINGLE_DEPARTMENT_MISSION", departments: [dept("D1")] }), labels);
    assert.equal(planShapeProblem(single), null);
    assert.deepEqual(routeOf(single), { kind: "department", departmentId: "dep-fin" });
    const multi = readIntent(JSON.stringify({ intent: "MULTI_DEPARTMENT_MISSION", departments: [dept("D1"), dept("D2")] }), labels);
    assert.equal(planShapeProblem(multi), null);
    assert.deepEqual(routeOf(multi), { kind: "ceo" }, "several departments: the CEO coordinates, held to them");
    assert.match(planShapeProblem(readIntent(JSON.stringify({ intent: "SINGLE_DEPARTMENT_MISSION", departments: [dept("D1"), dept("D2")] }), labels)) ?? "", /one department but named 2/);
    assert.match(planShapeProblem(readIntent(JSON.stringify({ intent: "MULTI_DEPARTMENT_MISSION", departments: [dept("D1")] }), labels)) ?? "", /several departments but named 1/);
    assert.match(planShapeProblem(readIntent(JSON.stringify({ intent: "MULTI_DEPARTMENT_MISSION", departments: [dept("D1"), dept("D1")] }), labels)) ?? "", /twice/);
    assert.match(planShapeProblem(readIntent(JSON.stringify({ intent: "MULTI_DEPARTMENT_MISSION", departments: [dept("D1"), dept("D2", "")] }), labels)) ?? "", /contributes and delivers/);
    assert.match(planShapeProblem(readIntent(JSON.stringify({ intent: "MULTI_DEPARTMENT_MISSION", departments: [dept("D1", "Same work", "a.md"), dept("D2", "same  WORK!", "b.md")] }), labels)) ?? "", /same contribution or deliverable/);
    assert.equal(routeOf(readIntent(JSON.stringify({ intent: "DIRECT_ANSWER" }), labels)), null, "no plan: nothing to give");
  });

  test("a question, a record or a mission already given makes no new mission, whatever block the answer holds", () => {
    for (const kind of ["DIRECT_ANSWER", "RETRIEVE_EXISTING_RECORD", "FOLLOW_UP_EXISTING_MISSION", "CLARIFICATION_REQUIRED", "OPERATIONAL_ACTION_PROPOSAL"]) {
      const r = readAnswer(`An answer.\n${mission()}\n${block({ intent: kind, records: ["R1"], missions: ["M1"] })}`, labels);
      assert.equal(r.proposal, null, kind);
      assert.equal(r.intent.kind, kind);
      assert.equal(r.text, "An answer.", "both blocks are taken out of the words shown");
    }
    const planned = readAnswer(`Two departments.\n${mission({ repositories: ["G1", "G7"] })}\n${block({ intent: "MULTI_DEPARTMENT_MISSION", departments: [{ department: "D1", contribution: "Cost it.", deliverable: "costs.md" }, { department: "D2", contribution: "Build it.", deliverable: "build.md" }] })}`, labels);
    assert.ok(planned.proposal !== null);
    assert.deepEqual(planned.proposal.repositories, [{ source: "github", id: "octo/app", branch: null }]);
    assert.ok(planned.intent.notes.some((n) => /G7 is not a repository/.test(n)));
    // Work found on Orbit Today is handed over from there: a mission written about it is not kept, whatever plan it has.
    const fromToday = readAnswer(`Engineering could do it.\n${mission()}\n${block({ intent: "SINGLE_DEPARTMENT_MISSION", work: ["W1"], departments: [{ department: "D2", contribution: "Fix it.", deliverable: "fix.md" }] })}`, labels);
    assert.deepEqual([fromToday.proposal, fromToday.intent.route, fromToday.intent.departments[0]?.name], [null, null, "Engineering"]);
    assert.match(fromToday.note ?? "", /Orbit Today, so the mission the CEO wrote was not kept/);
    const noMission = readAnswer(`Plan only.\n${block({ intent: "SINGLE_DEPARTMENT_MISSION", departments: [{ department: "D1", contribution: "x", deliverable: "y" }] })}`, labels);
    assert.match(noMission.note ?? "", /wrote no mission/);
    assert.deepEqual(intentBlocks("No block here.").last, null);
  });
});

describe("what a plan means against the company now (plan.ts)", () => {
  const facts = (o: Partial<PlanFacts> = {}): PlanFacts => ({
    departments: [
      { id: "dep-fin", name: "Finance", live: true, manager: "active", reads: ["github:octo/app"] },
      { id: "dep-eng", name: "Engineering", live: true, manager: "active", reads: [] },
    ],
    repositories: [],
    open: [],
    ...o,
  });

  test("a department gone, without a manager in office or with a suspended one blocks giving", () => {
    const p = planProblems("MULTI_DEPARTMENT_MISSION", { title: "Launch", goal: "Go." }, facts({ departments: [{ id: "a", name: "Gone", live: false, manager: "active", reads: [] }, { id: "b", name: "Legal", live: true, manager: null, reads: [] }, { id: "c", name: "Sales", live: true, manager: "suspended", reads: [] }] }));
    assert.deepEqual(p.map((x) => [x.code, x.blocking, x.departmentId]), [["department_gone", true, "a"], ["no_manager", true, "b"], ["appointment_suspended", true, "c"]]);
  });

  test("a repository must be registered, and readable where the work goes: by the one department -- or by at least one of several", () => {
    const repo = { request: { source: "github" as const, id: "octo/app", branch: null }, fullName: "octo/app" };
    assert.deepEqual(planProblems("MULTI_DEPARTMENT_MISSION", { title: "x", goal: "y" }, facts({ repositories: [repo] })), [], "Finance reads it");
    const single = planProblems("SINGLE_DEPARTMENT_MISSION", { title: "x", goal: "y" }, facts({ departments: [{ id: "dep-eng", name: "Engineering", live: true, manager: "active", reads: [] }], repositories: [repo] }));
    assert.deepEqual(single.map((x) => [x.code, x.blocking]), [["repository_not_readable", true]]);
    assert.match(single[0]?.message ?? "", /Engineering may not read octo\/app/);
    const unknown = planProblems("SINGLE_DEPARTMENT_MISSION", { title: "x", goal: "y" }, facts({ repositories: [{ request: { source: "azure", id: "p/r", branch: null }, fullName: null }] }));
    assert.equal(unknown[0]?.code, "repository_not_registered");
  });

  test("a mission still open with the same title or goal is the same work: said, never blocking -- the owner confirms", () => {
    const p = planProblems("SINGLE_DEPARTMENT_MISSION", { title: "Launch  plan!", goal: "Something else." }, facts({ departments: [], open: [{ id: "m-1", title: "launch plan", goal: "g" }, { id: "m-2", title: "Other", goal: "Something else" }, { id: "m-3", title: "Unrelated", goal: "No." }] }));
    assert.deepEqual(p.map((x) => [x.code, x.blocking, x.missionId]), [["duplicate_mission", false, "m-1"], ["duplicate_mission", false, "m-2"]]);
  });
});

describe("what the CEO is given to decide on (context.ts)", () => {
  const dept = (i: number, o: Partial<DepartmentFact> = {}): DepartmentFact => ({
    id: `dep-${i}`,
    name: `Dept ${i}`,
    responsibilities: "Books and payments.\nNothing else.",
    manager: { name: `Manager ${i}`, state: "Available", suspended: false },
    members: [{ name: "Binh", title: "Accountant", duties: "Closes the books", state: "Executing its work" }],
    access: [{ repository: "octo/app", mode: "READ_ONLY", branches: [] }],
    work: { open: 2, executing: 1, waiting: 0, reviews: 1 },
    performance: { completionRate: 0.8, firstPassAcceptanceRate: 0.5, onTimeRate: null, medianTurnaroundMs: 3 * 3_600_000, basis: "5 resolved assignments" },
    objectives: [{ title: "Close in 3 days", state: "active" }],
    records: 4,
    ...o,
  });
  const base: ContextFacts = { records: [], missions: [], departments: [], repositories: [], capacity: { running: 1, maxConcurrent: 2, waiting: 3, cpu: "1 vCPU of 4 vCPU", memory: "512 of 4096 MiB", reviews: 2, connections: [{ name: "Claude", usable: true }, { name: "Codex", usable: false }] } };

  test("each fact is one labelled line, bounded, and the labels map to ids the lines never show", () => {
    const c = contextOf({
      ...base,
      records: [{ id: "rec-1", title: "Q3 close", scope: "department", departmentName: "Finance", missionTitle: "Close Q3", producer: "Binh", acceptedAt: "2026-10-02T10:00:00.000Z", text: `Closed.\n\n${"x".repeat(2000)}` }],
      missions: [{ id: "mis-1", title: "Launch", state: "open", stage: "running", responsible: "An", at: "2026-12-01T00:00:00.000Z" }, { id: "mis-2", title: "Q3", state: "completed", stage: null, responsible: null, at: "2026-10-02T10:00:00.000Z" }],
      departments: [dept(1)],
      repositories: [{ id: "cat-1", source: "github", externalId: "octo/app", fullName: "octo/app", defaultBranch: "main", readers: ["Dept 1"], writers: [] }],
    });
    const r1 = c.sections.records[0] ?? "";
    assert.match(r1, /^R1: "Q3 close" -- Finance's record, accepted 2026-10-02 \(true as of then\)/);
    assert.ok(r1.length < CONTEXT_LIMITS.recordText + 300, "an excerpt is bounded");
    assert.ok(!r1.includes("\n"), "one fact, one line");
    assert.match(c.sections.missions[0] ?? "", /^M1: "Launch" -- open, running, with An/);
    assert.match(c.sections.missions[1] ?? "", /^M2: "Q3" -- completed 2026-10-02/);
    const d1 = c.sections.departments[0] ?? "";
    assert.match(d1, /^D1: Dept 1; responsible for: Books and payments\. Nothing else\.; manager Manager 1 \(Available\)/);
    assert.match(d1, /may read: octo\/app \(read-only\)/);
    assert.match(d1, /1 review\(s\) it owes/);
    assert.match(d1, /last 30 days: 80% completed, 50% accepted first time, median 3\.0 h/);
    assert.match(c.sections.repositories[0] ?? "", /^G1: github octo\/app \(default branch main\) -- readable by Dept 1; writable by no department/);
    assert.match(c.sections.capacity.join(" "), /1 of 2 runs at once, 3 waiting.*2 review\(s\) owed.*Claude usable; Codex not usable now/);
    for (const line of Object.values(c.sections).flat()) assert.ok(!/rec-1|mis-1|dep-1|cat-1/.test(line), `no id in "${line.slice(0, 40)}"`);
    assert.deepEqual(c.labels.records.R1, { id: "rec-1", title: "Q3 close", acceptedAt: "2026-10-02T10:00:00.000Z" });
    assert.deepEqual(c.labels.departments.D1, { id: "dep-1", name: "Dept 1" });
    assert.deepEqual(c.labels.repositories.G1, { request: { source: "github", id: "octo/app", branch: null }, fullName: "octo/app" });
  });

  test("the records are searched by the owner's words: letters and digits only, no operator, no function word, each once, bounded", () => {
    assert.deepEqual(searchWords(["What did the Q3 close say about payments?", "And the payments' audit?"]), ["close", "say", "payments", "audit"]);
    assert.deepEqual(searchWords(["a b of to", "!!! ???"]), [], "nothing to search by");
    // Whatever a query language reads as an operator is never a word: only the letters and digits around it are.
    assert.deepEqual(searchWords(["revenue & (cost | margin) <-> !churn:* 'x'"]), ["revenue", "cost", "margin", "churn"]);
    assert.deepEqual(searchWords(["Báo cáo doanh thu quý ba"]), ["báo", "cáo", "doanh", "thu", "quý"], "a word of any language");
    assert.equal(searchWords([Array.from({ length: 40 }, (_, i) => `word${i}`).join(" ")]).length, CONTEXT_LIMITS.words);
    assert.equal(searchWords([`${"z".repeat(41)} fine`]).join(" "), "fine", "nothing longer than a word");
    assert.equal(tsQueryOf([]), null);
    assert.equal(tsQueryOf(["q3x", "payments", "audit"]), "q3x | payments:* | audit:*", "any of them; a word of four letters or more as a prefix too");
  });

  test("the records stay within their byte budget, and departments within their count", () => {
    const many = Array.from({ length: 30 }, (_, i) => ({ id: `rec-${i}`, title: `Record ${i}`, scope: "company" as const, departmentName: null, missionTitle: "M", producer: "P", acceptedAt: "2026-10-02T10:00:00.000Z", text: "y".repeat(5000) }));
    const c = contextOf({ ...base, records: many, departments: Array.from({ length: 20 }, (_, i) => dept(i, { members: Array.from({ length: 30 }, (_, j) => ({ name: `P${j}`, title: "T", duties: "d".repeat(40), state: "Available" })) })) });
    assert.ok(c.sections.records.length <= CONTEXT_LIMITS.records);
    assert.ok(c.sections.records.join("").length <= CONTEXT_LIMITS.recordBytes);
    assert.equal(Object.keys(c.labels.records).length, c.sections.records.length, "a label for each line given, and only those");
    assert.equal(c.sections.departments.length, CONTEXT_LIMITS.departments);
    for (const d of c.sections.departments) assert.ok(d.length <= CONTEXT_LIMITS.departmentLine);
    assert.match(c.sections.departments[0] ?? "", /and 22 more/);
    assert.equal(contextOf({ ...base, departments: [dept(1, { manager: null })] }).sections.departments[0]?.includes("no manager in office (it takes no work)"), true);
  });
});
