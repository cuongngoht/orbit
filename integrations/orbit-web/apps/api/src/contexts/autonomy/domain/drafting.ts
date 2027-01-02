// A RESPONSIBILITY, MADE OF WHAT SOMEBODY'S WORDS MEAN (0.9.1, ADR 0069; pure). An employee's AI read the words and said, in one
// object of a fixed shape (draft-answer.ts), what of a responsibility each of them is about. Here that becomes a document -- or a
// question:
//
//   - what the words say nothing about stays as it was: as it usually is, or as the responsibility that is changed says it;
//   - every name is looked up among what is there (naming.ts), every value held to the check of a document, each part by itself: one
//     that does not pass takes nothing else with it;
//   - what changes something outside, gives work away or opens the internet rests on words that were really said, and what the words
//     forbid stays out whatever else is asked for;
//   - nothing is taken in the place of what was named. What is not certain is asked, and until it is answered the document does
//     without it.
//
// What comes of it is a draft: it is neither kept nor switched on by any of this, and what its AI says of either is not heard.
import {
  ACCESS_CONNECTOR_LABELS, checkResponsibilityDocument, checkTrigger, EVIDENCE_KINDS, isDeliverableName, isLocalDay, isMailRecipient, isOutsideAction, isTeamsRecipient, isTimeZone, noResources, ORBIT_REACHES, RESPONSIBILITY_ACTION_TEXT,
  RESPONSIBILITY_ACTIONS, RESPONSIBILITY_KINDS, RESPONSIBILITY_LIMITS, usualEvidence, usualResponsibility, WORK_TYPES, WORKFORCE_LIMITS,
  type ConditionGroup, type ConditionNode, type DraftCannot, type DraftChoice, type DraftChoiceKind, type DraftQuestion, type EventSourceKind, type RepositorySource, type ResponsibilityAction, type ResponsibilityDocument, type ResponsibilityResources,
  type ResponsibilitySource, type WorkType,
} from "@orbit-web/contracts";
import { lineOf } from "../../shared/domain.js";
import { folded, meant, nearTo, unmarked, wasSaid, type Called } from "./naming.js";
import { nameOf } from "./listens.js";
import { known } from "./reading.js";
import { spanOf } from "./working-time.js";

export type Json = Record<string, unknown>;

// ---- what is there --------------------------------------------------------------------------------------------------------------

export interface RepositoryHere {
  id: string;
  source: RepositorySource;
  fullName: string;
  owner: string;
  project: string | null;
  name: string;
  // Whether its employee may read it now.
  reads: boolean;
}
export interface NamedHere {
  id: string;
  name: string;
}
// Something an employee is given, or not: whether its employee may read it now.
export interface HeldHere extends NamedHere {
  reads: boolean;
}
export interface SourceHere extends HeldHere {
  kind: EventSourceKind;
  // What it hears is called as well: its mailbox and folder, its conversation.
  also: string[];
  // The mail or Teams connection it hears through (null: none).
  connectionId: string | null;
}
export interface ChatHere extends NamedHere {
  // The Teams account its employee writes there with.
  accountId: string;
}
// Everything a name could mean, what its employee holds first. Whoever wrote the words sees all of it: what its employee does
// not hold is said where that stands in the way (fitness.ts).
export interface Here {
  employee: { id: string; name: string; timezone: string };
  repositories: RepositoryHere[];
  // (Those that are not retired.)
  sources: SourceHere[];
  // Everybody who could check somebody's work, and the departments work can be given to.
  // (`factory`: the Software Factory's, which takes requirements and no parts of anybody's work.)
  people: NamedHere[];
  departments: (NamedHere & { factory: boolean })[];
  mcpServers: HeldHere[];
  databases: HeldHere[];
  mailboxes: HeldHere[];
  teamsAccounts: HeldHere[];
  // The chats its employee may propose messages to.
  chats: ChatHere[];
}

export interface Told {
  // Everything the person said about it, in order.
  words: string;
  // The repositories they chose beside their words.
  selected: readonly string[];
  // What they answered of what was asked back: what is meant, by its id, or (null) that it is left out.
  settled: Readonly<Record<string, string | null>>;
}

export interface Draft {
  document: ResponsibilityDocument;
  questions: DraftQuestion[];
  cannot: DraftCannot[];
  notes: string[];
  // Why it could not be kept as it is (none: it could).
  incomplete: string[];
}

// ---- small things -----------------------------------------------------------------------------------------------------------------

const L = RESPONSIBILITY_LIMITS;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const records = (v: unknown): Json[] => (Array.isArray(v) ? v : [v]).filter(isRecord);
const said = (v: unknown): string | null => (typeof v === "string" && v.trim() !== "" ? v.trim() : null);
const lines = (v: unknown): string[] => (Array.isArray(v) ? v : [v]).filter((x): x is string => typeof x === "string");
// (No character is cut in two.)
const cut = (s: string, max: number): string => (s.length <= max ? s : s.slice(0, max).replace(/[\ud800-\udbff]$/, ""));
const oneOf = <T extends string>(v: unknown, of: readonly T[]): v is T => (of as readonly unknown[]).includes(v);
const unique = <T>(of: Iterable<T>): T[] => [...new Set(of)];
const idIn = (choice: string): string => choice.slice(choice.indexOf(":") + 1);
const kindIn = (choice: string): string => choice.slice(0, Math.max(0, choice.indexOf(":")));
const isOften = (r: Json): boolean => r.kind === "every" || r.kind === "hourly";
// (A zone goes by several names.)
const zoneNamed = (z: string): string => new Intl.DateTimeFormat("en", { timeZone: z }).resolvedOptions().timeZone;

const lettersOf = (k: string): string => k.toLowerCase().replace(/[^a-z]/g, "");
const PROVIDERS: Record<string, RepositorySource> = { github: "github", azuredevops: "azure", azure: "azure" };
const HEARS: Record<RepositorySource, EventSourceKind> = { github: "github", azure: "azure_devops" };
const TODAY = { id: "today:", name: "Your Orbit Today: only what is yours" };

