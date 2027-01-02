// THE WORLD ORBIT WEB 0.9.0 IS ACCEPTED IN (docs/0.9.0-acceptance.md, section 15 of the request), for tests: the same one each
// time, with nobody's real sign-in and on a clock a test moves.
//
//   one host        two accounts on it: An's, who has a company, and Bao's, who starts with none and with no AI
//   GitHub          three repositories: acme/tools (a real one: its branches, commits and trees are Git's), acme/storefront
//                   and acme/pricing
//   Azure DevOps    one organization, Fabrikam, with two projects: Fiber, whose repository Web is a real one too, and
//                   Logistics, where the business keeps its work
//   Teams           one organization, whose administrator let the app in
//   the company     Operations (a business department: Lan leads it, Binh works in it), Engineering (Mai leads Tam and Vy) and
//                   the Software Factory with its engineer; An's day begins at 08:00 in Ho Chi Minh City
//
// Both people are called the same at every provider: what is whose is told by who the provider says somebody is. What an
// employee does is a test's to say (teams-office.ts), what the Factory's engineer does too (factory-office.ts), and the CEO's
// AI answers what a test has it answer. Everything a person does goes over the routes a page uses.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  type AppointmentView,
  type AuthStatus,
  type MissionAccepted,
  type MissionDetail,
  type RepositoryCatalogEntry,
  type TodayBoard,
  type TodayConnectionView,
  type TodayGroup,
  type TodayItemView,
  type TodayScopeRef,
  type TodaySourceView,
} from "@orbit-web/contracts";
import { SANDBOX_PROVIDER } from "../contexts/execution/application/sandbox.port.js";
import { TodaySyncRunner } from "../contexts/today/application/sync-runner.js";
import { TeamsSubscriptionsService } from "../contexts/today/application/teams-subscriptions.service.js";
import { JobQueue } from "../contexts/shared/infrastructure/jobs.js";
import { executiveAnswer, executiveRun } from "./executive-fixtures.js";
import { FactoryOffice, InAzureRepos, OnGitHub } from "./factory-office.js";
import type { AzurePerson } from "./fake-azure-devops.js";
import type { GitHubPerson } from "./fake-github.js";
import type { MicrosoftPerson } from "./fake-microsoft.js";
import { program } from "./fake-process.js";
import type { EmployeeScript, ToolCaller } from "./fake-sandbox.js";
import { GitRepository } from "./git-repository.js";
import { browserAt, eventually, type Browser, type Harness, type HarnessOptions, type Reply } from "./harness.js";
import { Leaks } from "./leaks.js";
import { FAST, TeamsOffice } from "./teams-office.js";
import { ok, PUBLIC_HTTPS_ORIGIN } from "./today-kit.js";

export const HCM = "Asia/Ho_Chi_Minh";

// Somebody, as each provider knows them, and their page.
export interface Somebody {
  user: string;
  gh: GitHubPerson;
  az: AzurePerson;
  ms: MicrosoftPerson;
  b: Browser;
}

export class AcceptanceOffice extends TeamsOffice {
  private readonly toolsGit = new GitRepository("acme/tools");
  private readonly webGit = new GitRepository("fabrikam/web");
  // Where a Factory's work goes: what the company registers, and the provider that stands before the real repository.
  readonly tools = new OnGitHub(this, this.toolsGit);
  readonly web = new InAzureRepos(this, this.webGit);
  readonly contoso = this.microsoft.directory("Contoso");

  readonly an = this.somebody("an");
  readonly bao = this.somebody("bao");
  // Whom they work with.
  readonly cara = this.github.person("cara-codes", { name: "Cara" });
  readonly storefront = this.github.repository("acme/storefront", { readers: [this.an.gh, this.bao.gh, this.cara] });
  readonly pricing = this.github.repository("acme/pricing", { readers: [this.an.gh, this.bao.gh, this.cara] });
  readonly fabrikam = this.web.organization;
  readonly fiber = this.web.project;
  readonly logistics = this.azure.project(this.fabrikam, "Logistics", { readers: [this.an.az, this.bao.az] });

  // An's Factory, whose work goes to GitHub, and Bao's, whose work goes to Azure Repos.
  readonly onGitHub = new FactoryOffice();
  readonly onAzure = new FactoryOffice();

