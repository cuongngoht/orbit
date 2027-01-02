// WHETHER A RESPONSIBILITY COULD DO WHAT IT SAYS, AS THINGS ARE NOW (pure): everything its document rests on, held to what
// is there and to what its employee holds. One reading says it three times over -- what it uses and how that is, what stops
// it from being switched on, and what a person should know before they do -- so what a page shows as missing is exactly what
// refuses the switch.
//
//   A PROBLEM   it could not do what it says: something it names is gone, or not its employee's to use; a time it waits for
//               never comes; it has ended already. Nobody switches it on before a person settles that, and nothing is
//               settled by leaving out of a document what does not fit.
//   A WARNING   it could, with something less or later than it says: its employee is off, a source is paused, an action is
//               denied by the policy, or beyond its employee's mode.
import {
  ACCESS_CONNECTOR_LABELS, heardFrom, isOutsideAction, MAX_MISSION_REPOSITORIES, modeReaches, ORBIT_REACH_TEXT, RESPONSIBILITY_ACTION_TEXT, STANDING_FROM, WORK_TYPE_TEXT,
  type AutonomyMode, type AutonomySettings, type DependencyKind, type EventSourceKind, type EventSourceState, type FindingOrigin, type NoAutonomyReason, type OrbitReach, type RepositorySource, type ResponsibilityAction,
  type ResponsibilityDependency, type ResponsibilityDocument, type ResponsibilityProblem, type ResponsibilityResources, type TimeRule, type WorkType,
} from "@orbit-web/contracts";
import type { Effect } from "@orbit-web/governance-core";
import { asksFirst } from "./evaluation.js";
import { neverFinds } from "./finds.js";
import { asksBeyond, nextDues } from "./times.js";
import { inWords } from "./working-time.js";

export interface Held {
  id: string;
  name: string;
  reads: boolean;
  writes: boolean;
}
export interface HeldRepository extends Held {
  source: RepositorySource;
}
// A department its document names, for the parts of its work it gives away.
export interface LedDepartment {
  id: string;
  name: string;
  // The Software Factory: nobody gives it a part of anything.
  factory: boolean;
  // Whether its employee gives work there at all: they manage it, are the CEO, or a person let them.
  theirs: boolean;
  // ... and only to whoever manages it, who gives it on.
  through: boolean;
  // How many people there could be given a part now.
  people: number;
  // Of the repositories its document names, those that nobody a part could come to there may read, by name.
  unread: string[];
}
export interface Watched {
  id: string;
  name: string;
  kind: EventSourceKind;
  state: EventSourceState;
  // Why its employee may not read what it hears of (a clause; null: they may).
  unread: string | null;
}

// What is there, for one document of one employee.
export interface Surroundings {
  employee: { id: string; name: string; role: "ceo" | "manager" | null };
  // Who is told where a document says its manager (null: nobody is above it, or nobody is there now).
  above: { id: string; name: string } | null;
  // Whether it may begin work by itself now, and how it is set to -- or would be: nobody set it up yet.
  on: boolean;
  settings: AutonomySettings;
  // Everything of each kind the company has, as this employee holds it.
  held: { repositories: HeldRepository[]; mcpServers: Held[]; databases: Held[]; mailboxes: Held[]; teamsAccounts: Held[] };
  sources: Watched[];
  // The departments its document names that are there.
  departments: LedDepartment[];
  // The employee its document names to check its results (null: there is no such employee), and what its work reads that they
  // may not, each by its name.
  reviewer: { id: string; name: string; role: "ceo" | "manager" | null; cannot: NoAutonomyReason | null; works: boolean; unread: string[] } | null;
  policy: { begins: Effect; actions: ReadonlyMap<ResponsibilityAction, Effect> };
  // Why nothing it begins by itself could ever start, as resources are set up now (null: it could).
  neverStarts: string | null;
  // How many pieces of work it has begun, ever.
  started: number;
  now: number;
}

export interface Fitness {
  uses: ResponsibilityDependency[];
  problems: ResponsibilityProblem[];
  warnings: ResponsibilityProblem[];
  // What is in nobody's way, and waits for somebody's approval each time.
  approvals: ResponsibilityProblem[];
  // When it would look next, the first few times.
  next: string[];
}