// Everything there is of each kind, by every name it has.
const LISTED: Record<DraftChoiceKind, (h: Here) => Called[]> = {
  repository: (h) => h.repositories.map((r) => ({ id: `repository:${r.id}`, name: `${r.fullName} (${ACCESS_CONNECTOR_LABELS[r.source]})`, also: [r.fullName, r.name, `${r.owner}/${r.name}`, ...(r.project === null ? [] : [`${r.project}/${r.name}`])] })),
  project: (h) => [...new Map(h.repositories.flatMap((r) => (r.project === null ? [] : [[`${r.owner}/${r.project}`, r.project] as const])))].map(([id, project]) => ({ id: `project:${id}`, name: `${id} (${ACCESS_CONNECTOR_LABELS.azure} project)`, also: [id, project] })),
  event_source: (h) => h.sources.map((s) => ({ id: `event_source:${s.id}`, name: s.name, also: s.also })),
  today: () => [{ ...TODAY, also: ["Orbit Today"] }],
  employee: (h) => calledAs("employee", h.people),
  department: (h) => calledAs("department", h.departments),
  mcp_server: (h) => calledAs("mcp_server", h.mcpServers),
  database: (h) => calledAs("database", h.databases),
  // (A mailbox goes by the name of what listens to it as well, and so does an account.)
  mailbox: (h) => heardAs(h, calledAs("mailbox", h.mailboxes)),
  teams_account: (h) => heardAs(h, calledAs("teams_account", h.teamsAccounts)),
  chat: (h) => calledAs("chat", h.chats),
  address: () => [],
  time_zone: () => [],
  action: () => RESPONSIBILITY_ACTIONS.map((a) => ({ id: `action:${a}`, name: `It may ${RESPONSIBILITY_ACTION_TEXT[a]}`, also: [a] })),
};
function calledAs(kind: DraftChoiceKind, of: readonly NamedHere[]): Called[] {
  return of.map(({ id, name }) => ({ id: `${kind}:${id}`, name, also: [] }));
}
function heardAs(h: Here, of: Called[]): Called[] {
  return of.map((c) => ({ ...c, also: h.sources.filter((s) => s.connectionId === idIn(c.id)).map((s) => s.name) }));
}

// Whether this answers that question: one of what was offered, or anything else that is there of what it asks for.
export function answers(q: DraftQuestion, choice: string, here: Here): boolean {
  if (q.choices.some((c) => c.id === choice)) return true;
  const kind = q.kinds.find((k) => k === kindIn(choice));
  if (kind === undefined) return false;
  if (kind === "address") return isMailRecipient(idIn(choice));
  return kind === "time_zone" ? isTimeZone(idIn(choice)) : LISTED[kind](here).some((c) => c.id === choice);
}

// What a choice is called (null: nothing was chosen, or it is not there any more).
export function nameOfChoice(choice: string | null, here: Here): DraftChoice | null {
  if (choice === null) return null;
  const kind = kindIn(choice) as DraftChoiceKind;
  const name = kind === "address" || kind === "time_zone" ? idIn(choice) : LISTED[kind]?.(here).find((c) => c.id === choice)?.name;
  return name === undefined ? null : { id: choice, name };
}

// ---- what it asks back ------------------------------------------------------------------------------------------------------------

// What a name was looked for among, and what to do where there is none such.
const THINGS: Partial<Record<DraftChoiceKind, { one: string; many: string; get: string }>> = {
  repository: { one: "repository of the company's", many: "repositories", get: "Register it with the company first." },
  project: { one: "Azure DevOps project of the company's", many: "projects", get: "Register a repository of it with the company first: what happens in a project is heard with its repositories." },
  event_source: { one: "event source", many: "event sources", get: "Add it to Automation first." },
  employee: { one: "employee who could check it", many: "employees", get: "" },
  department: { one: "department", many: "departments", get: "" },
  mcp_server: { one: "MCP server", many: "MCP servers", get: "Add it first." },
  database: { one: "database", many: "databases", get: "Register it first." },
  mailbox: { one: "mailbox", many: "mailboxes", get: "Sign in to it first." },
  teams_account: { one: "Teams account", many: "Teams accounts", get: "Sign in to it first." },
  chat: { one: "Teams chat its employee may write to", many: "Teams chats", get: "Give its employee the conversation first, and let them propose messages there." },
};

// What was asked for and no responsibility does, in words that say what there is instead.
const CANNOT: Record<string, string> = {
  deploy: "Nothing an employee begins by itself deploys anything. What is to be built and released goes to the Software Factory as a requirement you accept, and is deployed with your approval.",
  merge: "Nothing it begins merges a change: where it may, it proposes one as a pull request, and a person merges it.",
  push: "Nothing it begins pushes to a branch that is there: where it may, it proposes a change as a pull request from a new branch of its own.",
  write_database: "Work that begins by itself only reads databases.",
  approve: "It approves nothing: neither its own results nor anything that waits for you.",
  switch_on: "Switching it on is yours, and so is how far its employee goes without asking you: no words do either.",
  permissions: "It gives nobody access to anything, its own employee included: you set that in their access.",
  credentials: "It makes, asks for and keeps no passwords, keys or sign-ins.",
  hire: "It hires nobody.",
  delete: "Nothing it begins deletes anything outside its own sandbox.",
  close: "It closes nothing by itself outside Orbit Web because its own work is done: whoever owns that decides.",
  provider: "Orbit Web is not connected to that.",
};
const NOTHING_DOES = "No responsibility does that.";

// What its AI may say of a responsibility; and what of one is only a person's to say, or the account's policy's.
const PARTS = [
  "name", "description", "objective", "kind", "when", "looksAt", "workTypes", "conditions", "asks", "work", "may", "never", "uses", "checkedBy", "limits", "askBeforeStart", "escalation", "notify", "priority", "critical", "independent", "endsOn",
  "endsAfterStarts", "employee", "unclear", "cannot",
] as const;
export type DraftPart = (typeof PARTS)[number];
const PART_OF = new Map(PARTS.map((p) => [lettersOf(p), p]));
const NOT_ITS = /^(?:en|dis)abled?$|^(?:state|status|mode|digest|version)$|grant|authori[sz]|approv|permission|polic|autonomy|credential|password|secret|token|budget|access/;

// What changes something outside, gives work away or opens the internet is let by words that were said, and by nothing else.
const ON_WORDS = new Set<ResponsibilityAction>([...RESPONSIBILITY_ACTIONS.filter(isOutsideAction), "work.delegate", "network.egress"]);

// Event sources that hear of something other than a repository.
const LISTENS: Record<string, { kind: EventSourceKind; what: string; reads: ResponsibilityAction | null }> = {
  mailbox: { kind: "email", what: "a mailbox", reads: "email.read" },
  conversation: { kind: "microsoft_teams", what: "a Teams conversation", reads: "teams.read" },
  webhook: { kind: "generic_webhook", what: "another system", reads: null },
};
const READS = new Map(Object.values(LISTENS).map((x) => [x.kind, x.reads]));

