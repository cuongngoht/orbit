// THE FACTORY'S PULL REQUESTS, made for real (ADR 0067 F8): the same tests on GitHub and in Azure Repos. The engineer proposes
// through its own tool, a person approves on their page, and Orbit Web pushes to a real repository and opens what it pushed at
// the provider that stands before it -- which loses answers, and is asked by two servers at once, on a clock the test moves.
//
// Whatever happens on the way, one thing holds at the end of each: a branch was sent once, and one pull request is open of it,
// or a person was asked.
import assert from "node:assert/strict";
import { after, afterEach, before, describe, test } from "node:test";
import type { EmployeeDetail, FactoryPullRequestReview, ProjectBindingConfig } from "@orbit-web/contracts";
import { FactoryRepository } from "../../src/contexts/factory/infrastructure/factory.repository.js";
import { HiringService } from "../../src/contexts/workforce/application/hiring.service.js";
import { CHECKS, FactoryOffice, InAzureRepos, OnGitHub, type Engineer, type Place } from "../../src/testing/factory-office.js";
import { eventually, type Reply } from "../../src/testing/harness.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const PLACES: [string, Parameters<FactoryOffice["open"]>[0]][] = [
  ["on GitHub", (kit) => new OnGitHub(kit)],
  ["in Azure Repos", (kit) => new InAzureRepos(kit)],
];

interface Proposed {
  readonly fae: Engineer;
  readonly branch: string;
  readonly change: Awaited<ReturnType<Engineer["verified"]>>;
  readonly said: string;
  // As it stood when it was proposed.
  readonly p: FactoryPullRequestReview;
}

const fine = (r: { text: string; isError: boolean }): void => assert.equal(r.isError, false, r.text);
const messageOf = (r: Reply): string => (r.body as { error?: { message?: string } }).error?.message ?? "";
const fileOf = (branch: string, n = 1): Record<string, string> => ({ [`${branch.replaceAll("/", "-")}.mjs`]: `export const n = ${n};\n` });

