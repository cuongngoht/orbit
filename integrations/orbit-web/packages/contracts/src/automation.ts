// AUTOMATION (Orbit Web 0.8.2): work that starts from an EVENT -- an outside system's signed webhook, a GitHub
// repository's or an Azure DevOps project's, or Orbit Web's own (a mission completed). Nothing here is a person's: an
// automation gives work through the one command every mission is made by, and decides on no result.
//
//   an EVENT SOURCE   where events come from: a webhook address with a signing secret Orbit Web made (shown once), or
//                     one of Orbit Web's own facts. Every change to what it takes is a new revision.
//   an INCOMING EVENT one event a source sent, once per (source, the event's own id): its type, when, a digest and size
//                     of what was sent, and a bounded PROJECTION of its fields -- what a rule's conditions read and its
//                     input is mapped from. The body itself is never kept, logged or shown.
//   a TRIGGER RULE    which events of a source -- their types, what their fields say -- make a mission from which
//                     template revision, its input mapped from the event's fields. Every change is a new revision.
//   an AUTOMATION     what automation may start at all, the owner's: from which sources, from which templates, for
//   GRANT             which departments, how many an hour, a day and at once, until when. It authorizes the intake of
//                     bounded work and nothing else: what that work then does is decided as any work's is.
//   an EXECUTION      one rule matching one event, once for ever: what came of it -- a mission, an approval asked of the
//                     owner, or why nothing did.
//
// (0.9.0) A RULE ABOUT REVIEWS is a trigger rule like any other whose event is Orbit Web's own: a review has waited for the
// owner longer than the rule lets it. It says beside its conditions which reviews it is about, and what the work it starts
// may use (ReviewTerms); pull-reviews.ts says what becomes of it.
//
// An event never becomes the reason for itself without end: every event carries how many automated steps led to it (its
// causal depth), and an event deeper than AUTOMATION_LIMITS.maxCausalDepth starts nothing.
import { RESOURCE_BOUNDS, type RunCeiling } from "./resources.js";
import { isBranchName, type Checked } from "./validate.js";
import { checkTemplateInput, isWorkforceId, TEMPLATE_LIMITS, utf8Length, type MissionTarget, type TemplateInput, type TemplateInputSchema } from "./workforce.js";
import { isMailFolderId, type EmailConnectionState, type EmailProviderKind } from "./email.js";
import { TEAMS_EVENT_TYPES, teamsConversationKind, type TeamsConversation } from "./teams.js";
import type { TodayHearing } from "./today-sources.js";
import type { TodayConnectionState } from "./today.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
// eslint-disable-next-line no-control-regex -- control characters are what is refused
const CONTROL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] => Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const line = (v: unknown, max: number): string | null => {
  if (typeof v !== "string") return null;
  const t = v.trim().replace(/\s+/g, " ");
  return t.length > 0 && t.length <= max && !CONTROL.test(t) ? t : null;
};
const intIn = (v: unknown, min: number, max: number): v is number => Number.isInteger(v) && (v as number) >= min && (v as number) <= max;

export const AUTOMATION_LIMITS = {
  nameLength: 80,
  descriptionLength: 500,
  // What an account keeps (retired sources aside).
  sources: 100,
  // A webhook source's: the largest body it may be set to take, and the largest any webhook is read to (a larger one is
  // refused unread -- 25 MB, what GitHub sends at most).
  maxBodyBytesMin: 1024,
  maxBodyBytesMax: 1_048_576,
  maxBodyBytesDefault: 262_144,
  bodyCeilingBytes: 26_214_400,
  // A generic webhook's signature time, from Orbit Web's clock.
  toleranceSecondsMin: 30,
  toleranceSecondsMax: 900,
  toleranceSecondsDefault: 300,
  // The rules one event may start work through.
  matchesPerEventMax: 20,
  matchesPerEventDefault: 3,
  // An event's own words.
  eventTypeLength: 100,
  externalIdLength: 200,
  // How long the secret a new one replaces may still verify.
  keepPreviousHoursMax: 168,
  // How many automated steps may lead to an event that still starts work: an outside event is 0, the completion of a
  // mission it started 1, and so on. Deeper events are recorded and start nothing.
  maxCausalDepth: 3,
  // What an account keeps (retired rules, revoked grants aside).
  rules: 200,
  grants: 100,
  reasonLength: 300,
  // A rule's: the event types it takes, its conditions (in all, and how deep their groups nest), a condition's values
  // and each value's length, the dotted name of an event's field, a value the owner writes into an input, its cooldown.
  ruleEventTypes: 20,
  conditions: 20,
  conditionDepth: 3,
  conditionValues: 50,
  conditionValueLength: 500,
  // All of a rule's conditions, as the UTF-8 of their JSON: half of what the database keeps of them (it writes a space
  // after every colon and comma), so conditions the contract takes are conditions it keeps.
  conditionsBytes: 16_384,
  // As deep as an event's projection reads: six keys of at most 64 characters, and the dots between them.
  fieldPathKeys: 6,
  fieldPathLength: 389,
  constantLength: 2000,
  cooldownSecondsMax: 604_800,
  // A grant's: what it names, how long it may last, and the most each of its limits may be set to.
  grantSources: 100,
  grantTemplates: 100,
  grantDepartments: 50,
  grantDaysMax: 365,
  missionsPerHourMax: 10_000,
  missionsPerDayMax: 100_000,
  openMissionsMax: 10_000,
  // A rule about reviews: the repositories and the branches it names, how long a review may wait, and how long one attempt
  // may take.
  reviewRepositories: 50,
  reviewBranches: 20,
  reviewWaitHoursMin: 1,
  reviewWaitHoursMax: 336,
  reviewMinutesMax: 480,
} as const;

// ---- event sources -------------------------------------------------------------------------------------------------

// `generic_webhook`: any system that signs what it sends the way Orbit Web documents (Orbit-Signature: t=…,v1=HMAC-SHA256
// of its time, what its headers say the event is -- Orbit-Event-Id, Orbit-Event-Type, Orbit-Causal-Depth,
// Orbit-Correlation-Id, each as sent -- and its body, a line each, within the source's tolerance). `github`: a GitHub
// repository's or organization's webhook, JSON or form-encoded (X-Hub-Signature-256 over the body alone, X-GitHub-Delivery,
// X-GitHub-Event). `azure_devops`: an Azure DevOps service hook (Web Hooks), sent with basic authentication whose password
// is the source's secret -- the event's own id and type are read from what it sends. `internal`: Orbit Web's own facts,
// of an account's own work. `email`: the mail that arrives in one folder (Microsoft) or label (Gmail) of a mailbox the
// account connected, read by Orbit Web's own sync as the mailbox's own sign-in -- what each mail is (who sent it, to
// whom, its subject, when), never what it says. `microsoft_teams` (0.9.0): what somebody else writes in ONE conversation of
// a Teams account a person connected, a chat or a channel -- who, where and when, never what. None of the last three has an
// address or a secret.
export const EVENT_SOURCE_KINDS = ["generic_webhook", "github", "azure_devops", "internal", "email", "microsoft_teams"] as const;
export type EventSourceKind = (typeof EVENT_SOURCE_KINDS)[number];
export const WEBHOOK_SOURCE_KINDS: readonly EventSourceKind[] = ["generic_webhook", "github", "azure_devops"];
export const isWebhookKind = (k: EventSourceKind): boolean => WEBHOOK_SOURCE_KINDS.includes(k);