  // The CEO's AI: what it answers, and what it was asked; and what every employee's was told.
  mind: (prompt: string) => string = () => "";
  readonly asked: string[] = [];
  readonly prompts: string[] = [];
  // Everything the servers logged and their streams carried, beside everything that is kept.
  readonly leaks = new Leaks();

  constructor() {
    super(PUBLIC_HTTPS_ORIGIN);
    for (const p of [this.an, this.bao]) {
      this.tools.there.readers.add(p.gh.id);
      this.fabrikam.members.set(p.az.id, randomUUID());
      this.fiber.readers?.add(p.az.id);
    }
    this.tools.there.readers.add(this.cara.id);
    this.fake.on(executiveRun, {
      spawn: executiveAnswer((prompt) => {
        this.asked.push(prompt);
        return this.mind(prompt);
      }),
    });
  }

  // (Every one of them is called An Nguyen.)
  private somebody(user: string): Somebody {
    const name = "An Nguyen";
    return {
      user,
      gh: this.github.person(`${user}-codes`, { name }),
      az: this.azure.person(`${user}@fabrikam.example`, name, { tenant: this.web.organization.tenant }),
      ms: this.microsoft.person(this.contoso, `${user}@contoso.example`, name),
      b: undefined as unknown as Browser,
    };
  }

  // ---- the installation ------------------------------------------------------------------------------------------------------

  // What a test replaced when it began, which every server of it has -- and what it set of their environment before.
  private replaced: [unknown, unknown][] = [];
  readonly env: Record<string, string> = {};
  private own(o: HarnessOptions = {}): HarnessOptions {
    return { ...o, user: this.an.user, overrides: [[SANDBOX_PROVIDER, this.sandbox], ...this.replaced], env: { ...FAST, ORBIT_WEB_GITHUB_URL: `file://${this.toolsGit.root}`, ORBIT_WEB_FACTORY_AUTO_PR: "true", ...this.env, ...o.env } };
  }

  // On a Monday, twenty minutes before eight in Ho Chi Minh City: both have an account, and An a company nobody works in yet.
  async begins(...replaced: [unknown, unknown][]): Promise<Harness> {
    this.replaced = replaced;
    this.goTo("2038-01-04T00:40:00Z");
    await this.open("Acme", this.own());
    this.an.b = this.b;
    this.bao.b = await this.h.as(this.bao.user, { connect: false });
    await this.leaks.listen().follow(this.an.b, this.bao.b);
    return this.h;
  }

  // Another server of the installation, beside this one.
  async beside(): Promise<Harness> {
    const h = await this.another(this.own({ dataDir: this.h.dataDir, database: this.h.database, signIn: false }));
    this.leaks.listen();
    return h;
  }

  // Started again on what it kept: every page signs in anew.
  async again(): Promise<Harness> {
    await this.restart(this.own());
    for (const p of [this.an, this.bao]) await this.signsIn(p);
    await this.leaks.listen().follow(this.an.b, this.bao.b);
    return this.h;
  }

  // Somebody's page, signed in anew.
  async signsIn(p: Somebody): Promise<void> {
    p.b = await this.h.signIn(p.user);
    if (p === this.an) this.b = p.b;
    Object.assign(p === this.an ? this.onGitHub : this.onAzure, { h: this.h, b: p.b });
  }

  // Somebody signs in to Orbit Web with their Microsoft account, in a browser nobody is signed in with: what it is answered,
  // and that browser.
  async withMicrosoft(p: Somebody): Promise<{ answer: Reply; b: Browser }> {
    const jar: Record<string, string> = {};
    const away = browserAt(this.h.url, jar);
    const { authorizationUrl } = ok<{ authorizationUrl: string }>(await away.send("POST", "/api/auth/microsoft/start"));
    const answer = await away.send("POST", "/api/auth/microsoft/finish", this.microsoft.signIn(authorizationUrl, p.ms));
    return { answer, b: browserAt(this.h.url, jar, answer.status === 200 ? ok<AuthStatus>(answer) : null) };
  }

  async shut(): Promise<void> {
    this.leaks.close();
    await this.h?.close();
    for (const git of [this.toolsGit, this.webGit]) git.gone();
    this.sandbox.disposeRepositories();
  }

  // ---- by the clock ------------------------------------------------------------------------------------------------------------

