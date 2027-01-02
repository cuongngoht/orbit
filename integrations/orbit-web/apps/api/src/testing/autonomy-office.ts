// A COMPANY WHOSE EMPLOYEES LOOK AFTER THINGS BY THEMSELVES, for tests: the world Orbit Web 0.9.0 is accepted in
// (acceptance-office.ts), and what a person does on an employee's Autonomy page, over the same routes. Nothing is looked for
// by itself: a test says when what is due by now is looked at (`sweep`), by one server or by several at once.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { join } from "node:path";
import {
  usualAutonomySettings,
  VERDICT_FILE,
  type ApprovalView,
  type AutonomyOccurrencePage,
  type AutonomyOccurrenceView,
  type AutonomySettings,
  type EmployeeAutonomyView,
  type EmployeeDetail,
  type EventSourceWithSecret,
  type RepositoryCatalogEntry,
  type ResponsibilityDocument,
  type ResponsibilityHistory,
  type ResponsibilityList,
  type ResponsibilityView,
} from "@orbit-web/contracts";
import { AutonomyEngine } from "../contexts/autonomy/application/autonomy-engine.js";
import { EventDispatcher } from "../contexts/shared/infrastructure/consumers.js";
import { JobQueue } from "../contexts/shared/infrastructure/jobs.js";
import { AzureAuthService } from "../modules/azure-auth/azure-auth.service.js";
import { AcceptanceOffice, HCM } from "./acceptance-office.js";
import { document } from "./autonomy-rows.js";
import { draftRun, executiveAnswer, readingRun } from "./executive-fixtures.js";
import type { AzureWorkItem } from "./fake-azure-work.js";
import type { GitHubRepo } from "./fake-github.js";
import type { GitHubPullThread } from "./fake-github-work.js";
import { program } from "./fake-process.js";
import { scriptedEmployee, type ToolCaller } from "./fake-sandbox.js";
import { GitRepository } from "./git-repository.js";
import { AZURE_REPOSITORY, eventually, ghApi, type Browser, type Harness, type HarnessOptions, type Reply } from "./harness.js";
import type { Said } from "./provider-events.js";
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

// What an employee's AI says of something found, as it is asked to say it: a plain bug, but for what a test has it say.
export const aReading = (over: Record<string, unknown> = {}): string =>
  `\`\`\`orbit-reading\n${JSON.stringify({ category: "BUG", actionable: true, summary: "Something is broken.", requiresClarification: false, confidence: 0.9, ...over })}\n\`\`\``;

// What an employee's AI makes of words, as it is asked to say it.
export const aDraft = (said: Record<string, unknown>): string => `\`\`\`orbit-responsibility\n${JSON.stringify(said)}\n\`\`\``;

interface Answer {
  text: string;
  isError: boolean;
}
// What an attempt's work asks of it, as its AI reads that.
export const A_CHECK = "What you find goes to the result you check";
export const isACheck = (t: ToolCaller): boolean => t.prompt.includes(A_CHECK);
export const hasToShow = (t: ToolCaller): boolean => t.prompt.includes("Saying that it is done is not enough");
export const criteriaOf = (t: ToolCaller): string[] => (/Acceptance criteria:\n((?:\d+\. .*(?:\n|$))+)/.exec(t.prompt)?.[1] ?? "").trim().split("\n").filter((x) => x !== "").map((x) => x.replace(/^\d+\. /, ""));
// One criterion, as somebody answers it who met it.
export const met = (n: number, over: Record<string, unknown> = {}): Record<string, unknown> => ({ number: n, met: "yes", how: "It is in there.", shown_by: ["file:summary.md"], ...over });

export class AutonomyOffice extends AcceptanceOffice {
  // What its employees' AIs were asked about things found, whole, the first first -- and what each answers (null: its CLI
  // fails before it says anything).
  readonly questions: string[] = [];
  says: (question: string) => string | null = () => aReading();
  private slow: Promise<void> = Promise.resolve();
  private reading = 0;
  // How many were asked at one time, at most.
  readingAtOnce = 0;
  // What they were asked to make of somebody's words, whole, the first first -- and what each makes of them (null: its CLI
  // fails before it says anything).
  readonly readWords: string[] = [];
  makes: (question: string) => string | null = () => aDraft({});
  private slowDraft: Promise<void> = Promise.resolve();
  // What the provider of its employees' AI says instead of doing any of their work (null: it does it).
  refuses: string | null = null;

  constructor() {
    super();
    this.fake.on(readingRun, {
      spawn: (c, call) => {
        c.onInputClosed(() => {
          const question = c.written.join("");
          this.questions.push(question);
          const answer = this.says(question);
          this.readingAtOnce = Math.max(this.readingAtOnce, (this.reading += 1));
          void c.exited.then(() => (this.reading -= 1));
          if (answer === null) c.exit(1);
          else executiveAnswer(() => answer, { gate: () => this.slow })(c, call);
        });
      },
    });
    this.fake.on(draftRun, {
      spawn: (c, call) => {
        c.onInputClosed(() => {
          const question = c.written.join("");
          this.readWords.push(question);
          const made = this.makes(question);
          if (made === null) c.exit(1);
          else executiveAnswer(() => made, { gate: () => this.slowDraft })(c, call);
        });
      },
    });
  }