// Orbit Web's own facts an internal source may take: a mission completed (its root result accepted by the owner), and
// (0.9.0) a review that has waited for the owner longer than one of their rules lets it.
export const INTERNAL_EVENT_TYPES = ["MissionCompleted", "ReviewWaiting"] as const;
export const REVIEW_EVENT_TYPE = "ReviewWaiting" satisfies (typeof INTERNAL_EVENT_TYPES)[number];
export type InternalEventType = (typeof INTERNAL_EVENT_TYPES)[number];
// What an email source takes: a mail received in its folder after the source was made.
export const EMAIL_EVENT_TYPES = ["MailReceived"] as const;
export type EmailEventType = (typeof EMAIL_EVENT_TYPES)[number];
// The event types a source that is not a webhook takes, by its kind (a webhook's rules choose its own).
export const OWN_EVENT_TYPES: Partial<Record<EventSourceKind, readonly string[]>> = { internal: INTERNAL_EVENT_TYPES, email: EMAIL_EVENT_TYPES, microsoft_teams: TEAMS_EVENT_TYPES };

// What a webhook's address is, under the Enterprise API's door: this prefix and the source's id.
export const HOOK_PATH_PREFIX = "/api/v1/hooks/";

export interface EventSourceSettings {
  // A webhook's: the largest body it takes (a larger one, signed, is recorded as ignored -- never read into a rule).
  maxBodyBytes: number;
  // A generic webhook's: how far its signature's time may be from Orbit Web's clock.
  toleranceSeconds: number;
  // How many rules one event of it may start work through (a rule beyond, matched too, is skipped and says so).
  matchesPerEvent: number;
  // An internal, an email or a Teams source's: the event types it takes, of OWN_EVENT_TYPES (empty for a webhook).
  eventTypes: string[];
}

export const EVENT_SOURCE_STATES = ["active", "paused", "retired"] as const;
export type EventSourceState = (typeof EVENT_SOURCE_STATES)[number];

