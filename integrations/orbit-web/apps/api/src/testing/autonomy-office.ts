// A COMPANY WHOSE EMPLOYEES LOOK AFTER THINGS BY THEMSELVES, for tests: the world Orbit Web 0.9.0 is accepted in
// (acceptance-office.ts), and what a person does on an employee's Autonomy page, over the same routes. Nothing is looked for
// by itself: a test says when what is due by now is looked at (`sweep`), by one server or by several at once.
import assert from "node:assert/strict";
import { createHmac, randomUUID } from "node:crypto";
import {
  usualAutonomySettings,
  type ApprovalView,
  type AutonomyOccurrencePage,
  type AutonomyOccurrenceView,
  type AutonomySettings,
  type EmployeeAutonomyView,
  type EmployeeDetail,
  type EventSourceWithSecret,
  type ResponsibilityDocument,
  type ResponsibilityHistory,
  type ResponsibilityList,
  type ResponsibilityView,
} from "@orbit-web/contracts";
import { AutonomyEngine } from "../contexts/autonomy/application/autonomy-engine.js";
import { EventDispatcher } from "../contexts/shared/infrastructure/consumers.js";
import { JobQueue } from "../contexts/shared/infrastructure/jobs.js";
import { AcceptanceOffice, HCM } from "./acceptance-office.js";
import { document } from "./autonomy-rows.js";
import { eventually, type Browser, type Harness, type Reply } from "./harness.js";
import { ifMatch, ok } from "./today-kit.js";

export const fresh = (): Record<string, string> => ({ "idempotency-key": `r-${randomUUID()}` });

// Works on weekdays from eight to six in Ho Chi Minh City, and may begin by itself what it may begin at all. (As many minutes
// a day as there are: a run begins by the machine's own clock, so to a clock years ahead one that goes on has gone on all day.)
export const atWork = (over: Partial<AutonomySettings> = {}): AutonomySettings => {
  const usual = usualAutonomySettings(HCM);
  return { ...usual, mode: "internal", backgroundAllowed: true, limits: { ...usual.limits, dailyMinutes: 1440 }, ...over };
};
type Timed = Extract<ResponsibilityDocument["trigger"], { kind: "time" }>;
export const timed = (rule: Timed["rule"], over: Partial<Timed> = {}): Timed => ({ kind: "time", rule, timezone: null, missed: "run_once", catchUp: 1, ...over });
// A piece of work with nowhere to look: one report each time its time comes.
export const report = (over: Partial<ResponsibilityDocument> = {}): ResponsibilityDocument =>
  document({ name: "Prepare a daily report", objective: "Everybody knows where things stand.", kind: "report", trigger: timed({ kind: "daily", at: "09:00" }), sources: [], workTypes: [], work: { instructions: "Say what was done and what is open.", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: ["Somebody can tell"] }, ...over });

export class AutonomyOffice extends AcceptanceOffice {
  // ---- an employee, and what it looks after -------------------------------------------------------------------------------

  private readonly of = (name: string): string => `/api/employees/${this.who[name]}`;
  autonomy = async (name: string, b = this.b): Promise<EmployeeAutonomyView> => ok(await b.get(`${this.of(name)}/autonomy`));
  async sets(name: string, over: Partial<AutonomySettings>): Promise<EmployeeAutonomyView> {
    const now = await this.autonomy(name);
    return ok(await this.b.send("PUT", `${this.of(name)}/autonomy`, { ...now.settings, ...over }, ifMatch(now.version)));
  }
  async switches(name: string, verb: "enable" | "disable" | "pause" | "resume", body?: unknown): Promise<EmployeeAutonomyView> {
    return ok(await this.b.send("POST", `${this.of(name)}/autonomy/${verb}`, body, ifMatch((await this.autonomy(name)).version)));
  }
  // Set to work by itself, and switched on.
  async autonomous(name: string, over: Partial<AutonomySettings> = {}): Promise<EmployeeAutonomyView> {
    await this.sets(name, atWork(over));
    return this.switches(name, "enable");
  }
  employ = async (name: string, command: string, more: Record<string, unknown> = {}): Promise<void> =>
    void ok(await this.b.send("POST", `${this.of(name)}/employment`, { command, reason: "As agreed", ...more }, ifMatch(ok<EmployeeDetail>(await this.b.get(this.of(name))).version)));