const NEVER_STARTS = "never_starts";
// What stops a piece of its work from being done, whatever it watches and whenever it looks: all that matters to one a person
// has run now. (That has the room what they give has.)
const OF_LOOKING = ["trigger", "sources", "workTypes", "conditions"];
export const isOfWork = (p: ResponsibilityProblem): boolean => !OF_LOOKING.some((at) => p.at.startsWith(at)) && p.code !== NEVER_STARTS;

interface Wrong {
  state: "missing" | "wanting";
  code: string;
  words: string;
}
const missing = (code: string, words: string): Wrong => ({ state: "missing", code, words });
const wanting = (code: string, words: string): Wrong => ({ state: "wanting", code, words });

const NEXT = 5;
const WORST = { ready: 0, wanting: 1, missing: 2 } as const;

class Findings implements Fitness {
  readonly uses: ResponsibilityDependency[] = [];
  readonly problems: ResponsibilityProblem[] = [];
  readonly warnings: ResponsibilityProblem[] = [];
  readonly approvals: ResponsibilityProblem[] = [];
  next: string[] = [];

  says(at: string, w: Wrong): void {
    const to = w.state === "missing" ? this.problems : this.warnings;
    if (!to.some((p) => p.at === at && p.code === w.code && p.words === w.words)) to.push({ at, code: w.code, words: w.words });
  }

  // One thing it rests on, as it is. (Named twice, in two parts of the document: the worse of the two is how it is.)
  rests(kind: DependencyKind, id: string | null, name: string, at: string, wrong: Wrong | null, well: string): void {
    const now: ResponsibilityDependency = { kind, id, name, state: wrong?.state ?? "ready", words: wrong?.words ?? well };
    const i = this.uses.findIndex((u) => u.kind === kind && u.id === id);
    if (i < 0) this.uses.push(now);
    else if (WORST[now.state] > WORST[(this.uses[i] as ResponsibilityDependency).state]) this.uses[i] = now;
    if (wrong !== null) this.says(at, wrong);
  }
}

// ---- who does it ---------------------------------------------------------------------------------------------------

const MODE_WORDS: Record<AutonomyMode, string> = { observe: "Observe", recommend: "Recommend", internal: "Internal work", governed_external: "Governed external work" };

function whose(d: ResponsibilityDocument, s: Surroundings, f: Findings): void {
  const { name } = s.employee;
  const { mode, limits } = s.settings;
  const off = s.on ? null : wanting("employee_off", `${name}'s autonomy is not on: nothing comes of this until it is, unless you have it run once.`);
  f.rests("employee", s.employee.id, name, "employee", off, `${name} works by itself: ${MODE_WORDS[mode]}.`);
  if (s.neverStarts !== null) f.says("employee", missing(NEVER_STARTS, `Nothing ${name} begins by itself could ever start: ${s.neverStarts} Lower ${name}'s CPU or memory, raise the company's budget, or keep nothing for people beside what employees begin by themselves.`));
  if (s.on && mode === "observe") f.says("employee", wanting("only_observes", `${name} only writes down what it finds and begins nothing: its mode is ${MODE_WORDS.observe}.`));
  if (s.on && d.limits.startsPerDay > limits.dailyRuns) f.says("limits.startsPerDay", wanting("above_its_employees", `${name} begins at most ${limits.dailyRuns} pieces of work a day, all its responsibilities together.`));
  if (d.escalation.to !== "manager") return;
  const nobody = s.above === null ? wanting("nobody_above", `Nobody is above ${name} now: you are told at once of what it cannot settle by itself.`) : null;
  f.rests("manager", s.above?.id ?? null, s.above?.name ?? "Its manager", "escalation.to", nobody, "Told first of what it cannot settle by itself.");
}

// ---- what it watches -----------------------------------------------------------------------------------------------

const ORIGINS: Record<EventSourceKind, FindingOrigin | null> = { github: "github", azure_devops: "azure_devops", generic_webhook: "generic_webhook", email: "email", microsoft_teams: "microsoft_teams", internal: null };
const PROVIDER: Partial<Record<EventSourceKind, RepositorySource>> = { github: "github", azure_devops: "azure" };
const reaches = (role: Surroundings["employee"]["role"], reach: OrbitReach): boolean => reach === "own" || (reach === "company" ? role === "ceo" : reach === "department" ? role === "manager" : role !== null);