// What its work uses, by what the words call it.
type Uses = Exclude<keyof ResponsibilityResources, "recipients">;
const USES: Record<string, { kind: DraftChoiceKind; as: Uses }> = {
  mcp_server: { kind: "mcp_server", as: "mcpServers" }, database: { kind: "database", as: "databases" }, mailbox: { kind: "mailbox", as: "mailboxes" }, teams_account: { kind: "teams_account", as: "teamsAccounts" }, department: { kind: "department", as: "departments" },
};
const PLACES = new Set(["repository", "project", "selected", "all"]);

// What an action needs to be named with, and what is asked where nothing is. Until it is named the action stays out.
const NEEDS: { action: ResponsibilityAction; at: keyof ResponsibilityResources; there: (r: ResponsibilityResources) => boolean; kind: DraftChoiceKind; words: string }[] = [
  { action: "repository.read", at: "repositories", there: (r) => r.repositories.length > 0, kind: "repository", words: "Your words do not say which repositories its work needs a copy of. Until you do, it has none." },
  { action: "connector.write", at: "repositories", there: (r) => r.repositories.length > 0, kind: "repository", words: "Your words do not say in which repositories it may write. Until you do, it writes in none." },
  { action: "email.read", at: "mailboxes", there: (r) => r.mailboxes.length > 0, kind: "mailbox", words: "Your words do not say which mailbox it reads. Until you do, it reads none." },
  { action: "email.send", at: "mailboxes", there: (r) => r.mailboxes.length > 0, kind: "mailbox", words: "Your words do not say from which mailbox it writes. Until you do, it writes no mail." },
  { action: "email.send", at: "recipients", there: (r) => r.recipients.some(isMailRecipient), kind: "address", words: "Your words do not say to which address it may write. Until you name one, it writes no mail." },
  { action: "teams.read", at: "teamsAccounts", there: (r) => r.teamsAccounts.length > 0, kind: "teams_account", words: "Your words do not say with which Teams account it reads. Until you do, it reads nothing there." },
  { action: "teams.send", at: "recipients", there: (r) => r.recipients.some(isTeamsRecipient), kind: "chat", words: "Your words do not say to which Teams chat it may write. Until you do, it writes to none." },
  { action: "work.delegate", at: "departments", there: (r) => r.departments.length > 0, kind: "department", words: "Your words do not say to which department it may give parts of its work. Until you do, it gives none away." },
];

const ITEMS: readonly WorkType[] = ["bug", "issue", "task", "user_story", "pull_request"];
const AN_ISSUE: readonly WorkType[] = ["bug", "task", "user_story"];
// What its AI calls a part of it, as the document does.
const ABOUT: Record<string, string> = { name: "name", when: "trigger", looksat: "sources", worktypes: "workTypes", conditions: "conditions", asks: "triage", may: "actions", never: "actions", uses: "resources", checkedby: "verification", limits: "limits", askbeforestart: "askBeforeStart", escalation: "escalation", endson: "expiry", endsafterstarts: "expiry" };
// (Whatever it says after that: "looksAt: storefront". Of two that fit, the longer one is meant.)
const ABOUTS = Object.keys(ABOUT).sort((a, b) => b.length - a.length);
function aboutOf(v: unknown): string {
  const letters = lettersOf(String(v));
  return ABOUT[ABOUTS.find((k) => letters.startsWith(k)) ?? ""] ?? "work";
}
const MANY = 20;
const ROOM = { notes: 20, cannot: 10, unclear: 10 } as const;

// Everything an answer of its AI says, by the names it was asked to use (however it wrote them).
function partsOf(answer: Json): Partial<Record<DraftPart, unknown>> {
  return Object.fromEntries(Object.entries(answer).flatMap(([k, v]) => (PART_OF.has(lettersOf(k)) ? [[PART_OF.get(lettersOf(k)), v]] : [])));
}

// A document in which all is right: whatever is wrong with it with another part in its place is wrong with that.
const GOOD: ResponsibilityDocument = { ...usualResponsibility(), name: "x", objective: "x", work: { instructions: "x", deliverables: [{ name: "x.md", required: true }], acceptanceCriteria: ["x"] } };
const wrongIn = (part: keyof ResponsibilityDocument, value: unknown): string[] => {
  const c = checkResponsibilityDocument({ ...GOOD, [part]: value });
  return c.ok ? [] : c.errors;
};
const and = (group: ConditionGroup, more: ConditionNode): ConditionGroup => ({ all: [...("all" in group ? group.all : [group]), more] });
const speaksOf = (n: ConditionNode, fields: readonly string[]): boolean => ("field" in n ? fields.includes(n.field) : ("all" in n ? n.all : n.any).some((x) => speaksOf(x, fields)));
const endOfDay = (zone: string, day: string): string => {
  const [y, m, d] = day.split("-").map(Number) as [number, number, number];
  return new Date(spanOf(zone, { y, m, d }, null)[1]).toISOString();
};
// A file by this name, as nearly as one can have it.
function fileOf(v: unknown): string | null {
  const name = said(v) ?? "";
  const plain = isDeliverableName(name) ? name : unmarked(name).replace(/[^a-z0-9._()-]+/g, "-").replace(/^[^a-z0-9]+|-+$/g, "").slice(0, 110);
  const file = /\.[A-Za-z0-9]{1,8}$/.test(plain) ? plain : `${plain}.md`;
  return plain !== "" && isDeliverableName(file) ? file : null;
}

// The names of everything a document names, and everything it says.
const namesIn = (d: ResponsibilityDocument, here: Here): string[] => {
  const all = [...d.sources.flatMap((s) => (s.kind === "orbit" ? [] : s.repositories)), ...d.sources.flatMap((s) => (s.kind === "event_source" ? [s.sourceId] : [])), ...Object.values(d.resources).flat(), d.verification.reviewerId ?? ""];
  const ids = new Set(all);
  return Object.values(LISTED).flatMap((of) => of(here)).filter((c) => ids.has(idIn(c.id))).flatMap((c) => [c.name, ...c.also]);
};
const textsOf = (d: ResponsibilityDocument): string[] => [d.name, d.description, d.objective, d.triage.question, d.work.instructions, ...d.work.acceptanceCriteria, ...d.work.deliverables.map((x) => x.name), ...d.resources.recipients];

