// TECHNICAL WORK THAT NOBODY HAD TO GIVE (0.9.1, ADR 0069), on the whole application and PostgreSQL:
//   - a run that fails is looked into once, whichever commit or branch it fails at next; what was tried is told to whoever
//     tries again, and after as many tries as there may be a person looks at it -- it is not tried for ever;
//   - what an employee found out about an issue becomes a requirement when its owner says so, once; that is accepted and given
//     to the Software Factory as any other, and its change goes the Factory's way: verified, proposed, approved, checked at
//     its own commit, accepted -- and none of these says another;
//   - nobody begins what the Factory was given, or a rule of its owner's is going to have reviewed;
//   - no ticket is closed, nothing is merged and nothing is deployed by any of it.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, afterEach, before, beforeEach, describe, test } from "node:test";
import {
  noResources,
  PREPARED_REQUIREMENT,
  PREPARED_REQUIREMENT_FORM,
  type AutonomyChainView,
  type AutonomyOccurrenceDetail,
  type AutonomyOccurrenceView,
  type EventSourceWithSecret,
  type FactoryDeliveryStep,
  type FactoryRequirementView,
  type FactoryTransferResult,
  type PullReviewsView,
  type RepositoryCatalogEntry,
  type ResponsibilityDocument,
  type ResponsibilityEvent,
  type ResponsibilityKind,
  type ResponsibilityView,
  type TriggerRuleView,
} from "@orbit-web/contracts";
import { HCM } from "../../src/testing/acceptance-office.js";
import { AutonomyOffice } from "../../src/testing/autonomy-office.js";
import { document } from "../../src/testing/autonomy-rows.js";
import { ofProject, type Engineer } from "../../src/testing/factory-office.js";
import type { GitHubPullThread } from "../../src/testing/fake-github-work.js";
import type { ToolCaller } from "../../src/testing/fake-sandbox.js";
import type { Harness, Reply } from "../../src/testing/harness.js";
import { ofBuild, ofIssue, ofPull, ofWorkflow } from "../../src/testing/provider-events.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";
import { AzureAuthService } from "../../src/modules/azure-auth/azure-auth.service.js";

const LIMITS = { concurrentRuns: 2, hourlyRuns: 60, dailyRuns: 200, dailyMinutes: 1440, retryAttempts: 3, revisionCycles: 1 };
// Nine in the morning of a day of July 2038 in Ho Chi Minh City (the 1st is a Thursday).
const at = (day: number): string => new Date(Date.UTC(2038, 6, day, 2, 0, 5)).toISOString();
const DAYS = [5, 7, 9, 13, 15, 19, 21, 23, 27];
const sha = (c: string): string => c.repeat(40);
const once = (): Record<string, string> => ({ "idempotency-key": `t-${randomUUID()}` });

interface Answer {
  text: string;
  isError: boolean;
}