// One of the company's repositories it names, as its employee holds it (`of`: a source that only knows one provider's).
function repository(id: string, at: string, s: Surroundings, f: Findings, of: RepositorySource | null = null): void {
  const r = s.held.repositories.find((x) => x.id === id);
  if (r === undefined) return f.rests("repository", id, "A repository that is gone", at, missing("repository_gone", "A repository it names is not one of the company's any more: name another, or take it out."), "");
  const wrong = !r.reads
    ? missing("repository_not_readable", `${s.employee.name} may not read ${r.name}: change that in its access, or take it out.`)
    : of !== null && r.source !== of ? missing("repository_elsewhere", `${r.name} is on ${ACCESS_CONNECTOR_LABELS[r.source]}: this source hears nothing of it.`) : null;
  f.rests("repository", id, r.name, at, wrong, r.writes ? "It may read it and write to it." : "It may read it.");
}

function watches(d: ResponsibilityDocument, s: Surroundings, f: Findings): void {
  const heard = new Set<FindingOrigin>();
  d.sources.forEach((x, i) => {
    const at = `sources[${i}]`;
    if (x.kind === "orbit") {
      heard.add("orbit");
      const wrong = reaches(s.employee.role, x.reach) ? null : missing("reach_too_wide", `${s.employee.name} does not lead that far: it can watch its own work${s.employee.role === null ? "" : s.employee.role === "ceo" ? ", and the whole company's" : ", and its department's"}.`);
      return f.rests("orbit", null, "Orbit Web", at, wrong, `It watches ${ORBIT_REACH_TEXT[x.reach]}.`);
    }
    for (const id of x.repositories) repository(id, `${at}.repositories`, s, f, x.kind === "today" ? null : (PROVIDER[s.sources.find((w) => w.id === x.sourceId)?.kind ?? "internal"] ?? null));
    if (x.kind === "today") {
      heard.add("today");
      return f.rests("today", null, "Your Orbit Today", at, s.settings.readsToday ? null : missing("today_not_read", `${s.employee.name} may not read your Orbit Today: its autonomy's settings let it, and they do not now.`), "It watches what of it is in these repositories.");
    }
    const w = s.sources.find((y) => y.id === x.sourceId);
    if (w === undefined || w.state === "retired") return f.rests("event_source", x.sourceId, w?.name ?? "A source that is gone", at, missing("source_gone", `${w === undefined ? "An event source it watches" : w.name} is not there any more: name another, or take it out.`), "");
    const origin = ORIGINS[w.kind];
    if (origin !== null) heard.add(origin);
    f.rests("event_source", w.id, w.name, at, sourceWrong(w, x.repositories.length > 0), "It hears what comes in there.");
  });
  finds(d, s, f, heard);
  const deaf = d.trigger.kind === "event" ? d.trigger.events.filter((e) => !heardFrom(e).some((o) => heard.has(o))) : [];
  for (const e of deaf) f.says("trigger.events", missing("never_heard", `None of its sources can tell ${e}.`));
  if (d.trigger.kind === "condition" && !STANDING_FROM[d.trigger.condition.kind].some((o) => heard.has(o))) f.says("trigger.condition", missing("never_heard", `None of its sources can tell ${d.trigger.condition.kind}.`));
}

const CALLED: Record<FindingOrigin, string> = { github: "GitHub", azure_devops: "Azure DevOps", generic_webhook: "that system", email: "a mailbox", microsoft_teams: "Teams", today: "your Orbit Today", orbit: "Orbit Web" };
const AN_ISSUE: readonly WorkType[] = ["bug", "task", "user_story"];

// Whether it could ever find anything, by what its sources tell of at all.
function finds(d: ResponsibilityDocument, s: Surroundings, f: Findings, heard: ReadonlySet<FindingOrigin>): void {
  const today = d.sources.flatMap((x) => (x.kind === "today" ? x.repositories : [])).flatMap((id) => s.held.repositories.find((r) => r.id === id)?.source ?? []);
  const never = neverFinds(d, [...heard].map((origin) => ({ origin, at: [...new Set(today)] })));
  if (never === null) return;
  const where = [...heard].map((o) => CALLED[o]).join(" and ");
  if (never.of === "field") return f.says("conditions", missing("never_said", `Of what it looks for, nothing there says "${never.field}" (${where}): that condition never holds, and it would find nothing. Take it out, or have it watch something that says it.`));
  const github = (heard.has("github") || today.includes("github")) && never.types.some((t) => AN_ISSUE.includes(t));
  const types = never.types.map((t) => WORK_TYPE_TEXT[t]).join(", ");
  f.says("workTypes", missing("never_of_type", `It is about ${types}, and what it waits for is never one of those (${where}): it would find nothing.${github ? " On GitHub everything is an issue: name issues, and tell them apart by a label." : ""}`));
}

