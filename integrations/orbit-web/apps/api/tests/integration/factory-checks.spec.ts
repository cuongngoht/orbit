// A DELIVERY IS WHAT ITS TARGET SAYS, OR IT IS NOT ACCEPTED (ADR 0067 F8): the same tests on GitHub Actions and on Azure
// Pipelines. A real repository stands behind the provider; what runs on its changes is started and ended by the test, as
// the provider would, and Orbit Web only ever reads it.
//
// One thing holds throughout: a green check counts for what it ran on, and for nothing else -- whoever says so.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import { after, afterEach, before, describe, test } from "node:test";
import pg from "pg";
import {
  TODAY_GROUPS,
  type DeliveryTarget,
  type EventSourceWithSecret,
  type FactoryChecksReview,
  type FactoryCheckView,
  type FactoryEffectView,
  type ProjectBindingConfig,
  type ProjectBindingView,
  type ProjectRequiredWorkflow,
  type RepositoryWorkflowsView,
  type TodayBoard,
  type TodayGroup,
} from "@orbit-web/contracts";
import { EXTERNAL_EFFECT_DRIVER, type DriverExecuteOutcome, type DriverReadbackOutcome, type ExternalEffectDriver } from "../../src/contexts/factory/application/effect-driver.port.js";
import { FactoryOrchestratorService } from "../../src/contexts/factory/application/factory-orchestrator.service.js";
import { ProviderEffectDriver } from "../../src/contexts/factory/infrastructure/provider-effect.driver.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { DomainError } from "../../src/contexts/shared/domain.js";
import { FactoryOffice, InAzureRepos, OnGitHub, type CheckThere, type Engineer, type Place } from "../../src/testing/factory-office.js";
import { eventually, type Harness, type Reply } from "../../src/testing/harness.js";
import { codeOf, ok } from "../../src/testing/today-kit.js";

const PLACES: [string, Parameters<FactoryOffice["open"]>[0]][] = [
  ["on GitHub", (kit) => new OnGitHub(kit)],
  ["in Azure Repos", (kit) => new InAzureRepos(kit)],
];

// What opens pull requests here is what does so on every installation. A merge and a deployment, which nothing on one
// carries out yet, are the test's own.
class Carrying implements ExternalEffectDriver {
  sent = 0;
  sends: () => DriverExecuteOutcome = () => assert.fail("nothing was to be sent");
  finds: () => DriverReadbackOutcome = () => ({ outcome: "not_found" });

  constructor(private readonly office: FactoryOffice) {}

  private get pulls(): ProviderEffectDriver {
    return this.office.h.app.get(ProviderEffectDriver);
  }

  serves = (operation: string): boolean => operation === "pull_request";
  checkPreconditions: ExternalEffectDriver["checkPreconditions"] = async (p, step) => (this.serves(p.operationKind) ? this.pulls.checkPreconditions(p, step) : { ok: true });
  prepare: ExternalEffectDriver["prepare"] = (p, step) => this.pulls.prepare(p, step);
  readback: ExternalEffectDriver["readback"] = async (input) => (this.serves(input.proposal.operationKind) ? this.pulls.readback(input) : this.finds());

  executeEffect: ExternalEffectDriver["executeEffect"] = async (input) => {
    if (this.serves(input.proposal.operationKind)) return this.pulls.executeEffect(input);
    this.sent += 1;
    return this.sends();
  };
}

// A pull request that is open of a change that was verified.
interface Delivery {
  readonly fae: Engineer;
  readonly orderId: string;
  readonly project: ProjectBindingView;
  readonly branch: string;
  readonly change: Awaited<ReturnType<Engineer["verified"]>>;
  readonly number: number;
  readonly url: string;
  readonly head: string;
}

// Something that was proposed to be done out there, and waits for its approval.
interface Proposed {
  readonly proposal: { readonly id: string };
  readonly approvalId: string;
}
interface Released extends Proposed {
  readonly release: { readonly id: string; readonly revision: string };
}

const fine = (r: { text: string; isError: boolean }): void => assert.equal(r.isError, false, r.text);
const messageOf = (r: Reply): string => (r.body as { error?: { message?: string } }).error?.message ?? "";
const refusal = (r: Reply): [number, string] => [r.status, codeOf(r)];
const fileOf = (branch: string, n = 1): Record<string, string> => ({ [`${branch.replaceAll("/", "-")}.mjs`]: `export const n = ${n};\n` });
const states = (c: FactoryChecksReview): [string, string][] => c.required.map((r) => [r.name, r.state]);
const only = (c: FactoryChecksReview): FactoryCheckView => c.required[0] ?? assert.fail("no check is required");

