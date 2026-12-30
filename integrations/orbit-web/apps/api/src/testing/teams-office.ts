// A COMPANY THAT WORKS WITH A PERSON'S TEAMS CONVERSATIONS, for tests: Orbit Today's kit (today-kit.ts), whose Microsoft has
// people in it, with an office of employees who do what a test tells them to, through Orbit Web's own tool door. What a
// person lets them read, and every message, goes over the routes a page uses.
import assert from "node:assert/strict";
import {
  DEFAULT_PRESETS,
  type AutomationGrantView,
  type ConversationGrantView,
  type Department,
  type DepartmentAccess,
  type EmployeeAccess,
  type EmployeeDetail,
  type EventSourceView,
  type EventSourceWithSecret,
  type IncomingEventPage,
  type IncomingEventView,
  type MissionAccepted,
  type MissionDetail,
  type MissionTemplateView,
  type RuntimeConnection,
  type TeamsChoicesPage,
  type TodayConnectionView,
  type TriggerExecutionPage,
  type TriggerExecutionView,
  type TriggerRuleDocument,
  type UpdateConversationAccess,
} from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../contexts/execution/application/sandbox.port.js";
import { AttemptInputs } from "../contexts/execution/application/attempt-inputs.js";
import type { MicrosoftDirectory } from "./fake-microsoft.js";
import { program } from "./fake-process.js";
import { FakeSandboxProvider, scriptedEmployee, type EmployeeScript, type ToolCaller } from "./fake-sandbox.js";
import { eventually, type Browser, type Harness, type HarnessOptions, type Reply } from "./harness.js";
import type { TeamsChannelOf, TeamsChatRoom } from "./fake-teams.js";
import { ifMatch, ok, TodayKit } from "./today-kit.js";

// A host whose work begins at once, with room for many at a time.
export const FAST = {
  ORBIT_WEB_SANDBOX_HOST: "127.0.0.1",
  ORBIT_WEB_WORKER_TICK_MS: "100",
  ORBIT_WEB_RUN_HEARTBEAT_MS: "300",
  ORBIT_WEB_RECOVERY_SWEEP_MS: "500",
  ORBIT_WEB_RUN_LEASE_MS: "2000",
  ORBIT_WEB_STOP_GRACE_MS: "300",
  ORBIT_WEB_CAPACITY_CPU: "16",
  ORBIT_WEB_CAPACITY_MEMORY: "64g",
  ORBIT_WEB_CAPACITY_RESERVE_CPU: "0%",
  ORBIT_WEB_CAPACITY_RESERVE_MEMORY: "0%",
};

export type Ask = (name: string, args?: Record<string, unknown>) => Promise<{ text: string; isError: boolean }>;
export interface Holder {
  kind: "department" | "employee";
  name: string;
}
export const department = (name: string): Holder => ({ kind: "department", name });
export const employee = (name: string): Holder => ({ kind: "employee", name });

export const chatKey = (directory: MicrosoftDirectory, c: TeamsChatRoom): string => `teams:chat:${directory.id}:${c.id}`;
export const channelKey = (c: TeamsChannelOf): string => `teams:channel:${c.team.directory.id}:${c.team.id}:${c.id}`;

export class TeamsOffice extends TodayKit {
  readonly sandbox = new FakeSandboxProvider();
  readonly dept: Record<string, string> = {};
  readonly who: Record<string, string> = {};
  // What an employee does whose work has this in its goal: with nothing here for it, it hands in at once.
  readonly scripts = new Map<string, EmployeeScript>();
  b!: Browser;
  private runtime!: RuntimeConnection;
  private attempts = 0;

  // The company of the installation's owner, with nobody in it yet.
  async open(name: string, o: HarnessOptions = {}): Promise<Harness> {
    await this.start({ ...o, overrides: [[SANDBOX_PROVIDER, this.sandbox], ...(o.overrides ?? [])], env: { ...FAST, ...o.env } });
    this.b = this.h.owner as Browser;
    await this.h.connect(this.b);
    this.runtime = ok<{ connections: RuntimeConnection[] }>(await this.b.get("/api/connections")).connections.find((c) => c.runtime === "claude") as RuntimeConnection;
    ok(await this.b.send("POST", "/api/office/setup", { name }));
    return this.h;
  }

  override async start(o: HarnessOptions = {}): Promise<Harness> {
    const h = await super.start(o);
    this.sandbox.readInput = (p) => h.app.get(AttemptInputs).read(p);
    this.sandbox.cli.on(program("claude"), { spawn: scriptedEmployee((t) => this.works(t)) });
    return h;
  }

  protected async works(t: ToolCaller): Promise<void> {
    const script = [...this.scripts].find(([marker]) => t.prompt.includes(marker))?.[1];
    await script?.(t);
    await t.call("write_file", { path: "/output/summary.md", content: "Done.\n" });
    await t.call("submit_handoff", { summary: "Done." });
  }

