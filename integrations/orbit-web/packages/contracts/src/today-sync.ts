// READING THE SOURCES (Orbit Web 0.9.0, ADR 0067, F2): what a reading of a connection is, how far it came and what became
// of it at each source -- and what a source would bring, looked at before it is chosen.
//
// A reading (a RUN) is one connection's: the sources it reads are asked in turn with that person's own sign-in. It reads
// what is due and what a person asked for, and one that cannot be read says so beside the others, which go on.
import type { TodayDue } from "./today-items.js";
import { PROVIDER_OF_SOURCE, TODAY_SOURCE_KINDS, type TodayItemKind, type TodayProvider, type TodayReason, type TodaySourceKind, type TodaySourceReading, type TodaySyncReason, type TodaySyncState } from "./today.js";
import { SCOPE_KEY, TODAY_SOURCE_LIMITS, type TodayScopeRef, type TodayScopeView, type TodaySourceView, type TodayTrouble } from "./today-sources.js";
import type { Checked } from "./validate.js";
import { isWorkforceId } from "./workforce.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(body).filter((k) => !allowed.includes(k)).map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });

// The runs that are not over.
export const TODAY_SYNC_LIVE: readonly TodaySyncState[] = ["queued", "running"];

// Of each stream of a scope that is not chosen yet, how much a look at it shows.
export const TODAY_PREVIEW_ITEMS = 20;

export interface TodaySyncSourceView {
  sourceId: string;
  // What a person calls it, as it is named now.
  title: string;
  state: TodaySourceReading;
  startedAt: string | null;
  finishedAt: string | null;
  // Pages asked for, objects of the person's seen on them, and how many of those were new or had changed.
  pages: number;
  seen: number;
  changed: number;
  trouble: TodayTrouble | null;
}

export interface TodaySyncRunView {
  id: string;
  connectionId: string;
  provider: TodayProvider;
  reason: TodaySyncReason;
  state: TodaySyncState;
  requestedBy: string;
  requestedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  // The requests made of the provider, and how often the run was taken up again after it was cut short.
  providerCalls: number;
  retries: number;
  // What stopped the run itself, when it was not one source's trouble.
  trouble: TodayTrouble | null;
  sources: TodaySyncSourceView[];
}

export interface TodaySyncRunPage {
  runs: TodaySyncRunView[];
  nextCursor: string | null;
  asOf: string;
}

// A person's request to read now: every connection of the account, one, or some of its sources.
export interface AskTodaySync {
  connectionId: string | null;
  sourceIds: string[] | null;
}

export function checkAskTodaySync(body: unknown): Checked<AskTodaySync> {
  const b = body ?? {};
  if (!isRecord(b)) return { ok: false, errors: ["the body must be a JSON object"] };
  const errors = unknownFields(b, ["connectionId", "sourceIds"]);
  const { connectionId = null, sourceIds = null } = b;
  if (connectionId !== null && !isWorkforceId(connectionId)) errors.push("connectionId must be a connection's id");
  const max = TODAY_SOURCE_LIMITS.sources;
  if (sourceIds !== null && (!Array.isArray(sourceIds) || sourceIds.length === 0 || sourceIds.length > max || !sourceIds.every(isWorkforceId))) errors.push(`sourceIds must list 1 to ${max} sources' ids`);
  return checked(errors, () => ({ connectionId: connectionId as string | null, sourceIds: sourceIds === null ? null : [...new Set(sourceIds as string[])] }));
}

// What a request came to: the runs that read what was asked (one that was under way already takes it along), and the
// connections nothing is read of now, each with why.
export interface TodaySyncAccepted {
  runs: TodaySyncRunView[];
  refused: { connectionId: string; provider: TodayProvider; code: string; message: string }[];
}

// One source tried again: as it is now -- one whose access had been lost is read again when the provider gives it back --
// and the run that reads it.
export interface TodaySourceRetried {
  source: TodaySourceView;
  run: TodaySyncRunView;
}

// ---- a look at a scope before it is chosen ----------------------------------------------------------------------------

export interface TodayPreviewItem {
  kind: TodayItemKind;
  // What the provider calls it: #12, !34.
  label: string;
  title: string;
  // Its page there.
  url: string;
  reason: TodayReason;
  // The provider's own word for its state.
  state: string;
  author: string | null;
  due: TodayDue | null;
}

export interface TodayScopePreview {
  scope: TodayScopeView;
  // What is the person's there now, by the first page of each thing Today would read. Nothing of it is kept.
  items: TodayPreviewItem[];
  // Whether there is more than was looked at.
  more: boolean;
  asOf: string;
}

const isKind = (v: unknown): v is TodaySourceKind => typeof v === "string" && (TODAY_SOURCE_KINDS as readonly string[]).includes(v);

// Not a channel: a look at one would read what people wrote there before anybody chose to.
const LOOKED_AT = TODAY_SOURCE_KINDS.filter((k) => PROVIDER_OF_SOURCE[k] !== "microsoft_teams");

// The scope a look is asked for, as a query names it.
export function checkPreviewScope(q: Record<string, unknown>): Checked<TodayScopeRef> {
  const errors: string[] = [];
  const word = (name: string, max: number, needed: boolean): string | null => {
    const v = q[name];
    if ((v === undefined || v === "") && !needed) return null;
    if (typeof v === "string" && v.trim() !== "" && v.length <= max) return v.trim();
    errors.push(`${name} must be 1 to ${max} characters`);
    return null;
  };
  if (!isKind(q.kind) || PROVIDER_OF_SOURCE[q.kind] === "microsoft_teams") errors.push(`kind must be one of ${LOOKED_AT.join(", ")}`);
  const organization = word("organization", 120, true);
  const name = word("name", 200, true);
  const project = word("project", 200, q.kind === "azure_repository");
  const scopeKey = word("scopeKey", 200, false);
  if (scopeKey !== null && !SCOPE_KEY.test(scopeKey)) errors.push("scopeKey is not one");
  return checked(errors, () => ({ kind: q.kind as TodaySourceKind, organization: organization as string, project: q.kind === "azure_repository" ? project : null, name: name as string, scopeKey }));
}