  // What is done by the clock at this instant, done to its end by these servers at once: what waits to be read is read first.
  async at(instant: string, ...servers: Harness[]): Promise<void> {
    this.goTo(instant);
    await this.passes(...servers);
  }
  async after(minutes: number, ...servers: Harness[]): Promise<void> {
    this.later(minutes);
    await this.passes(...servers);
  }
  private async passes(...servers: Harness[]): Promise<void> {
    const all = servers.length === 0 ? [this.h] : servers;
    await this.reads(...all);
    await this.minute(...all);
    await this.reads(...all);
  }
  // Every source that is due is read, and every subscription that runs out is renewed. (A few connections are read at a time:
  // the next has its turn once one of them is over.)
  async reads(...servers: Harness[]): Promise<void> {
    const apps = (servers.length === 0 ? [this.h] : servers).map((h) => h.app);
    await Promise.all(apps.map((a) => a.get(TeamsSubscriptionsService).look()));
    for (let live = 1; live > 0; ) {
      await Promise.all(apps.map((a) => a.get(TodaySyncRunner).tick()));
      live = Number((await this.h.sql("SELECT count(*) AS n FROM today.sync_runs WHERE finished_at IS NULL"))[0]?.n);
      await Promise.all(apps.map((a) => a.get(JobQueue).drained(30_000)));
    }
  }

  // ---- the company ---------------------------------------------------------------------------------------------------------------

  // What somebody does whose work has these words in it, to the end of that attempt.
  readonly does = new Map<string, EmployeeScript>();

  // Hands this one file in, and stops there.
  async handsIn(t: ToolCaller, file = "summary.md", content = "Done.\n"): Promise<void> {
    await t.call("write_file", { path: `/output/${file}`, content });
    const r = await t.call("submit_handoff", { summary: "Done." });
    assert.equal(r.isError, false, r.text);
  }

  // Who leads a department gives the work that has these words in it to somebody there, takes what comes of it once `until` is
  // over, and hands in the whole.
  leads(words: string, part: { to: string; title: string; goal: string; file: string }, until: () => Promise<void> = () => Promise.resolve()): void {
    this.does.set(words, async (t) => {
      const given = t.prompt.includes("The parts you gave your team");
      if (given) await until();
      const r = await (given ? t.call("review_unit", { part: "a", decision: "accept" }) : t.call("delegate", { parts: [{ key: "a", employee: part.to, title: part.title, goal: part.goal, deliverables: [part.file] }] }));
      assert.equal(r.isError, false, r.text);
      if (given) await this.handsIn(t);
    });
  }

  // An engineer of a Factory waits for what a test has them do; whoever has nothing here to do hands in at once.
  protected override works(t: ToolCaller): Promise<void> {
    this.prompts.push(t.prompt);
    if (/Software Work Order [0-9a-f-]{36}/.test(t.prompt)) return Promise.race([this.onGitHub.works(t), this.onAzure.works(t)]);
    // (What a lead is told of whom it may choose from -- what they look after, what they can do -- is no word of its own work.)
    const work = t.prompt.replace(/ -- to these, and nobody else:\n[\s\S]*?\nA part reads only/, "");
    const own = [...this.does].find(([words]) => work.includes(words))?.[1];
    return own === undefined ? this.usual(t) : own(t);
  }
  // What somebody does of whom a test says nothing.
  protected usual(t: ToolCaller): Promise<void> {
    return super.works(t);
  }

  // Its departments, and who works there.
  async staffed(): Promise<void> {
    for (const name of ["Operations", "Engineering"]) await this.department(name);
    await this.hire("Lan", "Operations", { manages: true });
    await this.hire("Binh", "Operations");
    await this.hire("Mai", "Engineering", { manages: true });
    for (const name of ["Tam", "Vy"]) await this.hire(name, "Engineering");
  }

  // Its Software Factory, and Bao's own company with one.
  async factoryOfAn(): Promise<void> {
    await this.onGitHub.joins({ h: this.h, b: this.an.b, sandbox: this.sandbox, fake: this.fake, github: this.github, azure: this.azure }, () => this.tools);
  }
  async factoryOfBao(): Promise<void> {
    const { b } = this.bao;
    await this.h.connect(b);
    ok(await b.send("POST", "/api/office/setup", { name: "Bao's works" }));
    await this.onAzure.joins({ h: this.h, b, sandbox: this.sandbox, fake: this.fake, github: this.github, azure: this.azure }, () => this.web);
  }

  async appointed(name: string): Promise<void> {
    await this.hire(name);
    ok<AppointmentView>(await this.b.send("POST", "/api/office/appointments", { role: "ceo", employeeId: this.who[name], reason: "Leads the company." }), 201);
  }

