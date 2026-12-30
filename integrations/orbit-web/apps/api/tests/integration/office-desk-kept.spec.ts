// ACCEPTED WORK ITS DESK COULD NOT TAKE, KEPT AND TOLD (0.8.2), through the real API and a scripted sandbox provider. When
// an accepted assignment's work tree cannot be published -- the desk's quota cannot hold it, the desk moved since the tree
// was made from it, or the tree holds what its employee cannot read -- nothing goes quietly: the tree is KEPT (its
// workspace stays), the publication says why, the owner is asked in Needs me, and the employee's next work WAITS for it,
// because that work would start from a desk without what was accepted. The owner publishes one kept for the quota once
// the desk can hold it, or lets any go; either way the next work starts, from a desk that holds what it says.
// A desk that gives no answer is asked again -- never let go, never published twice -- and told to the owner from the
// third try; a publish cut short that the desk has no room to finish says so, to be given room, and is never let go half
// on the desk; an answer straggling in for an older claim settles nothing; a publish that failed before it wrote the desk
// is kept to be published again; work accepted while its attempt is still ending reaches the desk once the attempt has
// ended; a tree being published is answered by nobody until the desk has, and the page asking about it reads how it
// ended; only a person answers a kept tree, and every word refused is on the account's chain; an archived employee's desk
// is frozen before it is asked again, and a deleted desk lets go what it kept. A stale or missing version is refused;
// another account finds nothing.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import pg from "pg";
import { DEFAULT_PRESETS, type AssignmentView, type DeskKept, type DeskKeptResult, type DeskKeptTree, type DeskTree, type EmployeeCard, type EmployeeDeskList, type EmployeeDetail, type Inbox, type MissionAccepted, type MissionDetail, type OfficeChangedData, type OfficeOperations, type RuntimeConnection } from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../../src/contexts/execution/application/sandbox.port.js";
import { DESK_PUBLISH_JOB, OWNER_WAIT_MS, WorkspacePublisher } from "../../src/contexts/execution/application/workspace-publisher.js";
import { cutShort, failedPublish, frozenDesk, movedSince, unreadableTree } from "../../src/contexts/execution/infrastructure/sandbox/allocator-protocol.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { DomainError } from "../../src/contexts/shared/domain.js";
import { EventDispatcher } from "../../src/contexts/shared/infrastructure/consumers.js";
import { JobQueue } from "../../src/contexts/shared/infrastructure/jobs.js";
import { DeskService } from "../../src/contexts/workforce/application/desk.service.js";
import { EventBus } from "../../src/core/events/event-bus.js";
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
  // The kept read; with `asked`, how the tree a person asked about stands now (the page reads it after a 202).
  const keptRead = async (asked?: string) => ok<DeskKept>(await b.get(`/api/employees/${employee.id}/desk/kept${asked === undefined ? "" : `?asked=${encodeURIComponent(asked)}`}`));
  const keptOf = async () => (await keptRead()).kept;
  const keptTree = async (assignmentId: string) => (await keptOf()).find((k) => k.assignmentId === assignmentId) as DeskKeptTree;
  const card = async () => ok<OfficeOperations>(await b.get("/api/office/operations")).employees.find((e) => e.id === employee.id) as EmployeeCard;
  const openItems = async () => ok<Inbox>(await b.get("/api/inbox")).items;
  const publication = async (assignmentId: string) => (await h.sql("SELECT state, refusal, digest, reason, decided_by, tries, last_error, version FROM workforce.desk_publications WHERE account_id = $1 AND assignment_id = $2", [account(), assignmentId]))[0];
  const decisionOf = async (assignmentId: string) => (await h.sql("SELECT state, resolution FROM workforce.decisions WHERE account_id = $1 AND kind = 'desk_publication' AND assignment_id = $2", [account(), assignmentId])).map((r) => [r.state, r.resolution]);
  const runOf = async (assignmentId: string) => (await h.sql("SELECT state, waiting_code FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 ORDER BY created_at DESC LIMIT 1", [account(), assignmentId]))[0];
  const scratch = async (assignmentId: string) => (await h.sql("SELECT 1 FROM workforce.storage_usage WHERE account_id = $1 AND category = 'scratch' AND owner_ref = $2", [account(), assignmentId])).length;
  // What the desk was told of a tree, in order: each DeskPublished's state.
  const toldOf = async (assignmentId: string) => (await h.sql("SELECT payload->>'state' AS state FROM workforce.events WHERE account_id = $1 AND type = 'DeskPublished' AND payload->>'assignmentId' = $2 ORDER BY seq", [account(), assignmentId])).map((r) => r.state);
  const claimsOf = (assignmentId: string) => sandbox.asked.filter((a) => a.assignmentId === assignmentId).map((a) => a.claim);
  const jobOf = async (key: string) => (await h.sql("SELECT state, attempts FROM workforce.jobs WHERE account_id = $1 AND kind = 'desk.publish' AND dedup_key = $2", [account(), key]))[0];
  const publishUrl = (assignmentId: string) => `/api/employees/${employee.id}/desk/kept/${assignmentId}/publish`;
  const letGoUrl = (assignmentId: string) => `/api/employees/${employee.id}/desk/kept/${assignmentId}/let-go`;

  // A publish job that failed, tried again now rather than after its pause -- once it has been given one: what a try came to
  // is told on the publication a moment before its job is put back, and until then there is no pause to cut short.
  async function retryNow(): Promise<void> {
    const underWay = async (): Promise<number> => Number((await h.sql("SELECT count(*) AS n FROM workforce.jobs WHERE account_id = $1 AND kind = 'desk.publish' AND state = 'leased'", [account()]))[0]?.n);
    await eventually(underWay, (n) => n === 0, 10_000);
    await h.sql("UPDATE workforce.jobs SET run_at = now() WHERE account_id = $1 AND kind = 'desk.publish' AND state = 'retry_wait'", [account()]);
    h.app.get(JobQueue).kick();
  }

  // What happened told to whoever waits for it, and every publish job of the account still to come run now and finished: what
  // a test then counts is its own doing. (An acceptance asks the desk through the event of it: until that is delivered, there
  // is no job of it to see.)
  async function quiet(): Promise<void> {
    await h.app.get(EventDispatcher).drained();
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

  // Accepted once its attempt is over, and its worker has let go of it: only the acceptance asks the desk -- accepted while
  // the attempt is still ending, the attempt's end would ask it too, a second asker of the same claim. (Its run is recorded
  // as ended a moment before its worker asks the desk for it; letting go of the run is the last thing it does.) And told to
  // whoever waits for it: the job that asks is there.
  async function acceptEnded(id: string): Promise<string> {
    const root = rootOf(await handedIn(id));
    const live = async (): Promise<number> => (await h.sql("SELECT 1 FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 AND (state IN ('starting', 'running', 'unknown') OR lease_owner IS NOT NULL)", [account(), root.id])).length;
    await eventually(live, (n) => n === 0, 15_000);
    await accept(id);
    await h.app.get(EventDispatcher).drained();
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
        ["employee.desk.kept.publish", "asked the desk to take it, at version 0"],
        ["employee.desk.kept.publish", "asked the desk to take it, at version 0"],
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
    assert.deepEqual((await keptRead(secondAssignment)).asked, { assignmentId: secondAssignment, state: "let_go", deskVersion: 1, reason: null }, "the kept read asked about it says how it ended");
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
    const thirdAssignment = await acceptEnded(third);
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
    // Its next try finds nothing more to publish.
    await eventually(() => jobOf(job), (j) => j?.state === "done", 10_000);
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
      // The page then reads the kept trees asking about this one: being published, the desk not answered yet.
      const waiting = await keptRead(assignmentId);
      assert.deepEqual(waiting.asked, { assignmentId, state: "publishing", deskVersion: shown.deskVersion, reason: null });
      assert.equal((await keptRead()).asked, null, "a read that asks about none");
      assert.equal((await keptRead(randomUUID())).asked, null, "an id this employee has no accepted work by");
      const bad = await b.get(`/api/employees/${employee.id}/desk/kept?asked=not-an-id`);
      assert.deepEqual([bad.status, code(bad)], [400, "invalid_asked"]);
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
      // Read again asking about it, the page says how it ended: on the desk, at the version it made.
      const told = await keptRead(assignmentId);
      assert.deepEqual(told.asked, { assignmentId, state: "published", deskVersion: desk().version, reason: null });
      assert.equal(told.kept.some((k) => k.assignmentId === assignmentId), false);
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

  test("a desk that keeps giving no answer is told to the owner from the third try, each try said to the office; a clean refused meanwhile asks on, the next work waits, and the claim publishes once the desk answers", async () => {
    await quiet();
    quota(64);
    sandbox.publishFailures = 1000;
    const told: OfficeChangedData[] = [];
    const stop = h.app.get(EventBus).subscribe({ stream: "app" }, (e, audience) => {
      if (e.type === "office.changed" && audience?.kind === "account" && audience.accountId === account()) told.push(e.data as OfficeChangedData);
    });
    try {
      const n = saw.length + 1;
      const stuck = await give("Stuck note");
      const assignmentId = await acceptEnded(stuck);
      const job = `accepted:${assignmentId}`;
      // The first try: on the claim, and nobody asked yet.
      await eventually(() => jobOf(job), (j) => j?.state === "retry_wait" && Number(j.attempts) === 1, 10_000);
      assert.equal(Number((await publication(assignmentId))?.tries), 1);
      assert.deepEqual(await decisionOf(assignmentId), []);

      // The second: said to the office, naming the mission -- a page following it reads the desk again, and shows how the
      // last try went -- still before anybody is asked.
      told.length = 0;
      await retryNow();
      await eventually(() => jobOf(job), (j) => j?.state === "retry_wait" && Number(j.attempts) === 2, 10_000);
      assert.equal(Number((await publication(assignmentId))?.tries), 2);
      await eventually(() => told, (t) => t.some((d) => d.missionId === stuck && d.areas.includes("missions")), 5_000);
      assert.deepEqual(await decisionOf(assignmentId), []);

      // The third: the owner is told, in one item that says Orbit keeps asking.
      await retryNow();
      await eventually(() => jobOf(job), (j) => j?.state === "retry_wait" && Number(j.attempts) === 3, 10_000);
      const item = (await openItems()).filter((x) => x.kind === "desk_publication" && x.assignmentId === assignmentId);
      assert.deepEqual(item.map((x) => x.missionId), [stuck]);
      assert.equal(item[0]?.reason, "Publishing this accepted work to the desk has not ended in 3 tries (the last: the allocator could not be reached). Lan's next work waits for it; Orbit keeps asking.");
      const shown = await keptTree(assignmentId);
      assert.deepEqual([shown.state, shown.canPublish], ["publishing", false]);
      assert.match(String(shown.lastError), /could not be reached/);

      // A clean is refused while the work is on its way to the desk -- and asks on for it by a job, never inline.
      const t = await tree();
      const refused = await b.send("POST", `/api/employees/${employee.id}/desk/clean`, { cache: true }, ifMatch(t.deskVersion));
      assert.deepEqual([refused.status, code(refused)], [409, "employee_holds_work"]);
      assert.match(JSON.stringify(refused.body), /has not reached its desk yet: Orbit is publishing it/);
      const nudge = async () => (await h.sql("SELECT state, attempts FROM workforce.jobs WHERE account_id = $1 AND kind = $2 AND dedup_key LIKE $3", [account(), DESK_PUBLISH_JOB, `nudge:${employee.id}:%`]));
      const nudged = await eventually(nudge, (js) => js.length === 1 && js[0]?.state === "retry_wait", 10_000);
      assert.equal(Number(nudged[0]?.attempts), 1, "it asked once, and the desk did not answer");
      assert.equal(Number((await publication(assignmentId))?.tries), 4);
      assert.equal((await openItems()).filter((x) => x.kind === "desk_publication" && x.assignmentId === assignmentId).length, 1, "still one item");

      // The next work is claimed, and waits for it: started now, it would begin from a desk without the accepted note.
      const next = await give("After the stuck note");
      const nextRoot = rootOf(await eventually(() => mission(next), (m) => rootOf(m).state === "ASSIGNED", 10_000));
      await eventually(() => runOf(nextRoot.id), (r) => r?.waiting_code === "desk_publishing", 10_000);
      assert.equal(saw.length, n, "no attempt of the next work started");

      // The desk answers: published once, the item answered, and the next work starts from the desk that holds the note.
      sandbox.publishFailures = 0;
      await retryNow();
      const done = await eventually(() => publication(assignmentId), (p) => p?.state === "published", 10_000);
      assert.deepEqual([done?.last_error, done?.decided_by, done?.digest], [null, null, desk().answer?.digest]);
      assert.deepEqual(await toldOf(assignmentId), ["published"]);
      assert.deepEqual(await decisionOf(assignmentId), [["resolved", "published"]]);
      await handedIn(next);
      assert.match(saw[n] as string, new RegExp(`${n}\\.md`));
      await accept(next);
    } finally {
      stop();
      sandbox.publishFailures = 0;
    }
    await quiet();
  });

  test("an answer straggling in for an older claim settles nothing: the claim a person made since is the one that publishes, once", async () => {
    await quiet();
    const n = saw.length + 1;
    const m = await give("Straggling note");
    const assignmentId = rootOf(await handedIn(m)).id;
    // Orbit's claim of the tree is its first (1): the desk's answer to its first ask is held back.
    let answerOld = (): void => undefined;
    let answerNew = (): void => undefined;
    sandbox.publishHolds.set(`${assignmentId}#1`, new Promise<void>((resolve) => (answerOld = resolve)));
    const publisher = h.app.get(WorkspacePublisher);
    quota(1);
    try {
      const before_ = desk().version;
      await acceptEnded(m);
      await eventually(async () => claimsOf(assignmentId), (c) => c.length >= 1, 10_000);

      // Another asker asks the same claim, once: the desk's quota cannot hold the tree, so it is kept for the owner.
      await assert.rejects(publisher.settleWithin(account(), employee.id, assignmentId, 5000), (err: { code?: string }) => err.code === "desk_refused");
      const kept = await eventually(() => publication(assignmentId), (p) => p?.state === "kept", 10_000);
      assert.deepEqual([kept?.refusal, kept?.version], ["quota", 2]);
      assert.deepEqual((await keptRead(assignmentId)).asked, { assignmentId, state: "kept", deskVersion: before_, reason: String(kept?.reason) });

      // The owner gives the desk room and publishes it (claim 3); the desk's answer to that is held back too. Only the job
      // the acceptance made is left, waiting on the first answer, so the person's ask is the first of claim 3.
      await eventually(async () => (await h.sql("SELECT state FROM workforce.jobs WHERE account_id = $1 AND kind = 'desk.publish' AND state IN ('ready', 'retry_wait', 'leased')", [account()])).map((j) => String(j.state)), (left) => left.length === 1 && left[0] === "leased", 10_000);
      quota(64);
      sandbox.publishHolds.set(`${assignmentId}#3`, new Promise<void>((resolve) => (answerNew = resolve)));
      publisher.ownerWaitMs = 200;
      const r = await b.send("POST", publishUrl(assignmentId), {}, ifMatch(2));
      assert.equal(r.status, 202, JSON.stringify(r.body));
      assert.equal((r.body as DeskKeptResult).version, 3);

      // The first ask's answer comes in now: the refusal the desk gave that claim, given again. It settles nothing -- the
      // claim is the person's now -- and the person's claim, asked on, publishes.
      answerOld();
      const done = await eventually(() => publication(assignmentId), (p) => p?.state === "published", 10_000);
      assert.equal(String(done?.decided_by).startsWith("owner:"), true, "the person's claim");
      answerNew();
      await quiet();
      const row = await publication(assignmentId);
      assert.deepEqual([row?.state, row?.version], ["published", 4], "the answers that came after settled nothing");
      assert.deepEqual(await toldOf(assignmentId), ["kept", "published"], "kept once, published once");
      const asked = claimsOf(assignmentId);
      const person = asked.indexOf(3);
      assert.ok(person >= 2, `Orbit's claim was asked twice before the person's: ${JSON.stringify(asked)}`);
      assert.ok(asked.slice(0, person).every((c) => c === 1) && asked.slice(person).every((c) => c === 3), `nothing asked the old claim again: ${JSON.stringify(asked)}`);
      assert.deepEqual([desk().version, desk().files.has(`work/notes/${n}.md`)], [before_ + 1, true], "published once");
      assert.deepEqual(await decisionOf(assignmentId), [["resolved", "published"]]);
      assert.deepEqual((await keptRead(assignmentId)).asked, { assignmentId, state: "published", deskVersion: before_ + 1, reason: null });
    } finally {
      answerOld();
      answerNew();
      sandbox.publishHolds.clear();
      publisher.ownerWaitMs = OWNER_WAIT_MS;
    }
  });

  test("a publish that failed before it wrote the desk is kept for the owner, who publishes it again", async () => {
    await quiet();
    quota(64);
    const n = saw.length + 1;
    sandbox.copyFails = 1;
    const assignmentId = await acceptEnded(await give("Failed copy note"));
    const kept = await eventually(() => publication(assignmentId), (p) => p?.state === "kept", 10_000);
    assert.deepEqual([kept?.refusal, kept?.reason, kept?.digest], ["failed", failedPublish("EIO"), null]);
    assert.equal(desk().files.has(`work/notes/${n}.md`), false, "nothing of it reached the desk");
    assert.equal(sandbox.workspaces.has(assignmentId), true, "its workspace stays: it is what is published again");
    const shown = await keptTree(assignmentId);
    assert.deepEqual([shown.refusal, shown.canPublish], ["failed", true]);
    const item = (await openItems()).find((x) => x.kind === "desk_publication" && x.assignmentId === assignmentId);
    assert.match(String(item?.reason), /Lan's next work waits for it\. Publish it again, or let it go\.$/);

    const done = ok<DeskKeptResult>(await b.send("POST", publishUrl(assignmentId), {}, ifMatch(shown.version)));
    assert.deepEqual([done.state, done.deskVersion], ["published", desk().version]);
    assert.equal(desk().files.has(`work/notes/${n}.md`), true);
    assert.deepEqual(await decisionOf(assignmentId), [["resolved", "published"]]);
    assert.deepEqual(await toldOf(assignmentId), ["kept", "published"]);
    await eventually(() => sandbox.workspaces.has(assignmentId), (x) => x === false, 10_000);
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

  test("a publish cut short that the desk has no room to finish says so on its claim, to the office and from the third try to the owner -- give the desk room -- is never let go half on the desk, and is finished once there is room", async () => {
    await quiet();
    quota(64);
    sandbox.interrupted = 1;
    const cut = await give("Cut-short note");
    const assignmentId = await acceptEnded(cut);
    const job = `accepted:${assignmentId}`;
    await eventually(() => jobOf(job), (j) => j?.state === "retry_wait" && Number(j.attempts) === 1, 10_000);
    assert.match(String((await publication(assignmentId))?.last_error), /cut short while it wrote the desk/);
    // Part of it is on the desk, and the rest no longer fits: no answer, saying what a person does.
    quota(1);
    const room = cutShort({ cause: "quota", detail: "EDQUOT" });
    await retryNow();
    await eventually(() => jobOf(job), (j) => j?.state === "retry_wait" && Number(j.attempts) === 2, 10_000);
    assert.deepEqual([(await publication(assignmentId))?.state, (await publication(assignmentId))?.last_error], ["publishing", room]);
    await retryNow();
    await eventually(() => jobOf(job), (j) => j?.state === "retry_wait" && Number(j.attempts) === 3, 10_000);
    const item = (await openItems()).filter((x) => x.kind === "desk_publication" && x.assignmentId === assignmentId);
    assert.deepEqual(
      item.map((x) => x.reason),
      [`Publishing this accepted work to the desk has not ended in 3 tries (the last: ${room}). Lan's next work waits for it; Orbit keeps asking.`],
    );
    const shown = await keptTree(assignmentId);
    assert.deepEqual([shown.state, shown.lastError, shown.canPublish], ["publishing", room, false]);
    // Never let go half on the desk: the next work would start from a desk holding part of it.
    const refused = await b.send("POST", letGoUrl(assignmentId), {}, ifMatch(shown.version));
    assert.deepEqual([refused.status, code(refused)], [409, "desk_publishing"]);
    assert.deepEqual(await toldOf(assignmentId), []);

    // The desk is given room: finished, as it began; the item answered.
    quota(64);
    await retryNow();
    const done = await eventually(() => publication(assignmentId), (p) => p?.state === "published", 10_000);
    assert.deepEqual([done?.last_error, done?.digest], [null, desk().answer?.digest]);
    assert.deepEqual(await toldOf(assignmentId), ["published"]);
    assert.deepEqual(await decisionOf(assignmentId), [["resolved", "published"]]);
    await quiet();
  });

  // Its sandbox's lock first, then the claim's: a try the desk did not answer is recorded in the order every other word on
  // the employee's desk takes them -- releasing an assistant holds the sandbox, then the office's version, then the trees
  // it kept -- so the two wait for one another, never each for the other (PostgreSQL would abort one for a deadlock).
  test("a try the desk did not answer is recorded under its sandbox's lock first: while the sandbox is held, Orbit holds nothing of the tree", async () => {
    await quiet();
    quota(64);
    let open = (): void => undefined;
    sandbox.publishGate = new Promise<void>((resolve) => (open = resolve));
    sandbox.publishFailures = 1;
    const asked = sandbox.asked.length;
    const assignmentId = await acceptEnded(await give("Locked note"));
    await eventually(async () => sandbox.asked.slice(asked).some((a) => a.assignmentId === assignmentId), (x) => x, 10_000);
    const releasing = new pg.Client({ connectionString: h.database.url });
    await releasing.connect();
    try {
      const pid = Number((await releasing.query("SELECT pg_backend_pid() AS pid")).rows[0]?.pid);
      await releasing.query("BEGIN");
      await releasing.query("SELECT 1 FROM workforce.sandboxes WHERE account_id = $1 AND employee_id = $2 FOR UPDATE", [account(), employee.id]);
      await releasing.query("UPDATE workforce.office_versions SET version = version + 1 WHERE account_id = $1", [account()]);
      // The desk does not answer; recording that waits for what is held.
      open();
      await eventually(() => h.sql("SELECT count(*) AS n FROM pg_stat_activity WHERE $1 = ANY(pg_blocking_pids(pid))", [pid]), (r) => sandbox.publishFailures === 0 && Number(r[0]?.n) > 0, 10_000);
      await releasing.query("SELECT 1 FROM workforce.desk_publications WHERE account_id = $1 AND assignment_id = $2 FOR UPDATE NOWAIT", [account(), assignmentId]);
      await releasing.query("COMMIT");
    } finally {
      sandbox.publishGate = null;
      await releasing.query("ROLLBACK").catch(() => undefined);
      await releasing.end();
    }
    const tried = await eventually(() => publication(assignmentId), (p) => Number(p?.tries) === 1, 10_000);
    assert.match(String(tried?.last_error), /could not be reached/);
    await retryNow();
    await eventually(() => publication(assignmentId), (p) => p?.state === "published", 10_000);
    await quiet();
  });

  test("an employee archived while accepted work is on its way to its desk: the desk is frozen before it is asked again and takes nothing, the tree is kept to be let go, and a deleted desk lets it go -- the item withdrawn, the workspace gone and its scratch back", async () => {
    await quiet();
    quota(64);
    const n = saw.length + 1;
    sandbox.publishFailures = 3;
    const assignmentId = await acceptEnded(await give("Eighth note"));
    // Its first try got no answer: the claim stays, to be asked again.
    await eventually(() => publication(assignmentId), (p) => p?.state === "publishing" && Number(p.tries) === 1, 10_000);
    const before_ = desk().version;
    const detail = ok<EmployeeDetail>(await b.get(`/api/employees/${employee.id}`));
    const archived = ok<EmployeeDetail>(await b.send("POST", `/api/employees/${employee.id}/employment`, { command: "archive", reason: "the project ended" }, ifMatch(detail.version)));
    assert.equal(sandbox.archived.has(employee.sandbox.id), false, "archiving the employee records Orbit's own row");

    // The desk still gives no answer: told from the third try as what it is -- the employee left, the tree is kept once
    // the desk answers -- never as work waiting for it.
    for (const tries of [2, 3]) {
      await retryNow();
      await eventually(() => publication(assignmentId), (p) => p?.state === "publishing" && Number(p.tries) === tries, 10_000);
    }
    const told = (await openItems()).find((x) => x.kind === "desk_publication" && x.assignmentId === assignmentId);
    assert.equal(told?.reason, "Publishing this accepted work to the desk has not ended in 3 tries (the last: the allocator could not be reached). Lan has left the office: once the desk answers, the tree is kept for you to let go; Orbit keeps asking.");

    // Asked again, the desk is frozen first: it answers that it takes nothing more, and the tree is kept -- to be let go.
    await retryNow();
    const kept = await eventually(() => publication(assignmentId), (p) => p?.state === "kept", 10_000);
    assert.deepEqual([kept?.refusal, kept?.reason, kept?.digest, kept?.decided_by], ["failed", frozenDesk(null), null, null]);
    assert.equal(sandbox.archived.has(employee.sandbox.id), true, "the desk was frozen before it was asked");
    assert.deepEqual([desk().version, desk().files.has(`work/notes/${n}.md`)], [before_, false], "nothing of it reached the desk");
    assert.deepEqual(await toldOf(assignmentId), ["kept"]);
    const item = (await openItems()).find((x) => x.kind === "desk_publication" && x.assignmentId === assignmentId);
    assert.match(String(item?.reason), /Its employee left the office\. It can only be let go\.$/);

    // An employee who left: its kept work is no longer published, only let go (or deleted with its desk).
    const shown = await keptTree(assignmentId);
    assert.deepEqual([shown.state, shown.refusal, shown.canPublish], ["kept", "failed", false]);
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
