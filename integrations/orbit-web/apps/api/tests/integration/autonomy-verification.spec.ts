// WHAT CAME OF WORK NOBODY HAD TO GIVE, LOOKED AT BEFORE ITS OWNER IS ASKED (0.9.1, ADR 0069), on the whole application and
// PostgreSQL:
//   - a result says how it meets each thing asked, and what shows that; what is missing is said while it can be mended, and what
//     is there is found by Orbit Web itself: nobody believes that it is done because its employee says so;
//   - what is wrong goes back to whoever did it, at most as often as it may and never twice for the same; what cannot be met, what
//     changed meanwhile and what nobody can mend is its owner's at once;
//   - a colleague who had no part in it checks it where its responsibility names one, and nobody's check decides anything;
//   - the checks of a pull request are those of the one commit it proposed;
//   - it stays within its employee's hours, minutes and the yes it was done under -- and its owner decides at any time.
import assert from "node:assert/strict";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import {
  noResources,
  type AutonomyOccurrenceDetail,
  type EventSourceWithSecret,
  type EvidenceKind,
  type MissionDetail,
  type RepositoryCatalogEntry,
  type ResponsibilityDocument,
  type ResponsibilityView,
  type WorkVerificationView,
} from "@orbit-web/contracts";
import { HCM } from "../../src/testing/acceptance-office.js";
import { A_CHECK, AutonomyOffice, criteriaOf, met } from "../../src/testing/autonomy-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import type { GitHubThread } from "../../src/testing/fake-github-work.js";
import type { ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, type Harness } from "../../src/testing/harness.js";
import { ofIssue } from "../../src/testing/provider-events.js";
import { ifMatch, ok } from "../../src/testing/today-kit.js";

const LIMITS = { concurrentRuns: 2, hourlyRuns: 60, dailyRuns: 200, dailyMinutes: 1440, retryAttempts: 2, revisionCycles: 2 };
// Nine in the morning of a day of October 2038 in Ho Chi Minh City (the 1st is a Friday; the 32nd is the 1st of November).
const at = (day: number, hour = 9): string => new Date(Date.UTC(2038, 9, day, 0, 0, 5) + (hour - 7) * 3_600_000).toISOString();
const DAYS = [4, 5, 6, 7, 8, 11, 12, 13, 14, 15, 18, 19, 20, 21, 22, 25, 26, 27, 28, 29, 32, 33, 34, 35, 36, 39, 40, 41, 42, 43];
const CRITERIA = ["Somebody can tell what happened", "It says what to do next"];
const PATCH = "diff --git a/README.md b/README.md\n--- a/README.md\n+++ b/README.md\n@@ -1 +1,2 @@\n # tools\n+It rounds.\n";
const SHOWN: EvidenceKind[] = ["deliverables", "criteria", "sources", "limits"];

interface Answer {
  text: string;
  isError: boolean;
}