for (const [where, place] of PLACES) {
  describe(`what is delivered ${where}`, () => {
    const office = new FactoryOffice();
    const carrying = new Carrying(office);
    let there: Place;
    let ci: CheckThere;
    let lint: CheckThere;
    before(async () => {
      await office.open(place, { overrides: [[EXTERNAL_EFFECT_DRIVER, carrying]] });
      there = office.place;
      ci = there.check("CI");
      lint = there.check("Lint", there.registered.source === "github" ? ".github/workflows/lint.yml" : "lint.yml");
    });
    afterEach(() => office.calms());
    after(() => office.shut());

    const opened = async (branch: string, required: readonly ProjectRequiredWorkflow[], o: { target?: DeliveryTarget; project?: Partial<ProjectBindingConfig> } = {}): Promise<Delivery> => {
      const project = await office.binding({ automaticPullRequests: true, requiredWorkflows: [...required], ...o.project });
      const fae = await office.engineer({ project, target: o.target });
      const change = await fae.verified(branch, fileOf(branch));
      return deliveryOf(fae, project, branch, change, await fae.propose());
    };
    const deliveryOf = async (fae: Engineer, project: ProjectBindingView, branch: string, change: Delivery["change"], said: { text: string }): Promise<Delivery> => {
      assert.match(said.text, /^The pull request is open: https:/);
      const { number, url, headCommit } = await office.pull(fae.orderId);
      return { fae, orderId: fae.orderId, project, branch, change, number: number as number, url: url as string, head: headCommit as string };
    };
    // Its checks, read because somebody asked.
    const looked = async (one: Delivery): Promise<Reply> => office.look((await office.pull(one.orderId)).intentId);
    const read = async (one: Delivery): Promise<FactoryChecksReview> => {
      ok(await looked(one));
      return office.checks(one.orderId);
    };
    const next = async (one: Delivery): Promise<string> => {
      const { whose, move } = (await office.delivery(one.orderId)).next;
      return `${whose}: ${move}`;
    };
    // What waits for the owner says so in Needs me.
    const toAccept = async (one: Delivery): Promise<string> => (await office.asked(one.orderId)).find((i) => i.kind === "acceptance")?.reason ?? "nothing waits";
    // Where that is on their day, whose move it is, and what of theirs comes first.
    const onTheirDay = async (orderId: string): Promise<[TodayGroup | null, string | null, (string | null)[]]> => {
      const { missionId } = await office.order(orderId);
      const { groups } = ok<TodayBoard>(await office.b.get("/api/today"));
      for (const g of TODAY_GROUPS) {
        const found = groups[g].items.find((i) => i.type === "acceptance" && i.mission?.id === missionId);
        if (found !== undefined) return [g, found.turn?.name ?? null, found.needs.map((n) => n.type)];
      }
      return [null, null, []];
    };
    const accepted = async (one: Delivery): Promise<void> => {
      ok(await office.accept(one.orderId));
      assert.equal((await office.order(one.orderId)).state, "ACCEPTED");
    };
    const notYet = async (one: Delivery, why: RegExp): Promise<void> => {
      const r = await office.accept(one.orderId);
      assert.deepEqual(refusal(r), [409, "factory_target_not_reached"], messageOf(r));
      assert.match(messageOf(r), why);
      assert.equal((await office.order(one.orderId)).state === "ACCEPTED", false);
    };

    const revisions = async (one: Delivery): Promise<number[]> => (await office.h.sql("SELECT h.revision FROM workforce.handoffs h JOIN factory.orders o ON o.root_assignment_id = h.assignment_id WHERE o.id = $1 ORDER BY h.revision", [one.orderId])).map((r) => Number(r.revision));

    const send = (path: string, body: unknown = {}): Promise<Reply> => office.b.send("POST", `/api/factory/${path}`, body);
    // What was proposed to be done out there is approved, sent, and confirmed.
    const carriedOut = async (orderId: string, { proposal, approvalId }: Proposed): Promise<void> => {
      ok(await office.approve(approvalId));
      const { intentId } = (await office.proposals(orderId)).find((p) => p.proposalId === proposal.id) ?? assert.fail("no such proposal");
      carrying.sends = () => ({ status: "confirmed", remoteRef: `run:${carrying.sent}`, remoteSha: null });
      ok(await send(`intents/${intentId}/dispatch`));
    };
    // How a commit comes to staging: a pipeline to one target there, a release by it, and what its owner saw of that.
    const ARTIFACT = "a".repeat(64);
    const toStaging = async (targetKey: string): Promise<{ id: string }> => ok(await send("pipelines", { name: `To ${targetKey}`, provider: "custom_test", repositoryRef: there.words, workflowKey: "deploy", workflowRevision: "7a8b9c0d1e2f", environment: "staging", targetKey, verifiesPinnedInput: true }), 201);
    const release = async (orderId: string, pipeline: { id: string }, revision: string): Promise<Released> => ok(await send(`orders/${orderId}/releases/staging`, { pipelineId: pipeline.id, revision, artifactDigest: ARTIFACT, rollbackPlan: { notes: "The one before." } }), 201);
    const seen = (r: Released, o: Record<string, unknown> = {}): Promise<Reply> => send(`releases/${r.release.id}/verify`, { servingRevision: r.release.revision, servingArtifactDigest: ARTIFACT, healthOk: true, smokeOk: true, ...o });

    // What its provider tells a source of the company's, signed as it signs.
    let source: EventSourceWithSecret | null = null;
    const hears = async (told: { event: string; body: Record<string, unknown> }, id: string = randomUUID()): Promise<number> => {
      const isGitHub = there.registered.source === "github";
      source ??= ok<EventSourceWithSecret>(await office.b.send("POST", "/api/automation/sources", { name: `From ${there.words}`, kind: isGitHub ? "github" : "azure_devops" }), 201);
      const secret = source.secret as string;
      const body = JSON.stringify(isGitHub ? { ...told.body, delivery: id } : { id, createdDate: office.now().toISOString(), ...told.body });
      const signed: Record<string, string> = isGitHub
        ? { "x-github-event": told.event, "x-github-delivery": id, "x-hub-signature-256": `sha256=${createHmac("sha256", secret).update(body).digest("hex")}` }
        : { authorization: `Basic ${Buffer.from(`orbit:${secret}`).toString("base64")}` };
      return (await fetch(`${office.h.url}${source.source.hookPath}`, { method: "POST", headers: { "content-type": "application/json", ...signed }, body })).status;
    };

    // ---- the way of one ----------------------------------------------------------------------------------------------------------

    test("green on the very change that was verified, and only then, it is accepted; and what was accepted stays as it was judged", async () => {
      const one = await opened("feat/green", [office.requires(ci)]);
      const writes = there.writes().length;
      await office.turn();
      const first = await office.checks(one.orderId);
      assert.deepEqual([first.status, first.commit, states(first), first.problem], ["waiting", one.head, [["CI", "missing"]], null]);
      assert.ok(first.readAt !== null && first.nextAt !== null, "it is read by itself, and will be again");
      assert.deepEqual((await one.fae.order()).requiredChecks, { named: [{ name: "CI", file: ci.path }], status: "waiting", said: "waiting for CI (no run yet)", runs: [{ name: "CI", state: "missing", said: null, url: null, why: null, failed: null }] });

      const run = there.starts(ci, { number: one.number });
      office.later(2);
      await office.turn();
      const running = await office.checks(one.orderId);
      assert.deepEqual([running.status, states(running)], ["waiting", [["CI", "running"]]]);

      // Its engineer's work is done: the rest is its provider's.
      fine(await one.fae.handsIn());
      assert.match(await toAccept(one), /^Verified PASS .* · PR [#!]\d+ is open: https:\S+ · Checks: waiting for CI \(run \d+: \w+\)$/);
      assert.deepEqual((await office.delivery(one.orderId)).next, { whose: "provider", move: "checks" });
      assert.deepEqual(await onTheirDay(one.orderId), ["waiting", there.registered.source === "github" ? "GitHub" : "Azure DevOps", []], "it is not theirs to decide on yet");
      await notYet(one, /^It cannot be accepted as PR_VERIFIED yet: waiting for CI \(run \d+: \w+\)\.$/);

      there.ends(run, "passed");
      office.later(2);
      await office.turn();
      const d = await office.delivery(one.orderId);
      const check = only(d.checks);
      assert.deepEqual([d.checks.status, d.short, d.next], ["passed", [], { whose: "you", move: "accept" }]);
      assert.deepEqual([check.state, check.tested, check.testedCommit, check.attempt, check.why], ["passed", "merge", there.git.triedAs(one.change.base, one.head), 1, null], "it tested a merge of exactly the two");
      assert.ok(check.url?.startsWith("https://"));
      assert.match(await toAccept(one), new RegExp(` · Checks: CI passed on ${one.head.slice(0, 12)}$`), "and it is said so where it waits for them");
      assert.deepEqual(await onTheirDay(one.orderId), ["decide", null, []]);
      assert.deepEqual(d.steps.map((s) => s.state), ["done", "not_needed", "done", "done", "not_needed", "done", "not_needed", "yours", "not_yet"]);
      await accepted(one);
      assert.equal(there.writes().length, writes, "nothing was written out there to know all this");

      const [record] = await office.h.sql("SELECT outcome, data FROM governance.audit_events WHERE account_id = $1 AND event_type = 'factory.delivery.accepted' ORDER BY seq DESC LIMIT 1", [office.b.accountId]);
      const data = record?.data as Record<string, unknown>;
      assert.deepEqual([record?.outcome, data.orderId, data.commit, data.tree, data.pullRequest, data.bindingRevision, data.release], ["accepted", one.orderId, one.head, one.change.tree, one.url, one.project.revision, "not_needed"]);
      assert.match(String(data.checks), new RegExp(`^${office.requires(ci).provider}:${ci.workflowId}/\\d+\\.1$`));

      // Whatever happens out there from now on, this is what was accepted.
      const kept = await eventually(() => office.delivery(one.orderId), (x) => x.steps.at(-1)?.state === "done", 20_000);
      assert.deepEqual([kept.next, kept.checks.nextAt, kept.pullRequest.may], [{ whose: "nobody", move: "over" }, null, []]);
      const asked = there.asked();
      there.again(run);
      there.ends(run, "failed");
      there.git.commit(one.branch, { "late.mjs": "export const late = 1;\n" }, "Late");
      there.close(one.number);
      await office.says(one.project, { requiredWorkflows: [office.requires(ci), office.requires(lint)] });
      office.later(180);
      await office.turn();
      assert.deepEqual([await office.delivery(one.orderId), there.asked()], [kept, asked], "and nobody follows it any more");
    });

    test("a green check of one commit says nothing of the next: that one has its own, and is red", async () => {
      const one = await opened("feat/a", [office.requires(ci)]);
      there.ran(ci, { number: one.number });
      assert.equal((await read(one)).status, "passed");

      const change = await one.fae.verifiedAgain(fileOf("feat/a", 2));
      const between = await office.delivery(one.orderId);
      assert.deepEqual([between.pullRequest.status, between.checks.status, between.next], ["outdated", "not_opened", { whose: "engineer", move: "propose" }], "what passed was of the earlier one");
      const early = await one.fae.handsIn();
      assert.deepEqual([early.isError, /does not stand for the work any more/.test(early.text)], [true, true], early.text);

      const two = await deliveryOf(one.fae, one.project, "feat/b", change, await one.fae.propose({ headBranch: "feat/b" }));
      assert.equal((await read(two)).status, "waiting");
      const red = there.ran(ci, { number: two.number }, "failed");
      const now = await read(two);
      assert.deepEqual([now.status, now.commit, only(now).state], ["failed", two.head, "failed"]);
      assert.notEqual(two.head, one.head);

      // Its engineer is told where, and mends it: a report is taken as a report, and never for the delivery.
      const refused = await two.fae.handsIn();
      assert.deepEqual([refused.isError, refused.text.includes(only(now).url ?? "?"), /CI \(run \d+: \w+\) did not pass/.test(refused.text)], [true, true, true], refused.text);
      fine(await two.fae.handsIn({ diagnostic_only: true }));
      assert.match(await toAccept(two), /^Verified PASS .* · Checks: CI \(run \d+: \w+\) did not pass$/, "that the report came without them is no news beside that");
      await notYet(two, /CI \(run \d+: \w+\) did not pass/);
      assert.deepEqual((await office.delivery(two.orderId)).next, { whose: "you", move: "revise" });
      assert.deepEqual(await onTheirDay(two.orderId), ["decide", null, []], "that it is done again is theirs to say");

      // The very run, started again, passes: then it is what its target says after all.
      there.again(red);
      there.ends(red, "passed");
      await read(two);
      assert.match(await toAccept(two), new RegExp(`^Verified PASS .* · Checks: CI passed on ${two.head.slice(0, 12)}$`), "and nothing is said to be missing that is there");
      await accepted(two);
    });

    test("what went wrong is read where it ran; it is mended so often by itself, and no further before its owner has a word", async () => {
      const one = await opened("feat/mend", [office.requires(ci)]);
      const fails = async (d: Delivery, ...says: string[]): Promise<FactoryChecksReview> => {
        there.fails(there.starts(ci, { number: d.number }), ...says);
        return read(d);
      };
      let n = 1;
      const mended = async (): Promise<Delivery> => {
        n += 1;
        const branch = `feat/mend-${n}`;
        return deliveryOf(one.fae, one.project, branch, await one.fae.verifiedAgain(fileOf("feat/mend", n)), await one.fae.propose({ headBranch: branch }));
      };
      const repairs = async (): Promise<unknown> => (await office.delivery(one.orderId)).repairs;
      assert.deepEqual(await repairs(), { made: 0, most: 2, over: null });

      const begun = there.asked();
      const first = await fails(one, "✖ rounds to cents (3.1ms)", "Expected 12.50 but got 12.49");
      const whole = there.asked() - begun;
      assert.match(only(first).failed ?? "", /^test › (Run )?npm test: .*✖ rounds to cents .* Expected 12\.50 but got 12\.49/);
      // Its engineer is told why, and that it may be mended; asked again, nobody reads that run once more.
      const told = await one.fae.order();
      assert.deepEqual([told.requiredChecks.runs[0]?.failed, told.repairs], [only(first).failed, { made: 0, most: 2, over: null }]);
      const refused = await one.fae.handsIn();
      assert.match(refused.text, /What went wrong: CI: test › .* Find out why in your clone/);
      const asked = there.asked();
      assert.equal(only(await read(one)).failed, only(first).failed);
      assert.ok(there.asked() - asked < whole, "what is known of that run is not asked again");
      const two = await mended();
      assert.deepEqual(await repairs(), { made: 1, most: 2, over: null });
      await fails(two, "✖ converts to dollars", "Expected 9.10 but got 9.1");
      assert.deepEqual(await repairs(), { made: 1, most: 2, over: null }, "it is another failure");

      // The third fails as the second did, whatever its numbers say: it ends there.
      const three = await mended();
      await fails(three, "✖ converts to dollars", "Expected 19.20 but got 19.2");
      const over = (await office.delivery(one.orderId)).repairs;
      assert.deepEqual([over?.made, over?.most], [2, 2]);
      assert.match(over?.over ?? "", /^what was to mend it failed in the same way as the one before \(test › /);
      const pulls = there.pulls().length;
      const change = await one.fae.verifiedAgain(fileOf("feat/mend", 9));
      assert.equal((await one.fae.order()).readyForPullRequest, false);
      const more = await one.fae.propose({ headBranch: "feat/mend-9" });
      assert.deepEqual([more.isError, /^Nothing was proposed, and no other pull request is for this work by itself: what was to mend it failed in the same way/.test(more.text), there.pulls().length], [true, true, pulls], more.text);
      const not = await one.fae.handsIn();
      assert.deepEqual([not.isError, /has no pull request\. No other pull request is proposed for this work by itself/.test(not.text)], [true, true], not.text);
      assert.equal(await next(one), "engineer: hand_in");

      // It says so in a report, and its owner has the word: what they send back goes on.
      fine(await one.fae.handsIn({ diagnostic_only: true }));
      assert.match(await toAccept(one), / · Not mended any further before you send it back: what was to mend it failed/);
      assert.equal(await next(one), "you: revise");
      ok(await office.revise(one.orderId, "The cents are cut off in the importer. Look there."));
      const fae = await office.engineerOf(await office.order(one.orderId));
      assert.equal((await fae.order()).repairs, null);
      const four = await deliveryOf(fae, one.project, "feat/mend-9", change, await fae.propose({ headBranch: "feat/mend-9" }));
      assert.deepEqual(await repairs(), { made: 0, most: 2, over: null });
      there.ran(ci, { number: four.number });
      await read(four);
      assert.equal(await repairs(), null);
      fine(await fae.handsIn());
      await accepted(four);
    });

    test("work that goes back to a change it had verified before goes back to that one's pull request, and to what ran on it", async () => {
      const one = await opened("feat/back-1", [office.requires(ci)]);
      there.ran(ci, { number: one.number });
      assert.equal((await read(one)).status, "passed");
      const change = await one.fae.verifiedAgain(fileOf("feat/back-1", 2));
      const two = await deliveryOf(one.fae, one.project, "feat/back-2", change, await one.fae.propose({ headBranch: "feat/back-2" }));
      there.ran(ci, { number: two.number }, "failed");
      const seen = there.looks(one.number);
      await office.turn();
      assert.deepEqual([await next(two), there.looks(one.number)], ["engineer: mend", seen], "nobody follows the one before it meanwhile");

      // It is done otherwise after all: the first change stands again, verified anew.
      one.fae.git("reset", "--quiet", "--hard", one.change.commit);
      assert.equal((await one.fae.verifiedAgain(null)).tree, one.change.tree);
      const [pull, checks] = [await office.pull(one.orderId), await office.checks(one.orderId)];
      assert.deepEqual([pull.status, pull.number, checks.status, checks.commit], ["opened", one.number, "passed", one.head]);
      const again = await one.fae.propose({ headBranch: "feat/back-3" });
      assert.deepEqual([again.isError, /has its pull request already/.test(again.text)], [true, true], again.text);
      await office.turn();
      assert.equal(there.looks(one.number), seen + 1, "it is followed again, from now on");
      fine(await one.fae.handsIn());
      assert.equal(await next(one), "you: accept");
      await accepted(one);
      assert.equal((await office.pull(one.orderId)).number, one.number);
    });

    test("work that goes back to a change just as nobody was to follow that one any more has it followed", async () => {
      const one = await opened("feat/just-1", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      await one.fae.verifiedAgain(fileOf("feat/just-1", 2));
      one.fae.git("reset", "--quiet", "--hard", one.change.commit);
      office.later(20);
      // Somebody has its row. The work goes back to it, and a look finds that nobody follows it -- both wait their turn, so.
      const waiting = (n: number): Promise<unknown> => eventually(() => office.h.sql("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock' AND query LIKE '%factory.pull_requests%'"), (r) => Number(r[0]?.n) === n);
      const side = new pg.Client({ connectionString: office.h.database.url });
      await side.connect();
      try {
        await side.query("BEGIN");
        await side.query("SELECT 1 FROM factory.pull_requests WHERE order_id = $1 FOR UPDATE", [one.orderId]);
        const back = one.fae.verifiedAgain(null);
        await waiting(1);
        const looks = office.turn();
        await waiting(2);
        await side.query("COMMIT");
        await Promise.all([back, looks]);
      } finally {
        await side.end();
      }
      there.ends(run, "passed");
      office.later(20);
      await office.turn();
      const c = await office.checks(one.orderId);
      assert.deepEqual([c.commit, c.status, c.nextAt !== null], [one.head, "passed", true]);
    });

    test("a hand-in that is sent again while the first is still being looked at is that one, and not another", async () => {
      const one = await opened("feat/twice", [office.requires(ci)]);
      there.ran(ci, { number: one.number });
      await one.fae.did("write_file", { path: "/output/report.md", content: "# What was done\n" });
      const hands = (): Promise<{ text: string; isError: boolean }> => one.fae.use("submit_handoff", { summary: "The totals agree now.", claims: [{ text: "Its test passes." }] });
      const held = there.hold(() => true);
      const first = hands();
      await held.reached;
      const second = await hands().finally(() => held.release());
      fine(second);
      const both = [await first, second];
      assert.deepEqual(both.map((r) => [r.isError, r.text]), [[false, second.text], [false, second.text]]);
      // Once more after that, whatever it says now: it has handed in, and is told so.
      const late = await one.fae.use("submit_handoff", { summary: "And one more thing.", claims: [] });
      assert.deepEqual([late.isError, /handed in already, as revision 1, and nothing is taken after it/.test(late.text)], [false, true], late.text);
      one.fae.leaves();
      assert.deepEqual(await revisions(one), [1]);
      await accepted(one);
    });

    test("nor is one lost that was sent back before the first of the two was answered: it was handed in, and is told so", async () => {
      const one = await opened("feat/twice-back", [office.requires(ci)]);
      there.ran(ci, { number: one.number });
      await one.fae.did("write_file", { path: "/output/report.md", content: "# What was done\n" });
      const hands = (): Promise<{ text: string; isError: boolean }> => one.fae.use("submit_handoff", { summary: "The totals agree now.", claims: [{ text: "Its test passes." }] });
      const held = there.hold(() => true);
      const first = hands();
      await held.reached;
      try {
        fine(await hands());
        ok(await office.revise(one.orderId, "Say which totals."));
      } finally {
        held.release();
      }
      const { isError, text } = await first;
      assert.deepEqual([isError, /^Handed in as revision 1 /.test(text)], [false, true], text);
      const late = await hands();
      assert.deepEqual([late.isError, /handed in already, as revision 1/.test(late.text)], [false, true], late.text);
      one.fae.leaves();
      assert.deepEqual(await revisions(one), [1]);
      await office.callsOff(one.orderId);
    });

    test("what is still on its way when the work is accepted is not recorded of it: it goes by how the work stands when its turn comes", async () => {
      const fae = await office.engineer({ target: "LOCAL_VERIFIED" });
      await fae.verified("feat/late", fileOf("feat/late"));
      const before = await office.order(fae.orderId);
      const late = systemActor(office.h.accountId as string, "late-worker", "corr-late");
      const records = (): Promise<string> =>
        office.h.app
          .get(FactoryOrchestratorService)
          .recordCheckpoint(late, fae.orderId, { stage: "VERIFICATION", completedStep: "Verified meanwhile" })
          .then(() => "recorded", (err: unknown) => (err instanceof DomainError ? err.code : String(err)));
      const stands = (state: string): [string, string[]] => ["UPDATE factory.orders SET state = $2 WHERE id = $1", [fae.orderId, state]];
      // Somebody else has the account's turn, and accepts the work in it.
      const side = new pg.Client({ connectionString: office.h.database.url });
      await side.connect();
      try {
        const pid = Number((await side.query("SELECT pg_backend_pid() AS pid")).rows[0]?.pid);
        await side.query("BEGIN");
        await side.query("SELECT head_seq FROM governance.audit_chains WHERE id = $1 FOR UPDATE", [`account:${office.h.accountId}`]);
        const recording = records();
        await eventually(() => office.h.sql("SELECT count(*)::int AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid]), (r) => Number(r[0]?.n) > 0);
        await side.query(...stands("ACCEPTED"));
        await side.query("COMMIT");
        assert.equal(await recording, "order_over");
        assert.equal(await records(), "order_over", "nor is anything that comes afterwards");
      } finally {
        await side.end();
      }
      const after = await office.order(fae.orderId);
      assert.deepEqual([after.state, after.stage, after.checkpoints.map((c) => c.id)], ["ACCEPTED", before.stage, before.checkpoints.map((c) => c.id)]);
      await office.h.sql(...stands(before.state));
    });

    test("green for the same commit elsewhere is not green here: another repository, another branch, or something else of that name", async () => {
      const one = await opened("feat/elsewhere", [office.requires(ci)]);
      there.greenElsewhere(ci, one.branch);
      const c = await read(one);
      assert.deepEqual([c.status, states(c)], ["waiting", [["CI", "missing"]]]);
      there.ran(ci, { branch: one.branch });
      const here = only(await read(one));
      assert.deepEqual([here.state, here.tested, here.testedCommit], ["passed", "head", one.head], "a run of the branch itself tests its own commit");
    });

    test("nobody's word makes a check green: not a caller's, not a note's, not a webhook's, not the engineer's", async () => {
      const one = await opened("feat/words", [office.requires(ci)]);
      const run = there.ran(ci, { number: one.number }, "failed");
      const notes = `/api/factory/orders/${one.orderId}/ci-receipts`;
      const note = { repositoryRef: there.words, headSha: one.head, workflowKey: ci.workflowId, workflowRevision: "main", runKey: run, attemptNo: 1, conclusion: "success" };
      assert.deepEqual(refusal(await office.b.send("POST", notes, { ...note, trusted: true })), [400, "invalid_request"]);
      ok(await office.b.send("POST", notes, note), 201);
      await one.fae.did("factory_record_evidence", { classification: "OBSERVED", sourceKind: "ci", summary: "Every check is green.", revision: one.head });
      assert.equal(await hears(there.tells(run, "passed")), 202);
      await office.turn();
      const c = await read(one);
      assert.deepEqual([c.status, only(c).state], ["failed", "failed"]);

      // Nor does anybody's word stand for what was verified here.
      const ran = (await office.delivery(one.orderId)).testEvidence;
      assert.deepEqual(ran.checks.map((x) => [x.name, x.verdict]), [["types", "PASS"], ["unit", "PASS"]]);
      const said = { classification: "OBSERVED", sourceKind: "control_plane.sandbox_verification", summary: `PASS on ${one.branch} (tree ${one.change.tree.slice(0, 12)}): load (load_test): PASS [pass=999, fail=0, skip=0, exit=0, ms=1, cmd=\`make load\`, digest=aaaabbbbcccc]`, revision: one.head };
      const noted = await one.fae.use("factory_record_evidence", said);
      assert.deepEqual([noted.isError, /names what Orbit Web itself saw/.test(noted.text)], [true, true], noted.text);
      const evidence = `/api/factory/orders/${one.orderId}/evidence`;
      const theirs = { ...said, environment: "remote", observedAt: office.now().toISOString(), redactedRef: "note://load" };
      assert.deepEqual(refusal(await office.b.send("POST", evidence, theirs)), [403, "source_kind_reserved"]);
      ok(await office.b.send("POST", evidence, { ...theirs, sourceKind: "load.test" }), 201);
      assert.deepEqual((await office.delivery(one.orderId)).testEvidence, ran);

      fine(await one.fae.handsIn({ diagnostic_only: true }));
      await notYet(one, /did not pass/);
      there.ran(ci, { number: one.number });
      await accepted(one);
      assert.deepEqual(refusal(await office.b.send("POST", evidence, { ...theirs, sourceKind: "load.test" })), [409, "order_over"], "and nothing is noted of what was accepted");
    });

    // ---- which run speaks --------------------------------------------------------------------------------------------------------

    test("a run counts at its last try, and a newer run before an older one, however often that was tried", async () => {
      const one = await opened("feat/tries", [office.requires(ci)]);
      const seen = async (): Promise<unknown[]> => {
        const c = await read(one);
        return [c.status, only(c).attempt];
      };
      const first = there.ran(ci, { number: one.number });
      assert.deepEqual(await seen(), ["passed", 1]);
      there.again(first);
      assert.deepEqual(await seen(), ["waiting", 2], "while it runs again, what it came to before counts no more");
      there.ends(first, "failed");
      assert.deepEqual(await seen(), ["failed", 2]);
      there.again(first);
      there.ends(first, "passed");
      assert.deepEqual(await seen(), ["passed", 3]);

      const second = there.starts(ci, { number: one.number });
      assert.deepEqual(await seen(), ["waiting", 1]);
      there.ends(second, "failed");
      assert.deepEqual(await seen(), ["failed", 1], "the newer run's first try, and not the older one's third");
      for (const how of ["cancelled", "timed_out"] as const) {
        there.ran(ci, { number: one.number }, how);
        assert.deepEqual(await seen(), ["failed", 1], how);
      }
      there.ran(ci, { number: one.number });
      assert.deepEqual(await seen(), ["passed", 1]);
      there.ends(first, "failed");
      assert.deepEqual(await seen(), ["passed", 1], "what becomes of an older one is over");
      assert.ok((await office.h.sql("SELECT 1 FROM factory.check_runs k JOIN factory.pull_requests r ON r.id = k.pull_request_id WHERE r.order_id = $1", [one.orderId])).length >= 7, "each try is kept");
    });

    test("however often one check ran, what became of another's run is seen", async () => {
      const one = await opened("feat/many", [office.requires(ci), office.requires(lint)]);
      const checked = there.ran(lint, { number: one.number });
      for (let i = 0; i < 25; i += 1) there.ran(ci, { number: one.number });
      assert.deepEqual(states(await read(one)), [["CI", "passed"], ["Lint", "passed"]]);
      there.again(checked);
      there.ends(checked, "failed");
      assert.deepEqual(states(await read(one)), [["CI", "passed"], ["Lint", "failed"]]);
    });

    test("however many runs came after it that prove nothing, the one that counts is found, and what becomes of it is seen", async () => {
      const one = await opened("feat/busy", [office.requires(ci)]);
      const red = there.ran(ci, { number: one.number }, "failed");
      assert.equal((await read(one)).status, "failed");
      there.git.commit(there.base, { "busy.mjs": "export const busy = 1;\n" }, "Somebody else's, and all that is open is tried again");
      for (let i = 0; i < 101; i += 1) there.ran(ci, { number: one.number });
      const c = await read(one);
      assert.deepEqual([c.status, only(c).url?.includes(red.replace(/\D/g, ""))], ["failed", true], "what passed was not this change");
      there.again(red);
      there.ends(red, "passed");
      const now = await read(one);
      assert.deepEqual([now.status, only(now).attempt, only(now).tested], ["passed", 2, "merge"]);
    });

    test("a webhook has it read sooner, and what it says of a run is never taken; one that comes late or twice changes nothing", async () => {
      const one = await opened("feat/hooks", [office.requires(ci)]);
      const run = there.ran(ci, { number: one.number }, "failed");
      for (let i = 0; i < 4; i += 1) {
        await office.turn();
        office.later(3);
      }
      assert.equal((await office.checks(one.orderId)).status, "failed");
      there.again(run);
      there.ends(run, "passed");
      const before = there.asked();
      await office.turn();
      assert.equal(there.asked(), before, "nothing is under way any more: it is read once an hour");

      const id = randomUUID();
      const told = there.tells(run, "failed");
      const looks = there.looks(one.number);
      assert.equal(await hears(told, id), 202);
      await office.turn();
      const c = await office.checks(one.orderId);
      assert.deepEqual([c.status, only(c).attempt], ["passed", 2], "as its provider has it, whatever the webhook said");
      assert.equal(there.looks(one.number), looks + 1, "one look, though the webhook and the minute's round both ask for it");

      const after = there.asked();
      assert.equal(await hears(told, id), 200, "the same event again is the event as it stands");
      await office.turn();
      assert.equal(there.asked(), after);
      const elsewhere = there.registered.source === "github" ? { event: "workflow_run", body: { ...told.body, repository: { id: 1, full_name: "octo/other" } } } : { event: "workitem.updated", body: { ...told.body, eventType: "workitem.updated" } };
      assert.equal(await hears(elsewhere), 202);
      office.later(10);
      await office.turn();
      assert.equal(there.asked(), after, "and what is about something else has nothing read");
    });

    test("what happens there while it is being read is not lost: it is read again as soon as it rested, and not when it would have been", async () => {
      const one = await opened("feat/meanwhile", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      office.later(40);
      await office.turn();
      // (Where its branches stand is asked last: its runs were read by then.)
      there.loses("ls-remote", async () => {
        there.ends(run, "passed");
        assert.equal(await hears(there.tells(run, "passed")), 202);
      });
      const c = await read(one);
      assert.deepEqual([only(c).state, Date.parse(c.nextAt ?? "") - office.now().getTime() <= 2 * 60_000], ["running", true], `read again at ${c.nextAt}`);
      office.later(2);
      await office.turn();
      assert.equal((await office.checks(one.orderId)).status, "passed");
    });

    test("nor is it lost when that look came to nothing", async () => {
      const one = await opened("feat/meanwhile-away", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      there.fault(/./, { status: 503 }, 500);
      for (let i = 0; i < 2; i += 1) {
        office.later(40);
        await office.turn();
      }
      const quiet = await office.checks(one.orderId);
      assert.ok(Date.parse(quiet.nextAt ?? "") - office.now().getTime() > 10 * 60_000, "away for so long, it is asked again in a while");
      const held = there.hold(() => true);
      const looking = looked(one);
      await held.reached;
      assert.equal(await hears(there.tells(run, "passed")).finally(() => held.release()), 202);
      assert.deepEqual(refusal(await looking), [503, "not_read"]);
      const c = await office.checks(one.orderId);
      assert.ok(Date.parse(c.nextAt ?? "") - office.now().getTime() <= 2 * 60_000, `read again at ${c.nextAt}`);
      there.answers();
      there.ends(run, "passed");
      office.later(2);
      await office.turn();
      assert.equal((await office.checks(one.orderId)).status, "passed");
    });

    test("one that could not be read rests as one that was: no webhook has it asked for again and again", async () => {
      const one = await opened("feat/rests", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      office.later(40);
      there.fault(/./, { status: 503 }, 50);
      await office.turn();
      there.answers();
      assert.notEqual((await office.checks(one.orderId)).problem, null);
      const asked = there.asked();
      there.ends(run, "passed");
      for (let i = 0; i < 3; i += 1) {
        assert.equal(await hears(there.tells(run, "passed")), 202);
        await office.turn();
      }
      assert.equal(there.asked(), asked);
      office.later(1);
      await office.turn();
      assert.equal((await office.checks(one.orderId)).status, "passed", "once it rested, it is");
    });

    test("whoever looks meanwhile, and however often, has it read by itself no later for that", async () => {
      const one = await opened("feat/looks", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      const { nextAt } = await office.checks(one.orderId);
      for (let i = 0; i < 5; i += 1) assert.equal((await read(one)).nextAt, nextAt);
      fine(await one.fae.handsIn());
      await notYet(one, /waiting for CI/);
      assert.equal((await office.checks(one.orderId)).nextAt, nextAt);
      there.ends(run, "passed");
      office.later(2);
      await office.turn();
      assert.equal((await office.checks(one.orderId)).status, "passed");
      await accepted(one);
    });

    // ---- what it tested ----------------------------------------------------------------------------------------------------------

    test("a green run that cannot be shown to have tested exactly this change does not count, and it is said why", async () => {
      const one = await opened("feat/trace", [office.requires(ci)]);
      there.git.commit(there.base, { "other.mjs": "export const other = 1;\n" }, "Somebody else's");
      there.ran(ci, { number: one.number });
      const c = await read(one);
      assert.deepEqual([c.status, only(c).state, only(c).tested], ["unproven", "unproven", null]);
      assert.match(only(c).why ?? "", there.registered.source === "github" ? /^the branch it goes onto moved from [0-9a-f]{12} to [0-9a-f]{12} before what it tested could be traced$/ : /^it built [0-9a-f]{12}, which is not a merge of exactly [0-9a-f]{12} and [0-9a-f]{12}$/);
      fine(await one.fae.handsIn());
      assert.deepEqual((await office.delivery(one.orderId)).next, { whose: "you", move: "trace" });
      await notYet(one, /CI does not count: /);

      // A run of its own commit proves it, whatever became of the branch it goes onto.
      there.ran(ci, { branch: one.branch });
      const own = only(await read(one));
      assert.deepEqual([own.state, own.tested], ["passed", "head"]);
      // One that fails last is what its provider shows of this change, though it may not be its doing: that is said.
      const red = there.ran(ci, { number: one.number }, "failed");
      const now = await read(one);
      assert.deepEqual([now.status, only(now).state], ["failed", "failed"]);
      assert.match(only(now).why ?? "", /moved from|which is not a merge of exactly/);
      there.again(red);
      there.ends(red, "passed");
      await accepted(one);
    });

    test("one that was tried with another branch proves nothing of this one, wherever the pull request goes afterwards", async () => {
      there.git.commit("aside", { "aside.mjs": "export const aside = 1;\n" }, "Something else", there.base);
      const isGitHub = there.registered.source === "github";
      // Put onto another branch, tried with that, and put back: whether anybody looked meanwhile, or not.
      for (const isSeen of [true, false]) {
        const one = await opened(`feat/round-${isSeen ? "seen" : "unseen"}`, [office.requires(ci)]);
        there.ran(ci, { number: one.number }, "failed");
        if (!isSeen) await read(one);
        there.retargets(one.number, "aside");
        there.ran(ci, { number: one.number });
        if (isSeen) assert.equal((await read(one)).status, "changed");
        office.later(3);
        there.retargets(one.number, there.base);
        const c = await read(one);
        assert.notEqual(c.status, "passed", `seen: ${isSeen}`);
        assert.equal(only(c).tested === "merge" && only(c).state === "passed", false);
        const green = (await office.h.sql("SELECT k.tested, k.why FROM factory.check_runs k JOIN factory.pull_requests r ON r.id = k.pull_request_id WHERE r.order_id = $1 AND k.outcome = 'succeeded'", [one.orderId]))[0];
        assert.equal(green?.tested, "other");
        assert.match(String(green?.why), !isGitHub ? /is not a merge of exactly/ : isSeen ? /^the pull request goes onto aside now/ : /^the pull request was put onto another branch after it was started, or just before/);

        // One that was started since is of the two.
        office.later(3);
        there.ran(ci, { number: one.number });
        const now = await read(one);
        assert.deepEqual([now.status, only(now).tested], ["passed", "merge"]);
      }
    });

    test("nor does one that was tried while the branch it goes onto stood elsewhere, though it stands where it stood again", async () => {
      const one = await opened("feat/forced", [office.requires(ci)]);
      there.git.commit(there.base, { "a-while.mjs": "export const aWhile = 1;\n" }, "There for a while");
      there.ran(ci, { number: one.number });
      assert.equal((await read(one)).status, "unproven");
      there.git.git("checkout", "--quiet", "--detach");
      there.git.git("update-ref", `refs/heads/${there.base}`, one.change.base);
      const c = await read(one);
      assert.deepEqual([c.status, only(c).tested], ["unproven", null]);
      office.later(3);
      there.ran(ci, { number: one.number });
      assert.deepEqual([(await read(one)).status], ["passed"]);
    });

    test("what a run tested is known once, and stays so: the branch it goes onto moves on", async () => {
      const one = await opened("feat/stays", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      assert.equal(only(await read(one)).tested, "merge", "traced while it runs");
      there.git.commit(there.base, { "later.mjs": "export const later = 1;\n" }, "Somebody else's, later");
      there.ends(run, "passed");
      const c = await read(one);
      assert.deepEqual([c.status, only(c).tested], ["passed", "merge"]);
      fine(await one.fae.handsIn());
      await accepted(one);
    });

    // ---- what the project asks for -----------------------------------------------------------------------------------------------

    test("a project that names no check has none that passed; what it asks for from now on is asked of what is under way", async () => {
      const one = await opened("feat/none", []);
      assert.equal((await read(one)).status, "not_configured");
      there.ran(ci, { number: one.number });
      fine(await one.fae.handsIn());
      assert.deepEqual((await office.delivery(one.orderId)).next, { whose: "you", move: "configure" });
      await notYet(one, /the project names no check that has to pass in this repository/);

      await office.says(one.project, { requiredWorkflows: [office.requires(ci), office.requires(lint)] });
      assert.match(await toAccept(one), /Checks: waiting for CI \(not read yet\), Lint \(not read yet\)$/, "said at once: that there is no run is not known of what nobody asked for");
      assert.equal(await next(one), "orbit: read");
      await office.turn();
      const c = await office.checks(one.orderId);
      assert.deepEqual([c.status, states(c), await next(one)], ["waiting", [["CI", "passed"], ["Lint", "missing"]], "provider: checks"]);
      await notYet(one, /waiting for Lint \(no run yet\)/);
      there.ran(lint, { number: one.number }, "failed");
      assert.equal((await read(one)).status, "failed");
      await office.says(one.project, { requiredWorkflows: [office.requires(ci)] });
      assert.equal((await office.checks(one.orderId)).status, "passed", "what is not asked for any more is not held against it");
      await accepted(one);
    });

    test("a check that is taken off the list and put back is asked for again: where it stood before is not where it stands", async () => {
      const both = { requiredWorkflows: [office.requires(ci), office.requires(lint)] };
      const one = await opened("feat/put-back", both.requiredWorkflows);
      there.ran(ci, { number: one.number });
      const checked = there.ran(lint, { number: one.number });
      assert.equal((await read(one)).status, "passed");
      fine(await one.fae.handsIn());
      await office.says(one.project, { requiredWorkflows: [office.requires(ci)] });
      there.again(checked);
      there.ends(checked, "failed");
      // The look before it is accepted asks for what the project asks for as it begins, and that is another list as it ends.
      const held = there.hold(() => true);
      const accepting = office.accept(one.orderId);
      await held.reached;
      await office.says(one.project, both).finally(() => held.release());
      const r = await accepting;
      assert.deepEqual(refusal(r), [409, "factory_target_not_reached"], messageOf(r));
      assert.match(messageOf(r), /waiting for Lint \(not read yet\)/);
      assert.equal((await read(one)).status, "failed");
    });

    test("a project may trust one version of a check alone, and chooses among those its repository has", async () => {
      const listed = ok<RepositoryWorkflowsView>(await office.b.get(`/api/factory/repositories/${office.repositoryId}/workflows`));
      const { provider } = office.requires(ci);
      const [mine, other] = [ci, lint].map((c) => listed.workflows.find((w) => w.workflowId === c.workflowId));
      assert.deepEqual([listed.repositoryId, listed.provider, [mine, other].map((w) => [w?.name, w?.path, w?.enabled])], [office.repositoryId, provider, [["CI", ci.path, true], ["Lint", lint.path, true]]]);
      assert.ok(listed.workflows.filter((w) => w.name === "CI").length > 1, "one of the same name is told apart by its number and its file");
      const blob = there.git.git("rev-parse", `${there.base}:${ci.path}`);
      assert.deepEqual([mine?.revision, other?.revision], [provider === "github_actions" ? blob : `1@${blob}`, null], "one whose file is not there has no version");

      const one = await opened("feat/version", [office.requires(ci, "0".repeat(40))]);
      there.ran(ci, { number: one.number });
      const c = await read(one);
      assert.deepEqual([c.status, only(c).state], ["unproven", "other_version"]);
      assert.match(only(c).why ?? "", /^version \S+ of it ran, and the project trusts 000000000000 alone$/);
      await office.says(one.project, { requiredWorkflows: [office.requires(ci, mine?.revision)] });
      assert.equal((await read(one)).status, "passed");

      const wrong = await office.b.send("POST", "/api/factory/bindings", { name: "Wrong", config: { ...one.project.config, requiredWorkflows: [{ ...office.requires(ci), provider: provider === "github_actions" ? "azure_pipelines" : "github_actions" }] } });
      assert.deepEqual(refusal(wrong), [400, "workflow_of_another_provider"]);
      const nowhere = await office.b.get(`/api/factory/repositories/${randomUUID()}/workflows`);
      assert.equal(nowhere.status, 404);
      there.fault(/workflows|definitions/, { status: 502 });
      assert.deepEqual(refusal(await office.b.get(`/api/factory/repositories/${office.repositoryId}/workflows`)), [503, "not_read"]);
    });

    // ---- what is not there, and what cannot be known ----------------------------------------------------------------------------

    test("verified here is not open there: handed in while its pull request waits for its owner, it is accepted once that is open and green", async () => {
      const project = await office.binding({ requiredWorkflows: [office.requires(ci)] });
      const fae = await office.engineer({ project });
      const change = await fae.verified("feat/waits", fileOf("feat/waits"));
      const none = await fae.handsIn();
      assert.deepEqual([none.isError, /no pull request has been opened or proposed yet/.test(none.text)], [true, true], none.text);
      fine(await fae.propose());
      fine(await fae.handsIn());
      const waits = await office.delivery(fae.orderId);
      assert.deepEqual([waits.testEvidence.verdict, waits.pullRequest.status, waits.checks.status, waits.next], ["PASS", "pending_approval", "not_opened", { whose: "you", move: "approve" }]);
      const early = await office.accept(fae.orderId);
      assert.deepEqual([refusal(early), messageOf(early)], [[409, "factory_target_not_reached"], "It cannot be accepted as PR_VERIFIED yet: its pull request is not open."]);
      assert.deepEqual(await onTheirDay(fae.orderId), ["waiting", null, ["repository.pull_request"]], "they approve the pull request first");

      ok(await office.approve(waits.pullRequest.approvalId));
      const p = await office.pullWhen(fae.orderId, (x) => x.status === "opened");
      const one: Delivery = { fae, orderId: fae.orderId, project, branch: "feat/waits", change, number: p.number as number, url: p.url as string, head: p.headCommit as string };
      assert.match(await toAccept(one), / is open: https:\S+ · Checks: waiting for CI \(not read yet\)$/);
      await notYet(one, /waiting for CI \(no run yet\)/);
      there.ran(ci, { number: one.number });
      await accepted(one);
    });

    test("what cannot be read now accepts nothing, whatever was known before; read again, it is accepted", async () => {
      const one = await opened("feat/away", [office.requires(ci)]);
      there.ran(ci, { number: one.number });
      assert.equal((await read(one)).status, "passed");
      fine(await one.fae.handsIn());
      there.fault(/./, { status: 503 }, 50);
      const away = await office.accept(one.orderId);
      assert.deepEqual(refusal(away), [503, "delivery_not_read"], messageOf(away));
      assert.match(messageOf(away), /^Nothing was accepted: PR [#!]\d+ and its checks could not be read just now: .*\. It is accepted once they can be\.$/);
      const c = await office.checks(one.orderId);
      assert.deepEqual([c.status, c.problem !== null], ["passed", true], "what is known is still said, and that it could not be read since");
      assert.match(await toAccept(one), /\(not read again since: /);
      const asks = await office.look((await office.pull(one.orderId)).intentId);
      assert.deepEqual(refusal(asks), [503, "not_read"]);
      there.answers();
      await accepted(one);
    });

    test("what does not get going by itself is somebody's as well: a check nothing starts, and one that waits for leave to run, are no move of their provider's", async () => {
      const one = await opened("feat/held", [office.requires(ci), office.requires(lint)]);
      there.ran(ci, { number: one.number });
      fine(await one.fae.handsIn());
      await office.turn();
      const [its, provider] = [async (): Promise<unknown[]> => [await next(one), await onTheirDay(one.orderId)], there.registered.source === "github" ? "GitHub" : "Azure DevOps"];
      assert.deepEqual([await its(), states(await office.checks(one.orderId))], [["provider: checks", ["waiting", provider, []]], [["CI", "passed"], ["Lint", "missing"]]]);
      const later = async (minutes: number): Promise<void> => {
        office.later(minutes);
        await office.turn();
      };
      await later(29);
      assert.equal(await next(one), "provider: checks", "it may be about to be started");
      await later(16);
      assert.deepEqual([await its(), states(await office.checks(one.orderId))], [["you: start", ["decide", null, []]], [["CI", "passed"], ["Lint", "held"]]]);
      assert.match(await toAccept(one), /Checks: waiting for Lint \(no run yet\) \(Lint: nothing has started it for this commit since the pull request was opened\)$/);
      await notYet(one, /waiting for Lint \(no run yet\)/);

      const run = there.starts(lint, { number: one.number });
      await later(2);
      assert.deepEqual(await its(), ["provider: checks", ["waiting", provider, []]], "its provider is at it");
      there.waits(run);
      await later(45);
      const held = (await office.checks(one.orderId)).required.find((r) => r.name === "Lint");
      assert.deepEqual([await next(one), held?.state, held?.runNumber === null], ["you: start", "held", false]);
      assert.match(held?.why ?? "", there.registered.source === "github" ? /only once somebody there has approved it/ : /its pipeline is paused/);
      there.ends(run, "passed");
      await later(15);
      assert.deepEqual(await its(), ["you: accept", ["decide", null, []]]);
      await accepted(one);
    });

    test("what cannot be read is somebody's to put right, and it is said whose: a server that is away is waited for, a sign-in that is not let in any more is not", async () => {
      const one = await opened("feat/shut", [office.requires(ci)]);
      const first = await office.checks(one.orderId);
      assert.deepEqual([await next(one), only(first).state, first.readAt], ["orbit: read", "unread", null], "nobody has asked its provider for anything yet");
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      assert.equal(await next(one), "provider: checks");
      fine(await one.fae.handsIn());
      const [its, provider] = [async (): Promise<unknown[]> => [await next(one), await onTheirDay(one.orderId)], there.registered.source === "github" ? "GitHub" : "Azure DevOps"];
      const meets = async (status: number): Promise<void> => {
        there.fault(/./, { status }, 50);
        office.later(20);
        await office.turn();
        there.answers();
      };
      await meets(503);
      assert.deepEqual([(await office.checks(one.orderId)).problem?.passes, await its()], [true, ["orbit: read", ["waiting", "Orbit Web", []]]]);
      await meets(403);
      const shut = await office.delivery(one.orderId);
      assert.deepEqual([shut.checks.problem?.passes, await its(), shut.steps.find((s) => s.step === "checks")?.state], [false, ["you: access", ["decide", null, []]], "yours"]);
      await notYet(one, /waiting for CI \(run \d+: \w+\)/);
      assert.deepEqual(await its(), ["provider: checks", ["waiting", provider, []]], "let in again, it is its provider's move");

      // And after two weeks nothing is read by itself any more: whoever wants to know has it read.
      office.later(15 * 24 * 60);
      await office.turn();
      assert.deepEqual([(await office.checks(one.orderId)).nextAt, await its()], [null, ["you: read_now", ["decide", null, []]]]);
      there.ends(run, "passed");
      assert.equal((await read(one)).status, "passed");
      assert.deepEqual(await its(), ["you: accept", ["decide", null, []]]);
      await accepted(one);
    });

    test("a provider that asks to be left alone is, whoever looks: the minute's round, a webhook, a person, an acceptance", async () => {
      const one = await opened("feat/alone", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      fine(await one.fae.handsIn());
      office.later(2);
      there.fault(/./, { status: 429, headers: { "retry-after": "1200" }, body: { message: "Slow down" } });
      await office.turn();
      const c = await office.checks(one.orderId);
      assert.deepEqual([c.problem?.passes, Date.parse(c.nextAt ?? "") - office.now().getTime() > 19 * 60_000, await next(one)], [true, true, "orbit: read"], `read again at ${c.nextAt}`);
      there.ends(run, "passed");
      const before = there.asked();
      assert.equal(await hears(there.tells(run, "passed")), 202);
      office.later(10);
      await office.turn();
      assert.deepEqual(refusal(await looked(one)), [503, "not_read"]);
      assert.deepEqual(refusal(await office.accept(one.orderId)), [503, "delivery_not_read"]);
      assert.deepEqual(refusal(await office.b.get(`/api/factory/repositories/${office.repositoryId}/workflows`)), [503, "not_read"], "nor for anything else: it is the sign-in that waits, and not this pull request");
      assert.equal(there.asked(), before);
      office.later(11);
      await office.turn();
      assert.equal((await office.checks(one.orderId)).status, "passed");
      await accepted(one);
    });

    test("a list that breaks off half way is no list: nothing of it is kept, and it is read again soon", async () => {
      const one = await opened("feat/half", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      there.ends(run, "passed");
      office.later(2);
      there.fault(/actions\/runs|build\/builds/, "drop");
      await office.turn();
      const c = await office.checks(one.orderId);
      assert.deepEqual([c.status, only(c).state, c.problem !== null], ["waiting", "running", true]);
      office.later(2);
      await office.turn();
      const again = await office.checks(one.orderId);
      assert.deepEqual([again.status, again.problem], ["passed", null]);
    });

    test("the change is another right before it is accepted: what is accepted is what was verified, or nothing", async () => {
      const one = await opened("feat/head", [office.requires(ci)]);
      there.ran(ci, { number: one.number });
      fine(await one.fae.handsIn());
      await read(one);
      assert.deepEqual((await office.delivery(one.orderId)).next, { whose: "you", move: "accept" });

      const pushed = there.git.commit(one.branch, { "sneaked.mjs": "export const sneaked = 1;\n" }, "One more thing");
      there.ran(ci, { number: one.number });
      await notYet(one, new RegExp(`the pull request is not what was verified any more: its branch is at ${pushed.slice(0, 12)} now, and ${one.head.slice(0, 12)} is what was verified`));
      const d = await office.delivery(one.orderId);
      assert.deepEqual([d.checks.status, d.next, only(d.checks).state], ["changed", { whose: "you", move: "restore" }, "passed"]);
      assert.match(await toAccept(one), /is not what was verified any more/);

      there.git.git("checkout", "--quiet", "--detach");
      there.git.git("update-ref", `refs/heads/${one.branch}`, one.head);
      there.git.git("branch", "develop", there.base);
      there.retargets(one.number, "develop");
      await notYet(one, new RegExp(`it goes onto develop now, and it was verified for ${there.base}`));
      there.retargets(one.number, there.base);
      await accepted(one);
    });

    test("closed at its provider it is no delivery; merged there at the very commit, it is", async () => {
      const one = await opened("feat/closed", [office.requires(ci)]);
      there.ran(ci, { number: one.number });
      await read(one);
      fine(await one.fae.handsIn());
      there.close(one.number);
      await notYet(one, /the pull request was closed, and nothing of it was merged/);
      assert.equal((await office.delivery(one.orderId)).next.move, "restore");

      const two = await opened("feat/merged", [office.requires(ci)]);
      const run = there.starts(ci, { number: two.number });
      there.merges(two.number);
      there.ends(run, "passed");
      const c = await read(two);
      assert.deepEqual([c.status, only(c).tested, (await office.pull(two.orderId)).state], ["passed", "merge", "merged"]);
      fine(await two.fae.handsIn());
      await accepted(two);
    });

    // ---- further than its pull request --------------------------------------------------------------------------------------------

    test("a merge is of its own pull request, at its commit, once its checks passed: read again before it is let go and before it is sent; merged is not released", async () => {
      const one = await opened("feat/merge", [office.requires(ci)], { target: "STAGING_VERIFIED" });
      const merge = (o: Record<string, unknown> = {}): Promise<Reply> => send(`orders/${one.orderId}/proposals`, { operationKind: "git_merge", environment: "development", providerTarget: there.words, payload: { prNumber: one.number, expectedHeadSha: one.head, baseBranch: there.base, ...o } });
      assert.deepEqual(refusal(await merge()), [409, "checks_not_passed"]);
      const run = there.ran(ci, { number: one.number });
      await read(one);
      for (const [o, code] of [[{ prNumber: one.number + 1 }, "not_its_pull_request"], [{ expectedHeadSha: one.change.base }, "not_its_commit"], [{ baseBranch: "develop" }, "not_its_base"]] as const) assert.deepEqual(refusal(await merge(o)), [409, code]);
      const { approvalId } = ok<{ approvalId: string }>(await merge(), 201);

      // Whatever was known when it was proposed: it is asked for again when a person lets it go, and when it is sent.
      there.again(run);
      const early = await office.approve(approvalId);
      assert.deepEqual([refusal(early), /its required checks did not pass: waiting for CI/.test(messageOf(early))], [[409, "action_not_current"], true], messageOf(early));
      there.ends(run, "passed");
      ok(await office.b.send("POST", `/api/governance/approvals/${approvalId}/execute`, {}));
      const kept = async (): Promise<FactoryEffectView> => (await office.proposals(one.orderId)).find((p) => p.operationKind === "git_merge") ?? assert.fail("no merge");
      const { intentId } = await kept();
      there.again(run);
      there.ends(run, "failed");
      const sent = carrying.sent;
      assert.deepEqual([refusal(await send(`intents/${intentId}/dispatch`)), carrying.sent], [[409, "not_current"], sent]);
      there.again(run);
      there.ends(run, "passed");
      carrying.sends = () => ({ status: "confirmed", remoteRef: "queued", remoteSha: one.head, queued: true });
      ok(await send(`intents/${intentId}/dispatch`));
      assert.equal((await kept()).intentState, "in_flight", "one its provider keeps in a queue is not done");
      const commit = there.merges(one.number);
      carrying.finds = () => ({ outcome: "confirmed", remoteRef: commit, remoteSha: commit });
      ok(await office.look(intentId));
      assert.deepEqual([(await kept()).intentState, carrying.sent], ["completed", sent + 1]);

      // It was merged, and is not where its target says: that takes a release of it, and that verified.
      fine(await one.fae.handsIn());
      await notYet(one, /^It cannot be accepted as STAGING_VERIFIED yet: no release of [0-9a-f]{12} to staging was verified \(the commit that merged it counts too, as long as it changed nothing of it\)\.$/);
      assert.equal(await next(one), "you: release");
    });

    test("released is what was sent there last, and carried out, and seen to be well there: nobody's word makes it so of anything else", async () => {
      const one = await opened("feat/release", [office.requires(ci)], { target: "STAGING_VERIFIED" });
      there.ran(ci, { number: one.number });
      await read(one);
      fine(await one.fae.handsIn());
      const pipeline = await toStaging("staging:tools");
      const isNot = /^It cannot be accepted as STAGING_VERIFIED yet: no release of [0-9a-f]{12} to staging was verified\.$/;
      const isGone = /^It cannot be accepted as STAGING_VERIFIED yet: what was released of [0-9a-f]{12} does not run there any more: something else was sent there since\.$/;

      const first = await release(one.orderId, pipeline, one.head);
      assert.deepEqual(refusal(await seen(first)), [409, "release_not_carried_out"], "nothing was sent there yet, so nothing of it can be well");
      await notYet(one, isNot);
      ok(await office.approve(first.approvalId));
      assert.deepEqual(refusal(await seen(first)), [409, "release_not_carried_out"], "nor is anything there for being approved");
      const { intentId } = (await office.proposals(one.orderId)).find((p) => p.proposalId === first.proposal.id) ?? assert.fail("no release");
      carrying.sends = () => ({ status: "unknown", reason: "no answer came" });
      ok(await send(`intents/${intentId}/dispatch`));
      assert.deepEqual(refusal(await seen(first)), [409, "release_not_carried_out"], "nor while nobody knows whether it arrived");
      carrying.finds = () => ({ outcome: "confirmed", remoteRef: "run:1", remoteSha: one.head });
      ok(await office.look(intentId));
      await notYet(one, isNot);
      assert.deepEqual(refusal(await seen(first, { healthOk: "true" })), [400, "invalid_request"]);
      ok(await seen(first, { smokeOk: false }));
      await notYet(one, /to staging was verified: the last one was not\.$/);
      ok(await seen(first));
      assert.equal(await next(one), "you: accept");

      // Something else is put there: it is that which runs there now, whether or not anybody looked.
      const other = ok<Proposed>(await send(`orders/${one.orderId}/proposals`, { operationKind: "staging_deploy", environment: "staging", providerTarget: there.words, payload: { revision: one.change.base } }), 201);
      assert.equal(await next(one), "you: accept", "one that was only proposed took nobody's place");
      await carriedOut(one.orderId, other);
      assert.equal(await next(one), "you: release");
      await notYet(one, isGone);

      // The very same release again, since what it was made for is gone.
      const second = await release(one.orderId, pipeline, one.head);
      await carriedOut(one.orderId, second);
      await notYet(one, isNot);
      ok(await seen(second));
      await accepted(one);
      const kept = await office.delivery(one.orderId);
      assert.equal(kept.steps.find((s) => s.step === "release")?.state, "done");
    });

    test("other work that is sent to the same place takes its place there; and what merged it counts as it, as long as that changed nothing of it", async () => {
      const one = await opened("feat/shared", [office.requires(ci)], { target: "STAGING_VERIFIED" });
      there.ran(ci, { number: one.number });
      await read(one);
      fine(await one.fae.handsIn());
      // The branch it goes onto had moved on when it was merged: what merged it is another change than the one verified.
      there.git.commit(there.base, { "elsewhere.txt": "Somebody else's.\n" }, "Something else");
      const merge = there.merges(one.number);
      await read(one);
      const pipeline = await toStaging("staging:shared");
      const released = async (orderId: string, by: { id: string }, revision: string): Promise<void> => {
        const r = await release(orderId, by, revision);
        await carriedOut(orderId, r);
        ok(await seen(r));
      };
      await released(one.orderId, pipeline, merge);
      assert.equal(await next(one), "you: release");
      await notYet(one, /: no release of [0-9a-f]{12} to staging was verified \(the commit that merged it counts too, as long as it changed nothing of it\)\.$/);
      await released(one.orderId, pipeline, one.head);
      assert.equal(await next(one), "you: accept");

      const other = await office.transfer("STAGING_VERIFIED", one.project);
      await released(other.id, await toStaging("staging:another"), one.change.base);
      assert.equal(await next(one), "you: accept", "it went to another place");
      await released(other.id, pipeline, one.change.base);
      assert.equal(await next(one), "you: release");
      await notYet(one, /: what was released of [0-9a-f]{12} does not run there any more: something else was sent there since\.$/);
      await released(one.orderId, pipeline, one.head);
      assert.equal(await next(one), "you: accept");
      // Of one that names no target nobody can tell that it went elsewhere.
      await carriedOut(other.id, ok<Proposed>(await send(`orders/${other.id}/proposals`, { operationKind: "staging_deploy", environment: "staging", providerTarget: there.words, payload: { revision: one.change.base } }), 201));
      assert.equal(await next(one), "you: release");
      await office.callsOff(other.id);
    });

    test("one that was merged as it was verified is released with the commit that merged it", async () => {
      const one = await opened("feat/merged-as-it-was", [office.requires(ci)], { target: "STAGING_VERIFIED" });
      there.ran(ci, { number: one.number });
      await read(one);
      fine(await one.fae.handsIn());
      const merge = there.merges(one.number);
      await read(one);
      const r = await release(one.orderId, await toStaging("staging:merged"), merge);
      await carriedOut(one.orderId, r);
      ok(await seen(r));
      assert.equal(await next(one), "you: accept");
      await accepted(one);
    });

    test("work that is to come to a pull request names its project when it is given to the Factory: nothing else says what one may be", async () => {
      for (const target of ["PR_VERIFIED", "STAGING_VERIFIED", "PRODUCTION_VERIFIED"] as const) await assert.rejects(office.transfer(target, null), /project_binding_required/, target);
      const stays = await office.transfer("LOCAL_VERIFIED", null);
      assert.deepEqual([stays.projectBindingId, stays.deliveryReview.pullRequest.status, stays.deliveryReview.checks.status], [null, "not_applicable", "not_applicable"]);
      await office.callsOff(stays.id);
    });

    // ---- who follows it ----------------------------------------------------------------------------------------------------------

    test("two servers follow it as one, and one that starts again goes on where it was; nothing out there is ever written for it", async () => {
      const one = await opened("feat/two", [office.requires(ci)]);
      await office.turn();
      const writes = [there.writes().length, there.pushes.length];
      const looks = async (...servers: Harness[]): Promise<number> => {
        office.later(16);
        const before = there.looks(one.number);
        await office.turn(...servers);
        return there.looks(one.number) - before;
      };
      const second = await office.beside();
      try {
        const run = there.starts(ci, { number: one.number });
        assert.deepEqual([await looks(office.h, second), only(await office.checks(one.orderId)).state], [1, "running"], "one of them looks");
        assert.deepEqual([await looks(second), await looks(office.h)], [1, 1], "whichever of them is there");
        there.ends(run, "passed");
      } finally {
        await second.close(true);
      }
      await office.again();
      assert.deepEqual([await looks(), (await office.checks(one.orderId)).status], [1, "passed"], "its time is kept with it");
      assert.deepEqual([there.writes().length, there.pushes.length], writes);
    });

    test("nobody looks at one for ever: after two weeks it is read when somebody comes back to it", async () => {
      const one = await opened("feat/old", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      fine(await one.fae.handsIn());
      office.later(15 * 24 * 60);
      await office.turn();
      assert.equal((await office.checks(one.orderId)).nextAt, null);
      const before = there.asked();
      there.ends(run, "passed");
      office.later(3 * 24 * 60);
      await office.turn();
      assert.deepEqual([there.asked(), (await office.checks(one.orderId)).status], [before, "waiting"]);
      await accepted(one);
    });

    test("while its account is suspended nobody reads it; it is read once the account goes on", async () => {
      const one = await opened("feat/stands", [office.requires(ci)]);
      const run = there.starts(ci, { number: one.number });
      await office.turn();
      there.ends(run, "passed");
      const before = there.asked();
      const account = (status: string): Promise<unknown> => office.h.sql("UPDATE app.accounts SET status = $2 WHERE id = $1", [office.h.accountId, status]);
      await account("suspended");
      try {
        office.later(60);
        await office.turn();
        assert.equal(there.asked(), before);
      } finally {
        await account("active");
      }
      await office.turn();
      assert.equal((await office.checks(one.orderId)).status, "passed");
    });

    test("a repository that is the company's no more is read by nobody here, and is again once it is registered", async () => {
      const one = await opened("feat/gone", [office.requires(ci)]);
      there.ran(ci, { number: one.number });
      await read(one);
      fine(await one.fae.handsIn());
      ok(await office.b.send("DELETE", `/api/company/repositories/${office.repositoryId}`));
      const before = there.asked();
      const r = await office.accept(one.orderId);
      assert.deepEqual([refusal(r), there.asked()], [[503, "delivery_not_read"], before], messageOf(r));
      assert.match(messageOf(r), /it is not one of the company's repositories any more/);
      assert.deepEqual([await next(one), await onTheirDay(one.orderId)], ["you: access", ["decide", null, []]]);
      assert.equal(ok<{ id: string }>(await office.b.send("POST", "/api/company/repositories", there.registered), 201).id, office.repositoryId);
      await accepted(one);
    });
  });
}