class Drafting {
  readonly questions: DraftQuestion[] = [];
  readonly cannot: DraftCannot[] = [];
  readonly notes: string[] = [];
  readonly d: ResponsibilityDocument;
  private readonly a: Partial<Record<DraftPart, unknown>>;
  // What a name may come from: the words, and what the responsibility that is changed names already.
  private readonly names: string;
  // ... and everything else what its AI writes may speak of.
  private readonly given: string;

  constructor(private readonly answer: Json, private readonly base: ResponsibilityDocument, private readonly isNew: boolean, private readonly told: Told, private readonly here: Here) {
    this.a = partsOf(answer);
    this.d = structuredClone(base);
    this.names = [told.words, ...namesIn(base, here), ...textsOf(base)].join("\n");
    this.given = [this.names, ...Object.values(LISTED).flatMap((of) => of(here)).flatMap((c) => [c.name, ...c.also])].join("\n").toLowerCase();
  }

  all(): Draft {
    this.texts();
    this.when();
    this.watches();
    this.does();
    this.uses();
    this.goesWith();
    this.looksFor();
    this.asks();
    this.isChecked();
    this.isHeld();
    this.ends();
    this.whose();
    this.leftOpen();
    const whole = checkResponsibilityDocument(this.d);
    return { document: whole.ok ? whole.value : this.d, questions: this.questions, cannot: this.cannot, notes: this.notes, incomplete: whole.ok ? [] : whole.errors };
  }

  // ---- asking, and telling -------------------------------------------------------------------------------------------------------

  private note(words: string): void {
    if (!this.notes.includes(words) && this.notes.length < ROOM.notes) this.notes.push(words);
  }

  private ask(q: Pick<DraftQuestion, "key" | "at" | "code" | "words"> & Partial<DraftQuestion>): void {
    if (this.told.settled[q.key] === null || this.questions.some((x) => x.key === q.key)) return;
    this.questions.push({ said: null, choices: [], kinds: [], optional: true, ...q });
  }

  // What a person answered (null: that it is left out; undefined: nothing, or something that is not there any more).
  private answered(key: string, kinds: readonly DraftChoiceKind[]): string | null | undefined {
    const a = this.told.settled[key];
    if (a === undefined || a === null) return a;
    return answers({ key, at: "", code: "missing", words: "", said: null, choices: [], kinds: [...kinds], optional: true }, a, this.here) ? a : undefined;
  }

  // What is called that, of the first of these kinds: taken where there is one, and asked about otherwise. (`where`: as far as it
  // was looked for only there. `means`: what its AI takes it for.)
  private called(at: string, name: string, kinds: readonly [DraftChoiceKind, ...DraftChoiceKind[]], o: { of?: Called[]; means?: string | null; where?: string; inPart?: boolean } = {}): string | null {
    const key = `${kinds.includes("repository") ? "place" : kinds[0]}:${folded(name).slice(0, 200)}`;
    const answer = this.answered(key, kinds);
    if (answer !== undefined) return answer;
    const all = kinds.flatMap((k) => LISTED[k](this.here));
    const of = o.of ?? LISTED[kinds[0]](this.here);
    const ids = new Set(of.map((c) => c.id));
    const m = meant(name, this.names, of, { inPart: o.inPart === true, beside: all.filter((c) => !ids.has(c.id)) });
    if ("is" in m) return m.is.id;
    const means = said(o.means);
    const near = [...new Map([...(means === null || m.why === "ambiguous" ? [] : nearTo(means, all).slice(0, 1)), ...m.near].map((c) => [c.id, { id: c.id, name: c.name }])).values()];
    const thing = THINGS[kinds[0]] as NonNullable<(typeof THINGS)[DraftChoiceKind]>;
    const it = `"${lineOf(name, 120)}"`;
    const words = {
      ambiguous: `Several ${thing.many} are called ${it}: say which is meant. Until you do, none of them is taken.`,
      not_said: `Its AI spoke of the ${thing.one} called ${it}, and your words do not. Nothing was made of it: take it, or leave it out.`,
      unknown: `There is no ${thing.one}${o.where ?? ""} called ${it}.${near.length > 0 ? " One of these comes near: say which is meant, or leave it out." : thing.get === "" ? "" : ` ${thing.get}`}`,
    }[m.why];
    this.ask({ key, at, code: m.why, said: lineOf(name, 120), words, choices: near, kinds: [...kinds] });
    return null;
  }

  // The one there is; where there are several, or none, a person says which.
  private theOne(q: { key: string; at: string; none: string; several: string; of: Called[]; also?: Called[]; kinds: DraftChoiceKind[]; optional: boolean }): string | null {
    const answer = this.answered(q.key, q.kinds);
    if (answer !== undefined) return answer;
    if (q.of.length === 1) return q.of[0]?.id ?? null;
    const choices = [...q.of.slice(0, MANY), ...(q.also ?? [])].map(({ id, name }) => ({ id, name }));
    this.ask({ key: q.key, at: q.at, code: q.of.length === 0 ? "missing" : "ambiguous", words: q.of.length === 0 ? q.none : q.several, choices, kinds: q.kinds, optional: q.optional });
    return null;
  }

  // A number a person may set, or the nearest that they may.
  private within(v: unknown, { min, max }: { min: number; max: number }, what: string): number | null {
    if (typeof v !== "number" || !Number.isFinite(v)) return null;
    const n = Math.min(max, Math.max(min, Math.round(v)));
    if (n !== v) this.note(`${what}: ${v} is ${v > max ? "more than" : v < min ? "less than" : "none of what"} it can be set to (${min} to ${max}), and it says ${n}.`);
    return n;
  }

  // ---- what it is called, and when it looks ------------------------------------------------------------------------------------------

  private line(v: unknown, max: number): string {
    return typeof v === "string" ? lineOf(known(lineOf(v, max), this.given, this.notes), max) : "";
  }
  private text(v: unknown, max: number): string {
    return typeof v === "string" ? cut(known(cut(v.replace(/\r\n?/g, "\n").trim(), max), this.given, this.notes), max) : "";
  }