function sourceWrong(w: Watched, named: boolean): Wrong | null {
  if (w.kind === "internal") return missing("source_is_orbits", `${w.name} hears what happens in Orbit Web: a responsibility watches that by itself, as the source Orbit Web.`);
  if (PROVIDER[w.kind] !== undefined && !named) return missing("no_repository_named", `Name the repositories it watches in ${w.name}.`);
  if (w.unread !== null) return missing("source_not_readable", `It may not watch ${w.name}: ${w.unread}.`);
  return w.state === "paused" ? wanting("source_paused", `${w.name} is paused: nothing comes of it until it is resumed.`) : null;
}

// ---- what its work may use and do ----------------------------------------------------------------------------------

type Kind = Exclude<keyof ResponsibilityResources, "recipients" | "repositories" | "departments">;
const RESOURCES: Record<Kind, { kind: DependencyKind; one: string; verb: string; from: readonly ResponsibilityAction[] }> = {
  mcpServers: { kind: "mcp_server", one: "An MCP server", verb: "use", from: ["tool.connector"] },
  databases: { kind: "database", one: "A database", verb: "read", from: [] },
  mailboxes: { kind: "mailbox", one: "A mailbox", verb: "read", from: ["email.read", "email.send"] },
  teamsAccounts: { kind: "teams_account", one: "A Teams account", verb: "read", from: ["teams.read", "teams.send"] },
};

function resources(d: ResponsibilityDocument, s: Surroundings, f: Findings): void {
  const { name } = s.employee;
  for (const id of d.resources.repositories) repository(id, "resources.repositories", s, f);
  for (const k of Object.keys(RESOURCES) as Kind[]) {
    const { kind, one, verb, from } = RESOURCES[k];
    for (const id of d.resources[k]) {
      const h = s.held[k].find((x) => x.id === id);
      const gone = missing(`${kind}_gone`, `${one} it names is not there any more: name another, or take it out.`);
      const wrong = h === undefined ? gone : h.reads ? null : missing(`${kind}_not_held`, `${name} may not ${verb} ${h.name}: change that in its access, or take it out.`);
      f.rests(kind, id, h?.name ?? `${one} that is gone`, `resources.${k}`, wrong, h?.writes === true ? "It may read it and write to it." : `It may ${verb} it.`);
    }
    if (d.resources[k].length > 0 && from.length > 0 && !from.some((a) => d.actions.includes(a))) f.says(`resources.${k}`, wanting("named_and_not_used", `None of its actions uses the ${k === "mcpServers" ? "MCP servers" : k === "mailboxes" ? "mailboxes" : "Teams accounts"} it names.`));
  }
  const brought = d.actions.includes("repository.read") ? d.resources.repositories.length : 0;
  if ((d.trigger.kind === "time" || d.trigger.kind === "manual") && brought > MAX_MISSION_REPOSITORIES) f.says("resources.repositories", missing("too_many_repositories", `One piece of work brings at most ${MAX_MISSION_REPOSITORIES} repositories along: name fewer, or make several responsibilities of it.`));
}

// Who may have parts of its work: nobody in a department that is not its employee's to give work to, and for now nobody where
// nobody is.
function gives(d: ResponsibilityDocument, s: Surroundings, f: Findings): void {
  const at = "resources.departments";
  const { name } = s.employee;
  const named = d.resources.departments;
  for (const id of named) {
    const x = s.departments.find((y) => y.id === id);
    const wrong = x === undefined ? missing("department_gone", "A department it names is not there any more: name another, or take it out.")
      : x.factory ? missing("department_is_factory", `${x.name} builds what a requirement you accepted asks for, and takes nothing else: take it out.`)
        : !x.theirs ? missing("department_not_theirs", `${name} gives no work to ${x.name}: name a department they manage, or let them give work there on their profile.`)
          : x.people > 0 ? null
            : wanting("department_empty", x.through ? `Nobody manages ${x.name} now: there is nobody there to give a part of its work to.` : `Nobody else works in ${x.name} now: ${name} does all of its work.`);
    f.rests("department", id, x?.name ?? "A department that is gone", at, wrong, x?.through === true ? "Whoever manages it may be given parts of its work." : "Whoever works there may be given parts of its work.");
    if (x !== undefined && wrong === null && x.unread.length > 0) f.says(at, wanting("nobody_reads", `Nobody in ${x.name} may read ${listed(x.unread)}: a part about it can only be done without it, until their access is changed.`));
  }
  if (named.length > 0 && !d.actions.includes("work.delegate")) f.says(at, wanting("named_and_not_used", "None of its actions gives parts of its work to anybody: the departments it names get none."));
}