export interface EventSourceView {
  id: string;
  name: string;
  description: string;
  kind: EventSourceKind;
  state: EventSourceState;
  // Its current revision, and that revision's settings.
  revision: number;
  settings: EventSourceSettings;
  // A webhook's address on this Orbit Web (its path; the page puts it after the address the outside reaches it by).
  hookPath: string | null;
  // An email source's mailbox folder, and how Orbit Web's sync of it stands (null: not an email source).
  mailbox: SourceMailboxView | null;
  // A Teams source's conversation, and how it is listened to (null: not a Teams source).
  conversation: SourceConversationView | null;
  // When its signing secret was made, and until when the one it replaced still verifies (null: none does).
  secretSetAt: string | null;
  previousSecretUntil: string | null;
  lastEventAt: string | null;
  // Events recorded in the last 24 hours, and of them the ones ignored (each counted up to 10 000).
  eventsLastDay: number;
  ignoredLastDay: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

// The folder an email source watches, fixed when it was made.
export interface SourceMailboxView {
  connectionId: string;
  provider: EmailProviderKind;
  // The mailbox's address, and the state of its connection: a source whose mailbox's sign-in does not work takes nothing
  // until a person signs in to it again -- and nothing ever again once it was disconnected (connecting the mailbox again
  // is a new connection, and a new source).
  mailbox: string;
  connectionState: EmailConnectionState;
  // The provider's id for the folder (Microsoft) or the label (Gmail), and its name when the source was made.
  folderId: string;
  folderName: string;
  // How Orbit Web's sync of the folder stands: when it last read it through (null: not yet), how many times in a row it
  // could not since, and why the last time; how many times the provider lost its place, so it read again from shortly
  // before the last mail it took.
  lastSyncedAt: string | null;
  failures: number;
  lastError: string | null;
  resyncs: number;
  // How many arrived messages it passed over -- the provider would not give them as they arrived (an answer larger than
  // Orbit Web reads, a refusal), or kept failing to run after run -- so the mail after them was not held up; and why the
  // last one was (null: none was). A message passed over is no event.
  passedOver: number;
  lastPassedOver: string | null;
}

// The conversation a Teams source listens to, fixed when it was made.
export interface SourceConversationView extends TeamsConversation {
  connectionId: string;
  // The address of the account it is read with, and the state of its connection: nothing is heard while the account's sign-in
  // does not work, and never again once the account was removed (added again it is a new connection, and a new source).
  account: string;
  connectionState: TodayConnectionState;
  // How Orbit Web learns that something was written in that account: at once when Microsoft says so, and once a day in any
  // case. `off`: the person paused what is read of the account in Settings › Connections, and nothing is heard.
  hearing: TodayHearing;
  // When Orbit Web last looked there for the source (null: not yet), and why it could not since.
  lookedAt: string | null;
  lastError: string | null;
}

export interface EventSourceRevisionView {
  revision: number;
  settings: EventSourceSettings;
  createdBy: string;
  createdAt: string;
}

export interface CreateEventSourceRequest {
  name: string;
  description: string;
  kind: EventSourceKind;
  settings: EventSourceSettings;
  // An email source's (and only its): the connection and the folder (Microsoft) or label (Gmail) it watches, by the
  // provider's id as GET /api/email/connections/:id/folders lists them -- never junk or trash. Fixed for ever.
  mailbox?: SourceMailboxRequest | null;
  // A Teams source's (and only its): the account and the one conversation of it that is listened to, by the key
  // GET /api/teams/connections/:id/conversations names it by. Fixed for ever.
  conversation?: SourceConversationRequest | null;
}

export interface SourceMailboxRequest {
  connectionId: string;
  folderId: string;
}

export interface SourceConversationRequest {
  connectionId: string;
  key: string;
}

// PATCH /api/automation/sources/:id (If-Match): a new name or description, paused, active again or retired (for ever),
// a new revision of its settings.
export interface UpdateEventSourceRequest {
  name?: string;
  description?: string;
  state?: EventSourceState;
  settings?: EventSourceSettings;
}

// POST /api/automation/sources/:id/secret: a new signing secret, shown once. `keepPreviousHours`: how long the one it
// replaces still verifies, so the sender can be changed without losing an event (0: at once).
export interface RotateSourceSecretRequest {
  keepPreviousHours: number;
}

// The one answer that holds a source's secret: shown once, never again (null: only a webhook has one).
export interface EventSourceWithSecret {
  source: EventSourceView;
  secret: string | null;
}

// A signing secret as Orbit Web makes it: `orbwh_` and 32 random bytes, base64url.
export const SOURCE_SECRET_PREFIX = "orbwh_";

// ---- incoming events -----------------------------------------------------------------------------------------------

export type ProjectedScalar = string | number | boolean | null;
export type ProjectedValue = ProjectedScalar | ProjectedScalar[];
// An event's fields as rules read them: dotted paths of its JSON (`issue.labels.name`), each a value or the values of an
// array, bounded.
export type EventProjection = Record<string, ProjectedValue>;

export const INCOMING_EVENT_STATES = ["received", "evaluated", "ignored"] as const;
export type IncomingEventState = (typeof INCOMING_EVENT_STATES)[number];

// Why a recorded event starts nothing: larger than its source takes, sent while its source was paused, not a JSON object,
// too many automated steps deep -- or, of a mailbox, a mail the mailbox sent itself (or one Orbit Web sent), or one a
// machine answered by itself (an automatic reply, a bulk mailing).
export const IGNORED_REASONS = ["too_large", "source_paused", "unparseable", "too_deep", "own_mail", "auto_reply"] as const;
export type IgnoredReason = (typeof IGNORED_REASONS)[number];

export interface IncomingEventView {
  id: string;
  sourceId: string;
  sourceName: string;
  sourceKind: EventSourceKind;
  eventType: string;
  externalEventId: string;
  occurredAt: string | null;
  receivedAt: string;
  payloadBytes: number;
  payloadDigest: string;
  causalDepth: number;
  correlationId: string | null;
  state: IncomingEventState;
  ignoredReason: IgnoredReason | null;
  // Rules it matched, and when it was evaluated.
  matched: number;
  evaluatedAt: string | null;
  // Its fields, read one event at a time (null in a list; never read -- too large, not JSON -- or cleared since).
  projection: EventProjection | null;
}

export interface IncomingEventPage {
  items: IncomingEventView[];
  nextCursor: string | null;
}

// What a webhook is answered once its event is recorded (202), or found recorded already (200, `duplicate`).
export interface HookAnswer {
  eventId: string;
  state: IncomingEventState;
  duplicate: boolean;
}

// ---- trigger rules -------------------------------------------------------------------------------------------------

export const CONDITION_OPS = ["eq", "neq", "in", "contains", "startsWith", "exists", "gt", "lt"] as const;
export type ConditionOp = (typeof CONDITION_OPS)[number];

// One condition on one field of an event: its dotted name in the event's projection (`issue.labels.name`). A condition
// on a field the event lacks, or holds null for, does not hold -- only `exists: false` does.
//   eq · neq        the field is (is not) this value                         a text, a number, true or false
//   in              the field is one of these                                a list of them
//   contains        a list field holds this value; a text holds this text    a text, a number, true or false
//   startsWith      a text begins with this text                             a text
//   exists          the field is there and not null (false: it is not)       true or false
//   gt · lt         a number above (below) this number                       a number
export type ConditionValue = string | number | boolean;
export interface FieldCondition {
  field: string;
  op: ConditionOp;
  value: ConditionValue | ConditionValue[];
}

// Conditions grouped: all of them hold, or any one does. { all: [] } holds; { any: [] } does not.
export type ConditionGroup = { all: ConditionNode[] } | { any: ConditionNode[] };
export type ConditionNode = FieldCondition | ConditionGroup;

// Where one field of a template's input comes from: a field of the event, or a value the owner wrote.
export type InputSource = { from: string } | { value: string | number | boolean };

// Which of the reviews that wait for the owner a rule is about, and what the work it starts may use. That work is confined
// whatever is said here (Confinement, workforce.ts): it reads one version of the change, writes nowhere, and its draft goes
// to nobody but the owner.
export interface ReviewTerms {
  // The company's repositories, by their ids there.
  repositoryIds: string[];
  // How long the review has waited for the owner before it is prepared.
  waitHours: number;
  // The branches it would go into (none: any).
  baseBranches: string[];
  // Also what its author says is still a draft; also what comes from a fork.
  drafts: boolean;
  forks: boolean;
  // Whether the work may run commands: the change's own tests, on a copy of its own. Never for what comes from a fork.
  commands: boolean;
  // The most each attempt may use.
  run: RunCeiling;
}

export interface TriggerRuleDocument {
  sourceId: string;
  // The event types it takes (exact; at least one).
  eventTypes: string[];
  // What else an event must say ({ all: [] }: nothing else).
  conditions: ConditionGroup;
  // The template revision its missions are made from, and where each field of that revision's input comes from.
  templateId: string;
  templateRevision: number;
  input: Record<string, InputSource>;
  // The automation grant it starts work under.
  grantId: string;
  // The shortest time between two missions it starts (0: none).
  cooldownSeconds: number;
  // A rule about reviews: which, and with what (null: any other rule).
  review: ReviewTerms | null;
}

export const TRIGGER_RULE_STATES = ["enabled", "disabled", "retired"] as const;
export type TriggerRuleState = (typeof TRIGGER_RULE_STATES)[number];

export interface TriggerRuleView {
  id: string;
  name: string;
  description: string;
  state: TriggerRuleState;
  // Its current revision, and that revision's document.
  revision: number;
  document: TriggerRuleDocument;
  // When it last started work: a mission, or an approval asked of the owner (null: never).
  lastStartedAt: string | null;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface TriggerRuleRevisionView {
  revision: number;
  document: TriggerRuleDocument;
  createdBy: string;
  createdAt: string;
}

// A new rule takes events received from when it is made, never before; disabled, it takes none until it is enabled.
export interface CreateTriggerRuleRequest {
  name: string;
  description: string;
  state: "enabled" | "disabled";
  document: TriggerRuleDocument;
}

// PATCH /api/automation/rules/:id (If-Match): a new name or description, enabled, disabled or retired (for ever), a new
// revision of its document (only when it says something new).
export interface UpdateTriggerRuleRequest {
  name?: string;
  description?: string;
  state?: TriggerRuleState;
  document?: TriggerRuleDocument;
}

// POST /api/automation/rules/simulate: what a rule document would do with an event -- one recorded, or a sample the owner
// wrote -- deciding nothing and writing nothing.
export interface SimulateRuleRequest {
  document: TriggerRuleDocument;
  event: { id: string } | { type: string; payload: Record<string, unknown> };
}

export interface ConditionTrace {
  field: string;
  op: ConditionOp;
  value: ConditionValue | ConditionValue[];
  // The event's value of the field (null: none, or null -- `present` says which).
  actual: ProjectedValue | null;
  present: boolean;
  holds: boolean;
}

export interface RuleSimulation {
  // The event it was asked about: a recorded one's id (null: a sample), its type, its fields as a rule reads them.
  event: { id: string | null; type: string; projection: EventProjection };
  typeMatched: boolean;
  conditionsHold: boolean;
  matched: boolean;
  // Every condition, whatever an earlier one decided.
  trace: ConditionTrace[];
  // The input the template revision would be given (its fields named, never a value, when it does not fit).
  input: { ok: true; value: TemplateInput } | { ok: false; errors: string[] };
  // The mission it would make: its template revision's title and target, never a word of the event's (null: the
  // template revision is not there).
  mission: { title: string; templateId: string; templateRevision: number; target: MissionTarget; departmentId: string | null } | null;
  // What the account's policy in effect says of automation.execute for it now, asked without recording anything (null:
  // nothing to ask -- no department this grant could start it in).
  policy: { verdict: "allow" | "deny" | "require_approval"; reasonCodes: string[] } | null;
  // What would stop it now, in words: the source, the grant, the template, the department.
  blockers: string[];
}

// ---- automation grants ---------------------------------------------------------------------------------------------

// The most automation under a grant may start: missions made (or waiting for the owner's approval) in the last hour,
// the last day, and open at once (null: no limit of that kind).
export interface AutomationGrantLimits {
  missionsPerHour: number | null;
  missionsPerDay: number | null;
  openMissions: number | null;
}

export interface AutomationGrantScope {
  sourceIds: string[];
  templateIds: string[];
  departmentIds: string[];
  limits: AutomationGrantLimits;
}

// `expired` is said of an active grant past its time; a revoked grant is revoked for ever.
export const AUTOMATION_GRANT_STATES = ["active", "expired", "revoked"] as const;
export type AutomationGrantState = (typeof AUTOMATION_GRANT_STATES)[number];

export interface AutomationGrantView {
  id: string;
  name: string;
  description: string;
  state: AutomationGrantState;
  // Its current revision, and that revision's scope.
  revision: number;
  scope: AutomationGrantScope;
  expiresAt: string | null;
  revokedAt: string | null;
  revokedBy: string | null;
  revokeReason: string | null;
  // What it has started in the last hour and day, and its missions open now (with those waiting for an approval).
  usage: { lastHour: number; lastDay: number; open: number };
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface AutomationGrantRevisionView {
  revision: number;
  scope: AutomationGrantScope;
  createdBy: string;
  createdAt: string;
}

export interface CreateAutomationGrantRequest {
  name: string;
  description: string;
  scope: AutomationGrantScope;
  // Days until it expires (null: it does not).
  expiresInDays: number | null;
}

// PATCH /api/automation/grants/:id (If-Match): a new name or description, a new scope (a new revision), a new expiry
// (counted from now; null: none).
export interface UpdateAutomationGrantRequest {
  name?: string;
  description?: string;
  scope?: AutomationGrantScope;
  expiresInDays?: number | null;
}

export interface RevokeAutomationGrantRequest {
  reason: string;
}

// ---- executions ----------------------------------------------------------------------------------------------------

// `pending`: matched, not yet carried out. `started`: its mission was made. `awaiting_approval`: the account's policy
// asked the owner. `skipped`: nothing was wrong, and it started nothing (a cooldown, a limit, the rule or its source
// changed). `refused`: the grant, the template, the input, the policy or the office would not take it. `rejected` ·
// `expired`: its approval was. `failed`: approved, and still not made.
export const TRIGGER_EXECUTION_STATES = ["pending", "started", "awaiting_approval", "skipped", "refused", "rejected", "expired", "failed"] as const;
export type TriggerExecutionState = (typeof TRIGGER_EXECUTION_STATES)[number];

export interface TriggerExecutionView {
  id: string;
  ruleId: string;
  ruleName: string;
  ruleRevision: number;
  eventId: string;
  eventType: string;
  sourceId: string;
  sourceName: string;
  grantId: string;
  grantName: string;
  templateId: string;
  templateRevision: number;
  // The department the grant started it in (null: it never came that far).
  departmentId: string | null;
  causalDepth: number;
  state: TriggerExecutionState;
  missionId: string | null;
  approvalId: string | null;
  decisionId: string | null;
  reason: { code: string; message: string } | null;
  // The background work that carries it out, while it is still to be carried out: trying, waiting to try again, or dead
  // (the owner may try it again).
  job: { id: string; state: string; attempts: number; lastError: string | null } | null;
  decidedAt: string | null;
  createdAt: string;
  // When what this view says last moved: the execution, or the work that carries it out (a try, a retry, giving up).
  updatedAt: string;
}

export interface TriggerExecutionPage {
  items: TriggerExecutionView[];
  nextCursor: string | null;
}

// ---- checks --------------------------------------------------------------------------------------------------------

export const isEventSourceKind = (v: unknown): v is EventSourceKind => (EVENT_SOURCE_KINDS as readonly unknown[]).includes(v);

// An event type as a source names it: a letter or digit, then letters, digits and . _ : - / (GitHub's `pull_request`,
// Azure DevOps's `workitem.created`, a generic webhook's own).
const EVENT_TYPE = /^[A-Za-z0-9][A-Za-z0-9._:/-]{0,99}$/;
export const isSourceEventType = (v: unknown): v is string => typeof v === "string" && EVENT_TYPE.test(v);

// An event's own id: printable ASCII without spaces (a GUID, a delivery id, a sender's own).
const EXTERNAL_ID = /^[\x21-\x7e]{1,200}$/;
export const isExternalEventId = (v: unknown): v is string => typeof v === "string" && EXTERNAL_ID.test(v);

export function defaultSourceSettings(kind: EventSourceKind): EventSourceSettings {
  return {
    maxBodyBytes: AUTOMATION_LIMITS.maxBodyBytesDefault,
    toleranceSeconds: AUTOMATION_LIMITS.toleranceSecondsDefault,
    matchesPerEvent: AUTOMATION_LIMITS.matchesPerEventDefault,
    eventTypes: [...(OWN_EVENT_TYPES[kind] ?? [])],
  };
}

// A source's settings, what it did not say filled with the defaults -- in one canonical form, so settings that say the
// same are the same revision.
export function checkSourceSettings(kind: EventSourceKind, v: unknown): Checked<EventSourceSettings> {
  const d = defaultSourceSettings(kind);
  if (v === undefined || v === null) return { ok: true, value: d };
  if (!isRecord(v)) return { ok: false, errors: ["settings must be an object"] };
  const errors = unknownFields(v, ["maxBodyBytes", "toleranceSeconds", "matchesPerEvent", "eventTypes"]).map((e) => `settings: ${e}`);
  const L = AUTOMATION_LIMITS;
  if (v.maxBodyBytes !== undefined && !intIn(v.maxBodyBytes, L.maxBodyBytesMin, L.maxBodyBytesMax)) errors.push(`settings.maxBodyBytes must be ${L.maxBodyBytesMin}-${L.maxBodyBytesMax}`);
  if (v.toleranceSeconds !== undefined && !intIn(v.toleranceSeconds, L.toleranceSecondsMin, L.toleranceSecondsMax)) errors.push(`settings.toleranceSeconds must be ${L.toleranceSecondsMin}-${L.toleranceSecondsMax}`);
  if (v.matchesPerEvent !== undefined && !intIn(v.matchesPerEvent, 1, L.matchesPerEventMax)) errors.push(`settings.matchesPerEvent must be 1-${L.matchesPerEventMax}`);
  const types = v.eventTypes ?? d.eventTypes;
  const own = OWN_EVENT_TYPES[kind];
  if (own !== undefined) {
    if (!Array.isArray(types) || types.length === 0 || !types.every((t) => own.includes(t as string))) errors.push(`settings.eventTypes must be one or more of ${own.join(", ")}`);
  } else if (!Array.isArray(types) || types.length > 0) errors.push("settings.eventTypes is not a webhook source's: its rules choose its event types");
  return checked(errors, () => ({
    maxBodyBytes: (v.maxBodyBytes as number | undefined) ?? d.maxBodyBytes,
    toleranceSeconds: (v.toleranceSeconds as number | undefined) ?? d.toleranceSeconds,
    matchesPerEvent: (v.matchesPerEvent as number | undefined) ?? d.matchesPerEvent,
    eventTypes: own === undefined ? [] : own.filter((t) => (types as unknown[]).includes(t)),
  }));
}

// An email source's folder: required of an email source, refused of any other.
function checkSourceMailbox(kind: EventSourceKind, v: unknown, errors: string[]): SourceMailboxRequest | null {
  if (kind !== "email") {
    if (v !== undefined && v !== null) errors.push("mailbox is an email source's: the folder it watches");
    return null;
  }
  if (!isRecord(v)) {
    errors.push("mailbox must say which mailbox connection, and which of its folders (Microsoft) or labels (Gmail), the source watches");
    return null;
  }
  errors.push(...unknownFields(v, ["connectionId", "folderId"]).map((e) => `mailbox: ${e}`));
  if (!isWorkforceId(v.connectionId)) errors.push("mailbox.connectionId must be a mailbox connection's id");
  if (!isMailFolderId(v.folderId)) errors.push("mailbox.folderId must be a folder's (or a label's) id, as the mailbox's folders list it");
  return { connectionId: String(v.connectionId), folderId: String(v.folderId) };
}

function checkSourceConversation(kind: EventSourceKind, v: unknown, errors: string[]): SourceConversationRequest | null {
  if (kind !== "microsoft_teams") {
    if (v !== undefined && v !== null) errors.push("conversation is a Teams source's: the one it listens to");
    return null;
  }
  if (!isRecord(v)) {
    errors.push("conversation must say which Teams account, and which of its conversations, the source listens to");
    return null;
  }
  errors.push(...unknownFields(v, ["connectionId", "key"]).map((e) => `conversation: ${e}`));
  if (!isWorkforceId(v.connectionId)) errors.push("conversation.connectionId must be a Teams account's connection");
  if (teamsConversationKind(v.key) === null) errors.push("conversation.key must be a chat's or a channel's key, as the account's conversations list it");
  return { connectionId: String(v.connectionId), key: String(v.key) };
}

function nameAndDescription(body: Record<string, unknown>, errors: string[], required: boolean): { name: string | undefined; description: string | undefined } {
  const L = AUTOMATION_LIMITS;
  const name = body.name === undefined && !required ? undefined : line(body.name, L.nameLength);
  if (name === null) errors.push(`name must be 1-${L.nameLength} printable characters`);
  const description = body.description === undefined ? (required ? "" : undefined) : body.description === "" ? "" : line(body.description, L.descriptionLength);
  if (description === null) errors.push(`description must be at most ${L.descriptionLength} printable characters`);
  return { name: name ?? undefined, description: description ?? undefined };
}

export function checkCreateEventSource(body: unknown): Checked<CreateEventSourceRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "kind", "settings", "mailbox", "conversation"]);
  const { name, description } = nameAndDescription(body, errors, true);
  if (!isEventSourceKind(body.kind)) return { ok: false, errors: [...errors, `kind must be one of ${EVENT_SOURCE_KINDS.join(", ")}`] };
  const settings = checkSourceSettings(body.kind, body.settings);
  if (!settings.ok) errors.push(...settings.errors);
  const mailbox = checkSourceMailbox(body.kind, body.mailbox, errors);
  const conversation = checkSourceConversation(body.kind, body.conversation, errors);
  const watched = { ...(mailbox === null ? {} : { mailbox }), ...(conversation === null ? {} : { conversation }) };
  return checked(errors, () => ({ name: name as string, description: description as string, kind: body.kind as EventSourceKind, settings: (settings as { ok: true; value: EventSourceSettings }).value, ...watched }));
}