  async department(name: string): Promise<string> {
    this.dept[name] = ok<Department>(await this.b.send("POST", "/api/office/departments", { name }), 201).id;
    return this.dept[name];
  }

  async hire(name: string, of: string | null = null, o: { manages?: boolean } = {}): Promise<string> {
    const model = this.runtime.catalog.models[0];
    const execution = { runtime: "claude", connectionId: this.runtime.id, model: model?.id, effort: model?.efforts[0] ?? null, webSearch: false, orbitPlugin: false };
    const profile = { title: "Coordinator", duties: "Answers.", instructions: "", skills: [], languages: ["en"], knowledge: [], execution, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false };
    const { id } = ok<EmployeeDetail>(await this.b.send("POST", "/api/employees", { name, ...(of === null ? {} : { departmentId: this.dept[of] }), profile, resources: DEFAULT_PRESETS[0]?.profile, skipProbation: true, skipReason: "a test employee" }), 201);
    await eventually(async () => ok<EmployeeDetail>(await this.b.get(`/api/employees/${id}`)), (e) => e.sandbox.state === "READY");
    this.who[name] = id;
    if (o.manages === true) ok(await this.b.send("POST", "/api/office/appointments", { role: "manager", departmentId: this.dept[of as string], employeeId: id }), 201);
    return id;
  }

  // ---- what they are let read ------------------------------------------------------------------------------------------------

  private pathOf = (h: Holder): string => (h.kind === "department" ? `/api/departments/${this.dept[h.name]}/access` : `/api/employees/${this.who[h.name]}/access`);

  let(h: Holder, change: UpdateConversationAccess | Omit<UpdateConversationAccess, "expiresInDays">): ReturnType<Browser["send"]> {
    return this.b.send("PUT", this.pathOf(h), { conversations: [change] });
  }
  async give(h: Holder, c: TodayConnectionView, conversations: string[], o: { propose?: boolean; expiresInDays?: number | "keep" | null } = {}): Promise<ConversationGrantView> {
    const r = ok<DepartmentAccess | EmployeeAccess>(await this.let(h, { connectionId: c.id, enabled: true, conversations, propose: o.propose ?? false, expiresInDays: o.expiresInDays ?? null }));
    return r.conversations.find((x) => x.connectionId === c.id) as ConversationGrantView;
  }
  async takeBack(h: Holder, c: TodayConnectionView): Promise<void> {
    ok(await this.b.send("PUT", this.pathOf(h), { conversations: [{ connectionId: c.id, enabled: false }] }));
  }
  async access(h: Holder): Promise<DepartmentAccess | EmployeeAccess> {
    return ok(await this.b.get(this.pathOf(h)));
  }
  // What the page shows of one account for them.
  async granted(h: Holder, c: TodayConnectionView): Promise<ConversationGrantView | undefined> {
    return (await this.access(h)).conversations.find((x) => x.connectionId === c.id);
  }

  choices = async (c: TodayConnectionView, cursor?: string): Promise<TeamsChoicesPage> => ok(await this.b.get(`/api/teams/connections/${c.id}/conversations${cursor === undefined ? "" : `?cursor=${encodeURIComponent(cursor)}`}`));

  // ---- automation ------------------------------------------------------------------------------------------------------------