const LISTED = 3;
const listed = (names: readonly string[]): string => `${names.slice(0, LISTED).join(", ")}${names.length > LISTED ? ` and ${names.length - LISTED} more` : ""}`;

// Whether something it names is its employee's to write to.
const WRITES_TO: Partial<Record<ResponsibilityAction, { at: Kind | "repositories"; held: keyof Surroundings["held"]; words: string }>> = {
  "connector.write": { at: "repositories", held: "repositories", words: "None of the repositories it names is its employee's to write to." },
  "email.send": { at: "mailboxes", held: "mailboxes", words: "None of the mailboxes it names is its employee's to send from." },
  "teams.send": { at: "teamsAccounts", held: "teamsAccounts", words: "In none of the Teams accounts it names may its employee write." },
};

function actions(d: ResponsibilityDocument, s: Surroundings, f: Findings): void {
  const begins = s.policy.begins === "deny"
    ? missing("policy_denies_start", "The account's policy lets no work of its employee begin by itself (autonomy.execute).")
    : s.policy.actions.get("workspace.execute") === "deny" ? missing("policy_denies_work", "The account's policy lets its employee do no work at all (workspace.execute).") : null;
  f.rests("policy", null, "The account's policy", "actions", begins, s.policy.begins === "require_approval" ? "Every start of it waits for your approval: the policy asks for one." : "It lets it begin work by itself.");
  if (!d.actions.includes("workspace.execute")) f.says("actions", missing("no_workspace", "It works in its employee's own sandbox, whatever it does: it needs workspace.execute."));
  for (const a of d.actions) {
    if (a !== "workspace.execute" && s.policy.actions.get(a) === "deny") f.says("actions", wanting("policy_denies_action", `The account's policy does not let its work do this: ${a}.`));
    if (isOutsideAction(a) && s.on && !modeReaches(s.settings.mode, a)) f.says("actions", wanting("beyond_its_mode", `${s.employee.name}'s mode is ${MODE_WORDS[s.settings.mode]}: it does not reach ${a}.`));
    const to = WRITES_TO[a];
    if (to !== undefined && !s.held[to.held].some((h) => h.writes && d.resources[to.at].includes(h.id))) f.says(`resources.${to.at}`, missing("nothing_to_write_to", to.words));
    if (a === "tool.connector" && d.resources.repositories.length + d.resources.mcpServers.length === 0) f.says("actions", wanting("nothing_to_call", "It names no repository and no MCP server: there is nothing for it to ask."));
  }
}

// Who is asked before its work begins, and before which of its acts. (What its mode does not reach is not asked about.)
function asked(d: ResponsibilityDocument, s: Surroundings, f: Findings): void {
  const { mode } = s.settings;
  const first = s.policy.begins === "require_approval" ? { code: "policy_asks", words: "Each piece of its work waits for your approval before it begins: the account's policy asks for one." } : mode === "observe" ? null : asksFirst(d, s.settings);
  if (first !== null) f.approvals.push({ at: "askBeforeStart", ...first });
  for (const a of d.actions) if (s.policy.actions.get(a) === "require_approval" && (!isOutsideAction(a) || modeReaches(mode, a))) f.approvals.push({ at: "actions", code: "action_asks", words: `Each time it is to ${RESPONSIBILITY_ACTION_TEXT[a]}, that waits for your approval.` });
}

const CANNOT_REVIEW: Record<NoAutonomyReason, string> = { assistant: "is a temporary assistant", factory: "works for the Software Factory", left: "no longer works here" };

