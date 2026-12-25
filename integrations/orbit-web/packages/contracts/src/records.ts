// CORPORATE AND DEPARTMENT RECORDS (Orbit Web 0.8.2, operational hardening P10): accepted work kept by the company.
//
// A RECORD is one accepted hand-in kept in one scope -- the COMPANY's (the owner accepted a mission's final result, whoever
// produced it and wherever the mission came from) or a DEPARTMENT's (its manager accepted a part one of its members
// produced, the CEO accepted the integrated result its manager handed in, or the owner accepted a root it produced). It
// names the hand-in it was made from (id, revision, digest) and the files it holds (each the artifact's id, name, size and
// SHA-256): the bytes stay where the hand-in keeps them, never copied, and are never deleted while a record names them.
//
// Who keeps a record is the company -- never the employee who holds the CEO's or a manager's appointment: replacing them
// changes no record. An employee's desk stays the employee's: no record reads a desk, and no record is shared into one.
//
// Acceptance and publication are two facts: a record exists from its acceptance (`acceptedAt`), and is PUBLISHED once
// every file it names was read back and verified against its hash (`publication.publishedAt`). A publication that cannot
// end is retried, then said in Needs me; the accepted hand-in is never touched by it.
import type { Checked } from "./validate.js";
import { isWorkforceId, type MissionOriginKind } from "./workforce.js";

export const RECORD_SCOPES = ["company", "department"] as const;
export type RecordScope = (typeof RECORD_SCOPES)[number];

// Who accepted the hand-in a record keeps: the company's owner (a person), the CEO in office (an integrated result of a
// department its manager handed in), a department's manager in office (a part one of its members handed in).
export const RECORD_ACCEPTORS = ["owner", "ceo", "manager"] as const;
export type RecordAcceptor = (typeof RECORD_ACCEPTORS)[number];

export const RECORD_PUBLICATION_STATES = ["pending", "published", "failed"] as const;
export type RecordPublicationState = (typeof RECORD_PUBLICATION_STATES)[number];

// `internal`: anyone the company lets read its records, the AI CEO included (its answers may cite it). `restricted`: people
// only -- never handed to an AI employee or the CEO.
export const RECORD_CLASSIFICATIONS = ["internal", "restricted"] as const;
export type RecordClassification = (typeof RECORD_CLASSIFICATIONS)[number];

// How long the company says it keeps a record: for good, or until a date it may review it after. Orbit Web never deletes
// a record by itself, whatever its retention says.
export const RECORD_RETENTIONS = ["permanent", "until"] as const;
export type RecordRetention = (typeof RECORD_RETENTIONS)[number];

export const RECORD_LIMITS = {
  title: 300,
  // The text a record keeps of its files to be searched and quoted: bounded per file and in all.
  excerptPerFile: 2000,
  excerpt: 8000,
  summary: 20000,
  query: 200,
  page: 50,
  pageMax: 100,
  versions: 20,
} as const;

export const isRecordScope = (v: unknown): v is RecordScope => (RECORD_SCOPES as readonly unknown[]).includes(v);
export const isRecordClassification = (v: unknown): v is RecordClassification => (RECORD_CLASSIFICATIONS as readonly unknown[]).includes(v);
export const isRecordPublicationState = (v: unknown): v is RecordPublicationState => (RECORD_PUBLICATION_STATES as readonly unknown[]).includes(v);

export interface RecordFile {
  id: string;
  artifactId: string;
  name: string;
  kind: "deliverable" | "attachment";
  mediaType: string;
  size: number;
  sha256: string;
  // When its bytes were last read back and matched their hash (null: not yet).
  verifiedAt: string | null;
}

export interface RecordPublication {
  state: RecordPublicationState;
  attempts: number;
  lastError: string | null;
  publishedAt: string | null;
}

export interface RecordPerson {
  employeeId: string | null;
  name: string | null;
  departmentId: string | null;
  departmentName: string | null;
}

export interface RecordSummary {
  id: string;
  scope: RecordScope;
  departmentId: string | null;
  departmentName: string | null;
  title: string;
  missionId: string;
  missionTitle: string;
  assignmentId: string;
  unitKey: string | null;
  handoff: { id: string; revision: number; digest: string };
  producedBy: RecordPerson;
  acceptedBy: { label: string; kind: RecordAcceptor; employeeId: string | null; name: string | null };
  acceptedAt: string;
  origin: { kind: MissionOriginKind; templateId: string | null; scheduleId: string | null };
  seriesKey: string;
  classification: RecordClassification;
  retention: { kind: RecordRetention; until: string | null };
  publication: RecordPublication;
  fileCount: number;
  size: number;
  version: number;
}

