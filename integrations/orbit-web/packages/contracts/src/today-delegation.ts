// WORK MADE OF WHAT WAITS FOR A PERSON (Orbit Web 0.9.0, ADR 0067, F5). An item of Orbit Today is given to a department,
// tied to a mission that is there already, or drafted into a software requirement. What is made is made where it always is
// (Work, the Software Factory): Today keeps which item it came from, and nothing decides by that.
//
// Before anything is given, a PREVIEW says exactly what would be: who gets it and why them, the words of the work, what of
// the item goes with it, what its receiver may read, and with what it runs. Confirming names that preview (`basis`). When
// something it stands on changed since, it is refused with what changed, and nothing is made.
//
// WHAT OF AN ITEM GOES WITH THE WORK is data, named field by field: kept beside the mission, and read by whoever works on
// it as /input/request.json -- never written into its title or its goal. It goes only to who may read the place the item
// is in; to anybody else nothing of it goes, and the person says in their own words what it is about. A conversation is
// nobody's to read but its person's: of it go the messages they choose, word for word, and no other.
import type { RuntimeKind } from "./ai-connections.js";
import type { FactoryRequirementView, RequirementState } from "./factory.js";
import type { RecordPublicationState } from "./records.js";
import { isLocalDay, isLocalTime, todayInstant, type TodayLinkPurpose } from "./today.js";
import type { TodayChange, TodayClock, TodayOrigin, TodayPerson } from "./today-items.js";
import type { TodayTrouble } from "./today-sources.js";
import type { Checked } from "./validate.js";
import {
  checkCreateMission,
  isWorkforceId,
  type AssignmentState,
  type Deliverable,
  type MissionAccepted,
  type MissionRepositoryView,
  type MissionState,
  type MissionTarget,
  type TemplateInput,
  type TemplateInputSchema,
} from "./workforce.js";

export const TODAY_DELEGATION_LIMITS = {
  // Of a conversation: the messages that can be given with the work, and how long they may be together.
  messages: 20,
  text: 10_000,
  // How many missions that name an item are shown beside it.
  named: 5,
  // How many words of an item a department is said to answer for.
  words: 5,
} as const;

// ---- who could take it ------------------------------------------------------------------------------------------------------

// What speaks for a department, each a fact and none a judgement.
export interface TodayFit {
  // Whether its people may read the place the item is in (null: no department can be let read it -- a conversation).
  reads: boolean | null;
  // The item's own words that the department's name or its responsibilities have.
  words: string[];
  // What it has in hand: missions that are open, its people at work and waiting, and hand-ins its lead has yet to review.
  open: number;
  executing: number;
  waiting: number;
  reviews: number;
}

export interface TodayDepartmentChoice {
  id: string;
  name: string;
  responsibilities: string;
  // Who receives the department's work.
  manager: { employeeId: string; name: string } | null;
  // Why it cannot be given work now (null: it can).
  closed: TodayTrouble | null;
  fit: TodayFit;
}

export interface TodayTemplateChoice {
  id: string;
  name: string;
  revision: number;
  // The words its missions have, and whom they go to.
  title: string;
  goal: string;
  target: { kind: MissionTarget["kind"]; name: string | null };
  inputSchema: TemplateInputSchema;
}

// What an item can be made into, and by whom: the department that fits best first.
export interface TodayDelegationChoices extends TodayClock {
  key: string;
  // The repository or project the item is in, as the company's access names it (null: a conversation), and whether the
  // company registered it: one it did not register is read by no department.
  place: string | null;
  registered: boolean;
  departments: TodayDepartmentChoice[];
  templates: TodayTemplateChoice[];
  // The Software Factory: whether it can be handed a requirement at all, and whether it may read the place.
  factory: { ready: boolean; reads: boolean };
  asOf: string;
}

// ---- the preview ----------------------------------------------------------------------------------------------------------

