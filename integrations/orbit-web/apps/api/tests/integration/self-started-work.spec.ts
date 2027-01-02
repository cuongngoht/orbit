// WORK AN EMPLOYEE BEGINS BY ITSELF, on the whole application (0.9.1, ADR 0069): a mission one of its responsibilities began is
// done beside what people give it. It holds its employee from nothing and is held by nothing they hold, it is done on a copy of
// their desk and gives that desk nothing back, and what anybody gives them goes before it. What begins such work is
// responsibilities.spec.ts'; here it is begun as the application itself begins it, for something found and under somebody's yes.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { after, before, describe, test } from "node:test";
import { noResources, type MissionAccepted, type MissionDetail } from "@orbit-web/contracts";
import type { Occurrence } from "../../src/contexts/autonomy/domain/occurrence.js";
import type { Responsibility } from "../../src/contexts/autonomy/domain/responsibility.js";
import { systemActor } from "../../src/contexts/shared/application/commands.js";
import { MissionsService } from "../../src/contexts/work/application/missions.service.js";
import { Db } from "../../src/infra/db/db.js";
import { AcceptanceOffice } from "../../src/testing/acceptance-office.js";
import { AutonomyRows, document, finding } from "../../src/testing/autonomy-rows.js";
import { eventually, type Reply } from "../../src/testing/harness.js";
import { codeOf, ifMatch, ok } from "../../src/testing/today-kit.js";

const office = new AcceptanceOffice();
const rows = new AutonomyRows();

const gate = (): { opened: Promise<void>; open: () => void } => {
  let open = (): void => undefined;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
};