// A source's kind never changes, so its settings are checked against the kind the server keeps (`kind`).
export function checkUpdateEventSource(body: unknown, kind: EventSourceKind): Checked<UpdateEventSourceRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "state", "settings"]);
  const { name, description } = nameAndDescription(body, errors, false);
  if (body.state !== undefined && !(EVENT_SOURCE_STATES as readonly unknown[]).includes(body.state)) errors.push(`state must be one of ${EVENT_SOURCE_STATES.join(", ")}`);
  const settings = body.settings === undefined ? undefined : checkSourceSettings(kind, body.settings);
  if (settings !== undefined && !settings.ok) errors.push(...settings.errors);
  if (name === undefined && description === undefined && body.state === undefined && settings === undefined) errors.push("send a name, a description, a state or settings to change");
  return checked(errors, () => ({
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(body.state !== undefined ? { state: body.state as EventSourceState } : {}),
    ...(settings !== undefined && settings.ok ? { settings: settings.value } : {}),
  }));
}

export function checkRotateSourceSecret(body: unknown): Checked<RotateSourceSecretRequest> {
  if (body === undefined || body === null) return { ok: true, value: { keepPreviousHours: 0 } };
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["keepPreviousHours"]);
  const hours = body.keepPreviousHours ?? 0;
  if (!intIn(hours, 0, AUTOMATION_LIMITS.keepPreviousHoursMax)) errors.push(`keepPreviousHours must be 0-${AUTOMATION_LIMITS.keepPreviousHoursMax}: how long the secret it replaces still verifies`);
  return checked(errors, () => ({ keepPreviousHours: hours as number }));
}