// The work in the person's own words, for a department.
export interface TodayWorkWords {
  departmentId: string;
  title: string;
  goal: string;
  // Files to hand in, by name.
  deliverables: Deliverable[];
  acceptanceCriteria: string[];
  // In the person's own time (null: no deadline).
  due: { day: string; time: string } | null;
}

// What is asked for: the person's own words, or a mission template's -- one of the two.
export interface TodayDelegationAsk {
  work: TodayWorkWords | null;
  // Its own words and its own receiver; `input` is what the person typed for its fields. A field of the name of one of
  // the item's own (title, url, ...) that they left out is filled with that.
  template: { id: string; revision: number; input: TemplateInput } | null;
  // Whether what is known of the item goes with it, as far as the receiver may read the item.
  share: boolean;
  // Of a conversation: the messages that go with it, by their ids.
  messages: string[];
  // Whether a copy of the repository the item is in is brought along.
  copy: boolean;
}

export interface TodaySharedField {
  name: string;
  value: string | number | boolean;
}

// What a preview stands on, each part as a digest: a page sends back what it was given, and learns by name what changed.
//   source     the item: that it is still the person's, and as it was
//   shared     what of it goes with the work
//   receiver   who gets it, by which appointment
//   work       the words of the work
//   access     what the receiver may read of the item's place, and the copies that are brought along
//   limits     with what it runs: the model, the machine, the time
//   standing   what was made of the item before, this time
export const TODAY_BASIS_PARTS = ["source", "shared", "receiver", "work", "access", "limits", "standing"] as const;
export type TodayBasisPart = (typeof TODAY_BASIS_PARTS)[number];
export type TodayBasis = Record<TodayBasisPart, string>;

export interface TodayDelegationPreview extends TodayClock {
  key: string;
  // Which time it is the person's.
  round: number;
  receiver: {
    kind: MissionTarget["kind"];
    department: { id: string; name: string } | null;
    employee: { id: string; name: string };
  };
  // Why this department (null: a template's mission for one employee, or for the CEO).
  fit: TodayFit | null;
  // Whether it is taken up at once; else what its receiver is busy with, or why it cannot work yet.
  starts: { now: boolean; behind: string | null; notReady: string | null };
  // The work as its mission will say it.
  work: { title: string; goal: string; deliverables: Deliverable[]; acceptanceCriteria: string[]; deadline: string | null };
  template: { id: string; name: string; revision: number } | null;
  // Every field its people will read beside it, as they will read it; and when nothing of the item is among them, why.
  shared: TodaySharedField[];
  withheld: TodayTrouble | null;
  // The item's place, whether the receiver may read it there, and the copies of repositories that are brought along -- or
  // why none is though one was asked for.
  access: { place: string | null; registered: boolean; reads: boolean; copies: MissionRepositoryView[]; notCopied: TodayTrouble | null };
  limits: { runtime: RuntimeKind; model: string; effort: string | null; minutes: number; cpuMillis: number; memoryMiB: number };
  // A mission given of it before, this time, that ended: this one would follow it.
  follows: { missionId: string; title: string; state: MissionState } | null;
  // When the provider last said what is known of the item.
  checkedAt: string;
  basis: TodayBasis;
  asOf: string;
}

export interface DelegateTodayItem extends TodayDelegationAsk {
  basis: TodayBasis;
}

// What a refused confirmation carries in `error.details` (409 preview_changed): what changed, and the preview as it is now.
export interface TodayPreviewChanged {
  changed: TodayBasisPart[];
  preview: TodayDelegationPreview;
}

// ---- what was made of it ------------------------------------------------------------------------------------------------------

// A mission beside an item. Its result accepted, the company's record of it published and the item closed at its provider
// are three facts: none stands for another.
export interface TodayLinkedMission {
  id: string;
  title: string;
  state: MissionState;
  // Who holds it, and where they stand.
  stage: AssignmentState;
  waitingOn: string | null;
  holder: TodayPerson & { department: string | null };
  deadline: string | null;
  // What was handed in: the revision that was accepted, else the last one (null: nothing yet).
  result: { revision: number; summary: string; handedInAt: string; acceptedAt: string | null } | null;
  record: { id: string; title: string; publication: RecordPublicationState; publishedAt: string | null } | null;
}