describe("work an employee begins by itself", () => {
  const sql = (q: string, params: unknown[] = []): Promise<Record<string, unknown>[]> => office.h.sql(q, params as never);
  // What each of them looks after, with somebody's yes to it.
  const looked = new Map<string, { r: Responsibility; yes: string }>();
  const looksAfter = async (who: string): Promise<{ r: Responsibility; yes: string }> => {
    const orbitId = office.an.b.accountId as string;
    const known = looked.get(who);
    if (known !== undefined) return known;
    const r = await rows.responsibility(orbitId, office.who[who] as string, { state: "enabled" }, document({ actions: ["workspace.execute", "work.delegate"], resources: { ...noResources(), departments: Object.values(office.dept) } }));
    const made = { r, yes: await rows.yes(orbitId, r) };
    looked.set(who, made);
    return made;
  };
  let things = 0;
  const finds = async (who: string): Promise<Occurrence> => rows.found(office.an.b.accountId as string, (await looksAfter(who)).r, finding((things += 1)));
  // Begun as the application begins it: for one thing its responsibility found.
  const begins = async (who: string, title: string, goal = title, o: { found?: Occurrence; minutes?: number } = {}): Promise<string> => {
    const orbitId = office.an.b.accountId as string;
    const { r, yes } = await looksAfter(who);
    const found = o.found ?? (await finds(who));
    return office.h.app.get(Db).tx(async () => {
      const made = await office.h.app.get(MissionsService).create(
        systemActor(orbitId, "autonomy", randomUUID()),
        { title, goal, targetEmployeeId: office.who[who], whenBusy: "reject", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] },
        randomUUID(),
        { kind: "responsibility", responsibilityId: r.id, occurrenceId: found.id, causalDepth: 0 },
        { template: null, input: {}, runCeiling: { timeoutMinutes: o.minutes ?? 60 } },
      );
      assert.equal(made.status, 201, JSON.stringify(made.body));
      const { missionId } = made.body as MissionAccepted;
      await rows.begun(orbitId, found, yes, 0, missionId);
      return missionId;
    });
  };
  const rootOf = async (missionId: string): Promise<Record<string, unknown>> => (await sql("SELECT * FROM workforce.assignments WHERE mission_id = $1 AND parent_id IS NULL", [missionId]))[0] as Record<string, unknown>;
  const runsOf = async (missionId: string): Promise<Record<string, unknown>[]> => sql("SELECT r.* FROM workforce.runs r JOIN workforce.assignments a ON a.id = r.assignment_id WHERE a.mission_id = $1 ORDER BY r.attempt_no", [missionId]);
  const holds = async (who: string): Promise<string[]> => (await sql("SELECT a.mission_id FROM workforce.reservations v JOIN workforce.assignments a ON a.id = v.assignment_id WHERE v.employee_id = $1", [office.who[who]])).map((r) => String(r.mission_id));
  const act = (a: MissionDetail["assignments"][number], what: string, body: unknown = {}): Promise<Reply> => office.b.send("POST", `/api/assignments/${a.id}/${what}`, body, ifMatch(a.version));
  const accept = async (missionId: string): Promise<void> => {
    const m = await office.rootWhen(missionId, "AWAITING_ACCEPTANCE");
    const digest = m.handoffs.find((h) => h.assignmentId === office.root(m).id && h.status === "submitted")?.digest;
    ok(await act(office.root(m), "accept", { handoffDigest: digest }));
  };
  const desk = (who: string): string[] => [...(office.sandbox.desks.get(sandbox[who] as string)?.files.keys() ?? [])].sort();
  const sandbox: Record<string, string> = {};

  before(async () => {
    await office.begins();
    await office.staffed();
    rows.on(office.h.app.get(Db));
    for (const r of await sql("SELECT employee_id, id FROM workforce.sandboxes")) sandbox[Object.keys(office.who).find((n) => office.who[n] === r.employee_id) as string] = String(r.id);
  });
  after(() => office.shut());

  test("somebody whose work waits for its owner goes on with what they look after, and somebody whose own work waits takes what they are given", async () => {
    const given = await office.gives("Tam", "The week's plan", "Plan the week");
    await office.rootWhen(given, "AWAITING_ACCEPTANCE");
    assert.deepEqual(await holds("Tam"), [given]);
    const own = await begins("Tam", "Look at the failing build", undefined, { minutes: 25 });
    const waiting = await office.rootWhen(own, "AWAITING_ACCEPTANCE");
    assert.deepEqual([waiting.origin.kind, waiting.origin.ref], ["responsibility", looked.get("Tam")?.r.id]);
    assert.deepEqual(await holds("Tam"), [given], "it holds nobody");
    const [run] = await runsOf(own);
    assert.deepEqual([run?.scheduling_class, run?.purpose, (run?.resources as { requested: { timeoutMinutes: number } }).requested.timeoutMinutes], ["BACKGROUND", "work", 25]);
    assert.ok(office.prompts.some((p) => p.includes("Look at the failing build") && p.includes("ask_question asks the owner of this office")));
    // The other way round: what the owner gives starts at once, though two of their results wait.
    await accept(given);
    const next = await office.gives("Tam", "Next week's plan", "Plan the next week");
    await office.rootWhen(next, "AWAITING_ACCEPTANCE");
    assert.deepEqual(await holds("Tam"), [next]);
    assert.equal(office.root(await office.mission(own)).state, "AWAITING_ACCEPTANCE");
    await accept(next);
    await accept(own);
    assert.equal((await office.mission(own)).state, "completed");
  });

  test("it is done on a copy of their desk: it reads what is there, and nothing of it is kept but what it handed in", async () => {
    office.does.set("Keep a list", async (t) => {
      await t.call("write_file", { path: "/work/list.md", content: "one\n" });
      await office.handsIn(t);
    });
    const given = await office.gives("Vy", "A list", "Keep a list");
    await accept(given);
    await eventually(async () => desk("Vy"), (files) => files.includes("work/list.md"));
    let seen = "";
    office.does.set("Read the list", async (t) => {
      seen = (await t.call("read_file", { path: "/work/list.md" })).text;
      await t.call("write_file", { path: "/work/list.md", content: "changed\n" });
      await t.call("write_file", { path: "/work/mine.md", content: "mine\n" });
      await t.call("write_file", { path: "/toolbox/scripts/mine.sh", content: "exit 0\n" });
      await office.handsIn(t);
    });
    const own = await begins("Vy", "Read the list");
    await office.rootWhen(own, "AWAITING_ACCEPTANCE");
    assert.match(seen, /one/);
    const id = String((await rootOf(own)).id);
    assert.ok(office.sandbox.workspaces.has(id), "kept while its owner has not decided: a revision goes on from it");
    await accept(own);
    await eventually(async () => office.sandbox.workspaces.has(id), (kept) => !kept);
    assert.deepEqual(desk("Vy").filter((f) => /mine|list/.test(f)), ["work/list.md"]);
    assert.equal(office.sandbox.desks.get(sandbox.Vy as string)?.files.get("work/list.md")?.toString(), "one\n");
    assert.deepEqual((await sql("SELECT state FROM workforce.desk_publications WHERE assignment_id = $1", [id])).map((r) => r.state), ["let_go"]);
    // (Once it was seen to be gone, and no sooner, so a moment after that.)
    const room = async (): Promise<unknown[]> => sql("SELECT 1 FROM workforce.storage_usage WHERE category = 'scratch' AND owner_ref = $1", [id]);
    assert.deepEqual(await eventually(room, (held) => held.length === 0), [], "the room it took is given back");
    assert.equal((await office.mission(own)).handoffs[0]?.artifacts[0]?.name, "summary.md", "what it handed in stays");
  });

  test("one attempt at a time, and what anybody gives goes before what they began: nothing under way is stopped for it", async () => {
    const [first, started] = [gate(), gate()];
    office.does.set("The first of their own", async (t) => {
      started.open();
      await first.opened;
      await office.handsIn(t);
    });
    const one = await begins("Tam", "The first of their own");
    await started.opened;
    const two = await begins("Tam", "The second of their own");
    const given = await office.gives("Tam", "Something urgent", "Do this now");
    assert.deepEqual((await Promise.all([one, two, given].map(rootOf))).map((a) => a.state), ["RUNNING", "ASSIGNED", "ASSIGNED"]);
    first.open();
    for (const id of [one, two, given]) await office.rootWhen(id, "AWAITING_ACCEPTANCE");
    const [a, b, c] = (await Promise.all([one, given, two].map(runsOf))).map(([r]) => ({ from: Date.parse(String(r?.started_at)), to: Date.parse(String(r?.ended_at)) }));
    assert.ok(a && b && c && a.to <= b.from && b.to <= c.from, JSON.stringify([a, b, c]));
    for (const id of [given, one, two]) await accept(id);
  });

  test("sent back, it goes on though its employee holds other work by then, from where it was", async () => {
    const own = await begins("Tam", "Say what is wrong");
    const given = await office.gives("Tam", "The month's plan", "Plan the month");
    await office.rootWhen(given, "AWAITING_ACCEPTANCE");
    const m = await office.rootWhen(own, "AWAITING_ACCEPTANCE");
    ok(await act(office.root(m), "request-revision", { criteria: "Name the commit", handoffDigest: m.handoffs[0]?.digest }));
    const again = await eventually(() => office.mission(own), (x) => office.root(x).state === "AWAITING_ACCEPTANCE" && x.handoffs.length === 2, 30_000);
    assert.deepEqual([office.root(again).reworkCount, await holds("Tam")], [1, [given]]);
    assert.deepEqual((await runsOf(own)).map((r) => [r.purpose, r.scheduling_class]), [["work", "BACKGROUND"], ["revision", "REVISION_UNBLOCK"]]);
    for (const id of [given, own]) await accept(id);
  });

  test("handed over by a person it is ordinary work of whoever takes it: it holds them, and starts from their own desk", async () => {
    const [stopped, started] = [gate(), gate()];
    let tries = 0;
    office.does.set("Something for a colleague", async (t) => {
      tries += 1;
      if (tries > 1) return office.handsIn(t);
      started.open();
      await stopped.opened;
    });
    const own = await begins("Tam", "Something for a colleague");
    await started.opened;
    ok(await act(office.root(await office.mission(own)), "pause", { reason: "Somebody else should" }));
    stopped.open();
    const paused = await office.rootWhen(own, "PAUSED");
    // (Nobody takes it over while its attempt is still stopping.)
    await eventually(() => runsOf(own), (runs) => runs.every((r) => r.ended_at !== null), 30_000);
    ok(await act(office.root(paused), "hand-over", { employeeId: office.who.Vy, reason: "Vy knows it" }));
    assert.deepEqual([(await rootOf(own)).apart, await holds("Vy"), await holds("Tam")], [false, [own], []]);
    ok(await act(office.root(await office.mission(own)), "resume", {}));
    await office.rootWhen(own, "AWAITING_ACCEPTANCE");
    assert.deepEqual(await holds("Vy"), [own]);
    await accept(own);
  });

  test("one thing its responsibility found begins one mission, however often it is begun", async () => {
    const found = await finds("Binh");
    const own = await begins("Binh", "Once", "Once", { found });
    await assert.rejects(begins("Binh", "Once", "Once", { found }));
    assert.equal((await sql("SELECT count(*)::int AS n FROM workforce.missions WHERE origin_kind = 'responsibility' AND external_ref = $1", [found.id]))[0]?.n, 1);
    await accept(own);
  });

  test("a manager does themselves what they began; a colleague they give a part of it does that like any work", async () => {
    const report = await begins("Mai", "The team's week", "Report the team's week");
    const m = await office.rootWhen(report, "AWAITING_ACCEPTANCE");
    assert.equal(m.assignments.length, 1);
    await accept(report);
    office.leads("Report with a colleague", { to: "Tam", title: "Numbers", goal: "Count what was done", file: "summary.md" });
    const shared = await begins("Mai", "Report with a colleague");
    const part = await eventually(() => office.mission(shared), (x) => x.assignments.length === 2, 30_000);
    const [row] = await sql("SELECT apart FROM workforce.assignments WHERE id = $1", [part.assignments.find((a) => a.parentId !== null)?.id]);
    assert.equal(row?.apart, false);
    await accept(shared);
  });

  test("whoever is suspended stops what they began too, as the owner says; whoever leaves leaves none of it behind", async () => {
    const [stopped, started] = [gate(), gate()];
    office.does.set("Binh's own", async () => {
      started.open();
      await stopped.opened;
    });
    const own = await begins("Binh", "Binh's own");
    await started.opened;
    const version = async (): Promise<number> => Number((await sql("SELECT version FROM workforce.employees WHERE id = $1", [office.who.Binh]))[0]?.version);
    const employment = async (body: object): Promise<Reply> => office.b.send("POST", `/api/employees/${office.who.Binh}/employment`, body, ifMatch(await version()));
    assert.equal(codeOf(await employment({ command: "suspend", reason: "Away" })), "employee_holds_work");
    ok(await employment({ command: "suspend", reason: "Away", held: "keep_paused" }));
    stopped.open();
    await office.rootWhen(own, "PAUSED");
    ok(await employment({ command: "archive", reason: "Left" }));
    const ended = await eventually(() => office.mission(own), (x) => x.state !== "open", 30_000);
    assert.deepEqual([ended.state, office.root(ended).state], ["cancelled", "CANCELLED"]);
  });
});