// ---- trigger rules: checks -----------------------------------------------------------------------------------------

// An unpaired surrogate is not text (PostgreSQL refuses it in JSON).
const LONE_SURROGATE = /\p{Cs}/u;
const isText = (v: unknown, max: number): v is string => typeof v === "string" && v.length <= max && !CONTROL.test(v) && !LONE_SURROGATE.test(v);

// The dotted name of an event's field, as its projection keeps it: one to AUTOMATION_LIMITS.fieldPathKeys keys of
// letters, digits and _ $ @ - (at most 64 each), never an object's own machinery.
const FIELD_KEY = /^[A-Za-z0-9_$@-]{1,64}$/;
const RESERVED_KEYS = new Set(["__proto__", "constructor", "prototype"]);
export const isFieldPath = (v: unknown): v is string => {
  if (typeof v !== "string" || v.length > AUTOMATION_LIMITS.fieldPathLength) return false;
  const keys = v.split(".");
  return keys.length <= AUTOMATION_LIMITS.fieldPathKeys && keys.every((k) => FIELD_KEY.test(k) && !RESERVED_KEYS.has(k));
};

// A template's field, as its input schema names it.
const TEMPLATE_FIELD = /^[A-Za-z][A-Za-z0-9_]{0,63}$/;

// A number as JSON writes it and the database keeps it: never one JSON writes with an exponent (smaller than 1e21 in size,
// and 0 or at least 0.000001), which the database would write out in full -- 1e300 is three hundred and one digits there.
// What an event's projection keeps of a number, and what a condition compares, is such a number.
export const isPlainNumber = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && !String(v).includes("e");
const PLAIN_NUMBER = "a number written without an exponent (smaller than 1e21 in size, and 0 or at least 0.000001)";