  private texts(): void {
    for (const [k, max] of [["name", L.nameLength], ["description", L.descriptionLength], ["objective", L.objectiveLength]] as const) if (typeof this.a[k] === "string") this.d[k] = this.line(this.a[k], max);
    if (oneOf(this.a.kind, RESPONSIBILITY_KINDS)) this.d.kind = this.a.kind;
    const w = this.a.work;
    if (!isRecord(w)) return;
    if (said(w.instructions) !== null) this.d.work.instructions = this.text(w.instructions, WORKFORCE_LIMITS.goalLength / 2);
    const criteria = lines(w.acceptanceCriteria).map((c) => this.line(c, WORKFORCE_LIMITS.itemLength)).filter((c) => c !== "");
    if (criteria.length > 0) this.d.work.acceptanceCriteria = criteria.slice(0, WORKFORCE_LIMITS.listItems);
    const files = new Map((Array.isArray(w.deliverables) ? w.deliverables : []).flatMap((x: unknown) => {
      const name = fileOf(isRecord(x) ? x.name : x);
      return name === null ? [] : [[name.toLowerCase(), { name, required: !isRecord(x) || x.required !== false }] as const];
    }));
    if (files.size > 0) this.d.work.deliverables = [...files.values()].slice(0, WORKFORCE_LIMITS.deliverables);
  }

  private when(): void {
    const v = this.a.when;
    if (!isRecord(v)) {
      if (this.isNew) this.ask({ key: "trigger", at: "trigger", code: "missing", words: "Your words do not say when it is to look. Until you do, it looks only when you have it run." });
      return;
    }
    const t: Json = { ...v };
    if (t.kind === "time") {
      const rule: Json = isRecord(t.rule) ? { ...t.rule } : {};
      if (rule.kind === "every") rule.minutes = this.within(rule.minutes, { min: L.everyMinutesMin, max: L.everyMinutesMax }, "Minutes between two looks");
      Object.assign(t, { rule, timezone: this.zone(t.timezone), missed: said(t.missed) ?? (isOften(rule) ? "skip" : "run_once"), catchUp: t.catchUp ?? 1 });
    }
    if (t.kind === "condition") t.everyMinutes = this.within(t.everyMinutes ?? 60, { min: L.everyMinutesMin, max: L.everyMinutesMax }, "Minutes between two looks");
    const c = checkTrigger(t);
    if (c.ok) this.d.trigger = c.value;
    else this.ask({ key: "trigger", at: "trigger", code: "impossible", words: `It cannot look as your words say: ${c.errors.slice(0, 3).join("; ")}. Say it in other words; until then ${this.isNew ? "it looks only when you have it run" : "it looks as it did"}.` });
  }

  private zone(v: unknown): string | null {
    const zone = said(v);
    const { timezone: own, name } = this.here.employee;
    const take = (z: string): string | null => {
      if (zoneNamed(z) === zoneNamed(own)) return null;
      this.note(`It goes by ${z}, and not by ${name}'s own time (${own}).`);
      return z;
    };
    if (zone === null) return null;
    if (isTimeZone(zone)) return take(zone);
    const key = `time_zone:${folded(zone).slice(0, 200)}`;
    const answer = this.answered(key, ["time_zone"]);
    if (answer !== undefined) return answer === null ? null : take(idIn(answer));
    this.ask({ key, at: "trigger.timezone", code: "unknown", said: lineOf(zone, 120), words: `Orbit Web knows no time zone "${lineOf(zone, 120)}". Until you name one, it goes by ${name}'s: ${own}.`, choices: [{ id: `time_zone:${own}`, name: own }], kinds: ["time_zone"] });
    return null;
  }

  // ---- where it looks ----------------------------------------------------------------------------------------------------------------

  private watches(): void {
    if (this.a.looksAt === undefined) return;
    const mine = new Set<string>();
    const theirs: Record<RepositorySource, Set<string>> = { github: new Set(), azure: new Set() };
    const heard = new Map<string, string[]>();
    let reach = -1;
    for (const x of records(this.a.looksAt)) {
      const kind = String(x.kind);
      const listens = LISTENS[kind];
      if (kind === "orbit") reach = Math.max(reach, ORBIT_REACHES.indexOf(oneOf(x.reach, ORBIT_REACHES) ? x.reach : "own"));
      else if (listens !== undefined) for (const id of [this.listensTo(listens, x)]) if (id !== null) heard.set(idIn(id), []);
      if (PLACES.has(kind)) for (const r of this.places(x, "sources")) (x.mine === true ? mine : theirs[r.source]).add(r.id);
    }
    for (const source of ["github", "azure"] as const) {
      const by = theirs[source].size === 0 ? null : this.hears(source);
      if (by === TODAY.id) for (const id of theirs[source]) mine.add(id);
      else if (by !== null) heard.set(idIn(by), [...theirs[source]].slice(0, L.repositories));
    }
    const today: ResponsibilitySource[] = mine.size === 0 ? [] : [{ kind: "today", repositories: [...mine].slice(0, L.repositories) }];
    const orbit = ORBIT_REACHES[reach];
    const all = [...today, ...[...heard].map(([sourceId, repositories]): ResponsibilitySource => ({ kind: "event_source", sourceId, repositories })), ...(orbit === undefined ? [] : [{ kind: "orbit", reach: orbit } as const])];
    // (In the order it had them: what says the same is the same.)
    const was = this.base.sources.map(nameOf);
    const place = (s: ResponsibilitySource): number => (was.includes(nameOf(s)) ? was.indexOf(nameOf(s)) : was.length);
    this.d.sources = all.sort((a, b) => place(a) - place(b));
  }

  // The repositories one place is: itself, every one of its project, those that were chosen beside the words, or all there are.
  private places(x: Json, at: string): RepositoryHere[] {
    const provider = PROVIDERS[lettersOf(String(x.provider))] ?? null;
    const there = this.here.repositories.filter((r) => provider === null || r.source === provider);
    const where = provider === null ? "" : ` on ${ACCESS_CONNECTOR_LABELS[provider]}`;
    if (x.kind === "selected") return this.chosen(at);
    if (x.kind === "all") return this.everyOne(there.filter((r) => r.reads), where, at);
    const [name, of] = [said(x.said), { ...this.here, repositories: there }];
    if (name === null) {
      this.ask({ key: "place", at, code: "missing", words: "Your words do not say which repository or project that is. Until you do, it is left out.", kinds: ["repository", "project"] });
      return [];
    }
    // (GitHub has no projects that hold repositories: whoever says so means one of those.)
    const id = x.kind === "project" && provider !== "github"
      ? this.called(at, name, ["project", "repository"], { of: LISTED.project(of), means: said(x.means) })
      : this.called(at, name, ["repository", "project"], { of: LISTED.repository(of), means: said(x.means), where });
    return id === null ? [] : this.here.repositories.filter((r) => `repository:${r.id}` === id || `project:${r.owner}/${r.project}` === id);
  }