  override async start(o: HarnessOptions = {}): Promise<Harness> {
    const h = await super.start(o);
    const does = scriptedEmployee((t) => this.works(t));
    this.sandbox.cli.on(program("claude"), {
      spawn: (c, call) => {
        if (this.refuses === null) return does(c, call);
        c.onInputClosed(() => {
          c.line({ type: "result", subtype: "error_during_execution", is_error: true, num_turns: 0, duration_ms: 10, result: this.refuses });
          c.exit(1);
        });
      },
    });
    return h;
  }

  // Of whom a test says nothing: whoever has to show something does, and whoever checks what somebody handed in finds all of it met.
  protected override async usual(t: ToolCaller): Promise<void> {
    if (isACheck(t)) await this.finds(t);
    else if (hasToShow(t)) await this.shows(t);
    else await super.usual(t);
  }
  // Hands in with what shows it: each criterion met, and shown by its file, but for what a test has it say.
  async shows(t: ToolCaller, over: Record<string, unknown> = {}, content = "Done.\n"): Promise<Answer> {
    await t.call("write_file", { path: "/output/summary.md", content });
    const said = { claims: [{ text: "It is as the summary says.", from: ["file:summary.md"] }], limits: ["Nobody else was asked."] };
    return t.call("submit_handoff", { summary: "Done.", criteria: criteriaOf(t).map((_, i) => met(i + 1)), ...said, ...over });
  }
  // Says what it finds of what a colleague handed in (`not`: what it says of some criteria, by their numbers).
  async finds(t: ToolCaller, not: Record<number, { met: string; why: string }> = {}, corrections: string[] = []): Promise<Answer> {
    const many = Number(/Say of each of its (\d+) acceptance criteria/.exec(t.prompt)?.[1] ?? 1);
    const criteria = Array.from({ length: many }, (_, i) => ({ number: i + 1, ...(not[i + 1] ?? { met: "yes", why: "I opened it, and it is." }) }));
    await t.call("write_file", { path: `/output/${VERDICT_FILE}`, content: JSON.stringify({ criteria, corrections, summary: "I looked at all of it." }) });
    return t.call("submit_handoff", { summary: "I looked at all of it." });
  }

  // Every answer stays half said until it is let go on.
  readsSlowly(): () => void {
    let go = (): void => undefined;
    this.slow = new Promise<void>((resolve) => (go = resolve));
    this.staying.push(() => go());
    return () => go();
  }
  // And so does everything that is made of words.
  draftsSlowly(): () => void {
    let go = (): void => undefined;
    this.slowDraft = new Promise<void>((resolve) => (go = resolve));
    this.staying.push(() => go());
    return () => go();
  }
  // Nobody is asked anything any more, and everybody knows what was said.
  async answered(): Promise<void> {
    await eventually(() => this.h.sql("SELECT count(*)::int AS n FROM autonomy.readings WHERE state = 'asked'", []), ([r]) => r?.n === 0, 30_000);
    await this.delivered();
  }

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

  hook = async (name: string, kind: "generic_webhook" | "github" | "azure_devops" = "generic_webhook"): Promise<EventSourceWithSecret> => ok(await this.b.send("POST", "/api/automation/sources", { name, kind }), 201);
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

  // What GitHub or Azure DevOps sends one of its own, as each of them signs it (`id`: the same once more is the same event).
  async tells(s: EventSourceWithSecret, said: Said, id: string = randomUUID()): Promise<Reply> {
    const github = s.source.kind === "github";
    const body = JSON.stringify(github ? said.body : { id, eventType: said.event, publisherId: "tfs", ...said.body });
    const signed: Record<string, string> = github
      ? { "x-github-event": said.event, "x-github-delivery": id, "x-hub-signature-256": `sha256=${createHmac("sha256", s.secret as string).update(body).digest("hex")}` }
      : { authorization: `Basic ${Buffer.from(`orbit:${s.secret}`).toString("base64")}` };
    const r = await fetch(`${this.h.url}${s.source.hookPath}`, { method: "POST", headers: { "content-type": "application/json", ...signed }, body });
    const answer = { status: r.status, body: (await r.json().catch(() => ({}))) as unknown } as Reply;
    assert.ok(r.status === 202 || r.status === 200, JSON.stringify(answer.body));
    return answer;
  }

  // ---- the company's repositories --------------------------------------------------------------------------------------------