export interface TodayLinkedRequirement {
  id: string;
  state: RequirementState;
  revisionNo: number;
  objective: string;
}

export interface TodayLinkView {
  id: string;
  purpose: TodayLinkPurpose;
  round: number;
  linkedAt: string;
  // Null: none yet -- a requirement that was not transferred.
  mission: TodayLinkedMission | null;
  requirement: TodayLinkedRequirement | null;
  orderId: string | null;
  // What changed of the item since the person linked it, or last said that the work goes on as it is: each kind of change
  // once, from what it was to what it is. And whether they have to look at that: the work goes on, and what it is about
  // changed -- or, in a conversation, somebody wrote since, and the person has not caught up with it.
  changes: TodayChange[];
  asks: boolean;
  // Another took its place, for the same time the item is the person's.
  followed: boolean;
  version: number;
}

// A mission at work that names an item in its own words, and is not linked to it: it may be what the person looks for.
export interface TodayNamedMission {
  id: string;
  title: string;
  stage: AssignmentState;
  holder: TodayPerson & { department: string | null };
}

// Where a mission came from: the items it was given or linked to, as far as its person may see them now, and what of them
// went with it.
export interface TodayMissionSource {
  key: string;
  origin: TodayOrigin;
  label: string | null;
  title: string;
  place: string | null;
  purpose: TodayLinkPurpose;
  linkedAt: string;
  // It ended at its provider.
  over: boolean;
}

export interface TodayMissionSources {
  missionId: string;
  items: TodayMissionSource[];
  // How many more there are that nothing proves the person may still see.
  hidden: number;
  // Every field that went with it when it was given (null: it was not given from an item, or nothing went).
  shared: TodaySharedField[] | null;
  asOf: string;
}

export interface TodayDelegated {
  linkId: string;
  mission: MissionAccepted;
}

export interface TodayRequirementDrafted {
  linkId: string;
  requirement: FactoryRequirementView;
}

// What a link is after a change of it.
export interface TodayLinkChanged {
  linkId: string;
  version: number;
}

// ---- what is asked ----------------------------------------------------------------------------------------------------------

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT = { ok: false as const, errors: ["the request body must be a JSON object"] };
const unknownFields = (body: Record<string, unknown>, known: readonly string[]): string[] => Object.keys(body).filter((k) => !known.includes(k)).map((k) => `${k} is not a field of this request`);

const DIGEST = /^[0-9a-f]{64}$/;
// A message's id at Microsoft.
const MESSAGE_ID = /^[\w.:=@-]{1,200}$/;
const ASKED = ["work", "template", "share", "messages", "copy"] as const;

// The words are held to what every mission's are.
function wordsOf(v: unknown, errors: string[]): TodayWorkWords | null {
  if (!isRecord(v)) {
    errors.push("work must be {departmentId, title, goal, deliverables, acceptanceCriteria, due}");
    return null;
  }
  errors.push(...unknownFields(v, ["departmentId", "title", "goal", "deliverables", "acceptanceCriteria", "due"]).map((e) => `work: ${e}`));
  const { due } = v;
  const on = due === null || due === undefined ? null : isRecord(due) && Object.keys(due).length === 2 && isLocalDay(due.day) && isLocalTime(due.time) ? { day: due.day, time: due.time } : undefined;
  if (on === undefined) errors.push("work: due must be null or {day: YYYY-MM-DD, time: HH:MM}");
  const mission = checkCreateMission({ target: { kind: "department", departmentId: v.departmentId }, title: v.title ?? "", goal: v.goal, deliverables: v.deliverables ?? [], acceptanceCriteria: v.acceptanceCriteria ?? [] });
  if (!mission.ok) errors.push(...mission.errors.map((e) => `work: ${e}`));
  if (!mission.ok || on === undefined) return null;
  const { title, goal, deliverables, acceptanceCriteria } = mission.value;
  return { departmentId: v.departmentId as string, title, goal, deliverables, acceptanceCriteria, due: on };
}