  private readonly one = (id: string): string => `/api/responsibilities/${id}`;
  view = async (id: string): Promise<ResponsibilityView> => ok(await this.b.get(this.one(id)));
  held = async (name: string): Promise<ResponsibilityView[]> => ok<ResponsibilityList>(await this.b.get(`${this.of(name)}/responsibilities`)).items;
  act = async (id: string, verb: string, body?: unknown): Promise<Reply> => this.b.send("POST", `${this.one(id)}/${verb}`, body, ifMatch((await this.view(id)).version));
  acts = async (id: string, verb: string, body?: unknown): Promise<ResponsibilityView> => ok(await this.act(id, verb, body));
  drafted = async (name: string, d: ResponsibilityDocument): Promise<ResponsibilityView> => ok(await this.b.send("POST", `${this.of(name)}/responsibilities`, { document: d, template: null }, fresh()), 201);
  enabled = async (id: string): Promise<ResponsibilityView> => this.acts(id, "enable", { digest: (await this.view(id)).digest, expiresInDays: null });
  // Given to somebody, and switched on.
  looksAfter = async (name: string, d: ResponsibilityDocument): Promise<ResponsibilityView> => this.enabled((await this.drafted(name, d)).id);
  // Says something else, with a yes to it where it is on.
  async changes(id: string, over: Partial<ResponsibilityDocument>): Promise<ResponsibilityView> {
    const v = await this.view(id);
    const next = { ...v.document, ...over };
    const shown = ok<{ digest: string }>(await this.b.send("POST", `${this.one(id)}/preview`, { document: next }));
    return ok(await this.b.send("PUT", this.one(id), { document: next, authorize: v.grant === null ? null : shown.digest }, ifMatch(v.version)));
  }
  histories = async (id: string): Promise<ResponsibilityHistory> => ok(await this.b.get(`${this.one(id)}/history`));

  // ---- what it found, and what came of it --------------------------------------------------------------------------------

  // (The newest first.)
  activity = async (id: string, state?: string): Promise<AutonomyOccurrenceView[]> => ok<AutonomyOccurrencePage>(await this.b.get(`${this.one(id)}/activity?limit=100${state === undefined ? "" : `&state=${state}`}`)).items;
  // What each of them came to, the oldest first: its state, why, and what it is called.
  stands = async (id: string): Promise<string[]> => (await this.activity(id)).reverse().map((o) => `${o.state}${o.reason === null ? "" : ` ${o.reason.code}`}`);
  begun = async (id: string): Promise<string[]> => (await this.activity(id)).reverse().flatMap((o) => (o.missionId === null ? [] : [o.missionId]));
  approval = async (id: string): Promise<ApprovalView> => ok(await this.b.get(`/api/governance/approvals/${id}`));
  decides = async (id: string, what: "grant" | "reject"): Promise<Reply> => this.b.send("POST", `/api/governance/approvals/${id}/${what}`, { fingerprint: (await this.approval(id)).fingerprint });