  // These of GitHub's and the one at Azure Repos are the company's from here on, each a real one with a commit: everybody in
  // it may read them, until a person says otherwise. Returns what each is to the company.
  async registers(...of: GitHubRepo[]): Promise<RepositoryCatalogEntry[]> {
    const lines = (rows: unknown[]): { run: { stdout: string } } => ({ run: { stdout: rows.map((r) => JSON.stringify(r)).join("\n") } });
    for (const r of of) {
      const git = r === this.tools.there ? this.tools.git : new GitRepository(`${r.owner}/${r.name}`, this.tools.git.root);
      const sha = git.commit(r.defaultBranch, { "README.md": `# ${r.name}\n` });
      this.fake.on(ghApi(`repos/${r.owner}/${r.name}/branches`), lines([{ name: r.defaultBranch, protected: false, sha }]));
    }
    this.fake.on(ghApi("user/repos"), lines(of.map((r) => ({ full_name: `${r.owner}/${r.name}`, name: r.name, owner: r.owner, private: r.private, default_branch: r.defaultBranch, updated_at: "2026-10-01T00:00:00Z", archived: false, fork: false }))));
    this.web.git.commit(this.web.base, { "README.md": "# Web\n" });
    this.web.install();
    this.web.signIn(this.h);
    await this.h.app.get(AzureAuthService).connection(true);
    const named = [...of.map((r) => ({ source: "github", id: `${r.owner}/${r.name}` })), { source: "azure", id: AZURE_REPOSITORY }];
    const made: RepositoryCatalogEntry[] = [];
    for (const r of named) made.push(ok(await this.b.send("POST", "/api/company/repositories", r), 201));
    return made;
  }
  may = async (name: string, kind: "repository" | "mcp_server" | "database", resourceId: string, mode: "READ_ONLY" | "READ_WRITE" | "NO_ACCESS" | "INHERIT"): Promise<void> => void ok(await this.b.send("PUT", `${this.of(name)}/access`, { rules: [{ kind, resourceId, mode }] }));

  // What its employees write where GitHub and Azure DevOps are, as the connector's own sign-in writes it there: pull requests of
  // acme/tools, the first first, and the state of these work items.
  readonly pulls: GitHubPullThread[] = [];
  connects(...items: AzureWorkItem[]): void {
    const { git, base, there } = this.tools;
    // (Whoever is signed in on the machine is asked what runs there, too.)
    this.tools.signIn(this.h);
    const isClone = (file: string, args: string[]): boolean => program("gh", "repo", "clone")(file, args) && args[2] === "https://github.com/acme/tools.git";
    this.fake.on(isClone, { run: ({ cwd, args }) => ({ stdout: execFileSync("git", ["clone", "--quiet", "--branch", base, git.url, join(cwd, args[3] as string)], { encoding: "utf8" }) }) });
    const isPull = (file: string, args: string[]): boolean => program("gh", "api")(file, args) && args.includes("POST") && args.includes("repos/acme/tools/pulls");
    this.fake.on(isPull, {
      run: ({ args }) => {
        const [title, head] = ["title=", "head="].map((k) => args.find((a) => a.startsWith(k))?.slice(k.length) as string) as [string, string];
        const t = this.github.work.pullRequest(there, title, { by: this.an.gh, head: this.tools.tip(head) as string });
        t.pull.head.ref = head;
        this.pulls.push(t);
        return { stdout: JSON.stringify({ number: t.number, html_url: `https://github.com/acme/tools/pull/${t.number}` }) };
      },
    });
    const isItem = (file: string, args: string[]): boolean => program("az", "rest")(file, args) && args.some((a) => /\/_apis\/wit\/workitems\/\d+\?/.test(a));
    this.fake.on(isItem, {
      run: ({ args }) => {
        const [, id] = /\/workitems\/(\d+)\?/.exec(args.find((a) => a.includes("/workitems/")) as string) as unknown as [string, string];
        const item = items.find((w) => w.id === Number(id)) ?? assert.fail(`no work item ${id}`);
        if (args.includes("patch")) this.azure.work.change(item, { state: (JSON.parse(args[args.indexOf("--body") + 1] as string) as { value: string }[])[0]?.value as string });
        return { stdout: JSON.stringify({ id: item.id, fields: { "System.TeamProject": item.project.name, "System.State": item.state } }) };
      },
    });
  }

  // An employee whose work has these words in it stays at it until `go`.
  private readonly staying: (() => void)[] = [];
  heldBack(words: string): () => void {
    let go = (): void => undefined;
    const held = new Promise<void>((resolve) => (go = resolve));
    this.staying.push(() => go());
    this.does.set(words, async (t) => {
      await held;
      if (hasToShow(t) || isACheck(t)) await this.usual(t);
      else await this.handsIn(t);
    });
    return () => go();
  }

  // Nobody looks after anything any more, and nothing is under way: the next test finds nothing of this one's. (Whatever
  // waits for its owner is taken; what goes on, or cannot, is called off.)
  async clears(): Promise<void> {
    for (const go of this.staying.splice(0)) go();
    this.does.clear();
    this.refuses = null;
    this.says = () => aReading();
    this.makes = () => aDraft({});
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