for (const [where, place] of PLACES) {
  describe(`a pull request of the Factory's, ${where}`, () => {
    const office = new FactoryOffice();
    let there: Place;
    before(async () => {
      await office.open(place);
      there = office.place;
    });
    afterEach(() => office.calms());
    after(() => office.shut());

    // One that was proposed of a change that was verified.
    const proposed = async (branch: string, o: { project?: Partial<ProjectBindingConfig> | null; words?: Record<string, unknown>; files?: Record<string, string> } = {}): Promise<Proposed> => {
      const fae = await office.engineer({ project: o.project });
      const change = await fae.verified(branch, o.files ?? fileOf(branch));
      const said = await fae.propose(o.words);
      assert.equal(said.isError, false, said.text);
      return { fae, branch, change, said: said.text, p: await office.pull(fae.orderId) };
    };
    const now = (one: Proposed): Promise<FactoryPullRequestReview> => office.pull(one.fae.orderId);
    const rested = async (one: Proposed): Promise<FactoryPullRequestReview> => {
      await office.turn();
      return now(one);
    };
    // The whole of it once, whatever happened: one push, one pull request, at the commit that was decided on.
    const madeOnce = async (one: Proposed): Promise<void> => {
      const p = await now(one);
      const out = there.out(one.branch);
      assert.deepEqual([p.status, out.pushes, out.pulls.length], ["opened", 1, 1], JSON.stringify({ p, out }));
      assert.deepEqual([p.number, out.tip, out.pulls[0]?.headCommit], [out.pulls[0]?.number, p.headCommit, p.headCommit]);
      assert.equal(there.git.git("rev-parse", `${one.branch}^{tree}`), p.tree);
      assert.deepEqual((await office.asked(one.fae.orderId)).filter((i) => i.kind === "reconciliation"), [], "nobody is asked about one that is there");
    };
    const opened = (): number => there.writes().length;
    // Whoever is asked next, and then so many more times, asks to be left alone for twenty minutes.
    const busy = (times = 1): void => there.fault(/./, { status: 429, headers: { "retry-after": "1200" }, body: { message: "Slow down" } }, times);
    const waitsForItsNextTry = (orderId: string): Promise<FactoryPullRequestReview> => office.pullWhen(orderId, (p) => p.status === "opening" && p.nextAt !== null && Date.parse(p.nextAt) - office.now().getTime() > 15 * 60_000);

    test("it waits for a person, and what they approve is made once: its branch, then itself, each read back", async () => {
      const one = await proposed("feat/totals", { words: { body: "Zahlen stimmen: ünïcode, \"quotes\" and `code`.", draft: true } });
      const { fae, change, p } = one;
      assert.match(one.said, /^Proposed, and it waits for a person \(approval apr-/);
      assert.deepEqual([p.status, p.target, p.headBranch, p.baseBranch, p.baseCommit, p.tree, p.draft, p.may], ["pending_approval", there.words, "feat/totals", there.base, change.base, change.tree, true, ["cancel"]]);
      assert.deepEqual([there.out("feat/totals"), opened()], [{ pushes: 0, tip: null, pulls: [] }, 0], "nothing is out there before somebody decided");

      const asked = await office.approval(p.approvalId);
      const params = asked.params;
      assert.deepEqual([asked.action, asked.state, params.repository, params.baseBranch, params.headBranch, params.headCommit, params.candidateTree, params.draft], ["repository.pull_request", "pending", there.words, there.base, "feat/totals", p.headCommit, change.tree, true]);
      assert.match(String(params.body), /ünïcode[\s\S]+Verified by Orbit Web before it was proposed[\s\S]+PASS \(2 passed \/ 0 failed/);
      assert.match(String(params.patch), /feat-totals\.mjs/);
      const { missionId } = await office.order(fae.orderId);
      assert.equal(params.missionId, missionId, "whoever decides is told which work it is of");
      assert.match(String(params.why), /^the project Tools \d+ does not let one go without a person's approval$/, "and why they are asked");
      assert.deepEqual([asked.change?.files, asked.change?.insertions], [1, 1]);
      const [event] = await office.h.sql("SELECT data FROM governance.audit_events WHERE account_id = $1 AND event_type = 'approval.requested' ORDER BY seq DESC LIMIT 1", [office.b.accountId]);
      assert.doesNotMatch(JSON.stringify(event), /ünïcode/, "the record says that it was asked for, not what it says");

      ok(await office.approve(p.approvalId));
      await office.pullWhen(fae.orderId, (x) => x.status === "opened");
      await madeOnce(one);
      const [pull] = there.pulls();
      assert.deepEqual([pull?.title, pull?.draft, pull?.base, pull?.text], ["Totals agree", true, there.base, params.body], "in the very words that were approved");
      assert.match(there.git.git("log", "-1", "--format=%B", "feat/totals"), new RegExp(`^Totals agree\\n\\nOrbit-Order: ${fae.orderId}\\nOrbit-Proposal: ${p.proposalId}$`));
      assert.equal(there.git.git("rev-parse", "feat/totals^"), change.base);
      const [push] = there.pushes;
      assert.ok(push?.includes("--force-with-lease=refs/heads/feat/totals:"), "only where there is no such branch");
      assert.ok(!push?.some((a) => a === "--force" || a === "-f" || a.startsWith("+")));

      // Told where it is followed: by the engineer, in the order's own story, in the record.
      const seen = await fae.order();
      assert.deepEqual([seen.stage, seen.readyForPullRequest, seen.pullRequest.status, seen.pullRequest.url], ["PR_AND_CI", false, "opened", (await now(one)).url]);
      const order = await office.order(fae.orderId);
      const story = order.checkpoints.map((c) => c.completedStep).reverse().slice(-4);
      assert.deepEqual(story.map((s) => s.replace(/apr-\S+|[0-9a-f]{12}$|https:\S+/g, "…")), [`Pull request proposed on ${there.words} (feat/totals → ${there.base})`, "Pull request let go by approval …", `Branch feat/totals made on ${there.words} at …`, `Pull request opened: … (feat/totals → ${there.base}) on ${there.words}`]);
      const settled = await office.h.sql("SELECT data->>'step' AS step, data->>'state' AS state FROM governance.audit_events WHERE account_id = $1 AND event_type = 'factory.effect.settled' ORDER BY seq", [office.b.accountId]);
      assert.deepEqual(settled, [{ step: "branch", state: "confirmed" }, { step: "pull_request", state: "opened" }]);

      const same = await fae.propose({ body: "Zahlen stimmen: ünïcode, \"quotes\" and `code`.", draft: true });
      assert.deepEqual([same.isError, same.text.includes((await now(one)).url ?? "?")], [true, true], same.text);
      const spent = await office.b.send("POST", `/api/governance/approvals/${p.approvalId}/execute`, {});
      assert.deepEqual([spent.status, there.out("feat/totals").pushes], [409, 1]);
      assert.equal((await fae.handsIn()).isError, false);
    });

    test("it goes without a person only where the installation, the project, the policy and the change itself all let it", async () => {
      const one = await proposed("feat/auto", { project: { automaticPullRequests: true } });
      assert.match(one.said, /^The pull request is open: https:/);
      assert.deepEqual([one.p.status, one.p.automatic, one.p.approvalId], ["opened", true, null]);
      await madeOnce(one);

      const { fae } = await proposed("feat/auto-asks", { project: { automaticPullRequests: true, allowSensitiveChanges: true, protectedPaths: ["db/**"] }, files: { "db/ältere tabellen.sql": "SELECT 1;\n" } });
      const waits = async (why: RegExp): Promise<void> => {
        const p = await office.pull(fae.orderId);
        assert.deepEqual([p.status, there.tip(p.headBranch ?? "")], ["pending_approval", null]);
        assert.match(String((await fae.propose({ headBranch: p.headBranch, title: p.title })).text), why);
      };
      assert.equal((await office.approval((await office.pull(fae.orderId)).approvalId)).params.guardedPaths, "db/ältere tabellen.sql", "whoever decides is told which files are held apart");
      await fae.verifiedAgain({ "db/ältere tabellen.sql": "SELECT 1;\n", "plain.mjs": "export const plain = 1;\n" });
      fae.git("rm", "--quiet", "db/ältere tabellen.sql");
      await fae.verifiedAgain({ "plain.mjs": "export const plain = 2;\n" });

      const undo = await office.rule("repository.pull_request", "require_approval");
      const second = await fae.propose({ headBranch: "feat/auto-2" });
      assert.match(second.text, /because the account's policy asks a person to approve it/, "no setting makes an approval up");
      await waits(/it was proposed already/);
      await undo();
      office.lets(false);
      assert.match((await fae.propose({ headBranch: "feat/auto-3" })).text, /because this installation opens none without a person's approval/);
      office.lets(true);
      assert.deepEqual([there.out("feat/auto-2").pushes, there.out("feat/auto-3").pushes], [0, 0]);
      const last = await fae.propose({ headBranch: "feat/auto-4" });
      assert.match(last.text, /^The pull request is open/, "and with all of them saying so it goes");
      assert.deepEqual((await office.proposals(fae.orderId)).map((x) => x.proposalState), ["completed", "superseded", "superseded", "superseded"]);
    });

    test("what may not be is refused before anybody out there is asked, and nothing is kept of it", async () => {
      const local = await office.engineer({ target: "LOCAL_VERIFIED" });
      await local.verified("feat/local", fileOf("feat/local"));
      const refused = async (fae: Engineer, o: Record<string, unknown>, why: RegExp): Promise<void> => {
        const r = await fae.propose(o);
        assert.equal(r.isError, true, r.text);
        assert.match(r.text, why);
      };
      await refused(local, {}, /delivery target LOCAL_VERIFIED: remote branches and pull requests are forbidden/);
      assert.equal((await local.handsIn()).isError, false);

      const fae = await office.engineer({ project: { baseBranches: [there.base], branchPrefix: "orbit/", protectedPaths: ["schemas/**"] } });
      const pushes = there.pushes.length;
      await refused(fae, { headBranch: "orbit/early" }, /complete DISCOVERY first/);
      await fae.did("factory_record_evidence", { classification: "OBSERVED", sourceKind: "repo.architecture", summary: "One module." });
      await refused(fae, { headBranch: "orbit/early" }, /complete DESIGN first/);
      await fae.did("factory_advance_stage", { stage: "DESIGN", completedStep: "AC-1 in the module" });
      await refused(fae, { headBranch: "orbit/early" }, /control-plane verification has not passed/);
      await fae.verified("orbit/one", { "schemas/größen.json": "{}\n", "one.mjs": "export const one = 1;\n" });
      await refused(fae, {}, /does not let a change touch schemas\/größen\.json/);
      fae.git("rm", "--quiet", "schemas/größen.json");
      await fae.verifiedAgain({ "one.mjs": "export const one = 2;\n" });
      await refused(fae, { headBranch: "feat/elsewhere" }, /orbit\//);
      // (What is no branch's name could be read as something else where git is told of it: a tag, or every branch there is.)
      const exchanged = (): number => office.github.exchanges.length + office.azure.exchanges.length;
      const asked = exchanged();
      for (const headBranch of ["orbit/a b", "orbit/*", "orbit/x.lock/y", `orbit/x:${fae.git("rev-parse", "HEAD:one.mjs")}:refs/tags/v9`, "HEAD"]) await refused(fae, { headBranch }, /is no name git takes for a branch/);
      assert.equal(exchanged(), asked, "and nobody out there is asked about it");
      await refused(fae, { headBranch: there.base }, /is protected: nobody writes to it|Cannot push directly to base branch/);
      await refused(fae, { headBranch: "Main" }, /is protected|protected branch|Cannot push directly to base branch/);
      await refused(fae, { baseBranch: "release/1" }, /release\/1/);
      await refused(fae, { patch: "diff --git a/one.mjs b/one.mjs\n--- a/one.mjs\n+++ b/one.mjs\n@@ -1 +1 @@\n-x\n+y\n", repositoryLeaf: undefined }, /exactly what was verified/);

      const undo = await office.rule("repository.pull_request", "deny");
      const denied = await fae.propose();
      assert.match(denied.text, /The account's policy does not let a pull request be opened/);
      const decision = /decision (dec-[0-9a-f-]+)/.exec(denied.text)?.[1];
      const kept = await office.h.sql("SELECT event_type, outcome FROM governance.audit_events WHERE account_id = $1 AND decision_id = $2 ORDER BY seq", [office.b.accountId, decision ?? ""]);
      assert.deepEqual(kept, [{ event_type: "policy.decision", outcome: "deny" }, { event_type: "office.refused", outcome: "refused" }], "the decision it was refused on is in the record");
      await undo();
      await office.access("READ_ONLY");
      await refused(fae, {}, /./);
      await office.access("READ_WRITE");
      there.mayWrite(false);
      await refused(fae, {}, /Nothing can be written to/);
      there.mayWrite(true);
      assert.deepEqual([await office.proposals(fae.orderId), there.pushes.length - pushes, there.out("orbit/one").pulls], [[], 0, []]);
      assert.equal((await office.pull(fae.orderId)).status, "not_opened");
      fine(await fae.propose());
    });

    test("it goes onto the commit it was verified on: a branch that moved is worked in and verified again", async () => {
      const fae = await office.engineer();
      const first = await fae.verified("feat/base", fileOf("feat/base"));
      const moved = there.git.commit(there.base, { "elsewhere.txt": "one\n" }, "Somebody else's");
      const refused = await fae.propose();
      assert.equal(refused.isError, true);
      assert.match(refused.text, new RegExp(`is at ${moved.slice(0, 12)} now, and the change was verified on ${first.base.slice(0, 12)}[\\s\\S]+git fetch managed`));
      assert.deepEqual(await office.proposals(fae.orderId), []);
      const catchUp = async (): Promise<Awaited<ReturnType<Engineer["verified"]>>> => {
        fae.git("fetch", "--quiet", "managed");
        fae.git("-c", "user.name=Fae", "-c", "user.email=fae@example.com", "merge", "--quiet", "--no-edit", `upstream/${there.base}`);
        return fae.verifiedAgain(null);
      };
      assert.equal((await catchUp()).base, moved);
      fine(await fae.propose());

      // It moves while it waits for a person: whoever approves it is told, and nothing of it is sent.
      const waits = await office.pull(fae.orderId);
      const again = there.git.commit(there.base, { "elsewhere.txt": "two\n" }, "Somebody else's");
      const late = await office.approve(waits.approvalId);
      assert.deepEqual([late.status, codeOf(late)], [409, "action_not_current"]);
      assert.match(messageOf(late), new RegExp(`is at ${again.slice(0, 12)} now`));
      assert.equal((await office.pull(fae.orderId)).status, "outdated");
      const gone = await eventually(() => office.approval(waits.approvalId), (a) => a.state === "expired", 20_000);
      assert.match(gone.outcome ?? "", /is at [0-9a-f]{12} now/);

      // It moves between the approval and the branch.
      assert.equal((await fae.propose()).isError, true);
      await catchUp();
      fine(await fae.propose({ headBranch: "feat/base-2" }));
      office.stopsAt("after_consume_before_dispatch", "branch", () => void there.git.commit(there.base, { "elsewhere.txt": "three\n" }, "Somebody else's"));
      ok(await office.approve((await office.pull(fae.orderId)).approvalId));
      await office.turn();
      const over = await office.pullWhen(fae.orderId, (p) => p.status === "outdated");
      assert.match(over.reason ?? "", /was verified on/);
      assert.deepEqual([there.out("feat/base").pushes, there.out("feat/base-2").pushes], [0, 0]);

      // Once it is open, what comes after it takes nothing of it back.
      assert.equal((await fae.propose({ headBranch: "feat/base-3" })).isError, true, "its engineer hears of it, and their copy is brought up to date");
      await catchUp();
      fine(await fae.propose({ headBranch: "feat/base-3" }));
      ok(await office.approve((await office.pull(fae.orderId)).approvalId));
      await office.pullWhen(fae.orderId, (p) => p.status === "opened");
      there.git.commit(there.base, { "elsewhere.txt": "four\n" }, "Somebody else's");
      assert.equal((await office.pull(fae.orderId)).status, "opened");
      assert.deepEqual([there.out("feat/base-3").pushes, there.out("feat/base-3").pulls.length], [1, 1]);
    });

    test("a branch that is there is nobody's to write over, whenever it came", async () => {
      const theirs = there.git.commit("feat/theirs", { "theirs.txt": "theirs\n" }, "Theirs", there.base);
      const fae = await office.engineer();
      await fae.verified("feat/mine", fileOf("feat/mine"));
      const taken = await fae.propose({ headBranch: "feat/theirs" });
      assert.deepEqual([taken.isError, /There is a branch feat\/theirs/.test(taken.text)], [true, true], taken.text);

      // It comes while it waits: the approval is not spent on it.
      fine(await fae.propose());
      const waits = await office.pull(fae.orderId);
      const came = there.git.commit("feat/mine", { "theirs.txt": "theirs\n" }, "Theirs", there.base);
      const refused = await office.approve(waits.approvalId);
      assert.deepEqual([refused.status, /feat\/mine is there at [0-9a-f]{12}, which is not the commit that was decided on/.test(messageOf(refused))], [409, true], messageOf(refused));
      assert.equal((await office.approval(waits.approvalId)).state, "granted");

      // It comes at the last moment, when the branch is already on its way.
      fine(await fae.propose({ headBranch: "feat/race" }));
      const race = await office.pull(fae.orderId);
      let raced = "";
      office.stopsAt("after_attempt_before_send", "branch", () => void (raced = there.git.commit("feat/race", { "theirs.txt": "theirs\n" }, "Theirs", there.base)), true);
      ok(await office.approve(race.approvalId));
      const over = await office.pullWhen(fae.orderId, (p) => p.status === "failed");
      assert.match(over.reason ?? "", /did not take the branch feat\/race/);
      assert.deepEqual([there.tip("feat/theirs"), there.tip("feat/mine"), there.tip("feat/race")], [theirs, came, raced]);
      assert.deepEqual(["feat/theirs", "feat/mine", "feat/race"].map((b) => there.out(b).pulls.length), [0, 0, 0]);
    });

    test("another repository under that name gets nothing of what was decided on", async () => {
      const one = await proposed("feat/another");
      const putBack = there.replaced();
      const refused = await office.approve(one.p.approvalId);
      assert.deepEqual([refused.status, codeOf(refused), there.out("feat/another")], [409, "action_not_current", { pushes: 0, tip: null, pulls: [] }], messageOf(refused));
      putBack();
      ok(await office.b.send("POST", `/api/governance/approvals/${one.p.approvalId}/execute`, {}));
      await rested(one);
      await madeOnce(one);
    });

    test("everything it stands on is asked again before each thing that is written out there", async () => {
      // The access is taken away after it was approved: nothing is sent.
      const one = await proposed("feat/access");
      office.stopsAt("after_consume_before_dispatch", "branch", () => office.access("READ_ONLY"));
      ok(await office.approve(one.p.approvalId));
      await office.turn();
      const refused = await office.pullWhen(one.fae.orderId, (p) => p.status === "failed");
      assert.match(refused.reason ?? "", /the engineer's access does not let it/i);
      assert.equal(there.out("feat/access").pushes, 0);
      await office.access("READ_WRITE");

      // Between its branch and itself: its branch stays, and that is said.
      const two = await proposed("feat/half");
      office.stopsAt("after_consume_before_dispatch", "pull_request", () => office.access("READ_ONLY"));
      ok(await office.approve(two.p.approvalId));
      await office.turn();
      const half = await office.pullWhen(two.fae.orderId, (p) => p.status === "failed");
      assert.match(half.reason ?? "", /access does not let it[\s\S]+Its branch feat\/half stays/);
      assert.deepEqual([half.branchOut, half.may, there.out("feat/half").pushes, there.out("feat/half").pulls], [true, [], 1, []]);
      await office.access("READ_WRITE");

      // One that needed nobody's approval needs that to hold still.
      office.stopsAt("after_consume_before_dispatch", "branch");
      const fae = await office.engineer({ project: { automaticPullRequests: true } });
      await fae.verified("feat/rule", fileOf("feat/rule"));
      const going = fae.propose();
      await eventually(() => office.pull(fae.orderId), (p) => p.status === "opening", 20_000);
      const undo = await office.rule("repository.pull_request", "require_approval");
      await office.turn();
      const told = await going;
      assert.deepEqual([told.isError, /without a person's approval, and the account's policy asks a person to approve it now/.test(told.text)], [true, true], told.text);
      assert.equal(there.out("feat/rule").pushes, 0);
      await undo();
    });

    test("while the Factory is suspended nothing is begun and what may be out there is still read; once it goes on, a person says what becomes of what was let go before", async () => {
      const waits = await proposed("feat/paused");
      const { orderId } = waits.fae;
      const theirs = async (): Promise<string[]> => (await office.asked(orderId)).flatMap((i) => (i.kind === "reconciliation" ? [i.reason ?? ""] : []));
      await office.suspend();
      const refused = await office.approve(waits.p.approvalId);
      assert.deepEqual([refused.status, /suspended/.test(messageOf(refused)), there.out("feat/paused").pushes], [409, true, 0]);
      await office.resume();
      office.stopsAt("after_consume_before_dispatch", "branch", () => office.suspend());
      ok(await office.b.send("POST", `/api/governance/approvals/${waits.p.approvalId}/execute`, {}));
      await office.turn();
      const paused = await office.pullWhen(orderId, (p) => /suspended/.test(p.reason ?? ""));
      assert.deepEqual([paused.status, there.out("feat/paused").pushes, await theirs()], ["opening", 0, []]);
      assert.match(paused.reason ?? "", /Once it goes on, a person says whether this is still to be opened\.$/);

      // It goes on, and what its owner approved before does not go out with it: they are asked, at once and once.
      await office.resume();
      const mine = await office.pullWhen(orderId, (p) => p.status === "needs_you");
      assert.deepEqual([mine.may, await theirs()], [["look", "again", "stop"], ["The Software Factory was suspended after this was let go, so Orbit Web does not go on with it by itself: say whether it is still to be opened."]]);
      office.later(30);
      await office.turn();
      assert.deepEqual([(await now(waits)).status, there.out("feat/paused").pushes, (await theirs()).length], ["needs_you", 0, 1], "and nobody else says it for them");
      await office.suspend();
      const early = await office.decide(mine.intentId, "again");
      assert.deepEqual([early.status, codeOf(early), (await now(waits)).status], [409, "factory_suspended", "needs_you"]);
      await office.resume();

      // They have it go on: its branch is made and the answer lost, and the Factory is suspended before anybody reads what
      // came of it.
      there.loses("push", async () => {
        await office.suspend();
      });
      ok(await office.decide(mine.intentId, "again"));
      await eventually(() => there.out("feat/paused").pushes, (n) => n === 1, 20_000);
      await office.turn();
      const read = await office.pullWhen(orderId, (p) => p.branchOut);
      assert.deepEqual([read.status, there.out("feat/paused").pulls, await theirs()], ["opening", [], []], "its branch is known, and no pull request is opened of it");
      await office.resume();
      const half = await office.pullWhen(orderId, (p) => p.status === "needs_you");
      assert.deepEqual([half.branchOut, there.out("feat/paused").pulls], [true, []]);
      ok(await office.decide(half.intentId, "again"));
      await office.pullWhen(orderId, (p) => p.status === "opened");
      await madeOnce(waits);

      // What is let go after that goes as ever; and one they do not want any more ends where it is.
      const after = await proposed("feat/paused-2");
      ok(await office.approve(after.p.approvalId));
      await rested(after);
      await madeOnce(after);
      const dropped = await proposed("feat/paused-3");
      office.stopsAt("after_consume_before_dispatch", "branch", () => office.suspend());
      ok(await office.approve(dropped.p.approvalId));
      await office.pullWhen(dropped.fae.orderId, (p) => /suspended/.test(p.reason ?? ""));
      await office.resume();
      ok(await office.decide((await office.pullWhen(dropped.fae.orderId, (p) => p.status === "needs_you")).intentId, "stop"));
      await office.turn();
      assert.deepEqual([(await now(dropped)).status, there.out("feat/paused-3").pushes], ["failed", 0]);
    });

    test("a suspension ends nothing of what was let go before it, however long it lasts and whoever looks while it begins", async () => {
      const one = await proposed("feat/long-pause");
      busy();
      ok(await office.approve(one.p.approvalId));
      await waitsForItsNextTry(one.fae.orderId);
      // Its turn comes at the very moment the engineer stands still.
      const hiring = office.h.app.get(HiringService);
      const employment = hiring.employment.bind(hiring);
      hiring.employment = async (...a: Parameters<HiringService["employment"]>) => {
        await employment(...a);
        office.later(25);
        await office.turn();
      };
      await office.suspend().finally(() => (hiring.employment = employment));
      for (const hours of [0, 23, 2, 48]) {
        office.later(hours * 60);
        await office.turn();
        const p = await now(one);
        assert.deepEqual([p.status, /the Software Factory is suspended/i.test(p.reason ?? "")], ["opening", true], `${hours} hours later: ${p.reason}`);
      }
      await office.resume();
      const mine = await office.pullWhen(one.fae.orderId, (p) => p.status === "needs_you");
      assert.equal(there.out("feat/long-pause").pushes, 0);
      ok(await office.decide(mine.intentId, "again"));
      await office.pullWhen(one.fae.orderId, (p) => p.status === "opened");
      await madeOnce(one);
    });

    test("a project that lets none go by themselves any more ends what still waited, and none of it comes back when it does again", async () => {
      const project = await office.binding({ automaticPullRequests: true });
      const fae = await office.engineer({ project });
      await fae.verified("feat/switched", fileOf("feat/switched"));
      // Let go without a person, and its provider asks to be left alone before anything of it is sent.
      office.stopsAt("after_consume_before_dispatch", "branch", () => busy());
      const going = fae.propose();
      const waits = await waitsForItsNextTry(fae.orderId);
      assert.deepEqual([waits.automatic, there.out("feat/switched").pushes], [true, 0]);
      await office.says(project, { automaticPullRequests: false });
      const ended = await office.pullWhen(fae.orderId, (p) => p.status === "failed");
      assert.match(ended.reason ?? "", /^It was let go without a person's approval, and the project .+ does not let one go without a person's approval now\./);
      assert.equal((await going).isError, true);
      await office.says(project, { automaticPullRequests: true });
      office.later(25);
      await office.turn();
      const still = await office.pull(fae.orderId);
      assert.deepEqual([still.status, still.proposalId, there.out("feat/switched").pushes, still.may], ["failed", ended.proposalId, 0, ["propose"]]);
      // Whoever proposes it now has it go as the project says now.
      assert.match((await fae.propose()).text, /^The pull request is open: https:/);
      assert.equal(there.out("feat/switched").pushes, 1);
    });

    test("a project's switch that is off for a while is noticed wherever what it let go stands, and a person's word counts from when it is given", async () => {
      let project = await office.binding({ automaticPullRequests: true });
      const offForAWhile = async (): Promise<void> => {
        await office.says(project, { automaticPullRequests: false });
        project = await office.says(project, { automaticPullRequests: true });
      };
      const lastAsked = (): Promise<number | null> => office.h.app.get(FactoryRepository).lastThatAsked(office.h.accountId ?? "", project.id);
      assert.equal(await lastAsked(), null);
      // Its branch is made, and the switch goes off and on before anybody knows. (Orbit Web may look between the two, or after.)
      const fae = await office.engineer({ project });
      await fae.verified("feat/blink", fileOf("feat/blink"));
      there.loses("push", offForAWhile);
      const said = await fae.propose();
      assert.equal(said.isError, true, said.text);
      const ended = await office.pullWhen(fae.orderId, (p) => p.status === "failed");
      assert.match(ended.reason ?? "", /^It was let go without a person's approval, and the project .+ (let none go without one for a while since|does not let one go without a person's approval now)\. Its branch feat\/blink stays on /);
      assert.deepEqual([there.out("feat/blink").pushes, there.out("feat/blink").pulls, await lastAsked()], [1, [], 2]);

      // Nobody answered three times, and its owner is asked. Whatever the switch did before they said that it goes on is over.
      const again = await office.engineer({ project });
      await again.verified("feat/blink-2", fileOf("feat/blink-2"));
      there.fault(there.opens, "drop", 3);
      const going = again.propose();
      const asks = await eventually(
        async () => {
          office.later(5);
          await office.turn();
          return office.pull(again.orderId);
        },
        (p) => p.status === "needs_you",
        30_000,
      );
      await going;
      const rulesOf = async (): Promise<number> => Number((await office.h.sql("SELECT binding_revision AS n FROM factory.dispatch_intents WHERE id = $1", [asks.intentId]))[0]?.n);
      assert.equal(await rulesOf(), 3);
      await offForAWhile();
      ok(await office.decide(asks.intentId, "again"));
      await office.pullWhen(again.orderId, (p) => p.status === "opened");
      assert.deepEqual([there.out("feat/blink-2").pushes, there.out("feat/blink-2").pulls.length, await lastAsked(), await rulesOf()], [1, 1, 4, 5]);
    });

    test("what lets one go is taken back for a while: what was let go before ends there, and does not go once it is given again", async () => {
      const engineer = async (command: string): Promise<void> => {
        const { employeeId } = await office.readiness();
        const { version } = ok<EmployeeDetail>(await office.b.get(`/api/employees/${employeeId}`));
        ok(await office.b.send("POST", `/api/employees/${employeeId}/employment`, { command, reason: "for the test", ...(command === "suspend" ? { held: "keep_paused" } : {}) }, ifMatch(version)));
      };
      let undo: (() => Promise<unknown>) | null = null;
      const ways: { what: string; off: () => Promise<unknown>; on: () => Promise<unknown>; why: RegExp }[] = [
        { what: "access", off: () => office.access("READ_ONLY"), on: () => office.access("READ_WRITE"), why: /^The engineer's access does not let it: / },
        { what: "policy", off: async () => (undo = await office.rule("repository.pull_request", "deny")), on: async () => undo?.(), why: /^The account's policy does not let a pull request be opened on / },
        { what: "employment", off: () => engineer("suspend"), on: () => engineer("reinstate"), why: /^The Software Factory's engineer is not at work now\./ },
      ];
      for (const { what, off, on, why } of ways) {
        const branch = `feat/taken-back-${what}`;
        const one = await proposed(branch);
        busy();
        ok(await office.approve(one.p.approvalId));
        await waitsForItsNextTry(one.fae.orderId);
        await off();
        const ended = await office.pullWhen(one.fae.orderId, (p) => p.status !== "opening");
        assert.equal(ended.status, "failed", what);
        assert.match(ended.reason ?? "", why, what);
        await on();
        office.later(25);
        await office.turn();
        assert.deepEqual([(await now(one)).status, there.out(branch).pushes], ["failed", 0], `${what}, given again`);
      }
    });

    test("an installation that lets none go by themselves any more ends what still waited when its server starts, and the next start does not bring it back", async () => {
      const fae = await office.engineer({ project: { automaticPullRequests: true } });
      await fae.verified("feat/installation", fileOf("feat/installation"));
      office.stopsAt("after_consume_before_dispatch", "branch", () => busy());
      const going = fae.propose().catch(() => null);
      assert.equal((await waitsForItsNextTry(fae.orderId)).automatic, true);
      await office.again({ ORBIT_WEB_FACTORY_AUTO_PR: "false" });
      await office.turn();
      const ended = await office.pullWhen(fae.orderId, (p) => p.status !== "opening");
      assert.deepEqual([ended.status, ended.reason], ["failed", "It was let go without a person's approval, and this installation opens none without a person's approval now."]);
      await office.again();
      office.later(25);
      await office.turn();
      assert.deepEqual([(await office.pull(fae.orderId)).status, there.out("feat/installation").pushes], ["failed", 0]);
      await going;
    });

    test("a server that stops, wherever it does, leaves no second branch and no second pull request", async () => {
      // Before the approval is spent: it is not.
      const one = await proposed("feat/stop-1");
      office.stopsAt("before_consume");
      assert.equal((await office.approve(one.p.approvalId)).status, 409);
      assert.equal((await office.approval(one.p.approvalId)).state, "granted");
      ok(await office.b.send("POST", `/api/governance/approvals/${one.p.approvalId}/execute`, {}));
      await rested(one);
      await madeOnce(one);

      // After it was spent and before anything was sent, before its branch or before itself; or after what came of its branch
      // was written down: it goes on.
      for (const [branch, point, step] of [["feat/stop-2", "after_consume_before_dispatch", "branch"], ["feat/stop-3", "after_consume_before_dispatch", "pull_request"], ["feat/stop-4", "after_result_before_wake", "branch"]] as const) {
        const x = await proposed(branch);
        office.stopsAt(point, step);
        ok(await office.approve(x.p.approvalId));
        await rested(x);
        assert.equal((await office.pullWhen(x.fae.orderId, (p) => p.status === "opened")).headBranch, branch);
        await madeOnce(x);
      }

      // After it was sent, and before what came of it was written down: whoever comes next knows only that it may have been,
      // and reads.
      for (const [branch, step] of [["feat/stop-5", "branch"], ["feat/stop-6", "pull_request"]] as const) {
        const x = await proposed(branch);
        office.stopsAt("after_provider_before_persist", step);
        ok(await office.approve(x.p.approvalId));
        const held = await rested(x);
        assert.equal(held.status, "opening", "whoever has it may still be at it");
        office.later(6);
        await rested(x);
        await madeOnce(x);
      }
    });

    test("one that was written down and never sent is not sent again by itself: a person says", async () => {
      const one = await proposed("feat/unsent");
      office.stopsAt("after_attempt_before_send", "branch");
      ok(await office.approve(one.p.approvalId));
      await rested(one);
      office.later(6);
      const asks = await rested(one);
      assert.equal(asks.status, "needs_you");
      assert.match(asks.reason ?? "", /Nothing of it is on [\s\S]+Orbit Web does not send it again by itself/);
      const [item] = await office.asked(one.fae.orderId);
      assert.deepEqual([item?.kind, item?.waiting, item?.reason], ["reconciliation", null, asks.reason]);
      assert.deepEqual([there.out("feat/unsent").pushes, asks.may], [0, ["look", "again", "stop"]]);
      const looked = ok<{ said: string }>(await office.look(asks.intentId));
      assert.match(looked.said, /neither the branch feat\/unsent nor a pull request/);
      assert.equal(there.out("feat/unsent").pushes, 0, "to look is only that");
      ok(await office.decide(asks.intentId, "again"));
      await rested(one);
      await madeOnce(one);
      const twice = await office.decide(asks.intentId, "again");
      assert.deepEqual([twice.status, codeOf(twice)], [409, "nothing_to_decide"]);
    });

    test("an answer that is lost is read back: what is there is taken for what it is, and what is not is sent once more at most", async () => {
      // The branch arrived, and nobody said so.
      const one = await proposed("feat/lost-1");
      there.loses("push", "lose");
      ok(await office.approve(one.p.approvalId));
      await rested(one);
      await madeOnce(one);

      // The pull request was opened, and nobody said so.
      const two = await proposed("feat/lost-2");
      there.fault(there.opens, "lose");
      const before = opened();
      ok(await office.approve(two.p.approvalId));
      await rested(two);
      await madeOnce(two);
      assert.equal(opened() - before, 1);

      // The pull request never got there: while it may still be on its way nothing is sent, and then it is.
      const three = await proposed("feat/lost-3");
      there.fault(there.opens, "drop");
      ok(await office.approve(three.p.approvalId));
      const unknown = await rested(three);
      assert.deepEqual([unknown.status, unknown.branchOut, unknown.may], ["unknown", true, ["look", "cancel"]]);
      const seen = ok<{ said: string }>(await office.look(unknown.intentId));
      assert.match(seen.said, /The branch feat\/lost-3 is on .+ at the commit that was decided on, and no pull request of it/);
      await office.turn();
      assert.deepEqual(there.out("feat/lost-3").pulls, [], "neither a look nor time that is not up sends it again");
      office.later(5);
      await rested(three);
      await madeOnce(three);

      // Nobody answers three times: a person is asked, and their word lets it go on.
      const four = await proposed("feat/lost-4");
      there.fault(there.opens, "drop", 3);
      ok(await office.approve(four.p.approvalId));
      for (let i = 0; i < 3; i += 1) {
        await rested(four);
        office.later(5);
      }
      const asks = await rested(four);
      assert.deepEqual([asks.status, /after 3 tries nobody answered/.test(asks.reason ?? "")], ["needs_you", true], asks.reason ?? "");
      ok(await office.decide(asks.intentId, "again"));
      await rested(four);
      await madeOnce(four);
    });

    test("somebody opened one by hand of the very branch: it is that one", async () => {
      const one = await proposed("feat/hand");
      let number = 0;
      office.stopsAt("after_attempt_before_send", "pull_request", () => void (number = there.openByHand("feat/hand", there.base, "By hand")), true);
      ok(await office.approve(one.p.approvalId));
      const p = await rested(one);
      assert.equal(p.number, number);
      await madeOnce(one);

      // Onto another branch, it is somebody's, and a person looks at it.
      there.git.git("branch", "--force", "other", there.base);
      const two = await proposed("feat/hand-2");
      office.stopsAt("after_attempt_before_send", "pull_request", () => {
        there.openByHand("feat/hand-2", "other", "By hand");
        there.fault(there.opens, "lose");
      }, true);
      ok(await office.approve(two.p.approvalId));
      const asks = await rested(two);
      assert.ok(asks.status === "needs_you" || asks.status === "opened", JSON.stringify(asks));
    });

    test("two servers make one of it, and an answer that comes after its time is up changes nothing", async () => {
      const second = await office.beside();
      let goes = (): void => undefined;
      try {
        const one = await proposed("feat/two");
        ok(await office.approve(one.p.approvalId));
        await office.turn(office.h, second);
        await madeOnce(one);

        // The first one's push is slow. Nobody else takes it up while it may still be at it.
        const two = await proposed("feat/slow");
        let arrives = (): void => undefined;
        const [reached, released] = [new Promise<void>((r) => (arrives = r)), new Promise<void>((r) => (goes = r))];
        there.loses("push", async () => {
          arrives();
          await released;
        });
        ok(await office.approve(two.p.approvalId));
        await reached;
        await office.tick(second);
        assert.deepEqual([(await now(two)).status, there.out("feat/slow").pushes], ["opening", 1]);
        // Its time is up: whoever comes next reads, finds nothing, and asks a person. Then the push arrives after all.
        office.later(6);
        await office.tick(second);
        const asks = await office.pullWhen(two.fae.orderId, (p) => p.status === "needs_you");
        goes();
        await eventually(() => there.tip("feat/slow"), (t) => t !== null, 20_000);
        await office.turn(office.h, second);
        assert.deepEqual([(await now(two)).status, there.out("feat/slow").pulls], ["needs_you", []], "whoever was too late says nothing any more");
        const looked = ok<{ said: string }>(await office.look(asks.intentId));
        assert.match(looked.said, /The branch feat\/slow is on /);
        ok(await office.decide(asks.intentId, "again"));
        await office.turn(office.h, second);
        await madeOnce(two);
      } finally {
        goes();
        await second.close(true);
      }
    });

    test("a person calls it off, wherever it stands: nothing more of it is written, and what may be out there is read", async () => {
      const one = await proposed("feat/off-1");
      ok(await office.cancel(one.p.proposalId, "Another way."));
      const off = await now(one);
      assert.deepEqual([off.status, off.reason, off.may], ["failed", "Another way.", ["propose"]]);
      await office.turn();
      assert.equal((await eventually(() => office.approval(one.p.approvalId), (a) => a.state !== "pending", 20_000)).state, "expired");
      const twice = await office.cancel(one.p.proposalId);
      assert.deepEqual([twice.status, codeOf(twice)], [409, "already_over"]);

      // Proposed again as it was, it is a new one, and waits for a person whoever let the first go.
      ok(await office.proposeAgain(one.p.proposalId));
      const again = await now(one);
      assert.deepEqual([again.status, again.headCommit === one.p.headCommit, again.tree], ["pending_approval", false, one.p.tree]);
      assert.notEqual(again.proposalId, one.p.proposalId);
      ok(await office.approve(again.approvalId));
      await rested(one);
      await madeOnce(one);
      const open = await office.cancel(again.proposalId);
      assert.deepEqual([open.status, codeOf(open)], [409, "already_open"]);

      // While nobody knows: its branch is found, and no pull request is opened of it.
      const two = await proposed("feat/off-2");
      there.loses("push", async () => void ok(await office.cancel(two.p.proposalId, "Stop.")));
      ok(await office.approve(two.p.approvalId));
      const ended = await rested(two);
      assert.deepEqual([ended.status, ended.branchOut, there.out("feat/off-2").pulls], ["failed", true, []]);
      assert.match(ended.reason ?? "", /^Stop\. Its branch feat\/off-2 stays/);

      // One nobody can settle ends where it is, when they say so.
      const three = await proposed("feat/off-3");
      office.stopsAt("after_attempt_before_send", "branch");
      ok(await office.approve(three.p.approvalId));
      await rested(three);
      office.later(6);
      const asks = await rested(three);
      ok(await office.decide(asks.intentId, "stop"));
      assert.deepEqual([(await now(three)).status, await office.asked(three.fae.orderId), there.out("feat/off-3").pushes], ["failed", [], 0]);

      // And one that was called off does not go on, whatever is found out there.
      const four = await proposed("feat/off-4");
      office.stopsAt("after_provider_before_persist", "branch");
      ok(await office.approve(four.p.approvalId));
      await rested(four);
      ok(await office.cancel(four.p.proposalId, "Stop."));
      there.git.git("branch", "--force", "feat/off-4", there.base);
      office.later(6);
      const odd = await rested(four);
      assert.deepEqual([odd.status, odd.may], ["needs_you", ["look", "stop"]], JSON.stringify(odd));
      const go = await office.decide(odd.intentId, "again");
      assert.deepEqual([go.status, codeOf(go)], [409, "called_off"], messageOf(go));
      ok(await office.decide(odd.intentId, "stop"));
      assert.deepEqual([(await now(four)).status, there.out("feat/off-4").pulls], ["failed", []]);
    });

    test("a newer candidate takes the place of the one that waits, and gets a pull request of its own beside one that is open", async () => {
      const one = await proposed("feat/newer");
      await one.fae.verifiedAgain(fileOf("feat/newer", 2));
      const outdated = await now(one);
      assert.deepEqual([outdated.status, outdated.may], ["outdated", ["cancel"]]);
      const late = await office.approve(one.p.approvalId);
      assert.deepEqual([late.status, /has another candidate now/.test(messageOf(late))], [409, true], messageOf(late));
      fine(await one.fae.propose());
      const next = await now(one);
      assert.deepEqual([next.status, next.proposalId === one.p.proposalId], ["pending_approval", false]);
      await office.turn();
      assert.equal((await eventually(() => office.approval(one.p.approvalId), (a) => a.state === "expired", 20_000)).result, null);
      ok(await office.approve(next.approvalId));
      await rested(one);
      await madeOnce(one);
      const first = await now(one);

      await one.fae.verifiedAgain(fileOf("feat/newer", 3));
      assert.equal((await now(one)).status, "outdated", "what is open is of an earlier candidate");
      const name = await one.fae.propose();
      assert.deepEqual([name.isError, /There is a branch feat\/newer/.test(name.text)], [true, true], name.text);
      fine(await one.fae.propose({ headBranch: "feat/newer-2" }));
      ok(await office.approve((await now(one)).approvalId));
      const second = await office.pullWhen(one.fae.orderId, (p) => p.status === "opened");
      assert.deepEqual([second.headBranch, second.earlier], ["feat/newer-2", [{ number: first.number, url: first.url, state: "open" }]]);
      assert.equal(there.tip("feat/newer"), first.headCommit, "the first is left where it is");
    });

    test("a verified candidate has one pull request, whatever its branch is called and whatever was proposed in between", async () => {
      const one = await proposed("feat/one-of-it", { project: { automaticPullRequests: true, allowSensitiveChanges: true, protectedPaths: ["db/**"] } });
      assert.equal(one.p.status, "opened", one.said);
      const { fae } = one;

      // The work goes on to a change that waits for a person, and comes back to the first one.
      await fae.verifiedAgain({ "db/tables.sql": "SELECT 1;\n" });
      fine(await fae.propose({ headBranch: "feat/one-of-it-2" }));
      assert.equal((await now(one)).status, "pending_approval");
      fae.git("rm", "--quiet", "db/tables.sql");
      assert.equal((await fae.verifiedAgain({}, "Without the tables")).tree, one.change.tree);
      const second = await fae.propose({ headBranch: "feat/one-of-it-3" });
      assert.deepEqual([second.isError, second.text.includes(one.p.url ?? "?")], [true, true], second.text);
      assert.match(second.text, /has its pull request already/);
      const back = await now(one);
      assert.deepEqual([back.status, back.number, back.url], ["opened", one.p.number, one.p.url], "what is open of the very candidate answers for the work");
      await office.turn();
      assert.deepEqual((await office.proposals(fae.orderId)).map((x) => x.proposalState), ["superseded", "completed"]);
      assert.deepEqual([(await now(one)).status, there.out("feat/one-of-it-2").pushes, there.out("feat/one-of-it-3").pushes], ["opened", 0, 0]);
      assert.equal((await fae.handsIn()).isError, false);

      // Two that are worked out side by side, under two names: one of them is made.
      const both = await office.engineer({ project: { automaticPullRequests: true } });
      await both.verified("feat/side-1", fileOf("feat/side-1"));
      const said = await Promise.all([both.propose({ headBranch: "feat/side-1" }), both.propose({ headBranch: "feat/side-2" })]);
      await office.turn();
      const p = await office.pullWhen(both.orderId, (x) => x.status === "opened");
      const out = ["feat/side-1", "feat/side-2"].map((branch) => there.out(branch));
      assert.deepEqual([out[0]!.pushes + out[1]!.pushes, out[0]!.pulls.length + out[1]!.pulls.length, p.earlier], [1, 1, []], JSON.stringify({ said, out }));
      assert.deepEqual(said.map((x) => x.isError).sort(), [false, true], JSON.stringify(said));
    });

    test("the newest verification of a candidate is what is known of it: one that fails takes what an earlier one said", async () => {
      const one = await proposed("feat/flaky");
      const failed = await one.fae.use("factory_verify_candidate", { repositoryLeaf: there.leaf, headBranch: "feat/flaky", checks: [...CHECKS, { name: "stricter", kind: "unit_test", command: "node --test none.test.mjs" }] });
      assert.match(failed.text, /FAIL/);
      const late = await office.approve(one.p.approvalId);
      assert.deepEqual([late.status, /does not count as verified any more/.test(messageOf(late))], [409, true], messageOf(late));
      const again = await one.fae.propose({ headBranch: "feat/flaky-2" });
      assert.deepEqual([again.isError, /control-plane verification has not passed/.test(again.text)], [true, true], again.text);
      await office.turn();
      const gone = await now(one);
      assert.deepEqual([gone.status, /does not count as verified any more/.test(gone.reason ?? ""), there.out("feat/flaky").pushes], ["outdated", true, 0], gone.reason ?? "");
      assert.equal((await eventually(() => office.approval(one.p.approvalId), (a) => a.state === "expired", 20_000)).result, null);

      // It passes again, and is proposed anew.
      await one.fae.verifiedAgain(null);
      fine(await one.fae.propose());
      ok(await office.approve((await now(one)).approvalId));
      await rested(one);
      await madeOnce(one);
    });

    test("what a person did not approve is not put before them again as it was", async () => {
      const one = await proposed("feat/no");
      await office.reject(one.p.approvalId);
      const no = await office.pullWhen(one.fae.orderId, (p) => p.status === "failed");
      assert.match(no.reason ?? "", /did not approve it/);
      const same = await one.fae.propose();
      assert.deepEqual([same.isError, /did not approve this very pull request/.test(same.text)], [true, true], same.text);
      fine(await one.fae.propose({ title: "Totals agree, and why" }));
    });

    test("work that is called off takes what waits of it along, and what may be out there is only read", async () => {
      const one = await proposed("feat/gone-1");
      await office.callsOff(one.fae.orderId);
      const refused = await office.approve(one.p.approvalId);
      assert.deepEqual([refused.status, /was cancelled/.test(messageOf(refused))], [409, true], messageOf(refused));
      await office.turn();
      assert.deepEqual([(await now(one)).status, (await eventually(() => office.approval(one.p.approvalId), (a) => a.state === "expired", 20_000)).state], ["failed", "expired"]);

      const two = await proposed("feat/gone-2");
      there.loses("push", () => office.callsOff(two.fae.orderId));
      ok(await office.approve(two.p.approvalId));
      const ended = await rested(two);
      assert.deepEqual([ended.status, ended.branchOut, there.out("feat/gone-2").pulls], ["failed", true, []]);
      assert.match(ended.reason ?? "", /the work it is of was cancelled[\s\S]+Its branch feat\/gone-2 stays/i);
      const again = await office.proposeAgain(two.p.proposalId);
      assert.deepEqual([again.status, codeOf(again)], [409, "order_not_active"]);

      // One that waits for its next try does not wait for it to be told.
      const three = await proposed("feat/gone-3");
      busy();
      ok(await office.approve(three.p.approvalId));
      await waitsForItsNextTry(three.fae.orderId);
      await office.callsOff(three.fae.orderId);
      const gone = await office.pullWhen(three.fae.orderId, (p) => p.status !== "opening");
      assert.deepEqual([gone.status, gone.reason, there.out("feat/gone-3").pushes], ["failed", "The work it is of was cancelled.", 0]);
      office.later(25);
    });

    test("what its provider does not take now is tried again later, and what it refuses for good is said", async () => {
      const one = await proposed("feat/limit");
      there.fault(there.opens, { status: 429, headers: { "retry-after": "120" }, body: { message: "Slow down" } });
      ok(await office.approve(one.p.approvalId));
      const waits = await rested(one);
      assert.deepEqual([waits.status, waits.branchOut, there.out("feat/limit").pulls], ["opening", true, []]);
      assert.ok(Date.parse(waits.nextAt ?? "") - office.now().getTime() > 100_000, "for as long as it said");
      await office.turn();
      assert.equal(there.out("feat/limit").pulls.length, 0);
      office.later(3);
      await rested(one);
      await madeOnce(one);

      // The same where it was only to be read: nothing at all is asked of it meanwhile.
      const asks = await proposed("feat/limit-read");
      there.fault(there.lists, { status: 429, headers: { "retry-after": "1200" }, body: { message: "Slow down" } });
      ok(await office.approve(asks.p.approvalId));
      const left = await rested(asks);
      assert.deepEqual([left.status, left.branchOut, Date.parse(left.nextAt ?? "") - office.now().getTime() > 19 * 60_000], ["opening", true, true], `taken up again at ${left.nextAt}`);
      const asked = there.asked();
      office.later(10);
      await office.turn();
      assert.equal(there.asked(), asked);
      office.later(11);
      await rested(asks);
      await madeOnce(asks);

      // The sign-in may not write there any more.
      const two = await proposed("feat/closed");
      there.mayWrite(false);
      const refused = await office.approve(two.p.approvalId);
      assert.deepEqual([refused.status, /Nothing can be written to/.test(messageOf(refused)), there.out("feat/closed").pushes], [409, true, 0], messageOf(refused));
      there.mayWrite(true);
      ok(await office.b.send("POST", `/api/governance/approvals/${two.p.approvalId}/execute`, {}));
      await rested(two);
      await madeOnce(two);
    });

    test("work is given no target that nothing here can bring it to: this installation opens pull requests, and releases nothing", async () => {
      const { supportedTargets, closedTargets } = await office.readiness();
      assert.deepEqual([supportedTargets, closedTargets], [["LOCAL_VERIFIED", "PR_VERIFIED"], (["STAGING_VERIFIED", "PRODUCTION_VERIFIED"] as const).map((target) => ({ target, by: "installation" }))]);
      const project = await office.binding();
      for (const target of ["STAGING_VERIFIED", "PRODUCTION_VERIFIED"] as const) await assert.rejects(office.transfer(target, project), /"delivery_target_not_supported".*nothing on this installation carries out what it asks for/, target);
      const opens = await office.transfer("PR_VERIFIED", project);
      await office.callsOff(opens.id);
    });
  });
}