function templateOf(v: unknown, errors: string[]): TodayDelegationAsk["template"] {
  const input = isRecord(v) && Object.keys(v).every((k) => ["id", "revision", "input"].includes(k)) ? (v.input ?? {}) : null;
  if (!isRecord(v) || !isWorkforceId(v.id) || !Number.isInteger(v.revision) || (v.revision as number) < 1 || !isRecord(input) || Object.values(input).some((x) => !["string", "number", "boolean"].includes(typeof x))) {
    errors.push("template must be {id, revision, input}: a mission template, the revision that was shown, and its fields");
    return null;
  }
  return { id: v.id, revision: v.revision as number, input: input as TemplateInput };
}

function asked(body: Record<string, unknown>, errors: string[]): TodayDelegationAsk {
  const own = body.work !== undefined && body.work !== null;
  const made = body.template !== undefined && body.template !== null;
  if (own === made) errors.push("say the work in work, or name a mission template in template: one of the two");
  const messages = body.messages ?? [];
  if (!Array.isArray(messages) || messages.length > TODAY_DELEGATION_LIMITS.messages || !messages.every((m) => typeof m === "string" && MESSAGE_ID.test(m))) errors.push(`messages must be the ids of at most ${TODAY_DELEGATION_LIMITS.messages} messages`);
  for (const k of ["share", "copy"] as const) if (body[k] !== undefined && typeof body[k] !== "boolean") errors.push(`${k} must be true or false`);
  if (made && body.copy === true) errors.push("copy goes with the work's own words: a template's missions bring no repository");
  return {
    work: own ? wordsOf(body.work, errors) : null,
    template: made ? templateOf(body.template, errors) : null,
    share: body.share !== false,
    messages: Array.isArray(messages) ? [...new Set(messages as string[])] : [],
    copy: body.copy === true,
  };
}

export function checkTodayDelegation(body: unknown): Checked<TodayDelegationAsk> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ASKED);
  const value = asked(body, errors);
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value };
}

export function checkDelegateTodayItem(body: unknown): Checked<DelegateTodayItem> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, [...ASKED, "basis"]);
  const value = asked(body, errors);
  const { basis } = body;
  if (!isRecord(basis) || Object.keys(basis).length !== TODAY_BASIS_PARTS.length || !TODAY_BASIS_PARTS.every((p) => typeof basis[p] === "string" && DIGEST.test(basis[p]))) errors.push("basis must be the one the preview gave");
  return errors.length > 0 ? { ok: false, errors } : { ok: true, value: { ...value, basis: basis as TodayBasis } };
}

export function checkLinkTodayItem(body: unknown): Checked<{ missionId: string }> {
  const id = isRecord(body) && Object.keys(body).length === 1 ? body.missionId : null;
  return isWorkforceId(id) ? { ok: true, value: { missionId: id } } : { ok: false, errors: ["the body must be {missionId}: the mission that is there already"] };
}

// The work goes on as it is, whatever became of the item up to there: the last change of it that was shown (its `upTo`); of a
// conversation, when the last message that was shown was written.
export function checkConfirmTodayLink(body: unknown): Checked<{ upTo: number | string }> {
  const v = isRecord(body) && Object.keys(body).length === 1 ? body.upTo : null;
  const upTo = typeof v === "number" && Number.isSafeInteger(v) && v >= 0 ? v : todayInstant(v);
  if (upTo !== null) return { ok: true, value: { upTo } };
  return { ok: false, errors: ["the body must be {upTo}: the last change that was shown, or of a conversation when the last message that was shown was written"] };
}