  // Work given to somebody by their owner.
  async gives(to: string, title: string, goal: string, deliverables = ["summary.md"]): Promise<string> {
    const body = { title, goal, targetEmployeeId: this.who[to], whenBusy: "enqueue", deliverables: deliverables.map((name) => ({ name, required: true })), acceptanceCriteria: [] };
    const r = await this.b.send("POST", "/api/missions", body, { "idempotency-key": `given-${randomUUID()}` });
    assert.ok(r.status === 201 || r.status === 202, JSON.stringify(r.body));
    return (r.body as MissionAccepted).missionId;
  }
  root = (m: MissionDetail): MissionDetail["assignments"][number] => m.assignments.find((a) => a.parentId === null) as MissionDetail["assignments"][number];
  rootWhen = (id: string, state: string): Promise<MissionDetail> => eventually(() => this.mission(id), (m) => this.root(m).state === state, 30_000);

  // ---- what each of them watches ---------------------------------------------------------------------------------------------------

  // Signs somebody in at both providers, and has these of each watched.
  async watches(p: Somebody, atGitHub: TodayScopeRef[], atAzure: TodayScopeRef[]): Promise<Record<string, TodaySourceView>> {
    const [gh, az] = [await this.connect(p.b, p.gh), await this.connect(p.b, p.az)];
    const of = async (c: TodayConnectionView, scopes: TodayScopeRef[]): Promise<[string, TodaySourceView][]> => (await this.watch(p.b, c, ...scopes)).map((s) => [s.name, s]);
    return Object.fromEntries([...(await of(gh, atGitHub)), ...(await of(az, atAzure))]);
  }

  board = async (p: Somebody): Promise<TodayBoard> => ok(await p.b.get("/api/today?limit=100"));
  async listed(p: Somebody): Promise<(TodayItemView & { group: TodayGroup })[]> {
    const { groups } = await this.board(p);
    return Object.entries(groups).flatMap(([group, { items }]) => items.map((i) => ({ ...i, group: group as TodayGroup })));
  }
  async on(p: Somebody, title: string): Promise<TodayItemView & { group: TodayGroup }> {
    const found = (await this.listed(p)).filter((i) => i.title === title);
    assert.equal(found.length, 1, `"${title}" is there once: ${JSON.stringify(found)}`);
    return found[0] as TodayItemView & { group: TodayGroup };
  }

  // ---- what nobody may have done --------------------------------------------------------------------------------------------------------

  // How much was made for an account so far, in this order.
  static readonly MADE = ["workforce.missions", "workforce.runs", "workforce.conversation_runs", "executive.turns", "factory.requirements", "factory.orders", "factory.external_attempts", "teams.outbound"] as const;
  async made(p: Somebody): Promise<number[]> {
    const [row] = await this.h.sql(`SELECT ARRAY[${AcceptanceOffice.MADE.map((t) => `(SELECT count(*)::int FROM ${t} WHERE account_id = $1)`).join(", ")}] AS n`, [p.b.accountId]);
    return row?.n as number[];
  }
  // What was written at any provider so far, by whomever.
  written = (): string[] => [...this.github.writes(), ...this.azure.writes(), ...this.microsoft.writes()].map((x) => `${x.method} ${x.url.host}${x.url.pathname}`);
  // How often an AI was started so far: an employee's, or a CEO's.
  thought = (): number => this.asked.length + this.sandbox.cli.callsOf(program("claude")).length;

  // An account's own record, held to be whole, and its records of these kinds.
  async record(p: Somebody, ...types: string[]): Promise<Record<string, unknown>[]> {
    const whole = ok<{ ok: boolean }>(await p.b.send("POST", "/api/governance/audit/verify"));
    assert.equal(whole.ok, true, JSON.stringify(whole));
    return (await this.h.sql("SELECT event_type, data FROM governance.audit_events WHERE account_id = $1 AND event_type = ANY($2::text[]) ORDER BY seq", [p.b.accountId, types])).map((r) => ({ type: r.event_type, ...(r.data as Record<string, unknown>) }));
  }

  // The repository as the company knows it.
  async registered(fullName: string): Promise<RepositoryCatalogEntry> {
    return ok<{ repositories: RepositoryCatalogEntry[] }>(await this.b.get("/api/company/repositories")).repositories.find((r) => r.fullName === fullName) as RepositoryCatalogEntry;
  }
}