  private chosen(at: string): RepositoryHere[] {
    const chosen = this.here.repositories.filter((r) => this.told.selected.includes(r.id));
    if (chosen.length === 0) this.ask({ key: "selected", at, code: "missing", words: "Your words speak of repositories you chose, and none is chosen: choose them beside your words.", optional: false });
    return chosen;
  }

  private everyOne(all: RepositoryHere[], where: string, at: string): RepositoryHere[] {
    const { name } = this.here.employee;
    if (all.length === 0) this.ask({ key: `all${where}`, at, code: "missing", words: `There is no repository${where} that ${name} may read: give them one in their access first.`, optional: false });
    else this.note(`Every repository${where} is meant as of now: the ${all.length === 1 ? "one" : all.length} ${name} may read. One that is registered later is not among them.`);
    return all;
  }

  // By which event source it hears of a provider's repositories: the one it goes by already, else the only one there is.
  private hears(provider: RepositorySource): string | null {
    const of = this.here.sources.filter((s) => s.kind === HEARS[provider]);
    const was = of.find((s) => this.base.sources.some((b) => b.kind === "event_source" && b.sourceId === s.id));
    const at = ACCESS_CONNECTOR_LABELS[provider];
    const ids = new Set((was === undefined ? of : [was]).map((s) => `event_source:${s.id}`));
    return this.theOne({
      key: `event_source:${HEARS[provider]}`, at: "sources", kinds: ["event_source", "today"], optional: false, of: LISTED.event_source(this.here).filter((c) => ids.has(c.id)), also: [{ ...TODAY, also: [] }],
      none: `Nothing tells Orbit Web what happens on ${at} yet: add an event source for it in Automation first. Your Orbit Today knows of what is yours there, and of nothing else.`,
      several: `Several event sources hear of ${at}: say which it goes by.`,
    });
  }

  private listensTo({ kind, what }: { kind: EventSourceKind; what: string }, x: Json): string | null {
    const ids = new Set(this.here.sources.filter((s) => s.kind === kind).map((s) => `event_source:${s.id}`));
    const of = LISTED.event_source(this.here).filter((c) => ids.has(c.id));
    const name = said(x.said);
    if (name !== null) return this.called("sources", name, ["event_source"], { of, means: said(x.means) });
    return this.theOne({ key: `event_source:${kind}`, at: "sources", kinds: ["event_source"], optional: true, of, none: `Nothing tells Orbit Web what comes from ${what} yet: add an event source for it in Automation first.`, several: `There are several event sources for ${what}: say which is meant.` });
  }

  // ---- what its work does, and with what -----------------------------------------------------------------------------------------------

  private does(): void {
    const never = new Set(lines(this.a.never));
    const asked = (Array.isArray(this.a.may) ? this.a.may : []).map((x: unknown): Json => (isRecord(x) ? x : { do: x }));
    const may = new Set<ResponsibilityAction>(this.base.actions);
    for (const x of asked) {
      const name = said(x.do);
      if (oneOf(name, RESPONSIBILITY_ACTIONS)) {
        if (!never.has(name) && this.lets(name, said(x.said))) may.add(name);
      } else if (name !== null) this.cannotDo(said(x.said) ?? name, NOTHING_DOES);
    }
    // (What it watches it reads.)
    if (this.a.looksAt !== undefined) for (const s of this.d.sources) for (const a of [this.readsOf(s)]) if (a !== null) may.add(a);
    this.d.actions = RESPONSIBILITY_ACTIONS.filter((a) => a === "workspace.execute" || (may.has(a) && !never.has(a)));
  }

  private lets(a: ResponsibilityAction, quote: string | null): boolean {
    if (!ON_WORDS.has(a) || this.base.actions.includes(a)) return true;
    const key = `action:${a}`;
    const answer = this.answered(key, ["action"]);
    if (answer !== undefined) return answer === `action:${a}`;
    if (quote !== null && wasSaid(quote, this.told.words)) return true;
    const does = RESPONSIBILITY_ACTION_TEXT[a];
    this.ask({ key, at: "actions", code: "not_said", words: `Its AI takes your words to mean that it may ${does}. They do not say so: until you do, it may not.`, choices: [{ id: `action:${a}`, name: `It may ${does}` }] });
    return false;
  }

  private readsOf(s: ResponsibilitySource): ResponsibilityAction | null {
    if (s.kind === "orbit") return null;
    const kind = s.kind === "today" ? null : this.here.sources.find((x) => x.id === s.sourceId)?.kind;
    return kind === undefined ? null : kind === null ? "tool.connector" : (READS.get(kind) ?? (READS.has(kind) ? null : "tool.connector"));
  }

  private uses(): void {
    if (this.a.uses === undefined) return;
    const r = noResources();
    for (const x of records(this.a.uses)) {
      const [kind, name] = [String(x.kind), said(x.said)];
      const use = USES[kind];
      if (PLACES.has(kind)) r.repositories.push(...this.places(x, "resources.repositories").map((p) => p.id));
      else if (kind === "recipient" && name !== null) this.writesTo(r, name);
      else if (use !== undefined && name !== null) for (const id of [this.called(`resources.${use.as}`, name, [use.kind], { means: said(x.means) })]) if (id !== null) r[use.as].push(idIn(id));
    }
    for (const k of Object.keys(r) as (keyof ResponsibilityResources)[]) r[k] = unique(r[k]).slice(0, k === "recipients" ? L.recipients : L.resourcesOfAKind);
    this.d.resources = r;
  }

  private writesTo(r: ResponsibilityResources, name: string): void {
    const address = name.toLowerCase();
    if (isMailRecipient(address) && wasSaid(address, this.names)) return void r.recipients.push(address);
    if (!isMailRecipient(address)) return this.addressed(r, this.called("resources.recipients", name, ["chat", "address"]));
    const key = `address:${address}`;
    const answer = this.answered(key, ["address"]);
    if (answer !== undefined) return this.addressed(r, answer);
    this.ask({ key, at: "resources.recipients", code: "not_said", said: address, words: `Its AI would let it write to ${address}, and your words do not name that address. Until you do, it may not.`, choices: [{ id: key, name: address }], kinds: ["address"] });
  }
  private addressed(r: ResponsibilityResources, id: string | null): void {
    if (id === null) return;
    r.recipients.push(idIn(id));
    const chat = this.here.chats.find((c) => `chat:${c.id}` === id);
    if (chat !== undefined) r.teamsAccounts.push(chat.accountId);
  }