describe("technical work nobody had to give", () => {
  const office = new AutonomyOffice();
  const { an, cara, github } = office;
  const tools = office.tools.there;
  const factory = office.onGitHub;
  let h: Harness;
  let hook: EventSourceWithSecret;
  let repositoryId = "";
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => h.sql(q, params as never);

  const called = (words: string): Pick<ResponsibilityDocument, "conditions"> => ({ conditions: { all: [{ field: "title", op: "contains", value: words }] } });
  // Somebody does this about what GitHub tells of acme/tools. (`words`: what its work is known by.)
  const does = (kind: ResponsibilityKind, words: string, event: ResponsibilityEvent, over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
    document({
      name: words, objective: "Nothing there is left lying.", kind, trigger: { kind: "event", events: [event] }, sources: [{ kind: "event_source", sourceId: hook.source.id, repositories: [repositoryId] }], workTypes: [],
      actions: ["workspace.execute", "repository.read"], resources: { ...noResources(), repositories: [repositoryId] }, limits: { startsPerDay: 50, minutesPerAttempt: 60, openResults: 20 },
      work: { instructions: `${words}, please.`, deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, ...over,
    });

  const found = async (r: ResponsibilityView): Promise<AutonomyOccurrenceView[]> => (await office.activity(r.id)).filter((o) => o.reason?.code !== "not_matching").reverse();
  const last = async (r: ResponsibilityView): Promise<AutonomyOccurrenceView> => (await found(r)).at(-1) ?? assert.fail(`"${r.document.name}" found nothing`);
  const stands = (o: AutonomyOccurrenceView): unknown[] => [o.state, o.decision, o.reason?.code, o.began];
  const chainOf = async (o: AutonomyOccurrenceView): Promise<AutonomyChainView> => ok<AutonomyOccurrenceDetail>(await an.b.get(`/api/autonomy/occurrences/${o.id}`)).chain;
  // Looked at, and looked at again: an employee's turn takes one thing.
  const sweeps = async (times = 2): Promise<void> => {
    for (let i = 0; i < times; i += 1) await office.sweep();
  };
  // The work that was begun on the last thing it found, once it is handed in; and then taken.
  const begins = async (r: ResponsibilityView): Promise<string> => {
    await sweeps();
    const o = await last(r);
    assert.deepEqual(stands(o), ["LINKED", "CREATE_NEW_WORK", "started", true], JSON.stringify(o.reason));
    return o.missionId as string;
  };
  const taken = async (missionId: string): Promise<void> => {
    await office.accepts(missionId);
    await office.delivered();
  };
  const input = async (missionId: string): Promise<Record<string, unknown>> => (((await office.request(missionId)) as { found: Record<string, unknown>[] }).found[0] as { facts: Record<string, unknown> }).facts;

  before(async () => {
    h = await office.begins();
    await office.staffed();
    await office.prefer(an.b, { timezone: HCM, remindersOn: false });
    await office.factoryOfAn();
    repositoryId = factory.repositoryId;
    hook = await office.hook("GitHub", "github");
    office.goTo(at(1));
    await office.watches(an, [office.repo(tools)], [office.project(office.fabrikam, office.fiber)]);
    await office.reads();
  });
  beforeEach(async () => {
    office.goTo(at(DAYS.shift() as number));
    await office.reads();
    for (const name of ["Tam", "Vy"]) await office.autonomous(name, { limits: LIMITS });
  });
  afterEach(() => office.clears());
  after(() => office.shut());

  // ---- a run that fails ------------------------------------------------------------------------------------------------------

  const ROUNDING = ["✖ rounds freight to whole cents (1.84ms)", "  AssertionError [ERR_ASSERTION]: 1250.5 !== 1251", "      at freight.test.mjs:12:3"];

  describe("a run that fails", () => {
    const ci = github.actions.workflow(tools, "CI");
    const runs = async (of: { sha: string; branch?: string; says?: string[] }): Promise<void> => {
      const branch = of.branch ?? "release";
      const run = github.actions.starts(ci, "push", { sha: of.sha, branch });
      if (of.says === undefined) github.actions.ends(run, "success");
      else github.actions.fails(run, "test", "Run npm test", ...of.says);
      office.later(1);
      await office.tells(hook, ofWorkflow(tools, { id: run.id, workflow: ci.id, name: "CI", conclusion: of.says === undefined ? "success" : "failure", sha: of.sha, branch, at: office.now() }));
    };

    test("is looked into once, whichever branch it fails on next; tried again it is told what was tried; and then a person looks (A103, A104)", async () => {
      const r = await office.looksAfter("Tam", does("investigate", "Look into what fails", "github.workflow_failed"));
      await office.sweep();
      const go = office.heldBack("Look into what fails");
      await runs({ sha: sha("a"), says: ROUNDING });
      const first = await begins(r);
      const facts = await input(first);
      assert.match(String(facts.failed), /rounds freight to whole cents.*1250\.5 !== 1251/s, "its employee is told what went wrong, as it said so itself");
      assert.deepEqual([facts.commit, facts.attempt], [sha("a"), undefined]);

      // The same on another branch, while somebody is at it: that is the same failure, and nobody else looks into it.
      await runs({ sha: sha("b"), branch: "feature/labels", says: ROUNDING.map((l) => l.replace("1.84", "2.07")) });
      await sweeps();
      const same = await last(r);
      assert.deepEqual([...stands(same), same.missionId], ["LINKED", "JOIN_EXISTING_WORK", "joined", false, first]);
      assert.match(String(same.reason?.words), /at work on the same failure already/);
      go();
      await taken(first);

      // It was worked on, and fails just the same: whoever tries again knows what was tried.
      office.does.clear();
      await runs({ sha: sha("c"), says: ROUNDING });
      const second = await begins(r);
      const again = await input(second);
      assert.deepEqual([again.attempt, again.attempts, again.commit], [2, 2, sha("c")]);
      await office.rootWhen(second, "AWAITING_ACCEPTANCE");
      assert.match(office.prompts.at(-1) as string, /what you handed in about the same before: "Look into what fails/);
      await taken(second);

      // And that was as often as it may be by itself.
      await runs({ sha: sha("d"), says: ROUNDING });
      await sweeps();
      const over = await last(r);
      assert.deepEqual([over.state, over.reason?.code, over.failure, over.began], ["BLOCKED", "same_failure", "HUMAN_DECISION", false]);
      assert.match(String(over.reason?.words), /fails just the same after 2 pieces of work on it/);
      assert.deepEqual((await chainOf(over)).failure?.attempt, 1);
      const begun = await office.begun(r.id);
      for (let n = 0; n < 3; n += 1) {
        office.later(61);
        await office.sweep();
      }
      assert.deepEqual(await office.begun(r.id), begun, "nobody tries it for ever");

      // Another failure there is another thing.
      await runs({ sha: sha("e"), branch: "feature/maps", says: ["✖ draws a map (3.10ms)", "  TypeError: canvas is not a function"] });
      const other = await begins(r);
      assert.match(String((await input(other)).failed), /draws a map.*canvas is not a function/s);
      assert.equal((await input(other)).attempt, undefined);
      await taken(other);

      // A person has it tried once more; and it is, once.
      const now = (await found(r)).find((o) => o.id === over.id) as AutonomyOccurrenceView;
      ok(await an.b.send("POST", `/api/autonomy/occurrences/${over.id}/resume`, {}, ifMatch(now.version)));
      await sweeps();
      const went = (await found(r)).find((o) => o.id === over.id) as AutonomyOccurrenceView;
      assert.deepEqual(stands(went), ["LINKED", "CREATE_NEW_WORK", "started", true], JSON.stringify(went.reason));
      assert.deepEqual([(await input(went.missionId as string)).attempt, (await chainOf(went)).failure?.attempt], [3, 3]);
      await taken(went.missionId as string);

      // What nobody mended here passes one day: then there is nothing left to ask.
      await runs({ sha: sha("f"), says: ROUNDING });
      await sweeps();
      const waits = await last(r);
      assert.equal(waits.reason?.code, "same_failure");
      await runs({ sha: sha("9") });
      office.later(61);
      await sweeps();
      const passed = (await found(r)).find((o) => o.id === waits.id) as AutonomyOccurrenceView;
      assert.deepEqual(stands(passed), ["NO_ACTION", "NO_ACTION", "no_longer_so", false]);
    });

    test("one whose failure nobody can read is looked into all the same, and is the same as no other", async () => {
      const r = await office.looksAfter("Vy", does("investigate", "See why it fails", "github.workflow_failed"));
      await office.sweep();
      github.fault(/^GET api\.github\.com\/repos\/acme\/tools\/actions\/runs\/\d+\/jobs/, { status: 502, body: { message: "Bad gateway" } }, 20);
      for (const [n, branch] of ["feature/one", "feature/two"].entries()) {
        await runs({ sha: sha(String(n + 1)), branch, says: ["✖ adds up (0.20ms)", "  AssertionError [ERR_ASSERTION]: 3 !== 4"] });
        const missionId = await begins(r);
        assert.deepEqual([(await input(missionId)).failed, (await chainOf(await last(r))).failure], [undefined, null]);
        await taken(missionId);
      }
      github.clearFaults();
      assert.equal((await office.begun(r.id)).length, 2);
    });

    test("so is a build at Azure DevOps", async () => {
      const { web, azure, fabrikam, fiber } = office;
      web.git.commit(web.base, { "README.md": "# Web\n" });
      web.install();
      web.signIn(h);
      await h.app.get(AzureAuthService).connection(true);
      const there = ok<RepositoryCatalogEntry>(await an.b.send("POST", "/api/company/repositories", web.registered), 201);
      const builds = await office.hook("Azure DevOps", "azure_devops");
      const r = await office.looksAfter("Vy", does("investigate", "See why it does not build", "azure.build_failed", { sources: [{ kind: "event_source", sourceId: builds.source.id, repositories: [there.id] }], resources: { ...noResources(), repositories: [there.id] } }));
      await office.sweep();
      const check = web.check("CI", "azure-pipelines.yml");
      const repository = fiber.repositories.find((x) => x.name === "Web") ?? assert.fail("no repository");
      const fails = async (branch: string, ...says: string[]): Promise<void> => {
        const commit = web.git.commit(branch, { "app.ts": `export const on = "${branch}";\n` }, "A change", web.git.tip(web.base) ?? undefined);
        const run = web.starts(check, { branch });
        web.fails(run, ...says);
        office.later(1);
        await office.tells(builds, ofBuild(fabrikam, fiber, repository, { id: Number(run), definition: { id: Number(check.workflowId), name: "CI" }, result: "failed", sha: commit, branch, by: an.az, at: office.now() }));
        await sweeps();
      };
      const go = office.heldBack("See why it does not build");
      await fails("feature/one", "src/app.ts(4,1): error TS2322: Type 'string' is not assignable to type 'number'.");
      const first = await last(r);
      assert.deepEqual(stands(first), ["LINKED", "CREATE_NEW_WORK", "started", true], JSON.stringify(first.reason));
      assert.match(String((await input(first.missionId as string)).failed), /error TS2322/);
      await fails("feature/two", "src/app.ts(4,1): error TS2322: Type 'string' is not assignable to type 'number'.");
      const second = await last(r);
      assert.deepEqual([...stands(second), second.missionId], ["LINKED", "JOIN_EXISTING_WORK", "joined", false, first.missionId]);
      go();
      await taken(first.missionId as string);
      assert.deepEqual(azure.writes().map((x) => `${x.method} ${x.url.pathname}`), [], "and nothing was written there");
    });
  });

  // ---- an issue, from what was found out about it to a delivery -----------------------------------------------------------------

  const PREPARED = {
    objective: "Freight for international orders is rounded to whole cents, as the tariff says.",
    acceptanceCriteria: [{ id: "AC-1", description: "1250.5 cents are charged as 1251" }],
    constraints: ["What was invoiced already stays as it is."],
    risks: ["The same rounding is used for returns."],
  };
  const fromResult = (body: Record<string, unknown>): Promise<Reply> => an.b.send("POST", "/api/factory/requirements/from-result", body);
  // Writes its files and hands them in; what the tool says.
  const hands = async (t: ToolCaller, files: Record<string, string>): Promise<Answer> => {
    for (const [name, content] of Object.entries(files)) await t.call("write_file", { path: `/output/${name}`, content });
    return t.call("submit_handoff", { summary: "Found what it is.", claims: [{ text: "It is in freight.mjs.", basis: "brief" }] });
  };

  test("an issue that is somebody's is looked into, becomes a requirement and then the Factory's, and is delivered; each of them is said by whoever it is to say it (A101, A105, A107, A109, A110)", async () => {
    const check = factory.place.check("CI", ".github/workflows/verify.yml");
    const project = await factory.binding({ requiredWorkflows: [factory.requires(check)] }, "Freight");
    const r = await office.looksAfter("Tam", does("investigate", "Look into assigned bugs", "github.issue_assigned", {
      conditions: { all: [{ field: "assignees", op: "contains", value: an.gh.login }] },
      work: { instructions: "Look into assigned bugs, please.", deliverables: [{ name: "root-cause.md", required: true }, { name: PREPARED_REQUIREMENT, required: false }], acceptanceCriteria: ["Somebody can tell what is wrong"] },
    }));
    const mends = await office.looksAfter("Vy", does("maintenance", "Mend small things", "github.issue_labelled", called("Incorrect rounding")));
    await office.sweep();

    const answers: Answer[] = [];
    office.does.set("Look into assigned bugs", async (t) => {
      const files = { "root-cause.md": "# It rounds half a cent down\n" };
      answers.push(await hands(t, { ...files, [PREPARED_REQUIREMENT]: JSON.stringify({ ...PREPARED, projectBindingId: project.id, acceptanceCriteria: [] }) }));
      answers.push(await hands(t, { [PREPARED_REQUIREMENT]: JSON.stringify(PREPARED) }));
    });
    const issue = github.work.issue(tools, "Incorrect rounding when calculating international freight.", { by: cara, assignees: [an.gh] });
    const told = async (action: string, labels: string[] = []): Promise<void> => void (await office.tells(hook, ofIssue(action, issue, { labels })));
    await told("opened");
    await told("assigned");
    const missionId = await begins(r);
    await office.rootWhen(missionId, "AWAITING_ACCEPTANCE");
    assert.ok((office.prompts.at(-1) as string).includes(PREPARED_REQUIREMENT_FORM), "its employee is told what a requirement looks like");
    assert.equal(answers[0]?.isError, true);
    assert.match(answers[0]?.text as string, /^Cannot hand in "requirement\.json": projectBindingId is not one of its fields; acceptanceCriteria must contain 1\.\.50/);
    assert.equal(answers[1]?.isError, false, answers[1]?.text);
    const o = await last(r);
    const chain = (): Promise<AutonomyChainView> => chainOf(o);
    assert.deepEqual([(await chain()).work?.state, (await chain()).requirement, (await chain()).order, (await chain()).there?.open], ["handed_in", null, null, true]);

    // What was found out is a requirement once its owner took the result, and said so: one.
    assert.equal(codeOf(await fromResult({ missionId })), "result_not_accepted");
    await taken(missionId);
    assert.deepEqual((await chain()).requirement, { id: null, state: "prepared" });
    const drafts = await Promise.all([fromResult({ missionId }), fromResult({ missionId })]);
    assert.deepEqual(drafts.map((x) => x.status).sort(), [201, 409], JSON.stringify(drafts.map((x) => x.body)));
    const requirement = ok<FactoryRequirementView>(drafts.find((x) => x.status === 201) as Reply, 201);
    const refused = drafts.find((x) => x.status === 409) as Reply;
    assert.deepEqual([codeOf(refused), (refused.body as { error: { details: unknown } }).error.details], ["already_drafted", { requirementId: requirement.id }]);
    const { current } = requirement;
    assert.deepEqual([requirement.state, current.objective, current.acceptanceCriteria, current.constraints, current.risks, current.exclusions], ["draft", PREPARED.objective, PREPARED.acceptanceCriteria, PREPARED.constraints, PREPARED.risks, []]);
    const [handoff] = await sql("SELECT h.digest FROM workforce.handoffs h JOIN workforce.assignments a ON a.id = h.assignment_id WHERE a.mission_id = $1", [missionId]);
    assert.deepEqual([current.sourceMissionIds, current.handoffHashes, current.sourceRecordIds.length > 0, current.projectBindingId], [[missionId], [handoff?.digest], true, project.id], "and it says what it is from");
    assert.deepEqual(await sql("SELECT (SELECT count(*)::int FROM factory.orders) AS orders, (SELECT count(*)::int FROM workforce.missions WHERE state = 'open') AS missions"), [{ orders: 0, missions: 0 }], "a draft is work for nobody");

    // Whoever would mend it by themselves leaves it to what its owner is about to have built.
    await told("labeled", ["bug"]);
    await sweeps();
    assert.deepEqual(stands(await last(mends)), ["DEFERRED", "DEFER", "asked_already", false]);

    // Accepted it is a requirement, and given to the Factory once.
    const accepted = ok<FactoryRequirementView>(await an.b.send("POST", `/api/factory/requirements/${requirement.id}/accept`, { revisionId: requirement.revisionId, digest: requirement.digest }, ifMatch(requirement.version)));
    assert.deepEqual([(await chain()).requirement, (await chain()).order], [{ id: requirement.id, state: "accepted" }, null]);
    const ready = await factory.readiness();
    const body = { revisionId: accepted.revisionId, requirementDigest: accepted.digest, deliveryTarget: "PR_VERIFIED", ...ofProject(project), expectedAssignee: { employeeId: ready.employeeId, appointmentId: ready.appointmentId, appointmentRevision: ready.slotRevision } };
    const given = await Promise.all([1, 2].map(() => an.b.send("POST", `/api/factory/requirements/${requirement.id}/transfer`, body, { ...once(), ...ifMatch(accepted.version) })));
    assert.deepEqual(given.map((x) => x.status < 300).sort(), [false, true], JSON.stringify(given.map((x) => x.body)));
    const { order } = given.find((x) => x.status < 300)?.body as FactoryTransferResult;
    const fae: Engineer = await factory.takes(order);
    office.later(16);
    await office.sweep();
    const left = await last(mends);
    assert.deepEqual([...stands(left), left.missionId], ["LINKED", "LINK_EXISTING_WORK", "linked", false, order.missionId]);

    // From here on it goes the Factory's way, and each step is its own.
    const steps = async (): Promise<Partial<Record<FactoryDeliveryStep, string>>> => Object.fromEntries(((await chain()).order?.steps ?? []).map((s) => [s.step, s.state]));
    const at_ = async (...names: FactoryDeliveryStep[]): Promise<unknown[]> => {
      const now = await steps();
      return names.map((n) => now[n]);
    };
    assert.deepEqual([(await chain()).order?.id, (await chain()).order?.missionId, ...(await at_("verification", "pull_request", "checks", "acceptance"))], [order.id, order.missionId, "under_way", "not_yet", "not_yet", "not_yet"]);
    const change = await fae.verified("fix/freight", { "total.mjs": "export const total = (lines) => lines.reduce((a, b) => a + b, 0);\n" });
    assert.deepEqual(await at_("verification", "pull_request", "checks", "acceptance"), ["done", "not_yet", "not_yet", "not_yet"]);
    assert.equal((await fae.propose({ body: "Rounds freight to whole cents. Refs #1" })).isError, false);
    assert.deepEqual([...(await at_("approval", "pull_request")), office.tools.pulls().length], ["yours", "not_yet", 0], "it waits for An's yes");
    ok(await factory.approve((await factory.pull(order.id)).approvalId));
    const pull = await factory.pullWhen(order.id, (p) => p.status === "opened");
    assert.deepEqual([pull.tree, ...(await at_("approval", "pull_request", "checks", "acceptance"))], [change.tree, "done", "done", "under_way", "not_yet"]);
    const run = office.tools.starts(check, { branch: "fix/freight" });
    office.tools.ends(run, "passed");
    office.later(1);
    ok(await factory.look(pull.intentId));
    await factory.checksWhen(order.id, (c) => c.status === "passed");
    assert.deepEqual([(await factory.checks(order.id)).commit, ...(await at_("checks", "acceptance"))], [pull.headCommit, "done", "not_yet"], "green at the very commit that was verified");
    assert.equal((await fae.handsIn()).isError, false);
    assert.deepEqual(await at_("acceptance", "record"), ["yours", "not_yet"]);
    ok(await factory.accept(order.id));
    await office.delivered();
    assert.deepEqual(await at_("acceptance", "record", "release"), ["done", "done", "not_needed"]);

    // And nothing else came of it: nobody closed the issue, merged the change or put it anywhere, and it is on record once.
    const done = await chain();
    assert.deepEqual([done.order?.pullRequest?.state, done.there?.open, issue.open, office.tools.pulls().map((p) => p.open)], ["open", true, true, [true]]);
    assert.deepEqual(github.writes().filter((x) => /\/issues\//.test(x.url.pathname)), []);
    assert.deepEqual(await sql("SELECT count(*)::int AS n FROM records.documents WHERE mission_id = $1 AND scope = 'company'", [order.missionId]), [{ n: 1 }]);
    assert.deepEqual(await sql("SELECT count(*)::int AS n FROM factory.release_records"), [{ n: 0 }]);
    // Whoever looks into assigned bugs has nothing left to do about it, and whoever mends them neither.
    for (const [responsibility, n] of [[r, 1], [mends, 0]] as const) assert.equal((await office.begun(responsibility.id)).filter((id) => id !== order.missionId).length, n);
    await office.record(an);
  });

  test("a result that says no requirement drafts none: nothing in it, something else in it, or nobody's", async () => {
    const gives = async (title: string, files: Record<string, string>): Promise<string> => {
      office.does.set(title, async (t) => void (await hands(t, files)));
      const id = await office.gives("Vy", title, title, Object.keys(files));
      await taken(id);
      return id;
    };
    const plain = await gives("Count the parcels", { "summary.md": "Seven.\n" });
    const other = await gives("Count the letters", { [PREPARED_REQUIREMENT]: JSON.stringify({ ...PREPARED, deliveryTarget: "PRODUCTION_VERIFIED" }) });
    assert.equal(codeOf(await fromResult({ missionId: plain })), "no_prepared_requirement");
    const unfit = await fromResult({ missionId: other });
    assert.deepEqual([unfit.status, codeOf(unfit), (unfit.body as { error: { details: { problems: string[] } } }).error.details.problems], [422, "prepared_requirement_unfit", ["deliveryTarget is not one of its fields"]], "what a person gave is theirs to hand in as it is, and no requirement");
    assert.equal(codeOf(await fromResult({ missionId: randomUUID() })), "not_found");
    assert.equal(codeOf(await office.bao.b.send("POST", "/api/factory/requirements/from-result", { missionId: plain })), "not_found", "another account's is nobody's here");
    // (What it was given is in no project by itself: then its owner says which, or none.)
    const good = await gives("Count the stamps", { [PREPARED_REQUIREMENT]: JSON.stringify(PREPARED) });
    assert.equal(codeOf(await fromResult({ missionId: good, projectBindingId: randomUUID() })), "not_found");
    assert.equal(ok<FactoryRequirementView>(await fromResult({ missionId: good }), 201).current.projectBindingId, null);
  });

  // ---- a review a rule is going to have prepared ----------------------------------------------------------------------------------

  test("a review one of its owner's rules has prepared is the rule's; where no rule will, an employee reviews it by themselves (A102)", async () => {
    const review = { repositoryIds: [repositoryId], waitHours: 2, baseBranches: [], drafts: false, forks: false, commands: false, run: { cpuMillis: 500, memoryMiB: 1024, timeoutMinutes: 30 } };
    const made = ok<TriggerRuleView>(await an.b.send("POST", "/api/pull-reviews/rules", { name: "Reviews that wait", departmentId: office.dept.Engineering, employeeId: office.who.Tam, review, limits: { missionsPerHour: null, missionsPerDay: null, openMissions: null } }), 201);
    ok(await an.b.send("PATCH", `/api/automation/rules/${made.id}`, { state: "enabled" }, ifMatch(made.version)));
    office.does.set("draft of a review of one pull request", async (t) => office.handsIn(t, "review.json", JSON.stringify({ summary: "Parcels are counted once.", findings: [], read: ["count.mjs"], unverified: [] })));
    const r = await office.looksAfter("Vy", does("review", "Review what is asked for", "github.review_requested"));
    await office.sweep();
    const { git } = office.tools;
    const trunk = git.tip("trunk") ?? undefined;
    const asks = async (title: string, branch: string, of = an.gh): Promise<GitHubPullThread> => {
      const head = git.commit(branch, { "count.mjs": `export const of = "${branch}";\n` }, title, trunk);
      const pull = github.work.pullRequest(tools, title, { by: cara, reviewers: [of], head, base: "trunk" });
      await office.tells(hook, ofPull("review_requested", pull));
      await sweeps();
      return pull;
    };
    const begun = async (title: string): Promise<AutonomyOccurrenceView> => {
      await sweeps();
      return (await found(r)).find((o) => o.title === title) as AutonomyOccurrenceView;
    };
    const reviews = async (title: string): Promise<PullReviewsView["reviews"]> => ok<PullReviewsView>(await an.b.get(`/api/pull-reviews?item=${(await office.on(an, title)).key}`)).reviews;
    const waits = ["DEFERRED", "DEFER", "asked_already", false];

    await asks("Parcels are counted once", "change/count");
    assert.deepEqual(stands(await last(r)), waits, "whether it is An's to review is not known yet, and is in a moment");
    await office.after(16);
    await sweeps();
    assert.deepEqual([stands(await last(r)), await reviews("Parcels are counted once")], [waits, []], "it is, and the rule takes it when it has waited two hours");
    await office.after(106);
    await sweeps();
    const [prepared] = await reviews("Parcels are counted once");
    const mine = await last(r);
    assert.deepEqual([mine.began, mine.missionId, prepared?.mission === null], [false, prepared?.mission?.id, false], JSON.stringify([mine.state, mine.reason, prepared?.state]));
    assert.ok(["LINKED", "NO_ACTION"].includes(mine.state), mine.state);
    assert.equal((await reviews("Parcels are counted once")).length, 1, "one draft of this version");

    // What is asked of somebody else no rule of An's is about; and one that may start nothing any more keeps nobody waiting.
    await asks("Parcels are measured once", "change/measure", github.person("tam-at-acme"));
    assert.deepEqual(stands(await last(r)), waits);
    await office.after(16);
    assert.deepEqual(stands(await begun("Parcels are measured once")), ["LINKED", "CREATE_NEW_WORK", "started", true]);
    ok(await an.b.send("POST", `/api/automation/grants/${made.document.grantId}/revoke`, { reason: "Not any more." }));
    await asks("Parcels are weighed once", "change/weigh");
    await office.after(16);
    assert.deepEqual(stands(await begun("Parcels are weighed once")), ["LINKED", "CREATE_NEW_WORK", "started", true]);
  });
});