const isConditionValue = (v: unknown): v is ConditionValue => typeof v === "boolean" || isPlainNumber(v) || isText(v, AUTOMATION_LIMITS.conditionValueLength);
const NO_NULL = "null is not a value a condition compares: to ask that a field is missing or null, use exists: false";

// Why a condition's value is not one its operator takes (null: it is).
function conditionValueProblem(op: ConditionOp, v: unknown): string | null {
  const L = AUTOMATION_LIMITS;
  if (op === "exists") return v === undefined || typeof v === "boolean" ? null : "must be true or false for exists (absent: true)";
  if (v === null) return NO_NULL;
  if (op === "in") return Array.isArray(v) && v.length >= 1 && v.length <= L.conditionValues && v.every(isConditionValue) ? null : `must be a list of 1-${L.conditionValues} values for in (texts of at most ${L.conditionValueLength} characters, numbers written without an exponent, true or false)`;
  if (op === "gt" || op === "lt") return isPlainNumber(v) ? null : `must be a number for ${op}: ${PLAIN_NUMBER}`;
  if (op === "startsWith") return isText(v, L.conditionValueLength) && v.length > 0 ? null : `must be a text of 1-${L.conditionValueLength} characters for startsWith`;
  return isConditionValue(v) ? null : `must be one value for ${op}: a text of at most ${L.conditionValueLength} characters, ${PLAIN_NUMBER}, true or false`;
}

function conditionOf(at: string, v: Record<string, unknown>, errors: string[]): FieldCondition | null {
  const before = errors.length;
  errors.push(...unknownFields(v, ["field", "op", "value"]).map((e) => `${at}: ${e}`));
  if (!isFieldPath(v.field)) errors.push(`${at}.field must name a field of the event: 1-${AUTOMATION_LIMITS.fieldPathKeys} keys joined by dots (issue.labels.name)`);
  if (!(CONDITION_OPS as readonly unknown[]).includes(v.op)) {
    errors.push(`${at}.op must be one of ${CONDITION_OPS.join(", ")}`);
    return null;
  }
  const op = v.op as ConditionOp;
  const problem = conditionValueProblem(op, v.value);
  if (problem !== null) errors.push(`${at}.value ${problem}`);
  if (errors.length > before) return null;
  // In one form, so conditions that say the same are the same: exists says true or false, in names each value once.
  const value = op === "exists" ? ((v.value as boolean | undefined) ?? true) : op === "in" ? [...new Set(v.value as ConditionValue[])] : (v.value as ConditionValue);
  return { field: v.field as string, op, value };
}

const GROUP_SHAPE = "must be { all: [...] } or { any: [...] }";
const groupWord = (v: Record<string, unknown>): "all" | "any" | null => {
  const keys = Object.keys(v);
  return keys.length === 1 && (keys[0] === "all" || keys[0] === "any") && Array.isArray(v[keys[0]]) ? keys[0] : null;
};
const isGroupLike = (v: Record<string, unknown>): boolean => Object.hasOwn(v, "all") || Object.hasOwn(v, "any");

// A group and what it holds; `count` counts every condition and group under the top one.
function groupOf(at: string, v: unknown, depth: number, count: { n: number }, errors: string[]): ConditionGroup | null {
  const word = isRecord(v) ? groupWord(v) : null;
  if (word === null) {
    errors.push(`${at} ${GROUP_SHAPE}`);
    return null;
  }
  if (depth > AUTOMATION_LIMITS.conditionDepth) {
    errors.push(`${at}: groups nest at most ${AUTOMATION_LIMITS.conditionDepth} deep`);
    return null;
  }
  const nodes: ConditionNode[] = [];
  ((v as Record<string, unknown>)[word] as unknown[]).forEach((n, i) => {
    const here = `${at}.${word}[${i}]`;
    count.n += 1;
    if (!isRecord(n)) errors.push(`${here} must be a condition { field, op, value } or a group { all | any: [...] }`);
    const node = !isRecord(n) ? null : isGroupLike(n) ? groupOf(here, n, depth + 1, count, errors) : conditionOf(here, n, errors);
    if (node !== null) nodes.push(node);
  });
  return word === "all" ? { all: nodes } : { any: nodes };
}

// A rule's conditions (absent: none, { all: [] }): at most AUTOMATION_LIMITS.conditions conditions and groups, groups
// nested at most AUTOMATION_LIMITS.conditionDepth deep, each condition's value one its operator takes -- and all of them
// at most AUTOMATION_LIMITS.conditionsBytes as JSON.
export function checkConditions(v: unknown): Checked<ConditionGroup> {
  if (v === undefined || v === null) return { ok: true, value: { all: [] } };
  const L = AUTOMATION_LIMITS;
  const errors: string[] = [];
  const count = { n: 0 };
  const group = groupOf("conditions", v, 1, count, errors);
  if (count.n > L.conditions) errors.push(`conditions hold at most ${L.conditions} conditions and groups in all`);
  if (errors.length === 0 && utf8Length(JSON.stringify(group)) > L.conditionsBytes) errors.push(`conditions are at most ${L.conditionsBytes} bytes as JSON in all`);
  return checked(errors, () => group as ConditionGroup);
}

const isConstant = (v: unknown): v is string | number | boolean => typeof v === "boolean" || (typeof v === "number" && Number.isFinite(v)) || isText(v, AUTOMATION_LIMITS.constantLength);

// Where each field of the template's input comes from, by its name (sorted, so mappings that say the same are the same).
function inputMappingOf(v: unknown, errors: string[]): Record<string, InputSource> {
  const out: Record<string, InputSource> = {};
  if (v === undefined || v === null) return out;
  if (!isRecord(v) || Object.keys(v).length > TEMPLATE_LIMITS.fields) {
    errors.push(`document.input must map at most ${TEMPLATE_LIMITS.fields} of the template's fields, by name`);
    return out;
  }
  for (const field of Object.keys(v).sort()) {
    const src = v[field];
    if (!TEMPLATE_FIELD.test(field)) errors.push("document.input: a field's name is a letter, then letters, digits or underscores (at most 64)");
    else if (isRecord(src) && Object.keys(src).length === 1 && isFieldPath(src.from)) out[field] = { from: src.from };
    else if (isRecord(src) && Object.keys(src).length === 1 && Object.hasOwn(src, "value") && isConstant(src.value)) out[field] = { value: src.value };
    else errors.push(`document.input.${field} must be { from: <a field of the event> } or { value: <a text of at most ${AUTOMATION_LIMITS.constantLength} characters, a number, true or false> }`);
  }
  return out;
}

