// ACCEPTED WORK ITS DESK COULD NOT TAKE, KEPT AND TOLD (0.8.2), through the real API and a scripted sandbox provider. When
// an accepted assignment's work tree cannot be published -- the desk's quota cannot hold it, the desk moved since the tree
// was made from it, or the tree holds what its employee cannot read -- nothing goes quietly: the tree is KEPT (its
// workspace stays), the publication says why, the owner is asked in Needs me, and the employee's next work WAITS for it,
// because that work would start from a desk without what was accepted. The owner publishes one kept for the quota once
// the desk can hold it, or lets any go; either way the next work starts, from a desk that holds what it says.
// A desk that gives no answer is asked again -- never let go, never published twice; work accepted while its attempt is
// still ending reaches the desk once the attempt has ended; a tree being published is answered by nobody until the desk
// has; only a person answers a kept tree, and every word refused is on the account's chain; a deleted desk lets go what it
// kept. A stale or missing version is refused; another account finds nothing.
import assert from "node:assert/strict";
import { after, before, describe, test } from "node:test";
import { DEFAULT_PRESETS, type AssignmentView, type DeskKept, type DeskKeptResult, type DeskKeptTree, type DeskTree, type EmployeeCard, type EmployeeDeskList, type EmployeeDetail, type Inbox, type MissionAccepted, type MissionDetail, type OfficeOperations, type RuntimeConnection } from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { OWNER_WAIT_MS, WorkspacePublisher } from "../../src/contexts/execution/application/workspace-publisher.js";
import { movedSince, unreadableTree } from "../../src/contexts/execution/infrastructure/sandbox/allocator-protocol.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { DomainError } from "../../src/contexts/shared/domain.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { DeskService } from "../../src/contexts/workforce/application/desk.service.js";
import { program } from "../../src/testing/fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type ToolCaller } from "../../src/testing/fake-sandbox.js";
import { eventually, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const FAST = { ORBIT_WEB_SANDBOX_HOST: "127.0.0.1", ORBIT_WEB_WORKER_TICK_MS: "100", ORBIT_WEB_RUN_HEARTBEAT_MS: "300", ORBIT_WEB_RECOVERY_SWEEP_MS: "500", ORBIT_WEB_RUN_LEASE_MS: "2000", ORBIT_WEB_STOP_GRACE_MS: "300" };
const KiB = 1024;
const code = (r: Reply): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;
const ifMatch = (v: number) => ({ "if-match": `"${v}"` });

function ok<T>(r: Reply): T {
  assert.ok(r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body as T;
}

describe("accepted work its desk could not take: kept, told, published or let go", () => {
  let h: Harness;
  let b: Browser;
  let employee: EmployeeDetail;
  const sandbox = new FakeSandboxProvider();
  // What each attempt found in /work/notes as it began: what its desk held when its work tree was made.
  const saw: string[] = [];
  const account = () => h.accountId as string;
  const desk = () => sandbox.desks.get(employee.sandbox.id) as { version: number; files: Map<string, Buffer>; answer?: { digest: string | null } };
  const quota = (mib: number) => ((sandbox.quotas.get(employee.sandbox.id) as { deskMiB: number }).deskMiB = mib);
  const rootOf = (m: MissionDetail) => m.assignments.find((a) => a.parentId === null) as AssignmentView;
  const mission = async (id: string) => ok<MissionDetail>(await b.get(`/api/missions/${id}`));
  const tree = async () => ok<DeskTree>(await b.get(`/api/employees/${employee.id}/desk`));
  const keptOf = async () => ok<DeskKept>(await b.get(`/api/employees/${employee.id}/desk/kept`)).kept;
  const keptTree = async (assignmentId: string) => (await keptOf()).find((k) => k.assignmentId === assignmentId) as DeskKeptTree;
  const card = async () => ok<OfficeOperations>(await b.get("/api/office/operations")).employees.find((e) => e.id === employee.id) as EmployeeCard;
  const openItems = async () => ok<Inbox>(await b.get("/api/inbox")).items;
  const publication = async (assignmentId: string) => (await h.sql("SELECT state, refusal, digest, reason, decided_by, tries, last_error, version FROM workforce.desk_publications WHERE account_id = $1 AND assignment_id = $2", [account(), assignmentId]))[0];
  const decisionOf = async (assignmentId: string) => (await h.sql("SELECT state, resolution FROM workforce.decisions WHERE account_id = $1 AND kind = 'desk_publication' AND assignment_id = $2", [account(), assignmentId])).map((r) => [r.state, r.resolution]);
  const runOf = async (assignmentId: string) => (await h.sql("SELECT state, waiting_code FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY created_at DESC LIMIT 1", [account(), assignmentId]))[0];
  const scratch = async (assignmentId: string) => (await h.sql("SELECT 1 FROM workforce.storage_usage WHERE account_id = $1 AND category = 'scratch' AND owner_ref = $2", [account(), assignmentId])).length;
  const jobOf = async (key: string) => (await h.sql("SELECT state, attempts FROM workforce.jobs WHERE account_id = $1 AND kind = 'desk.publish' AND dedup_key = $2", [account(), key]))[0];
  const publishUrl = (assignmentId: string) => `/api/employees/${employee.id}/desk/kept/${assignmentId}/publish`;
  const letGoUrl = (assignmentId: string) => `/api/employees/${employee.id}/desk/kept/${assignmentId}/let-go`;

  // A publish job that failed, tried again now rather than after its pause.
  async function retryNow(): Promise<void> {
    await h.sql("UPDATE workforce.jobs SET run_at = now() WHERE account_id = $1 AND kind = 'desk.publish' AND state = 'retry_wait'", [account()]);
    h.app.get(JobQueue).kick();
  }

  // Every publish job of the account still to come, run now and finished: what a test then counts is its own doing.
  async function quiet(): Promise<void> {
    await eventually(
      async () => {
        await h.sql("UPDATE workforce.jobs SET run_at = now() WHERE account_id = $1 AND kind = 'desk.publish' AND state IN ('ready', 'retry_wait')", [account()]);
        h.app.get(JobQueue).kick();
        return Number((await h.sql("SELECT count(*) AS n FROM workforce.jobs WHERE account_id = $1 AND kind = 'desk.publish' AND state IN ('ready', 'retry_wait', 'leased')", [account()]))[0]?.n);
      },
      (n) => n === 0,
      10_000,
    );
  }

  async function give(title: string): Promise<string> {
    const r = await b.send("POST", "/api/missions", { title, goal: title, targetEmployeeId: employee.id, whenBusy: "enqueue", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [] }, { "idempotency-key": `kept-${title.toLowerCase().replace(/[^a-z0-9]+/g, "-")}` });
    assert.ok(r.status === 201 || r.status === 202, `${r.status} ${JSON.stringify(r.body)}`);
    return (r.body as MissionAccepted).missionId;
  }

  const handedIn = (id: string) => eventually(() => mission(id), (m) => m.handoffs.length === 1 && rootOf(m).state === "AWAITING_ACCEPTANCE", 15_000);

  async function accept(id: string): Promise<string> {
    const m = await handedIn(id);
    const root = rootOf(m);
    ok(await b.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: m.handoffs.at(-1)?.digest }, ifMatch(root.version)));
    return root.id;
  }

  // A mission's tree the desk's quota cannot hold, accepted and kept: its assignment.
  async function keptForQuota(missionId: string): Promise<string> {
    quota(1);
    const assignmentId = await accept(missionId);
    await eventually(() => publication(assignmentId), (p) => p?.state === "kept", 10_000);
    return assignmentId;
  }

  before(async () => {
    h = await startHarness({ overrides: [[SANDBOX_PROVIDER, sandbox]], env: FAST });
    b = h.owner as Browser;
    assert.equal((await b.send("POST", "/api/office/setup", { name: "Kept office" })).status, 200);
    const connection = ((await b.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections.find((c) => c.runtime === "claude" && c.auth === "connected") as RuntimeConnection;
    const model = connection.catalog.models[0] as { id: string; efforts: string[] };
    sandbox.cli.on(program("claude"), {
      spawn: scriptedEmployee(async (t: ToolCaller) => {
        const n = saw.length + 1;
        saw.push((await t.call("list_files", { path: "/work/notes" })).text);
        await t.call("write_file", { path: `/work/notes/${n}.md`, content: "x".repeat(50 * KiB) });
        await t.call("write_file", { path: "/output/report.md", content: `Report ${n}.\n` });
        await t.call("submit_handoff", { summary: `Wrote note ${n}.` });
      }),
    });
    const hired = await b.send("POST", "/api/employees", {
      name: "Lan",
      profile: { title: "Analyst", duties: "Reports.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution: { runtime: "claude", connectionId: connection.id, model: model.id, effort: model.efforts[0] ?? null, webSearch: false, orbitPlugin: false }, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
      resources: DEFAULT_PRESETS[0]?.profile,
      skipProbation: true,
      skipReason: "a test employee",
    });
    assert.equal(hired.status, 201, JSON.stringify(hired.body));
    employee = await eventually(async () => (await b.get(`/api/employees/${(hired.body as EmployeeDetail).id}`)).body as EmployeeDetail, (d) => d.sandbox.state === "READY");
    // A desk that is nearly full: a note of 50 KiB more is more than its quota of 1 MiB can hold.
    desk().files.set("work/big.bin", Buffer.alloc(1000 * KiB, 1));
    quota(1);
  });
  after(() => h?.close());

  let first: string;
  let firstAssignment: string;
  let second: string;
  let third: string;

  test("accepted work the desk's quota cannot hold is kept with its workspace, the owner is asked, and the next work waits for it", async () => {
    first = await give("First note");
    await handedIn(first);
    second = await give("Second note");
    third = await give("Third note");
    firstAssignment = await accept(first);

    const kept = await eventually(() => publication(firstAssignment), (p) => p?.state === "kept", 10_000);
    assert.deepEqual([kept?.refusal, kept?.digest, kept?.tries, kept?.last_error], ["quota", null, 1, null]);
    assert.match(String(kept?.reason), /quota/);
    assert.equal(sandbox.workspaces.has(firstAssignment), true, "the kept tree's workspace stays: it is what may still be published");
    assert.equal(desk().files.has("work/notes/1.md"), false, "nothing of it reached the desk");
    assert.equal(desk().version, 0);

    // The next work is claimed and waits: started now, it would begin from a desk without the accepted note.
    const next = rootOf(await eventually(() => mission(second), (m) => rootOf(m).state === "ASSIGNED", 10_000));
    await eventually(() => runOf(next.id), (r) => r?.waiting_code === "desk_kept", 10_000);
    assert.equal(saw.length, 1, "no attempt of the next work started");

    // Needs me says so, about the accepted mission.
    const item = (await eventually(openItems, (xs) => xs.some((x) => x.kind === "desk_publication"))).find((x) => x.kind === "desk_publication");
    assert.deepEqual([item?.missionId, item?.assignmentId], [first, firstAssignment]);
    assert.match(String(item?.reason), /quota/);

    // The Office says who the employee waits for: the owner, at that item.
    const c = await eventually(card, (x) => x.operational.waiting?.reason === "desk_publication");
    assert.deepEqual([c.operational.state, c.operational.waiting?.responsible], ["waiting", { kind: "owner", decisionId: item?.id }]);

    // The desk's kept work names it; a clean waits for it; the list counts it.
    const k = await keptOf();
    assert.deepEqual(
      k.map((x) => [x.assignmentId, x.missionId, x.missionTitle, x.state, x.refusal, x.deskVersion, x.canPublish, x.lastError]),
      [[firstAssignment, first, "First note", "kept", "quota", 0, true, null]],
    );
    const t = await tree();
    assert.deepEqual([t.clean.allowed, /kept/.test(t.clean.why ?? "")], [false, true]);
    const listed = ok<EmployeeDeskList>(await b.get("/api/office/desks")).desks.find((d) => d.employeeId === employee.id);
    assert.deepEqual([listed?.kept, listed?.canClean], [1, false]);
  });

  test("publishing it waits until the desk can hold it, at the version read; then the desk holds it, the item is answered and the next work starts from it", async () => {
    const url = publishUrl(firstAssignment);
    const v = (await keptTree(firstAssignment)).version;
    assert.equal((await b.send("POST", url, {})).status, 428, "it names the version it was read at");
    assert.equal((await b.send("POST", url, {}, ifMatch(v + 1))).status, 412);
    const bob = await h.as("bob");
    assert.equal((await bob.send("POST", url, {}, ifMatch(v))).status, 404, "another account's employee is not found");

    // Asked while the desk still cannot hold it: refused again, and nothing on the desk changed. The tree is kept as it
    // was, at a version of its own: the word that asked it was spent.
    const full = await b.send("POST", url, {}, ifMatch(v));
    assert.deepEqual([full.status, code(full)], [409, "desk_refused"]);
    assert.match(JSON.stringify(full.body), /quota/);
    const again = await keptTree(firstAssignment);
    assert.deepEqual([again.state, again.refusal, again.canPublish, again.version > v], ["kept", "quota", true, true]);
    assert.match(JSON.stringify(full.body), new RegExp(`"version":${again.version}\\b`), "the refusal names the version it is kept at now");
    assert.equal(sandbox.workspaces.has(firstAssignment), true);
    assert.equal(desk().version, 0);
    assert.equal((await b.send("POST", url, {}, ifMatch(v))).status, 412, "the version read before it was asked is stale");

    // The owner gives the desk room (Resources), and publishes it.
    quota(2);
    const done = ok<DeskKeptResult>(await b.send("POST", url, {}, ifMatch(again.version)));
    assert.deepEqual([done.assignmentId, done.state, done.deskVersion], [firstAssignment, "published", 1]);
    assert.match(String(done.digest), /^[0-9a-f]{64}$/);
    assert.equal(done.digest, desk().answer?.digest, "what the desk said it holds");
    assert.equal(desk().files.has("work/notes/1.md"), true);
    const row = await publication(firstAssignment);
    assert.deepEqual([row?.state, row?.digest, String(row?.decided_by).startsWith("owner:")], ["published", done.digest, true]);
    await eventually(() => sandbox.workspaces.has(firstAssignment), (x) => x === false, 10_000);
    assert.deepEqual(await decisionOf(firstAssignment), [["resolved", "published"]]);
    // Again: it is no longer kept.
    const twice = await b.send("POST", url, {}, ifMatch(done.version));
    assert.deepEqual([twice.status, code(twice)], [409, "not_kept"]);

    // The next work starts now, from the desk that holds the first note.
    await handedIn(second);
    assert.match(saw[1] as string, /1\.md/);
    assert.equal((await keptOf()).length, 0);
    // The person's word each time: publish it (what the desk made of it is the publisher's to tell).
    const recorded = await h.sql("SELECT data->>'command' AS command, data->>'detail' AS detail FROM audit_events WHERE account_id = $1 AND event_type = 'office.command' AND data->>'command' LIKE 'employee.desk.kept.%' ORDER BY seq", [account()]);
    assert.deepEqual(
      recorded.map((r) => [r.command, r.detail]),
      [
        ["employee.desk.kept.publish", "publishing; the desk at version 0"],
        ["employee.desk.kept.publish", "publishing; the desk at version 0"],
      ],
    );
  });

  test("letting it go removes the kept tree and gives its scratch back; the next work starts from the desk as it was", async () => {
    const secondAssignment = await keptForQuota(second);
    const next = rootOf(await eventually(() => mission(third), (m) => rootOf(m).state === "ASSIGNED", 10_000));
    await eventually(() => runOf(next.id), (r) => r?.waiting_code === "desk_kept", 10_000);
    assert.equal(await scratch(secondAssignment), 1, "the kept tree's scratch stays committed");

    const v = (await keptTree(secondAssignment)).version;
    assert.equal((await b.send("POST", letGoUrl(secondAssignment), {}, ifMatch(v + 1))).status, 412);
    const gone = ok<DeskKeptResult>(await b.send("POST", letGoUrl(secondAssignment), {}, ifMatch(v)));
    assert.deepEqual([gone.state, gone.deskVersion, gone.digest], ["let_go", 1, null]);
    assert.equal((await publication(secondAssignment))?.state, "let_go");
    await eventually(() => sandbox.workspaces.has(secondAssignment), (x) => x === false, 10_000);
    await eventually(() => scratch(secondAssignment), (n) => n === 0, 10_000);
    assert.deepEqual(await decisionOf(secondAssignment), [["resolved", "let go"]]);
    const after_ = await b.send("POST", publishUrl(secondAssignment), {}, ifMatch(gone.version));
    assert.deepEqual([after_.status, code(after_)], [409, "not_kept"], "let go is for good");

    await handedIn(third);
    assert.match(saw[2] as string, /1\.md/);
    assert.doesNotMatch(saw[2] as string, /2\.md/, "what was let go never reaches the desk");
    assert.equal(desk().files.has("work/notes/2.md"), false);
    assert.deepEqual([desk().version, (await keptOf()).length], [1, 0]);
    const types = await h.sql("SELECT type FROM workforce.events WHERE account_id = $1 AND type IN ('DeskPublished', 'DeskTreeLetGo') ORDER BY seq", [account()]);
    assert.deepEqual(types.map((r) => r.type), ["DeskPublished", "DeskPublished", "DeskPublished", "DeskPublished", "DeskTreeLetGo"], "kept, refused again, published by the owner, kept, let go");
  });

  test("a desk that gives no answer is asked again, never let go and never published twice: one that cannot be reached, then one whose answer is lost", async () => {
    await quiet();
    quota(64);
    sandbox.publishFailures = 1;
    sandbox.publishAnswersLost = 1;
    const asked = sandbox.publishes.length;
    const thirdAssignment = await accept(third);
    const job = `accepted:${thirdAssignment}`;

    // The allocator could not be reached: the claim stays, what asking it cost is on it, and the job tries again later.
    const unreached = await eventually(() => publication(thirdAssignment), (p) => Number(p?.tries) === 1, 10_000);
    await eventually(() => jobOf(job), (j) => j?.state === "retry_wait" && Number(j.attempts) === 1, 10_000);
    assert.deepEqual([unreached?.state, unreached?.refusal, unreached?.digest], ["publishing", null, null]);
    assert.match(String(unreached?.last_error), /could not be reached/);
    const shown = await keptTree(thirdAssignment);
    assert.deepEqual([shown.state, shown.refusal, shown.canPublish], ["publishing", null, false]);
    assert.match(String(shown.lastError), /could not be reached/);
    assert.equal(desk().version, 1, "nothing reached the desk");
    const t = await tree();
    assert.deepEqual([t.clean.allowed, /not reached its desk/.test(t.clean.why ?? "")], [false, true]);

    // Asked again: the desk takes it, and its answer is lost on the way back. The claim stays; the desk moved once, and
    // Orbit has not heard it.
    await retryNow();
    const lost = await eventually(() => publication(thirdAssignment), (p) => Number(p?.tries) === 2, 10_000);
    await eventually(() => jobOf(job), (j) => j?.state === "retry_wait" && Number(j.attempts) === 2, 10_000);
    assert.deepEqual([lost?.state, lost?.digest], ["publishing", null]);
    assert.match(String(lost?.last_error), /answer was lost/);
    assert.deepEqual([desk().version, desk().files.has("work/notes/3.md")], [2, true], "the desk took it");
    const sandboxRow = async () => (await h.sql("SELECT desk_version FROM workforce.sandboxes WHERE account_id = $1 AND employee_id = $2", [account(), employee.id]))[0];
    assert.equal((await sandboxRow())?.desk_version, 1);

    // Asked a third time: the desk answers as it did, and nothing is published again.
    await retryNow();
    const done = await eventually(() => publication(thirdAssignment), (p) => p?.state === "published", 10_000);
    assert.deepEqual([done?.tries, done?.last_error, done?.decided_by], [3, null, null]);
    assert.equal(done?.digest, desk().answer?.digest);
    assert.equal(desk().version, 2, "published once");
    assert.equal(sandbox.publishes.slice(asked).filter((a) => a === thirdAssignment).length, 3, "asked three times");
    assert.equal((await sandboxRow())?.desk_version, 2);
    assert.equal((await jobOf(job))?.state, "done");
    await eventually(() => sandbox.workspaces.has(thirdAssignment), (x) => x === false, 10_000);
    await eventually(() => scratch(thirdAssignment), (n) => n === 0, 10_000);
    assert.deepEqual(await decisionOf(thirdAssignment), [], "the owner was never asked");
    assert.equal((await keptOf()).length, 0);
  });

  test("work accepted while its attempt is still ending reaches the desk as soon as the attempt has ended, not a pause later", async () => {
    // The attempt's planes are not removed until the gate opens: its CLI has ended, the attempt has not.
    let open = (): void => undefined;
    sandbox.removeGate = new Promise<void>((resolve) => (open = resolve));
    try {
      const n = saw.length + 1;
      const assignmentId = await accept(await give("Fourth note"));
      // The desk is not asked while the attempt is ending: what it still writes would change the tree.
      await eventually(() => jobOf(`accepted:${assignmentId}`), (j) => j?.state === "retry_wait", 10_000);
      assert.equal((await runOf(assignmentId))?.state, "running", "accepted while its attempt is still ending");
      assert.equal(await publication(assignmentId), undefined);
      open();
      const done = await eventually(() => publication(assignmentId), (p) => p?.state === "published", 5_000);
      assert.match(String(done?.digest), /^[0-9a-f]{64}$/);
      assert.equal(desk().files.has(`work/notes/${n}.md`), true);
      assert.equal((await jobOf(`accepted:${assignmentId}`))?.state, "retry_wait", "published by the attempt's end, before the pause it was given is over");
    } finally {
      open();
      sandbox.removeGate = null;
    }
    await quiet();
  });

  test("a tree being published is answered by nobody until the desk has: the person's publish says so (202), and a let-go or another publish is refused meanwhile", async () => {
    const n = saw.length + 1;
    const assignmentId = await keptForQuota(await give("Fifth note"));
    const v = (await keptTree(assignmentId)).version;
    quota(64);
    let release = (): void => undefined;
    sandbox.publishGate = new Promise<void>((resolve) => (release = resolve));
    const publisher = h.app.get(WorkspacePublisher);
    publisher.ownerWaitMs = 200;
    try {
      const r = await b.send("POST", publishUrl(assignmentId), {}, ifMatch(v));
      assert.equal(r.status, 202, JSON.stringify(r.body));
      const said = r.body as DeskKeptResult;
      assert.deepEqual([said.state, said.digest, said.version], ["publishing", null, v + 1]);
      const shown = await keptTree(assignmentId);
      assert.deepEqual([shown.state, shown.refusal, shown.canPublish, shown.lastError, shown.version], ["publishing", "quota", false, null, v + 1]);
      for (const url of [letGoUrl(assignmentId), publishUrl(assignmentId)]) {
        const refused = await b.send("POST", url, {}, ifMatch(said.version));
        assert.deepEqual([refused.status, code(refused)], [409, "desk_publishing"], url);
      }
      assert.equal((await publication(assignmentId))?.state, "publishing");

      // The desk answers: published, and the item is answered for the person who asked.
      release();
      const done = await eventually(() => publication(assignmentId), (p) => p?.state === "published", 10_000);
      assert.equal(String(done?.decided_by).startsWith("owner:"), true);
      assert.deepEqual(await decisionOf(assignmentId), [["resolved", "published"]]);
      assert.equal(desk().files.has(`work/notes/${n}.md`), true);
      await eventually(() => sandbox.workspaces.has(assignmentId), (x) => x === false, 10_000);
    } finally {
      release();
      sandbox.publishGate = null;
      publisher.ownerWaitMs = OWNER_WAIT_MS;
    }
    // The job that would have asked on, had the desk not answered: it finds nothing more to do.
    await quiet();
    assert.equal((await publication(assignmentId))?.state, "published");
  });

  test("a tree that holds what its employee cannot read is kept, can only be let go, and never reaches the desk", async () => {
    const note = `notes/${saw.length + 1}.md`;
    sandbox.unreadable.add(`work/${note}`);
    try {
      const assignmentId = await accept(await give("Sixth note"));
      const kept = await eventually(() => publication(assignmentId), (p) => p?.state === "kept", 10_000);
      assert.deepEqual([kept?.refusal, kept?.digest, kept?.reason], ["unreadable", null, unreadableTree(`${note}: EACCES`)]);
      const shown = await keptTree(assignmentId);
      assert.deepEqual([shown.refusal, shown.canPublish], ["unreadable", false]);
      const item = (await openItems()).find((x) => x.kind === "desk_publication" && x.assignmentId === assignmentId);
      assert.match(String(item?.reason), /can only be let go/);

      const refused = await b.send("POST", publishUrl(assignmentId), {}, ifMatch(shown.version));
      assert.deepEqual([refused.status, code(refused)], [409, "desk_refused"]);
      assert.match(JSON.stringify(refused.body), /"refusal":"unreadable"/);
      assert.equal((await publication(assignmentId))?.version, kept?.version, "nothing changed");

      const gone = ok<DeskKeptResult>(await b.send("POST", letGoUrl(assignmentId), {}, ifMatch(shown.version)));
      assert.equal(gone.state, "let_go");
      await eventually(() => sandbox.workspaces.has(assignmentId), (x) => x === false, 10_000);
      assert.deepEqual(await decisionOf(assignmentId), [["resolved", "let go"]]);
      assert.equal(desk().files.has(`work/${note}`), false);
    } finally {
      sandbox.unreadable.clear();
    }
  });

  test("a tree made from a desk that moved since is kept and can only be let go -- by a person: Orbit itself is refused", async () => {
    const n = saw.length + 1;
    const m = await give("Seventh note");
    await handedIn(m);
    // The desk moves on after the tree was made from it, as it would had other accepted work reached it first.
    const seeded = desk().version;
    desk().version += 1;
    await h.sql("UPDATE workforce.sandboxes SET desk_version = desk_version + 1, version = version + 1 WHERE account_id = $1 AND employee_id = $2", [account(), employee.id]);
    const assignmentId = await accept(m);
    const kept = await eventually(() => publication(assignmentId), (p) => p?.state === "kept", 10_000);
    assert.deepEqual([kept?.refusal, kept?.reason], ["moved", movedSince(seeded, seeded + 1)]);
    const shown = await keptTree(assignmentId);
    assert.deepEqual([shown.refusal, shown.canPublish], ["moved", false]);
    const refused = await b.send("POST", publishUrl(assignmentId), {}, ifMatch(shown.version));
    assert.deepEqual([refused.status, code(refused)], [409, "desk_refused"]);
    assert.match(JSON.stringify(refused.body), /"refusal":"moved"/);

    // Only a person answers a kept tree: Orbit itself is refused, and the tree stays as it was.
    const desks = h.app.get(DeskService);
    const robot = systemActor(account(), "test", "kept-test");
    await assert.rejects(desks.publishKept(robot, employee.id, assignmentId, shown.version), (err: unknown) => err instanceof DomainError && err.code === "person_only");
    await assert.rejects(desks.letGoKept(robot, employee.id, assignmentId, shown.version), (err: unknown) => err instanceof DomainError && err.code === "person_only");
    const still = await publication(assignmentId);
    assert.deepEqual([still?.state, still?.version], ["kept", kept?.version]);

    const gone = ok<DeskKeptResult>(await b.send("POST", letGoUrl(assignmentId), {}, ifMatch(shown.version)));
    assert.deepEqual([gone.state, gone.deskVersion], ["let_go", seeded + 1]);
    await eventually(() => sandbox.workspaces.has(assignmentId), (x) => x === false, 10_000);
    assert.equal(desk().files.has(`work/notes/${n}.md`), false);
  });

  test("every word refused on a kept tree is on the account's chain, with why", async () => {
    const refused = await h.sql("SELECT data->>'command' AS command, data->>'cause' AS cause, data->>'aggregateId' AS employee FROM audit_events WHERE account_id = $1 AND event_type = 'office.refused' AND data->>'command' LIKE 'employee.desk.kept.%' ORDER BY seq", [account()]);
    assert.deepEqual(
      refused.map((r) => [String(r.command).replace("employee.desk.kept.", ""), r.cause]),
      [
        ["publish", "stale_version"],
        ["publish", "stale_version"],
        ["publish", "not_kept"],
        ["let_go", "stale_version"],
        ["publish", "not_kept"],
        ["let_go", "desk_publishing"],
        ["publish", "desk_publishing"],
        ["publish", "desk_refused"],
        ["publish", "desk_refused"],
        ["publish", "person_only"],
        ["let_go", "person_only"],
      ],
    );
    assert.deepEqual([...new Set(refused.map((r) => r.employee))], [employee.id]);
  });

  test("a deleted desk lets go what it kept: the item is withdrawn, the workspace goes and its scratch comes back", async () => {
    const assignmentId = await keptForQuota(await give("Eighth note"));
    const detail = ok<EmployeeDetail>(await b.get(`/api/employees/${employee.id}`));
    const archived = ok<EmployeeDetail>(await b.send("POST", `/api/employees/${employee.id}/employment`, { command: "archive", reason: "the project ended" }, ifMatch(detail.version)));
    // An employee who left: its kept work is no longer published, only let go (or deleted with its desk).
    const shown = await keptTree(assignmentId);
    assert.deepEqual([shown.state, shown.canPublish], ["kept", false]);
    const readOnly = await b.send("POST", publishUrl(assignmentId), {}, ifMatch(shown.version));
    assert.deepEqual([readOnly.status, code(readOnly)], [409, "desk_read_only"]);

    ok(await b.send("POST", `/api/employees/${employee.id}/employment`, { command: "delete" }, ifMatch(archived.version)));
    const row = await publication(assignmentId);
    assert.deepEqual([row?.state, String(row?.decided_by).startsWith("owner:")], ["let_go", true]);
    assert.deepEqual(await decisionOf(assignmentId), [["withdrawn", "its desk was deleted"]]);
    const last = (await h.sql("SELECT type, payload->>'assignmentId' AS assignment FROM workforce.events WHERE account_id = $1 AND type IN ('DeskPublished', 'DeskTreeLetGo') ORDER BY seq DESC LIMIT 1", [account()]))[0];
    assert.deepEqual([last?.type, last?.assignment], ["DeskTreeLetGo", assignmentId]);
    await eventually(() => sandbox.workspaces.has(assignmentId), (x) => x === false, 10_000);
    await eventually(() => scratch(assignmentId), (x) => x === 0, 10_000);
    assert.equal((await keptOf()).length, 0);
  });
});