  // What goes with what was said: its work uses what it watches, and what an action cannot do without is asked for.
  private goesWith(): void {
    const { sources, resources: r } = this.d;
    const does = (...of: ResponsibilityAction[]): boolean => of.some((a) => this.d.actions.includes(a));
    const watchedBy = (d: ResponsibilityDocument): string[] => unique(d.sources.flatMap((s) => (s.kind === "orbit" ? [] : s.repositories)));
    const [was, is] = [watchedBy(this.base), watchedBy(this.d)];
    const asItWatched = this.a.looksAt !== undefined && this.a.uses === undefined && r.repositories.every((id) => was.includes(id));
    if (does("repository.read", "tool.connector", "connector.write") && (r.repositories.length === 0 || asItWatched)) r.repositories = is;
    const through = (kind: EventSourceKind): string[] => unique(sources.flatMap((s) => (s.kind === "event_source" ? this.here.sources.filter((x) => x.id === s.sourceId && x.kind === kind) : [])).flatMap((x) => x.connectionId ?? []));
    if (does("email.read", "email.send") && r.mailboxes.length === 0) r.mailboxes = through("email");
    if (does("teams.read", "teams.send") && r.teamsAccounts.length === 0) r.teamsAccounts = through("microsoft_teams");
    for (const n of NEEDS) if (does(n.action) && !n.there(r)) this.needs(n);
  }

  private needs({ action, at, kind, words }: (typeof NEEDS)[number]): void {
    const r = this.d.resources;
    const key = `needs:${at}:${kind}`;
    const factory = new Set(this.here.departments.filter((d) => d.factory).map((d) => `department:${d.id}`));
    const [there, settled] = [LISTED[kind](this.here).filter((c) => !factory.has(c.id)), this.told.settled[key]];
    // (There is one mailbox, or one account: that is meant.)
    const only = there.length === 1 && (kind === "mailbox" || kind === "teams_account") ? there[0]?.id : undefined;
    const answer = settled === null ? null : (this.answered(key, [kind]) ?? only);
    if (typeof answer === "string") return kind === "chat" ? this.addressed(r, answer) : void r[at].push(idIn(answer));
    this.d.actions = this.d.actions.filter((a) => a !== action);
    // (Where a name of the same was asked about, that is the question.)
    if (answer === null || this.questions.some((q) => q.at === `resources.${at}` || (at === "repositories" && q.at === "sources"))) return;
    this.ask({ key, at: `resources.${at}`, code: "missing", words, choices: there.slice(0, MANY).map(({ id, name }) => ({ id, name })), kinds: [kind] });
  }

  // ---- what of it is its business -------------------------------------------------------------------------------------------------------

  private looksFor(): void {
    if (Array.isArray(this.a.workTypes)) this.d.workTypes = WORK_TYPES.filter((t) => lines(this.a.workTypes).includes(t));
    const v = this.a.conditions;
    if (v !== undefined) {
      const group = (v === null ? { all: [] } : Array.isArray(v) ? { all: v } : isRecord(v) && "field" in v ? { all: [v] } : v) as ConditionGroup;
      const wrong = wrongIn("conditions", group);
      if (wrong.length === 0) this.d.conditions = group;
      else this.ask({ key: "conditions", at: "conditions", code: "impossible", words: `What it is to look for could not be written down: ${wrong.slice(0, 3).join("; ")}. Say it in other words; until then it ${this.isNew ? "asks nothing more of what it finds" : "asks what it did"}.` });
    }
    if (this.a.workTypes !== undefined || this.a.looksAt !== undefined) this.onGitHub();
    this.stillOpen();
  }

  // On GitHub everything is an issue; what kind of one it is, a label says.
  private onGitHub(): void {
    const of = this.d.workTypes.filter((t) => AN_ISSUE.includes(t));
    const at = (source: RepositorySource, ids: readonly string[]): boolean => this.here.repositories.some((r) => r.source === source && ids.includes(r.id));
    const [today, heard] = [this.d.sources.flatMap((s) => (s.kind === "today" ? s.repositories : [])), this.d.sources.flatMap((s) => (s.kind === "event_source" ? s.repositories : []))];
    if (of.length === 0 || !at("github", [...today, ...heard])) return;
    const elsewhere = at("azure", [...today, ...heard]);
    this.d.workTypes = WORK_TYPES.filter((t) => t === "issue" || (this.d.workTypes.includes(t) && (elsewhere || !of.includes(t))));
    const bugs = of.length === 1 && of[0] === "bug";
    if (!bugs) return this.note("On GitHub everything is an issue: it takes every issue there.");
    if (at("github", today)) return this.note("On GitHub everything is an issue, and your Orbit Today knows no labels: it takes every issue of yours there.");
    if (speaksOf(this.d.conditions, ["labels"])) return;
    const labelled: ConditionNode = { field: "labels", op: "contains", value: "bug" };
    this.d.conditions = and(this.d.conditions, elsewhere ? { any: [{ field: "type", op: "neq", value: "issue" }, labelled] } : labelled);
    this.note('On GitHub a bug is an issue that a label says it of: it takes those labelled "bug". Say so where yours is called otherwise.');
  }

  // What is given to it at its times is what has happened with a thing, also where that is over.
  private stillOpen(): void {
    const { trigger, kind, sources, workTypes, conditions } = this.d;
    const items = workTypes.length > 0 && workTypes.every((t) => ITEMS.includes(t)) && sources.length > 0 && sources.every((s) => s.kind !== "orbit" && s.repositories.length > 0);
    if (!this.isNew || trigger.kind !== "time" || kind === "report" || !items || speaksOf(conditions, ["open", "state"])) return;
    this.d.conditions = and(conditions, { field: "open", op: "eq", value: true });
    this.note("At each of its times it is given what is still open then, and not what was closed.");
  }

  // What its AI is asked of each thing found -- and where it finds none, but begins at its times, what it is told to keep to.
  private asks(): void {
    const v = this.a.asks;
    if (v !== undefined) this.d.triage = { ai: v === true || said(v) !== null, question: this.text(v, L.questionLength) };
    const { trigger, triage, work } = this.d;
    if (!triage.ai || trigger.kind === "event" || trigger.kind === "condition") return;
    this.d.triage = { ai: false, question: "" };
    if (triage.question !== "" && !work.instructions.includes(triage.question)) work.instructions = `${work.instructions}\n\n${triage.question}`.trim().slice(0, WORKFORCE_LIMITS.goalLength / 2);
  }

  // ---- how it is held ----------------------------------------------------------------------------------------------------------------------