// Which reviews a rule is about, in one canonical form (`at`: what the answer calls it).
export function checkReviewTerms(v: unknown, at = "review"): Checked<ReviewTerms> {
  if (!isRecord(v)) return { ok: false, errors: [`${at} must be a JSON object`] };
  const L = AUTOMATION_LIMITS;
  const errors = unknownFields(v, ["repositoryIds", "waitHours", "baseBranches", "drafts", "forks", "commands", "run"]).map((e) => `${at}: ${e}`);
  if (!idList(v.repositoryIds, L.reviewRepositories)) errors.push(`${at}.repositoryIds must be 1-${L.reviewRepositories} of the company's repositories, by their ids`);
  if (!intIn(v.waitHours, L.reviewWaitHoursMin, L.reviewWaitHoursMax)) errors.push(`${at}.waitHours must be ${L.reviewWaitHoursMin}-${L.reviewWaitHoursMax}`);
  const branches = v.baseBranches ?? [];
  if (!Array.isArray(branches) || branches.length > L.reviewBranches || !branches.every(isBranchName)) errors.push(`${at}.baseBranches must be at most ${L.reviewBranches} names of branches`);
  for (const k of ["drafts", "forks", "commands"] as const) if (typeof (v[k] ?? false) !== "boolean") errors.push(`${at}.${k} must be true or false`);
  const run = runCeilingOf(v.run, at, errors);
  return checked(errors, () => ({
    repositoryIds: idSet(v.repositoryIds as string[]),
    waitHours: v.waitHours as number,
    baseBranches: [...new Set(branches as string[])].sort(),
    drafts: v.drafts === true,
    forks: v.forks === true,
    commands: v.commands === true,
    run,
  }));
}

function runCeilingOf(v: unknown, at: string, errors: string[]): RunCeiling {
  const { cpuMillis: cpu, memoryMiB: memory, timeoutMinutes: time } = RESOURCE_BOUNDS;
  const max = AUTOMATION_LIMITS.reviewMinutesMax;
  const run = isRecord(v) ? v : {};
  errors.push(...unknownFields(run, ["cpuMillis", "memoryMiB", "timeoutMinutes"]).map((e) => `${at}.run: ${e}`));
  if (!intIn(run.cpuMillis, cpu.min, cpu.max)) errors.push(`${at}.run.cpuMillis must be ${cpu.min}-${cpu.max}`);
  if (!intIn(run.memoryMiB, memory.min, memory.max)) errors.push(`${at}.run.memoryMiB must be ${memory.min}-${memory.max}`);
  if (!intIn(run.timeoutMinutes, time.min, max)) errors.push(`${at}.run.timeoutMinutes must be ${time.min}-${max}`);
  return { cpuMillis: run.cpuMillis as number, memoryMiB: run.memoryMiB as number, timeoutMinutes: run.timeoutMinutes as number };
}

// A rule about reviews takes that one event, and only such a rule takes it.
function reviewOf(v: unknown, types: unknown, errors: string[]): ReviewTerms | null {
  const takes = Array.isArray(types) && types.includes(REVIEW_EVENT_TYPE);
  if (v === undefined || v === null) {
    if (takes) errors.push(`document.review must say which reviews the rule is about: it takes ${REVIEW_EVENT_TYPE}`);
    return null;
  }
  if (!takes || !types.every((t) => t === REVIEW_EVENT_TYPE)) errors.push(`document.review is a rule's that takes ${REVIEW_EVENT_TYPE}, and nothing else`);
  const review = checkReviewTerms(v, "document.review");
  if (review.ok) return review.value;
  errors.push(...review.errors);
  return null;
}

// A rule's document, in one canonical form: two documents that say the same are the same revision.
export function checkTriggerRuleDocument(v: unknown): Checked<TriggerRuleDocument> {
  if (!isRecord(v)) return { ok: false, errors: ["document must be a JSON object"] };
  const L = AUTOMATION_LIMITS;
  const errors = unknownFields(v, ["sourceId", "eventTypes", "conditions", "templateId", "templateRevision", "input", "grantId", "cooldownSeconds", "review"]).map((e) => `document: ${e}`);
  if (!isWorkforceId(v.sourceId)) errors.push("document.sourceId must be an event source's id");
  const types = v.eventTypes;
  if (!Array.isArray(types) || types.length === 0 || types.length > L.ruleEventTypes || !types.every(isSourceEventType)) errors.push(`document.eventTypes must be 1-${L.ruleEventTypes} event types (a letter or digit, then letters, digits and . _ : - /)`);
  const conditions = checkConditions(v.conditions);
  if (!conditions.ok) errors.push(...conditions.errors.map((e) => `document.${e}`));
  if (!isWorkforceId(v.templateId)) errors.push("document.templateId must be a mission template's id");
  if (!intIn(v.templateRevision, 1, 2_147_483_647)) errors.push("document.templateRevision must be a revision of that template");
  const input = inputMappingOf(v.input, errors);
  if (!isWorkforceId(v.grantId)) errors.push("document.grantId must be an automation grant's id");
  const cooldown = v.cooldownSeconds ?? 0;
  if (!intIn(cooldown, 0, L.cooldownSecondsMax)) errors.push(`document.cooldownSeconds must be 0-${L.cooldownSecondsMax}`);
  const review = reviewOf(v.review, types, errors);
  return checked(errors, () => ({
    sourceId: v.sourceId as string,
    eventTypes: [...new Set(types as string[])].sort(),
    conditions: (conditions as { ok: true; value: ConditionGroup }).value,
    templateId: v.templateId as string,
    templateRevision: v.templateRevision as number,
    input,
    grantId: v.grantId as string,
    cooldownSeconds: cooldown as number,
    review,
  }));
}

// A rule's input against the template revision it names: every field it maps is one of that revision's, every field the
// revision requires is mapped, and a value the owner wrote is one its field takes. A field mapped from the event is held
// to its field when an event comes (the event may lack it, or say something the field does not take). Never repeats a
// value.
export function inputMappingProblems(schema: TemplateInputSchema, input: Record<string, InputSource>): string[] {
  const errors: string[] = [];
  const names = Object.keys(schema.properties);
  const unknown = Object.keys(input).filter((k) => !Object.hasOwn(schema.properties, k));
  if (unknown.length > 0) errors.push(`document.input: the template revision takes no ${unknown.slice(0, 5).join(", ")} (it takes ${names.join(", ") || "no fields"})`);
  const missing = schema.required.filter((k) => !Object.hasOwn(input, k));
  if (missing.length > 0) errors.push(`document.input must give the template revision's required ${missing.slice(0, 5).join(", ")}`);
  const constants: Record<string, unknown> = {};
  const properties: TemplateInputSchema["properties"] = {};
  for (const [name, src] of Object.entries(input)) {
    if (!("value" in src) || !Object.hasOwn(schema.properties, name)) continue;
    constants[name] = src.value;
    properties[name] = schema.properties[name] as TemplateInputSchema["properties"][string];
  }
  const fit = checkTemplateInput({ type: "object", properties, required: [], additionalProperties: false }, constants);
  if (!fit.ok) errors.push(...fit.errors.map((e) => `document.input: ${e}`));
  return errors;
}