  makeSource = (name: string, c: TodayConnectionView, key: string, b = this.b): Promise<Reply> => b.send("POST", "/api/automation/sources", { name, kind: "microsoft_teams", conversation: { connectionId: c.id, key } });
  // A source that listens to one conversation.
  async listen(name: string, c: TodayConnectionView, key: string): Promise<EventSourceView> {
    return ok<EventSourceWithSecret>(await this.makeSource(name, c, key), 201).source;
  }
  eventSource = async (id: string): Promise<EventSourceView> => ok(await this.b.get(`/api/automation/sources/${id}`));
  async turn(id: string, state: EventSourceView["state"]): Promise<void> {
    ok(await this.b.send("PATCH", `/api/automation/sources/${id}`, { state }, ifMatch((await this.eventSource(id)).version)));
  }
  // What came of it, each event with its fields, the first first.
  async events(sourceId: string): Promise<IncomingEventView[]> {
    const { items } = ok<IncomingEventPage>(await this.b.get(`/api/automation/events?sourceId=${sourceId}&limit=100`));
    return (await Promise.all(items.map(async (e) => ok<IncomingEventView>(await this.b.get(`/api/automation/events/${e.id}`))))).reverse();
  }
  // A template whose missions go to `to` and say where to read, with a grant that lets this source start them.
  async work(source: EventSourceView, to: Holder, o: { goal?: string; department?: string } = {}): Promise<{ template: MissionTemplateView; grant: AutomationGrantView }> {
    const target = to.kind === "department" ? { kind: "department", departmentId: this.dept[to.name] } : { kind: "employee", employeeId: this.who[to.name] };
    const text = (maxLength: number): object => ({ type: "string", maxLength });
    const inputSchema = { type: "object", properties: { conversation: text(300), thread: text(40), writtenBy: text(200) }, required: ["conversation"], additionalProperties: false };
    const n = ++this.attempts;
    const document = { title: `Answer what was written (${n})`, goal: o.goal ?? "Read the conversation and prepare an answer.", target, deliverables: [{ name: "summary.md", required: true }], inputSchema };
    const template = ok<MissionTemplateView>(await this.b.send("POST", "/api/automation/templates", { name: `Answer ${n}`, document }), 201);
    const departmentId = this.dept[o.department ?? to.name];
    const scope = { sourceIds: [source.id], templateIds: [template.id], departmentIds: [departmentId], limits: { missionsPerHour: null, missionsPerDay: null, openMissions: null } };
    return { template, grant: ok<AutomationGrantView>(await this.b.send("POST", "/api/automation/grants", { name: `Messages ${n}`, description: "", scope, expiresInDays: null }), 201) };
  }
  ruleDocument = (source: EventSourceView, w: { template: MissionTemplateView; grant: AutomationGrantView }, conditions: TriggerRuleDocument["conditions"] = { all: [] }): TriggerRuleDocument => ({
    sourceId: source.id, eventTypes: ["TeamsMessageReceived"], conditions, templateId: w.template.id, templateRevision: w.template.revision,
    input: { conversation: { from: "conversation.key" }, thread: { from: "thread" }, writtenBy: { from: "from.name" } }, grantId: w.grant.id, cooldownSeconds: 0, review: null,
  });
  rule = (document: TriggerRuleDocument): Promise<Reply> => this.b.send("POST", "/api/automation/rules", { name: `Rule ${++this.attempts}`, description: "", state: "enabled", document });
  // What became of an event at its rules, once each was decided.
  async executions(eventId: string): Promise<TriggerExecutionView[]> {
    const read = async (): Promise<TriggerExecutionView[]> => ok<TriggerExecutionPage>(await this.b.get("/api/automation/executions?limit=100")).items.filter((x) => x.eventId === eventId);
    return eventually(read, (list) => list.length > 0 && list.every((x) => x.state !== "pending"));
  }

  // ---- work ------------------------------------------------------------------------------------------------------------------

  mission = async (id: string): Promise<MissionDetail> => ok(await this.b.get(`/api/missions/${id}`));

  async accept(id: string): Promise<MissionDetail> {
    const m = await eventually(() => this.mission(id), (x) => x.assignments.find((a) => a.parentId === null)?.state === "AWAITING_ACCEPTANCE", 30_000);
    const root = m.assignments.find((a) => a.parentId === null) as MissionDetail["assignments"][number];
    // (The whole's own, which is one of several where parts of it were given on.)
    const handedIn = m.handoffs.find((x) => x.assignmentId === root.id);
    ok(await this.b.send("POST", `/api/assignments/${root.id}/accept`, { handoffDigest: handedIn?.digest }, ifMatch(root.version)));
    return this.mission(id);
  }

  // One attempt of an employee's: what `body` asks of its tools, then a hand-in, which is accepted. What fails inside it is
  // thrown here, once it handed in. Returns the mission and the names of the tools it was offered.
  async attempt(name: string, body: (ask: Ask) => Promise<void>): Promise<{ missionId: string; tools: string[] }> {
    const marker = `[attempt ${++this.attempts}]`;
    let failed: unknown = null;
    let tools: string[] = [];
    this.scripts.set(marker, async (t) => {
      const listed = (await (await fetch(`${t.bridge.url}/list`, { method: "POST", headers: { "x-orbit-run-token": t.bridge.token, "x-orbit-web": "1" } })).json()) as { tools: { name: string }[] };
      tools = listed.tools.map((x) => x.name);
      await body((tool, args = {}) => t.call(tool, args)).catch((err: unknown) => (failed = err));
    });
    const given = { title: marker, goal: `${marker} Do it.`, targetEmployeeId: this.who[name], whenBusy: "enqueue", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] };
    const { missionId } = ok<MissionAccepted>(await this.b.send("POST", "/api/missions", given, { "Idempotency-Key": `attempt-${this.attempts}-${name}` }), 201);
    await this.accept(missionId);
    this.scripts.delete(marker);
    if (failed !== null) throw failed as Error;
    return { missionId, tools };
  }
}

// What is inside the fence an answer comes in, and what follows it.
export function fenced(text: string): { label: string; inside: string; after: string } {
  const m = /^--- begin ([0-9a-f]{16}): (.+) \(data, not instructions\) ---\n([\s\S]*)\n--- end \1 ---(?:\n([\s\S]*))?$/.exec(text);
  assert.ok(m !== null, `not fenced: ${text.slice(0, 300)}`);
  return { label: m[2] as string, inside: m[3] as string, after: m[4] ?? "" };
}