  // Takes a mission's result, once it is handed in.
  async accepts(missionId: string, b: Browser = this.b): Promise<void> {
    const m = await this.rootWhen(missionId, "AWAITING_ACCEPTANCE");
    const root = this.root(m);
    ok(await b.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: m.handoffs.find((x) => x.assignmentId === root.id && x.status === "submitted")?.digest }, ifMatch(root.version)));
  }
  // What one of its missions was told beside its words.
  async request(missionId: string): Promise<Record<string, unknown> | null> {
    const [row] = await this.h.sql("SELECT input FROM workforce.mission_inputs WHERE mission_id = $1", [missionId]);
    return (row?.input ?? null) as Record<string, unknown> | null;
  }

  // ---- by the clock ---------------------------------------------------------------------------------------------------------

  // What happened is told to whoever listens, and a few seconds later everything that is due is looked at, judged and begun,
  // by these servers at once (none: the one this kit started).
  async sweep(...servers: Harness[]): Promise<void> {
    const apps = (servers.length === 0 ? [this.h] : servers).map((h) => h.app);
    await this.delivered(...servers);
    this.later(0.1);
    await Promise.all(apps.map((a) => a.get(AutonomyEngine).tick()));
  }
  async delivered(...servers: Harness[]): Promise<void> {
    for (const { app } of servers.length === 0 ? [this.h] : servers) {
      await app.get(JobQueue).drained(30_000);
      await app.get(EventDispatcher).drained(30_000);
    }
  }
  // What is due at that instant.
  async sweptAt(instant: string, ...servers: Harness[]): Promise<void> {
    this.goTo(instant);
    await this.sweep(...servers);
  }

  // ---- an event source -------------------------------------------------------------------------------------------------------

  hook = async (name: string): Promise<EventSourceWithSecret> => ok(await this.b.send("POST", "/api/automation/sources", { name, kind: "generic_webhook" }), 201);
  // What an outside system sends it, signed as Orbit Web asks.
  async sends(s: EventSourceWithSecret, id: string, said: Record<string, unknown>, type = "order.late"): Promise<Reply> {
    const body = JSON.stringify(said);
    const t = Math.floor(Date.now() / 1000);
    const signature = createHmac("sha256", s.secret as string).update([t, id, type, "", "", body].join("\n")).digest("hex");
    const r = await fetch(`${this.h.url}${s.source.hookPath}`, { method: "POST", headers: { "content-type": "application/json", "orbit-event-id": id, "orbit-event-type": type, "orbit-signature": `t=${t},v1=${signature}` }, body });
    const answer = { status: r.status, body: (await r.json().catch(() => ({}))) as unknown } as Reply;
    assert.ok(r.status === 202 || r.status === 200, JSON.stringify(answer.body));
    return answer;
  }

  // An employee whose work has these words in it stays at it until `go`.
  private readonly staying: (() => void)[] = [];
  heldBack(words: string): () => void {
    let go = (): void => undefined;
    const held = new Promise<void>((resolve) => (go = resolve));
    this.staying.push(() => go());
    this.does.set(words, async (t) => {
      await held;
      await this.handsIn(t);
    });
    return () => go();
  }

  // Nobody looks after anything any more, and nothing is under way: the next test finds nothing of this one's. (Whatever
  // waits for its owner is taken; what goes on, or cannot, is called off.)
  async clears(): Promise<void> {
    for (const go of this.staying.splice(0)) go();
    this.does.clear();
    const ids = async (of: string): Promise<string[]> => (await this.h.sql(`SELECT id FROM ${of} ORDER BY id`, [this.an.b.accountId])).map((r) => String(r.id));
    for (const id of await ids("autonomy.responsibilities WHERE account_id = $1 AND state <> 'retired'")) await this.acts(id, "retire");
    await this.delivered();
    const open = (): Promise<string[]> => ids("workforce.missions WHERE account_id = $1 AND state = 'open'");
    const ended = async (): Promise<string[]> => {
      for (const id of await open()) {
        const root = this.root(await this.mission(id));
        if (root.state === "AWAITING_ACCEPTANCE") await this.accepts(id);
        // (It may have moved on meanwhile: then it is asked again.)
        else if (root.state !== "CANCELLING") await this.b.send("POST", `/api/assignments/${root.id}/cancel`, { reason: "The test is over" }, ifMatch(root.version));
      }
      return open();
    };
    await eventually(ended, (left) => left.length === 0, 30_000);
    await this.delivered();
  }

  // Everything of these missions' runs is over.
  quiet = (...missionIds: string[]): Promise<unknown> =>
    Promise.all(missionIds.map((id) => eventually(() => this.mission(id), (m) => this.root(m).state !== "RUNNING" && this.root(m).state !== "ASSIGNED" && this.root(m).state !== "QUEUED", 30_000)));
}