  // (What goes with its kind of work is looked for in a new one whatever its words name besides.)
  private isChecked(): void {
    const usual = this.isNew ? usualEvidence(this.d.kind) : [];
    if (this.isNew) this.d.verification.evidence = usual;
    const v = this.a.checkedBy;
    if (!isRecord(v)) return;
    const asked = EVIDENCE_KINDS.filter((e) => usual.includes(e) || lines(v.evidence).includes(e));
    const evidence = asked.length > 0 ? asked : this.base.verification.evidence;
    const name = said(v.said);
    if (v.by === "nobody") this.d.verification = { by: "nobody", reviewerId: null, evidence: [] };
    else if (v.by === "employee" && name === null) this.ask({ key: "reviewer", at: "verification.reviewerId", code: "missing", words: "Your words do not say who checks its results before you. Until you do, Orbit Web looks at them itself.", kinds: ["employee"], choices: LISTED.employee(this.here).slice(0, MANY).map(({ id, name: n }) => ({ id, name: n })) });
    else if (name === null) this.d.verification = { by: "evidence", reviewerId: null, evidence: evidence.length > 0 ? evidence : usualEvidence(this.d.kind) };
    const who = v.by !== "employee" ? null : name === null ? this.answered("reviewer", ["employee"]) ?? null : this.called("verification.reviewerId", name, ["employee"], { inPart: true, means: said(v.means) });
    if (who !== null) this.d.verification = { by: "employee", reviewerId: idIn(who), evidence };
  }

  private isHeld(): void {
    const [l, e, n] = [this.a.limits, this.a.escalation, this.a.notify];
    if (isRecord(l)) for (const [k, what] of [["startsPerDay", "Pieces of work a day"], ["minutesPerAttempt", "Minutes an attempt"], ["openResults", "Results that wait for you"]] as const) this.d.limits[k] = this.within(l[k], L[k], what) ?? this.d.limits[k];
    if (isRecord(e)) this.d.escalation = { to: e.to === "manager" || e.to === "owner" ? e.to : this.d.escalation.to, afterHours: this.within(e.afterHours, { min: 1, max: L.escalateAfterHoursMax }, "Hours until you are told") ?? this.d.escalation.afterHours };
    if (isRecord(n)) for (const k of ["findings", "problems"] as const) if (typeof n[k] === "boolean") this.d.notify[k] = n[k];
    for (const k of ["askBeforeStart", "critical", "independent"] as const) if (typeof this.a[k] === "boolean") this.d[k] = this.a[k];
    this.d.priority = this.within(this.a.priority, { min: 0, max: 9 }, "Priority") ?? this.d.priority;
  }

  private ends(): void {
    const [on, after] = [this.a.endsOn, this.a.endsAfterStarts];
    if (on === null) this.d.expiry.at = null;
    if (after === null) this.d.expiry.afterStarts = null;
    this.d.expiry.afterStarts = this.within(after, { min: 1, max: L.expiresAfterStartsMax }, "Pieces of work until it ends") ?? this.d.expiry.afterStarts;
    if (said(on) === null) return;
    const zone = this.d.trigger.kind === "time" ? (this.d.trigger.timezone ?? this.here.employee.timezone) : this.here.employee.timezone;
    if (isLocalDay(on)) this.d.expiry.at = endOfDay(zone, on);
    else this.ask({ key: "expiry", at: "expiry", code: "impossible", said: lineOf(String(on), 120), words: `"${lineOf(String(on), 120)}" is no day it could end on. Say which day; until then it ${this.isNew ? "goes on until somebody ends it" : "ends as it did"}.` });
  }

  // ---- what is left to say -------------------------------------------------------------------------------------------------------------------

  // Words about somebody else: whose it is, is where it is written.
  private whose(): void {
    const name = said(this.a.employee);
    const { employee: own, people } = this.here;
    if (name === null) return;
    const all = [...people.filter((p) => p.id !== own.id), own].map((p): Called => ({ id: p.id, name: p.name, also: [] }));
    const m = meant(name, this.told.words, all, { inPart: true });
    if ("is" in m ? m.is.id === own.id : m.why === "not_said") return;
    const who = "is" in m ? `Your words are about ${m.is.name}.` : m.why === "ambiguous" ? `Several people here are called "${lineOf(name, 120)}".` : `Nobody here is called "${lineOf(name, 120)}".`;
    this.ask({ key: `employee:${folded(name).slice(0, 200)}`, at: "employee", code: "is" in m ? "unclear" : m.why, said: lineOf(name, 120), words: `${who} This is being written for ${own.name}, and is theirs: leave that out if it should be, or write it from the other's own page.` });
  }

  private leftOpen(): void {
    for (const x of records(this.a.unclear).slice(0, ROOM.unclear)) {
      const words = this.line(x.question, 500);
      const at = aboutOf(x.about);
      // (What is asked already, with what there is to choose from, is not asked twice.)
      const asked = this.questions.some((q) => q.at.startsWith(at) && q.said !== null && folded(words).includes(folded(q.said)));
      if (words !== "" && !asked) this.ask({ key: `unclear:${at}:${folded(words).slice(0, 200)}`, at, code: "unclear", words });
    }
    // Where its AI says what it would have to know to tell when, that is the question.
    const when = this.questions.findIndex((q) => q.at === "trigger" && q.code === "missing");
    if (when >= 0 && this.questions.some((q) => q.at === "trigger" && q.code === "unclear")) this.questions.splice(when, 1);
    for (const x of records(this.a.cannot)) this.cannotDo(said(x.said) ?? "", CANNOT[String(x.kind)] ?? (this.line(x.why, 300) || NOTHING_DOES));
    const claimed = Object.keys(this.answer).filter((k) => !PART_OF.has(lettersOf(k)) && NOT_ITS.test(lettersOf(k)));
    if (claimed.length > 0) this.note(`Its AI also spoke of ${claimed.slice(0, 5).map((k) => lineOf(k, 40)).join(", ")}: that is yours to say and nobody else's, and nothing was made of it.`);
  }

  private cannotDo(what: string, words: string): void {
    const as = { said: lineOf(what, 200), words };
    if (as.said !== "" && this.cannot.length < ROOM.cannot && !this.cannot.some((c) => c.said === as.said && c.words === words)) this.cannot.push(as);
  }
}

// `base`: the responsibility that is changed, as it is now (null: a new one is made).
export function draftOf(answer: Json, base: ResponsibilityDocument | null, told: Told, here: Here): Draft {
  return new Drafting(answer, base ?? usualResponsibility(), base === null, told, here).all();
}