export function checkCreateTriggerRule(body: unknown): Checked<CreateTriggerRuleRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "state", "document"]);
  const { name, description } = nameAndDescription(body, errors, true);
  const state = body.state ?? "disabled";
  if (state !== "enabled" && state !== "disabled") errors.push("state must be enabled or disabled");
  const document = checkTriggerRuleDocument(body.document);
  if (!document.ok) errors.push(...document.errors);
  return checked(errors, () => ({ name: name as string, description: description as string, state: state as "enabled" | "disabled", document: (document as { ok: true; value: TriggerRuleDocument }).value }));
}

export function checkUpdateTriggerRule(body: unknown): Checked<UpdateTriggerRuleRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "state", "document"]);
  const { name, description } = nameAndDescription(body, errors, false);
  if (body.state !== undefined && !(TRIGGER_RULE_STATES as readonly unknown[]).includes(body.state)) errors.push(`state must be one of ${TRIGGER_RULE_STATES.join(", ")}`);
  const document = body.document === undefined ? undefined : checkTriggerRuleDocument(body.document);
  if (document !== undefined && !document.ok) errors.push(...document.errors);
  if (name === undefined && description === undefined && body.state === undefined && document === undefined) errors.push("send a name, a description, a state or a document to change");
  return checked(errors, () => ({
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(body.state !== undefined ? { state: body.state as TriggerRuleState } : {}),
    ...(document !== undefined && document.ok ? { document: document.value } : {}),
  }));
}

export function checkSimulateRule(body: unknown): Checked<SimulateRuleRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["document", "event"]);
  const document = checkTriggerRuleDocument(body.document);
  if (!document.ok) errors.push(...document.errors);
  const e = body.event;
  let event: SimulateRuleRequest["event"] | null = null;
  if (isRecord(e) && Object.keys(e).length === 1 && isWorkforceId(e.id)) event = { id: e.id };
  else if (isRecord(e) && Object.keys(e).length === 2 && isSourceEventType(e.type) && isRecord(e.payload)) event = { type: e.type, payload: e.payload };
  else errors.push("event must be { id: <a recorded event's id> } or { type: <an event type>, payload: <a JSON object> }");
  return checked(errors, () => ({ document: (document as { ok: true; value: TriggerRuleDocument }).value, event: event as SimulateRuleRequest["event"] }));
}

// ---- automation grants: checks -------------------------------------------------------------------------------------

const LIMIT_NAMES = ["missionsPerHour", "missionsPerDay", "openMissions"] as const;

// `at`: what the answer calls them.
export function grantLimitsOf(v: unknown, errors: string[], at = "scope.limits"): AutomationGrantLimits {
  const out: AutomationGrantLimits = { missionsPerHour: null, missionsPerDay: null, openMissions: null };
  if (v === undefined || v === null) return out;
  if (!isRecord(v)) {
    errors.push(`${at} must be an object`);
    return out;
  }
  errors.push(...unknownFields(v, LIMIT_NAMES).map((e) => `${at}: ${e}`));
  const L = AUTOMATION_LIMITS;
  const max: Record<keyof AutomationGrantLimits, number> = { missionsPerHour: L.missionsPerHourMax, missionsPerDay: L.missionsPerDayMax, openMissions: L.openMissionsMax };
  for (const k of LIMIT_NAMES) {
    const n = v[k];
    if (n === undefined || n === null) continue;
    if (intIn(n, 1, max[k])) out[k] = n;
    else errors.push(`${at}.${k} must be 1-${max[k]}, or null for no limit`);
  }
  return out;
}

const idList = (v: unknown, max: number): v is string[] => Array.isArray(v) && v.length >= 1 && v.length <= max && v.every(isWorkforceId);
// Sorted and once each: two scopes that say the same are the same.
const idSet = (ids: string[]): string[] => [...new Set(ids)].sort();

export function checkAutomationGrantScope(v: unknown): Checked<AutomationGrantScope> {
  if (!isRecord(v)) return { ok: false, errors: ["scope must be a JSON object"] };
  const L = AUTOMATION_LIMITS;
  const errors = unknownFields(v, ["sourceIds", "templateIds", "departmentIds", "limits"]).map((e) => `scope: ${e}`);
  if (!idList(v.sourceIds, L.grantSources)) errors.push(`scope.sourceIds must be 1-${L.grantSources} event sources' ids`);
  if (!idList(v.templateIds, L.grantTemplates)) errors.push(`scope.templateIds must be 1-${L.grantTemplates} mission templates' ids`);
  if (!idList(v.departmentIds, L.grantDepartments)) errors.push(`scope.departmentIds must be 1-${L.grantDepartments} departments' ids`);
  const limits = grantLimitsOf(v.limits, errors);
  return checked(errors, () => ({ sourceIds: idSet(v.sourceIds as string[]), templateIds: idSet(v.templateIds as string[]), departmentIds: idSet(v.departmentIds as string[]), limits }));
}

const daysOf = (v: unknown, errors: string[]): number | null | undefined => {
  if (v === undefined || v === null) return v;
  if (intIn(v, 1, AUTOMATION_LIMITS.grantDaysMax)) return v;
  errors.push(`expiresInDays must be 1-${AUTOMATION_LIMITS.grantDaysMax}, or null for a grant that does not expire`);
  return undefined;
};

export function checkCreateAutomationGrant(body: unknown): Checked<CreateAutomationGrantRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "scope", "expiresInDays"]);
  const { name, description } = nameAndDescription(body, errors, true);
  const scope = checkAutomationGrantScope(body.scope);
  if (!scope.ok) errors.push(...scope.errors);
  const days = daysOf(body.expiresInDays, errors);
  return checked(errors, () => ({ name: name as string, description: description as string, scope: (scope as { ok: true; value: AutomationGrantScope }).value, expiresInDays: days ?? null }));
}

export function checkUpdateAutomationGrant(body: unknown): Checked<UpdateAutomationGrantRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["name", "description", "scope", "expiresInDays"]);
  const { name, description } = nameAndDescription(body, errors, false);
  const scope = body.scope === undefined ? undefined : checkAutomationGrantScope(body.scope);
  if (scope !== undefined && !scope.ok) errors.push(...scope.errors);
  const days = body.expiresInDays === undefined ? undefined : daysOf(body.expiresInDays, errors);
  if (name === undefined && description === undefined && scope === undefined && body.expiresInDays === undefined) errors.push("send a name, a description, a scope or expiresInDays to change");
  return checked(errors, () => ({
    ...(name !== undefined ? { name } : {}),
    ...(description !== undefined ? { description } : {}),
    ...(scope !== undefined && scope.ok ? { scope: scope.value } : {}),
    ...(days !== undefined ? { expiresInDays: days } : {}),
  }));
}

export function checkRevokeAutomationGrant(body: unknown): Checked<RevokeAutomationGrantRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["reason"]);
  const reason = line(body.reason, AUTOMATION_LIMITS.reasonLength);
  if (reason === null) errors.push(`reason must be 1-${AUTOMATION_LIMITS.reasonLength} printable characters: why it is revoked`);
  return checked(errors, () => ({ reason: reason as string }));
}