function checkedBy(d: ResponsibilityDocument, s: Surroundings, f: Findings): void {
  const id = d.verification.reviewerId;
  if (d.verification.by !== "employee" || id === null) return;
  const r = s.reviewer;
  const wrong = id === s.employee.id
    ? missing("reviews_itself", "Nobody checks their own work: name somebody else.")
    : r === null ? missing("reviewer_gone", "Who was to check its results is not there any more: name somebody else.")
      : r.cannot !== null ? missing("reviewer_cannot", `${r.name} ${CANNOT_REVIEW[r.cannot]}, and checks nobody's work: name somebody else.`)
        : r.unread.length > 0 ? missing("reviewer_cannot_read", `${r.name} may not read ${listed(r.unread)}, and what its work finds there is in its results: let them read it as well, or name somebody else.`)
          : r.works ? null : wanting("reviewer_away", `${r.name} does not work now: until they do, its results come to you without their check.`);
  f.rests("reviewer", id, id === s.employee.id ? s.employee.name : (r?.name ?? "Somebody who is gone"), "verification.reviewerId", wrong, "Checks its results before you see them.");
  if (wrong === null && r !== null && r.role !== "ceo" && d.sources.some((x) => x.kind === "orbit" && x.reach !== "own")) f.says("verification.reviewerId", wanting("reviewer_learns", `What it finds out about others' work is in its results: ${r.name} reads it when they check them.`));
}

// What its results have to show is something they can: where they never could, each would go back to it for nothing.
function shows(d: ResponsibilityDocument, s: Surroundings, f: Findings): void {
  const at = "verification.evidence";
  const asked = d.verification.by === "nobody" ? [] : d.verification.evidence;
  if (asked.includes("checks") && !d.actions.includes("connector.write")) f.says(at, missing("nothing_to_run_on", "Its results have to show what runs on a change it proposes, and it may propose none: let it (connector.write), or ask its results for something else."));
  if (asked.includes("commands") && s.employee.role === "ceo") f.says(at, missing("no_shell", `${s.employee.name} leads the company and runs nothing in a sandbox, so nothing it ran can show its results: ask them for something else.`));
  if (asked.includes("revision") && (d.trigger.kind === "time" || d.trigger.kind === "manual")) f.says(at, wanting("revision_of_many", "Whether what it is about is still as it was is looked at where that is one thing. What begins by the clock or by your hand is about all there is then, and nobody looks."));
}

// ---- when ----------------------------------------------------------------------------------------------------------

const earliest = (...of: (string | null)[]): number => Math.min(...of.map((x) => (x === null ? Number.POSITIVE_INFINITY : Date.parse(x))));

function when(d: ResponsibilityDocument, s: Surroundings, f: Findings): void {
  const ended = (d.expiry.at !== null && Date.parse(d.expiry.at) <= s.now) || (d.expiry.afterStarts !== null && s.started >= d.expiry.afterStarts);
  if (ended) f.says("expiry", missing("already_ended", "It has ended by what it says itself: set a later end, or none."));
  if (ended || d.trigger.kind === "event" || d.trigger.kind === "manual") return;
  const rule: TimeRule = d.trigger.kind === "time" ? d.trigger.rule : { kind: "every", minutes: d.trigger.everyMinutes };
  const from = Math.max(s.now, s.settings.effectiveFrom === null ? 0 : Date.parse(s.settings.effectiveFrom));
  const until = earliest(d.expiry.at, s.settings.expiresAt);
  f.next = nextDues(rule, d.trigger.kind === "time" ? d.trigger.timezone : null, s.settings, from, NEXT).filter((t) => t.at < until).map((t) => new Date(t.at).toISOString());
  if (f.next.length === 0) return f.says("trigger.rule", missing("never_comes", "Its time never comes: not in its employee's working hours, or not before one of them ends."));
  if (d.trigger.kind !== "time" || !asksBeyond(rule, d.trigger.timezone, s.settings, s.now)) return;
  const then = rule.kind === "every" || rule.kind === "hourly" ? "nothing is looked at then" : "what comes before those hours comes when they begin, and what comes after them does not come";
  f.says("trigger.rule", wanting("outside_its_hours", `It asks for times when ${s.employee.name} does not work: ${then}. ${s.employee.name} works ${inWords(s.settings)}.`));
}

export function fitnessOf(d: ResponsibilityDocument, s: Surroundings): Fitness {
  const f = new Findings();
  whose(d, s, f);
  watches(d, s, f);
  resources(d, s, f);
  gives(d, s, f);
  actions(d, s, f);
  asked(d, s, f);
  checkedBy(d, s, f);
  shows(d, s, f);
  when(d, s, f);
  return { uses: f.uses, problems: f.problems, warnings: f.warnings, approvals: f.approvals, next: f.next };
}