describe("what came of work nobody had to give", () => {
  const office = new AutonomyOffice();
  const { an, github } = office;
  const tools = office.tools.there;
  let h: Harness;
  let hook: EventSourceWithSecret;
  let repository: RepositoryCatalogEntry;
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);

  // Tam looks into issues that have these words in their title, and has to show what came of it.
  const into = (words: string, over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
    document({
      name: words, objective: "Nothing there is left lying.", trigger: { kind: "event", events: ["github.issue_opened"] }, sources: [{ kind: "event_source", sourceId: hook.source.id, repositories: [repository.id] }],
      conditions: { all: [{ field: "title", op: "contains", value: words }] }, resources: { ...noResources(), repositories: [] }, limits: { startsPerDay: 50, minutesPerAttempt: 60, openResults: 20 },
      work: { instructions: `${words}, please.`, deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: CRITERIA }, verification: { by: "evidence", reviewerId: null, evidence: SHOWN }, ...over,
    });
  const checkedBy = (name: string, evidence: EvidenceKind[] = SHOWN): Pick<ResponsibilityDocument, "verification"> => ({ verification: { by: "employee", reviewerId: office.who[name] as string, evidence } });

  // Somebody opens an issue that is its business; what was begun for it.
  const opens = async (title: string): Promise<GitHubThread> => {
    const issue = github.work.issue(tools, title);
    await office.tells(hook, ofIssue("opened", issue));
    return issue;
  };
  let thread!: GitHubThread;
  const begins = async (r: ResponsibilityView, title: string): Promise<string> => {
    const before = (await office.begun(r.id)).length;
    thread = await opens(title);
    for (let i = 0; i < 6 && (await office.begun(r.id)).length === before; i += 1) await office.sweep();
    return (await office.begun(r.id)).at(-1) ?? assert.fail(`"${r.document.name}" began nothing for "${title}": ${JSON.stringify(await office.stands(r.id))}`);
  };
  // Handed in for the n-th time, and nobody at it any more.
  const handedIn = (missionId: string, n = 1): Promise<MissionDetail> =>
    eventually(() => office.mission(missionId), (m) => m.handoffs.length >= n && office.root(m).state === "AWAITING_ACCEPTANCE", 30_000);
  const looks = (missionId: string): Promise<WorkVerificationView> => an.b.get(`/api/autonomy/missions/${missionId}/verification`).then((r) => ok<WorkVerificationView>(r));
  const last = async (missionId: string): Promise<WorkVerificationView["results"][number]> => (await looks(missionId)).results[0] ?? assert.fail("nobody looked at it");
  // What its owner is asked about it.
  const asked = (missionId: string): Promise<{ kind: string; reason: string }[]> =>
    sql("SELECT kind, reason FROM workforce.decisions WHERE mission_id = $1 AND state = 'open' ORDER BY kind", [missionId]) as never;
  const came = async (missionId: string): Promise<unknown[]> => {
    const r = await last(missionId);
    return [r.handoffRevision, r.state, r.outcome, r.then?.to, r.then?.code];
  };
  // It says this each time it hands in, in this order; the last again for every time after.
  const says = (words: string, ...times: ((t: ToolCaller) => Promise<unknown>)[]): { prompts: string[] } => {
    const prompts: string[] = [];
    office.does.set(words, async (t) => {
      prompts.push(t.prompt);
      await (times[prompts.length - 1] ?? times.at(-1))?.(t);
    });
    return { prompts };
  };
  const isNot = (...n: number[]) => (t: ToolCaller): Promise<Answer> => office.shows(t, { criteria: criteriaOf(t).map((_, i) => (n.includes(i + 1) ? met(i + 1, { met: "no", how: `I did not get to it in attempt ${n.join("+")}.`, shown_by: [] }) : met(i + 1))) });

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.prefer(an.b, { timezone: HCM, remindersOn: false });
    [repository] = (await office.registers(tools)) as [RepositoryCatalogEntry];
    hook = await office.hook("GitHub", "github");
  });
  beforeEach(async () => {
    office.goTo(at(DAYS.shift() as number));
    for (const name of ["Tam", "Vy"]) await office.autonomous(name, { limits: LIMITS });
  });
  afterEach(() => office.clears());
  after(() => office.shut());

  // ---- what shows it -----------------------------------------------------------------------------------------------------------

  test("a result is looked at before its owner is asked about it, and then it says what was found", async () => {
    const r = await office.looksAfter("Tam", into("Rounding"));
    const missionId = await begins(r, "Rounding is off");
    const m = await handedIn(missionId);
    // Nobody is asked yet, and whoever opens it reads why.
    assert.deepEqual(await asked(missionId), []);
    assert.match(m.nextAction ?? "", /looks? for what shows/i);
    await office.sweep();
    const view = await looks(missionId);
    assert.deepEqual([view.by, view.evidence, view.sentBack], ["evidence", SHOWN, { made: 0, most: 2 }]);
    assert.deepEqual(await came(missionId), [1, "settled", "PASSED", "owner", "passed"]);
    const [result] = view.results;
    assert.deepEqual(result?.evidence.map((e) => [e.of, e.outcome]), SHOWN.map((k) => [k, "PASSED"]));
    assert.deepEqual(result?.criteria.map((c) => [c.n, c.criterion, c.said?.met, c.said?.shownBy.map((s) => [s.ref, s.there]), c.colleague]), CRITERIA.map((c, i) => [i + 1, c, "yes", [["file:summary.md", true]], null]));
    // Now its owner is asked, and told that nobody judged it.
    assert.deepEqual(await asked(missionId), [{ kind: "acceptance", reason: "Everything that was looked for was found. Nobody judged whether it is right." }]);
    // And what was found stands beside what was decided about the issue.
    const [o] = await office.activity(r.id);
    const detail = ok<AutonomyOccurrenceDetail>(await an.b.get(`/api/autonomy/occurrences/${o?.id}`));
    assert.deepEqual(detail.verification, view);
  });

  test("what it rests on is as old as when it was read, and what it says of a repository is of one commit", async () => {
    says("Freshness", (t) => office.shows(t, { claims: [{ text: "The README says nothing of it.", from: ["repository:acme/tools:README.md"] }, { text: "Somebody opened it.", from: ["input:request.json", "file:summary.md"] }] }));
    const r = await office.looksAfter("Tam", into("Freshness", { actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [repository.id] } }));
    const missionId = await begins(r, "Freshness of what was read");
    await handedIn(missionId);
    await office.sweep();
    const result = await last(missionId);
    const commit = office.tools.tip("trunk") ?? assert.fail("acme/tools has no trunk");
    const [readme, request, own] = result.claims.flatMap((c) => c.from);
    assert.deepEqual([readme?.there, readme?.words], [true, `README.md in acme/tools, as it was at ${commit.slice(0, 12)}`]);
    assert.deepEqual([request?.there, request?.words, own?.at], [true, "request.json, which it was given to read", null], "what it wrote itself is no older than it is");
    assert.deepEqual((await looks(missionId)).repositories, [{ repository: "acme/tools", branch: "trunk", revision: commit }], "and what it worked on is of that commit as well");
    const times = [readme?.at, request?.at].map((t) => t ?? assert.fail("nobody knows when it was read"));
    assert.equal(result.evidence.find((e) => e.of === "sources")?.asOf, [...times].sort()[0]);
    assert.deepEqual(result.evidence.filter((e) => e.of !== "sources").map((e) => e.asOf), [null, null, null]);
    const [run] = await sql("SELECT started_at, ended_at FROM workforce.runs r JOIN workforce.assignments a ON a.id = r.assignment_id WHERE a.mission_id = $1", [missionId]);
    assert.ok(times.every((t) => Math.abs(Date.parse(t) - Date.parse(String(run?.started_at))) < 60_000), JSON.stringify([times, run]));
  });

  test("what is missing, or named and not there, is said while it can be mended", async () => {
    const said: Answer[] = [];
    says("Door", async (t) => {
      said.push(await office.shows(t, { criteria: [met(1)] }));
      said.push(await office.shows(t, { criteria: [met(1, { shown_by: ["file:other.md"] }), met(2, { shown_by: ["command:3"] })] }));
      said.push(await office.shows(t, { criteria: [met(1), met(2)], claims: [{ text: "Freight is off by a cent." }] }));
      said.push(await office.shows(t, { criteria: [met(1), met(2, { met: "no", how: "Nobody knows yet.", shown_by: [] })] }));
    });
    const r = await office.looksAfter("Tam", into("Door"));
    const missionId = await begins(r, "Door squeaks");
    await handedIn(missionId);
    assert.deepEqual(said.map((s) => s.isError), [true, true, true, false], JSON.stringify(said));
    assert.match(said[0]?.text ?? "", /criterion 2/);
    assert.match(said[1]?.text ?? "", /file:other\.md/);
    assert.match(said[1]?.text ?? "", /command:3/);
    assert.match(said[2]?.text ?? "", /Freight is off by a cent/);
  });

  // ---- what goes back ------------------------------------------------------------------------------------------------------------

  test("what is not met goes back to whoever did it, at most twice, and then it is its owner's", async () => {
    const { prompts } = says("Freight", isNot(1, 2), isNot(2), isNot(1));
    const r = await office.looksAfter("Tam", into("Freight"));
    const missionId = await begins(r, "Freight is off");
    await handedIn(missionId);
    await office.sweep();
    await handedIn(missionId, 2);
    assert.deepEqual(await asked(missionId), []);
    assert.equal(prompts.length, 2);
    // It is told what to mend, which hand-in that was, what was found and what is left for it.
    for (const words of [/your hand-in 1 \(your attempt 1\)/, /the first of at most 2 times/, /criterion 1 \("Somebody can tell what happened"\)/, /criterion 2/, /You have about \d+ minutes left today/, /What was found:/]) assert.match(prompts[1] ?? "", words);
    await office.sweep();
    await handedIn(missionId, 3);
    await office.sweep();
    assert.deepEqual(await came(missionId), [3, "settled", "PARTIAL", "owner", "revisions_spent"]);
    const view = await looks(missionId);
    assert.deepEqual([view.sentBack, view.results.map((x) => [x.handoffRevision, x.then?.code])], [{ made: 2, most: 2 }, [[3, "revisions_spent"], [2, "sent_back"], [1, "sent_back"]]]);
    const [decision, ...more] = await asked(missionId);
    assert.deepEqual([decision?.kind, more], ["acceptance", []]);
    assert.match(decision?.reason ?? "", /It went back to its employee by itself 2 times, as often as it may\./);
    // Nobody is at it any more.
    await office.sweep();
    assert.equal(prompts.length, 3);
  });

  test("the same again is not tried once more", async () => {
    const { prompts } = says("Again", isNot(2), isNot(2));
    const r = await office.looksAfter("Tam", into("Again"));
    const missionId = await begins(r, "Again and again");
    await handedIn(missionId);
    await office.sweep();
    await handedIn(missionId, 2);
    await office.sweep();
    assert.deepEqual([...(await came(missionId)).slice(0, 2), ...(await came(missionId)).slice(3)], [2, "settled", "owner", "same_again"]);
    assert.equal(prompts.length, 2);
  });

  test("what cannot be met as things are is its owner's at once; what they ask for begins the count anew", async () => {
    const cannot = (t: ToolCaller): Promise<Answer> => office.shows(t, { criteria: [met(1), met(2, { met: "cannot", how: "The two things asked for rule each other out.", shown_by: [] })] });
    const { prompts } = says("Conflict", isNot(1), cannot, isNot(1), isNot(2), isNot(1));
    const r = await office.looksAfter("Tam", into("Conflict"));
    const missionId = await begins(r, "Conflict of interests");
    await handedIn(missionId);
    await office.sweep();
    await handedIn(missionId, 2);
    await office.sweep();
    assert.deepEqual((await came(missionId)).slice(3), ["owner", "cannot"]);
    // Its owner settles it.
    const m = await office.mission(missionId);
    const root = office.root(m);
    ok(await an.b.send("POST", `/api/assignments/${root.id}/request-revision`, { handoffDigest: m.handoffs.find((x) => x.status === "submitted")?.digest, criteria: "Leave the second one." }, ifMatch(root.version)));
    for (const n of [3, 4, 5]) {
      await handedIn(missionId, n);
      await office.sweep();
    }
    // It went back twice more by itself: what a person asked for is not one of those.
    const view = await looks(missionId);
    assert.deepEqual(view.results.map((x) => x.then?.code), ["revisions_spent", "sent_back", "sent_back", "cannot", "sent_back"]);
    assert.equal(prompts.length, 5);
  });

  test("what was closed meanwhile is its owner's, whatever it says of itself", async () => {
    for (const evidence of [SHOWN, [...SHOWN, "revision" as const]]) {
      const words = `Closed ${evidence.length}`;
      const r = await office.looksAfter("Tam", into(words, { verification: { by: "evidence", reviewerId: null, evidence } }));
      const missionId = await begins(r, `${words} too soon`);
      await handedIn(missionId);
      github.work.close(thread);
      await office.tells(hook, ofIssue("closed", thread));
      await office.sweep();
      assert.deepEqual([...(await came(missionId)).slice(0, 2), ...(await came(missionId)).slice(3)], [1, "settled", "owner", "moved_on"]);
      assert.match((await asked(missionId))[0]?.reason ?? "", /What it is about, "Closed \d too soon", is not so any more/);
    }
  });

  // ---- a colleague ---------------------------------------------------------------------------------------------------------------

  describe("a colleague who had no part in it", () => {
    const checksOf = (missionId: string): Promise<{ id: string; state: string; title: string; employee: string; apart: boolean }[]> =>
      sql(
        `SELECT m.id, a.state, m.title, e.name AS employee, a.apart FROM workforce.missions m
           JOIN workforce.assignments a ON a.mission_id = m.id AND a.parent_id IS NULL JOIN workforce.employees e ON e.id = a.employee_id
          WHERE m.origin_kind = 'check' AND m.origin_ref = $1 ORDER BY m.created_at`, [missionId],
      ) as never;
    const checked = (missionId: string, n: number): Promise<unknown> => eventually(() => checksOf(missionId), (all) => all.filter((c) => c.state === "COMPLETED").length >= n, 30_000);

    test("checks it, and its owner is asked once they said what they think of it", async () => {
      const r = await office.looksAfter("Tam", into("Invoices", checkedBy("Vy")));
      const missionId = await begins(r, "Invoices are late");
      await handedIn(missionId);
      await office.sweep();
      // Vy has it: nobody else is asked about it yet, nor about what Vy is at.
      const [check] = await checksOf(missionId);
      assert.deepEqual([check?.employee, check?.apart, check?.title], ["Vy", true, `Check of ${(await office.mission(missionId)).title}`]);
      assert.equal((await last(missionId)).state, "with_colleague");
      assert.deepEqual(await asked(missionId), []);
      await checked(missionId, 1);
      await office.sweep();
      assert.deepEqual(await came(missionId), [1, "settled", "PASSED", "owner", "passed"]);
      assert.deepEqual(await asked(missionId), [{ kind: "acceptance", reason: "Everything that was looked for was found. Vy, who had no part in it, finds every criterion met." }]);
      const result = await last(missionId);
      assert.deepEqual(result.criteria.map((c) => c.colleague), [1, 2].map(() => ({ met: "yes", why: "I opened it, and it is." })));
      assert.deepEqual([result.colleague?.name, result.colleague?.missionId, result.colleague?.summary], ["Vy", check?.id, "I looked at all of it."]);
      // What Vy found is no result anybody has to take, and none that is kept as the company's.
      assert.deepEqual(await asked(String(check?.id)), []);
      assert.equal((await office.mission(String(check?.id))).state, "completed");
      await office.delivered();
      assert.deepEqual(await sql("SELECT title FROM records.documents WHERE mission_id = $1", [String(check?.id)]), []);
    });

    test("is given the result and what was found of it, and sends back what is not met", async () => {
      const given: Record<string, string> = {};
      let n = 0;
      office.does.set(A_CHECK, async (t) => {
        n += 1;
        for (const path of ["/input/request.json", "/input/result-to-check-summary.md", "/input/result-to-check-summary-2.md"]) given[path] = (await t.call("read_file", { path })).text;
        given.prompt ??= t.prompt;
        if (n === 1) await office.finds(t, { 2: { met: "no", why: "It stops before the next step." } }, ["Say who has to do what next"]);
        else await office.finds(t);
      });
      const { prompts } = says("Returns", (t) => office.shows(t, {}, `Attempt ${prompts.length}.\n`));
      const r = await office.looksAfter("Tam", into("Returns", checkedBy("Vy")));
      const missionId = await begins(r, "Returns pile up");
      await handedIn(missionId);
      await office.sweep();
      await checked(missionId, 1);
      await office.sweep();
      await handedIn(missionId, 2);
      assert.match(given["/input/request.json"] ?? "", /Returns pile up/);
      assert.match(given["/input/result-to-check-summary.md"] ?? "", /Shown by, as it says: file:summary\.md/);
      assert.equal(given["/input/result-to-check-summary-2.md"], "Attempt 1.\n");
      assert.match(given.prompt ?? "", /result-to-check-summary-2\.md -- what Tam handed in of "Returns: acme\/tools#\d+" \(revision 1\): its summary\.md/);
      assert.deepEqual(await asked(missionId), []);
      // Tam reads what Vy asks for.
      assert.match(prompts[1] ?? "", /criterion 2 \("It says what to do next"\) is not met, says Vy, who checked it: It stops before the next step\./);
      assert.match(prompts[1] ?? "", /Vy asks for this to change: Say who has to do what next/);
      // And Vy looks at what came of that.
      await office.sweep();
      await checked(missionId, 2);
      await office.sweep();
      assert.deepEqual(await came(missionId), [2, "settled", "PASSED", "owner", "passed"]);
      assert.match(given["/input/request.json"] ?? "", /Say who has to do what next/);
    });

    test("writes nowhere, whatever the work it checks may", async () => {
      office.connects();
      await office.sets("Tam", { mode: "governed_external" });
      await office.sets("Vy", { mode: "governed_external" });
      const tried: Answer[] = [];
      office.does.set(A_CHECK, async (t) => {
        tried.push(await t.call("github_create_pull_request", { repository: "acme/tools", headBranch: "orbit/by-who-checks", title: "Mine", body: "Mine.", patch: PATCH }));
        tried.push(await t.call("read_file", { path: "/input/request.json" }));
        await office.finds(t);
      });
      const writes = { actions: ["workspace.execute", "repository.read", "connector.write"], resources: { ...noResources(), repositories: [repository.id] } } satisfies Partial<ResponsibilityDocument>;
      const r = await office.looksAfter("Tam", into("Customs", { ...writes, ...checkedBy("Vy") }));
      const missionId = await begins(r, "Customs are slow");
      await handedIn(missionId);
      await office.sweep();
      await checked(missionId, 1);
      assert.deepEqual(tried.map((a) => a.isError), [true, false], JSON.stringify(tried));
      assert.equal(office.pulls.length, 0);
    });

    test("is somebody else than who had a part in it: otherwise nobody checks it, and its owner is told", async () => {
      await office.autonomous("Mai", { limits: LIMITS });
      office.does.set("Stocktake", async (t) => {
        if (!t.prompt.includes("The parts you gave your team")) await t.call("delegate", { parts: [{ key: "a", employee: "Vy", title: "Count", goal: "Count what is there.", deliverables: ["count.md"] }] });
        else if ((await t.call("review_unit", { part: "a", decision: "accept" })).isError === false) await office.shows(t);
      });
      office.does.set("Count what is there", (t) => office.handsIn(t, "count.md"));
      const team = { actions: ["workspace.execute", "work.delegate"], resources: { ...noResources(), departments: [office.dept.Engineering as string] } } satisfies Partial<ResponsibilityDocument>;
      const r = await office.looksAfter("Mai", into("Stocktake", { ...team, ...checkedBy("Vy") }));
      const missionId = await begins(r, "Stocktake is due");
      await handedIn(missionId);
      await office.sweep();
      assert.deepEqual(await came(missionId), [1, "settled", "BLOCKED", "owner", "no_reviewer"]);
      assert.match((await asked(missionId))[0]?.reason ?? "", /No colleague was asked to check it\. Vy had a part in it, and nobody checks their own work\./);
      assert.deepEqual(await checksOf(missionId), []);
      await office.switches("Mai", "disable");
    });

    test("may read what it rests on: otherwise it is not switched on with them, and they are not asked once they may not any more", async () => {
      const reads: Partial<ResponsibilityDocument> = { ...checkedBy("Vy"), actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [repository.id] } };
      await office.may("Vy", "repository", repository.id, "NO_ACCESS");
      const r = await office.drafted("Tam", into("Secrets", reads));
      const refused = await office.act(r.id, "enable", { digest: r.digest, expiresInDays: null });
      assert.deepEqual([refused.status, (refused.body as { error: { code: string } }).error.code], [422, "responsibility_not_ready"]);
      const { problems } = (refused.body as { error: { details: { problems: { at: string; code: string; words: string }[] } } }).error.details;
      assert.deepEqual(problems.map((p) => [p.at, p.code]), [["verification.reviewerId", "reviewer_cannot_read"]]);
      assert.match(problems[0]?.words ?? "", /Vy/);
      assert.match(problems[0]?.words ?? "", /acme\/tools/);
      await office.may("Vy", "repository", repository.id, "INHERIT");
      await office.enabled(r.id);
      const go = office.heldBack("Secrets");
      const missionId = await begins(r, "Secrets in the log");
      await office.may("Vy", "repository", repository.id, "NO_ACCESS");
      go();
      await handedIn(missionId);
      await office.sweep();
      assert.deepEqual(await came(missionId), [1, "settled", "BLOCKED", "owner", "no_reviewer"]);
      assert.match((await asked(missionId))[0]?.reason ?? "", /No colleague was asked to check it\. Vy may not read what it rests on: acme\/tools/);
      assert.deepEqual(await checksOf(missionId), []);
      await office.may("Vy", "repository", repository.id, "INHERIT");
    });

    test("who does not come to an end with it is asked again a few times, and then its owner is told", async () => {
      // (Whoever checks it does nothing by themselves otherwise: this is somebody's work all the same.)
      await office.switches("Vy", "disable");
      office.does.set(A_CHECK, () => Promise.resolve());
      const r = await office.looksAfter("Tam", into("Silence", checkedBy("Vy")));
      const missionId = await begins(r, "Silence on the line");
      await handedIn(missionId);
      await office.sweep();
      for (let n = 1; n <= LIMITS.retryAttempts + 1; n += 1) {
        await eventually(() => checksOf(missionId), (all) => all.length === n && all.at(-1)?.state === "BLOCKED", 30_000);
        await office.sweep();
        office.later(6);
        await office.sweep();
      }
      assert.deepEqual(await came(missionId), [1, "settled", "BLOCKED", "owner", "no_reviewer"]);
      assert.match((await asked(missionId))[0]?.reason ?? "", /Vy's check of it did not come to an end: /);
      assert.deepEqual((await checksOf(missionId)).map((c) => c.state), ["CANCELLED", "CANCELLED", "CANCELLED"]);
      // Nothing of that waits for anybody.
      for (const c of await checksOf(missionId)) assert.deepEqual(await asked(c.id), []);
    });

    test("has nothing to do any more once its owner decided; what was taken is one record, and nobody else is given it", async () => {
      const go = office.heldBack(A_CHECK);
      const r = await office.looksAfter("Tam", into("Meanwhile", checkedBy("Vy")));
      const missionId = await begins(r, "Meanwhile it waits");
      await handedIn(missionId);
      await office.sweep();
      await eventually(() => checksOf(missionId), ([c]) => c?.state === "RUNNING", 30_000);
      await office.accepts(missionId);
      await office.sweep();
      assert.deepEqual(await came(missionId), [1, "let_go", null, undefined, undefined]);
      go();
      await eventually(() => checksOf(missionId), ([c]) => c?.state === "CANCELLED", 30_000);
      await office.sweep();
      assert.deepEqual(await asked(missionId), []);
      assert.equal((await office.mission(missionId)).state, "completed");
      // (One for the company, and one for the department it was done in.)
      const records = await sql("SELECT d.scope, e.name FROM records.documents d JOIN workforce.assignments a ON a.id = d.assignment_id JOIN workforce.employees e ON e.id = a.employee_id WHERE d.mission_id = $1 ORDER BY d.scope", [missionId]);
      assert.deepEqual(records, ["company", "department"].map((scope) => ({ scope, name: "Tam" })));
      const given = await sql("SELECT DISTINCT e.name FROM workforce.attempt_inputs i JOIN workforce.runs r ON r.id = i.run_id JOIN workforce.assignments a ON a.id = r.assignment_id JOIN workforce.missions m ON m.id = a.mission_id JOIN workforce.employees e ON e.id = a.employee_id WHERE i.name LIKE 'result-to-check-%' AND m.origin_ref = $1", [missionId]);
      assert.deepEqual(given, [{ name: "Vy" }]);
    });

    test("is asked once, by however many servers there are, and goes on by itself after a restart", async () => {
      const go = office.heldBack(A_CHECK);
      const r = await office.looksAfter("Tam", into("Restart", checkedBy("Vy")));
      const missionId = await begins(r, "Restart the press");
      await handedIn(missionId);
      const other = await office.beside();
      for (let i = 0; i < 3; i += 1) await office.sweep(h, other);
      await other.close(true);
      assert.equal((await checksOf(missionId)).length, 1);
      await eventually(() => checksOf(missionId), ([c]) => c?.state === "RUNNING", 30_000);
      h = await office.again();
      go();
      // (It writes nowhere: what a stop cut off is done once more without anybody saying so.)
      await checked(missionId, 1);
      await office.sweep();
      assert.deepEqual(await came(missionId), [1, "settled", "PASSED", "owner", "passed"]);
      assert.deepEqual([(await asked(missionId)).length, (await checksOf(missionId)).length], [1, 1]);
    });
  });

  // ---- what it proposes ------------------------------------------------------------------------------------------------------------

  describe("a change it proposes", () => {
    const ci = github.actions.workflow(tools, "CI");
    const PROPOSES = (): Partial<ResponsibilityDocument> => ({
      actions: ["workspace.execute", "repository.read", "connector.write"], resources: { ...noResources(), repositories: [repository.id] }, verification: { by: "evidence", reviewerId: null, evidence: ["criteria", "checks"] },
    });
    const proposals: Answer[] = [];
    const proposes = async (t: ToolCaller): Promise<Answer> => {
      proposals.push(await t.call("github_create_pull_request", { repository: "acme/tools", headBranch: `orbit/rounds-${proposals.length + 1}`, title: "Round before adding", body: "It rounds.", patch: PATCH.replace("It rounds.", `It rounds, ${proposals.length + 1}.`) }));
      return office.shows(t);
    };
    beforeEach(async () => {
      office.connects();
      await office.sets("Tam", { mode: "governed_external" });
    });
    const runsOn = (n: number): ReturnType<typeof github.actions.starts> => {
      const { head } = (office.pulls[n] as (typeof office.pulls)[number]).pull;
      return github.actions.starts(ci, "push", { sha: head.sha, branch: head.ref });
    };

    test("is what its own runs say of exactly that commit: what fails goes back, and what goes well is its owner's", async () => {
      const { prompts } = says("Mending", proposes, proposes);
      const r = await office.looksAfter("Tam", into("Mending", PROPOSES()));
      const missionId = await begins(r, "Mending the rounding");
      await handedIn(missionId);
      assert.equal(office.pulls.length, 1, JSON.stringify(proposals));
      await office.sweep();
      // Nothing ran yet: that is waited for, and nobody is asked about it.
      assert.equal((await last(missionId)).state, "looking");
      const first = runsOn(0);
      github.actions.isAt(first, "test");
      office.later(7);
      await office.sweep();
      assert.deepEqual([(await last(missionId)).state, await asked(missionId)], ["looking", []]);
      github.actions.fails(first, "test", "npm test", "✖ rounds freight to whole cents (1.84ms)", "  AssertionError [ERR_ASSERTION]: 1250.5 !== 1251");
      office.later(16);
      await office.sweep();
      await handedIn(missionId, 2);
      assert.match(prompts[1] ?? "", /on acme\/tools#\d+ at [0-9a-f]{12}, test failed: .*rounds freight to whole cents/);
      assert.match(prompts[1] ?? "", /put what mends it on a branch of its own, and propose that/);
      assert.equal(office.pulls.length, 2, JSON.stringify(proposals));
      // The runs of the first say nothing of the second.
      office.later(2);
      await office.sweep();
      assert.deepEqual([(await last(missionId)).handoffRevision, (await last(missionId)).state], [2, "looking"]);
      github.actions.passes(runsOn(1), "test");
      office.later(16);
      await office.sweep();
      assert.deepEqual(await came(missionId), [2, "settled", "PASSED", "owner", "passed"]);
      const commit = office.pulls[1]?.pull.head.sha.slice(0, 12);
      const checks = (await last(missionId)).evidence.find((e) => e.of === "checks");
      assert.deepEqual([checks?.words, checks?.details.length, checks?.details.every((d) => d.includes(`at ${commit}`))], ["Everything that ran on what it proposes went well.", 1, true]);
      // Which change that is, and which files it touches: of each hand-in its own.
      const { results } = await looks(missionId);
      assert.deepEqual(results.map((x) => x.proposed.map((p) => [p.where, p.branch, p.commit, p.files])), [1, 0].map((n) => {
        const { number, pull } = office.pulls[n] as (typeof office.pulls)[number];
        return [[`acme/tools#${number}`, pull.head.ref, pull.head.sha, ["README.md"]]];
      }));
      // (No ticket is closed and nothing is merged by any of it.)
      assert.ok(office.pulls.every((p) => p.open && p.pull.mergedAt === null));
    });

    test("waits while it waits for approval, and is not asked for again once that was refused", async () => {
      const undo = await office.policy(an.b, "connector.write", "require_approval");
      try {
        const { prompts } = says("Approval", proposes);
        const made = office.pulls.length;
        const r = await office.looksAfter("Tam", into("Approval", PROPOSES()));
        const missionId = await begins(r, "Approval is needed");
        await handedIn(missionId);
        await office.sweep();
        assert.deepEqual([(await last(missionId)).state, await asked(missionId)], ["looking", []]);
        const [approval] = await sql("SELECT id FROM governance.approvals WHERE action = 'connector.write' AND state = 'pending'");
        ok(await office.decides(String(approval?.id), "reject"));
        office.later(16);
        await office.sweep();
        assert.deepEqual(await came(missionId), [1, "settled", "BLOCKED", "owner", "not_to_be_had"]);
        assert.match((await asked(missionId))[0]?.reason ?? "", /What it wants to propose was not approved, so nothing could run on it\./);
        assert.deepEqual([prompts.length, office.pulls.length], [1, made]);
      } finally {
        await undo();
      }
    });
  });

  // ---- within what ---------------------------------------------------------------------------------------------------------------------

  describe("it goes back", () => {
    test("in its employee's hours; what is right is its owner's whenever it is", async () => {
      const day = new Date(office.now()).getUTCDate();
      const { prompts } = says("Evening", isNot(1), (t) => office.shows(t));
      const r = await office.looksAfter("Tam", into("Evening"));
      office.goTo(at(day, 17.9));
      const missionId = await begins(r, "Evening shift");
      await handedIn(missionId);
      office.goTo(at(day, 18.2));
      await office.sweep();
      assert.deepEqual([(await last(missionId)).state, await asked(missionId), prompts.length], ["looking", [], 1]);
      // (It is not looked at every few seconds all night.)
      const [row] = await sql("SELECT due_at FROM autonomy.verifications WHERE mission_id = $1", [missionId]);
      assert.match(String(row?.due_at), /T01:00:0\d/);
      const next = DAYS.shift() as number;
      office.goTo(at(next, 8.1));
      await office.sweep();
      await handedIn(missionId, 2);
      // At night again: what it came to is said all the same.
      office.goTo(at(next, 22));
      await office.sweep();
      assert.deepEqual(await came(missionId), [2, "settled", "PASSED", "owner", "passed"]);
    });

    const ENDED: [string, string, (r: ResponsibilityView) => Promise<unknown>, () => Promise<unknown>][] = [
      ["Switched off", "not_at_work", () => office.switches("Tam", "disable"), () => Promise.resolve()],
      ["Taken back", "no_grant", (r) => office.acts(r.id, "disable"), () => Promise.resolve()],
      ["Emergency", "not_at_work", () => sql("INSERT INTO autonomy.stops (account_id, stopped_at, stopped_by, reason, updated_at, version) VALUES ($1, now(), 'user:an', 'Stop.', now(), 1)", [an.b.accountId]), () => sql("DELETE FROM autonomy.stops")],
      ["Forbidden", "no_grant", async () => (unpublish = await office.policy(an.b, "autonomy.execute", "deny")), () => unpublish()],
    ];
    let unpublish: () => Promise<unknown> = () => Promise.resolve();

    test("not where there are no minutes left today for more of its own work", async () => {
      let go = (): void => undefined;
      const held = new Promise<void>((resolve) => (go = resolve));
      const { prompts } = says("Spent", async (t) => {
        await held;
        await isNot(1)(t);
      });
      const r = await office.looksAfter("Tam", into("Spent"));
      const missionId = await begins(r, "Spent at noon");
      // (Something else of its own goes on then, and has all morning.)
      office.heldBack("Longer");
      const longer = await begins(await office.looksAfter("Tam", into("Longer")), "Longer than thought");
      go();
      await handedIn(missionId);
      await office.rootWhen(longer, "RUNNING");
      await office.sets("Tam", { limits: { ...LIMITS, dailyMinutes: 30 } });
      await office.sweep();
      assert.deepEqual([...(await came(missionId)).slice(0, 2), ...(await came(missionId)).slice(3)], [1, "settled", "owner", "no_minutes"]);
      assert.match((await asked(missionId))[0]?.reason ?? "", /It has 0 left of the 30 minutes of today for work nobody gave/);
      assert.equal(prompts.length, 1);
    });

    for (const [words, code, ends, undo] of ENDED) {
      test(`not where its own work may not go on (${code}: ${words.toLowerCase()})`, async () => {
        const { prompts } = says(words, isNot(1));
        const r = await office.looksAfter("Tam", into(words));
        const missionId = await begins(r, `${words} at noon`);
        await handedIn(missionId);
        try {
          await ends(r);
          await office.sweep();
          assert.deepEqual([...(await came(missionId)).slice(0, 2), ...(await came(missionId)).slice(3)], [1, "settled", "owner", code]);
          assert.deepEqual([(await asked(missionId)).length, prompts.length], [1, 1]);
        } finally {
          await undo();
        }
      });
    }
  });

  test("while somebody paused it nobody looks at it, and then it is looked at again", async () => {
    const r = await office.looksAfter("Tam", into("Pause"));
    const missionId = await begins(r, "Pause for a moment");
    await handedIn(missionId);
    const moves = async (verb: string, body: unknown): Promise<void> => {
      const root = office.root(await office.mission(missionId));
      ok(await an.b.send("POST", `/api/assignments/${root.id}/${verb}`, body, ifMatch(root.version)));
    };
    await moves("pause", { reason: "Not now" });
    await office.sweep();
    assert.deepEqual([(await looks(missionId)).results, await asked(missionId)], [[], []]);
    await moves("resume", {});
    await office.sweep();
    assert.deepEqual(await came(missionId), [1, "settled", "PASSED", "owner", "passed"]);
  });
});