export interface RecordVersion {
  id: string;
  acceptedAt: string;
  handoffRevision: number;
  missionId: string;
  missionTitle: string;
  publication: RecordPublicationState;
}

export interface RecordDetail extends RecordSummary {
  summary: string;
  excerpt: string | null;
  files: RecordFile[];
  // The other records of its series (a template's or a schedule's results over time, or a mission's), newest first.
  versions: RecordVersion[];
}

export interface RecordCounts {
  company: number;
  department: number;
  pending: number;
  failed: number;
  byDepartment: { departmentId: string; departmentName: string; count: number; latestAt: string | null }[];
}

export interface RecordList {
  records: RecordSummary[];
  nextCursor: string | null;
  counts: RecordCounts;
}

export interface RecordQuery {
  scope: RecordScope | null;
  departmentId: string | null;
  missionId: string | null;
  origin: MissionOriginKind | null;
  publication: RecordPublicationState | null;
  from: string | null;
  to: string | null;
  q: string | null;
}

export interface UpdateRecordRequest {
  classification?: RecordClassification;
  retention?: { kind: RecordRetention; until: string | null };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["the body must be a JSON object"] };
const unknownFields = (body: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(body)
    .filter((k) => !allowed.includes(k))
    .map((k) => `${k} is not a field of this request`);
const checked = <T>(errors: string[], value: () => T): Checked<T> => (errors.length > 0 ? { ok: false, errors } : { ok: true, value: value() });
const instant = (v: unknown): string | null => {
  if (typeof v !== "string" || v.length === 0 || v.length > 40) return null;
  const t = Date.parse(v);
  return Number.isNaN(t) ? null : new Date(t).toISOString();
};
const ORIGINS: readonly string[] = ["person", "schedule", "ceo_chat", "enterprise", "trigger", "objective"];

// A list's filters, as the query string says them. A filter in no shape it takes is refused; an empty one is absent.
export function checkRecordQuery(q: Record<string, unknown>): Checked<RecordQuery> {
  const errors: string[] = [];
  const text = (k: string): string | null => (q[k] === undefined || q[k] === null || q[k] === "" ? null : String(q[k]));
  const scope = text("scope");
  if (scope !== null && !isRecordScope(scope)) errors.push(`scope must be one of ${RECORD_SCOPES.join(", ")}`);
  const id = (k: string): string | null => {
    const v = text(k);
    if (v !== null && !isWorkforceId(v)) errors.push(`${k} must be an id`);
    return v;
  };
  const departmentId = id("departmentId");
  const missionId = id("missionId");
  const origin = text("origin");
  if (origin !== null && !ORIGINS.includes(origin)) errors.push(`origin must be one of ${ORIGINS.join(", ")}`);
  const publication = text("publication");
  if (publication !== null && !isRecordPublicationState(publication)) errors.push(`publication must be one of ${RECORD_PUBLICATION_STATES.join(", ")}`);
  const when = (k: string): string | null => {
    const v = text(k);
    if (v === null) return null;
    const t = instant(v);
    if (t === null) errors.push(`${k} must be a date or a time`);
    return t;
  };
  const from = when("from");
  const to = when("to");
  const words = text("q");
  if (words !== null && words.trim().length > RECORD_LIMITS.query) errors.push(`q must be at most ${RECORD_LIMITS.query} characters`);
  return checked(errors, () => ({
    scope: scope as RecordScope | null,
    departmentId,
    missionId,
    origin: origin as MissionOriginKind | null,
    publication: publication as RecordPublicationState | null,
    from,
    to,
    q: words === null || words.trim() === "" ? null : words.trim(),
  }));
}

// What a person may change of a record: its classification and its retention -- never what it keeps or who accepted it.
export function checkUpdateRecord(body: unknown): Checked<UpdateRecordRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["classification", "retention"]);
  const out: UpdateRecordRequest = {};
  if (body.classification !== undefined) {
    if (isRecordClassification(body.classification)) out.classification = body.classification;
    else errors.push(`classification must be one of ${RECORD_CLASSIFICATIONS.join(", ")}`);
  }
  if (body.retention !== undefined) {
    const r = body.retention;
    if (!isRecord(r) || (r.kind !== "permanent" && r.kind !== "until")) errors.push("retention must be { kind: permanent } or { kind: until, until: <date> }");
    else if (r.kind === "permanent") {
      if (r.until !== undefined && r.until !== null) errors.push("a permanent retention names no date");
      else out.retention = { kind: "permanent", until: null };
    } else {
      const until = instant(r.until);
      if (until === null) errors.push("retention.until must be a date");
      else out.retention = { kind: "until", until };
    }
  }
  if (Object.keys(out).length === 0 && errors.length === 0) errors.push("name a classification or a retention to change");
  return checked(errors, () => out);
}
