// THE COMPANY'S RECORDS in PostgreSQL (records.documents, records.files): what an acceptance is read as, a record made
// once, its publication moved, and the pages a person reads. Every read and write names the account.
import { randomUUID } from "node:crypto";
import { Inject, Injectable } from "@nestjs/common";
import type { MissionOriginKind, RecordAcceptor, RecordClassification, RecordCounts, RecordDetail, RecordFile, RecordPublicationState, RecordQuery, RecordRetention, RecordScope, RecordSummary, RecordVersion } from "@orbit-web/contracts";
import { RECORD_LIMITS } from "@orbit-web/contracts";
import { notDeleting } from "../../../infra/db/company-fence.js";
import { Db, type Param, type Row } from "../../../infra/db/db.js";
import type { AcceptanceFacts, PlannedRecord } from "../domain/records.js";

const s = (v: unknown): string => String(v);
const iso = (v: unknown): string => (v instanceof Date ? v.toISOString() : String(v));
const maybe = (v: unknown): string | null => (v === null || v === undefined ? null : v instanceof Date ? v.toISOString() : String(v));

// A hand-in as an acceptance of it is read: the mission, the assignment, the hand-in and its files, and who produced it.
export interface AcceptedHandIn {
  missionId: string;
  missionTitle: string;
  origin: { kind: MissionOriginKind; templateId: string | null; scheduleId: string | null };
  assignmentId: string;
  unitKey: string | null;
  handoff: { id: string; revision: number; digest: string; summary: string; acceptedAt: string; acceptedBy: string };
  facts: AcceptanceFacts;
  files: { artifactId: string; name: string; kind: "deliverable" | "attachment"; mediaType: string; size: number; sha256: string }[];
}

// (0.8.2) A record as CEO Chat is given it (forCeo).
export interface CeoRecordRow {
  id: string;
  title: string;
  scope: RecordScope;
  departmentName: string | null;
  missionTitle: string;
  producer: string;
  acceptedAt: string;
  text: string;
}

// A record as its publication reads it.
export interface PublishingRecord {
  id: string;
  missionId: string;
  publication: RecordPublicationState;
  files: { id: string; name: string; mediaType: string; size: number; sha256: string }[];
}

const SUMMARY_COLUMNS = `d.id, d.scope, d.department_id, dd.name AS department_name, d.title, d.mission_id, m.title AS mission_title, d.assignment_id, a.unit_key,
  d.handoff_id, d.handoff_revision, d.handoff_digest, d.producer_employee_id, pe.name AS producer_name, d.producer_department_id, pd.name AS producer_department_name,
  d.accepted_by, d.accepted_by_kind, d.accepted_by_employee_id, ae.name AS acceptor_name, d.accepted_at, d.origin_kind, d.template_id, d.schedule_id, d.series_key,
  d.classification, d.retention, d.retain_until, d.publication, d.attempts, d.last_error, d.published_at, d.version,
  (SELECT count(*) FROM records.files f WHERE f.account_id = d.account_id AND f.document_id = d.id) AS file_count,
  (SELECT coalesce(sum(f.size), 0) FROM records.files f WHERE f.account_id = d.account_id AND f.document_id = d.id) AS total_size`;

const SUMMARY_FROM = `FROM records.documents d
  JOIN workforce.missions m ON m.account_id = d.account_id AND m.id = d.mission_id
  JOIN workforce.assignments a ON a.account_id = d.account_id AND a.id = d.assignment_id
  JOIN workforce.employees pe ON pe.account_id = d.account_id AND pe.id = d.producer_employee_id
  LEFT JOIN workforce.departments dd ON dd.account_id = d.account_id AND dd.id = d.department_id
  LEFT JOIN workforce.departments pd ON pd.account_id = d.account_id AND pd.id = d.producer_department_id
  LEFT JOIN workforce.employees ae ON ae.account_id = d.account_id AND ae.id = d.accepted_by_employee_id`;

const summaryOf = (r: Row): RecordSummary => ({
  id: s(r.id),
  scope: s(r.scope) as RecordScope,
  departmentId: maybe(r.department_id),
  departmentName: maybe(r.department_name),
  title: s(r.title),
  missionId: s(r.mission_id),
  missionTitle: s(r.mission_title),
  assignmentId: s(r.assignment_id),
  unitKey: maybe(r.unit_key),
  handoff: { id: s(r.handoff_id), revision: Number(r.handoff_revision), digest: s(r.handoff_digest) },
  producedBy: { employeeId: s(r.producer_employee_id), name: maybe(r.producer_name), departmentId: maybe(r.producer_department_id), departmentName: maybe(r.producer_department_name) },
  acceptedBy: { label: s(r.accepted_by), kind: s(r.accepted_by_kind) as RecordAcceptor, employeeId: maybe(r.accepted_by_employee_id), name: maybe(r.acceptor_name) },
  acceptedAt: iso(r.accepted_at),
  origin: { kind: s(r.origin_kind) as MissionOriginKind, templateId: maybe(r.template_id), scheduleId: maybe(r.schedule_id) },
  seriesKey: s(r.series_key),
  classification: s(r.classification) as RecordClassification,
  retention: { kind: s(r.retention) as RecordRetention, until: maybe(r.retain_until) },
  publication: { state: s(r.publication) as RecordPublicationState, attempts: Number(r.attempts), lastError: maybe(r.last_error), publishedAt: maybe(r.published_at) },
  fileCount: Number(r.file_count),
  size: Number(r.total_size),
  version: Number(r.version),
});

const fileOf = (r: Row): RecordFile => ({
  id: s(r.id),
  artifactId: s(r.artifact_id),
  name: s(r.name),
  kind: s(r.kind) as RecordFile["kind"],
  mediaType: s(r.media_type),
  size: Number(r.size),
  sha256: s(r.sha256),
  verifiedAt: maybe(r.verified_at),
});

@Injectable()
export class RecordsRepository {
  constructor(@Inject(Db) private readonly db: Db) {}

  // ---- an acceptance ---------------------------------------------------------------------------------------------------

  // The mission's final result the owner accepted (null: the hand-in is not the mission's accepted root hand-in).
  async finalHandIn(orbitId: string, missionId: string, handoffId: string): Promise<AcceptedHandIn | null> {
    const r = await this.db.one(
      `SELECT a.id AS assignment_id FROM workforce.assignments a
         JOIN workforce.handoffs h ON h.account_id = a.account_id AND h.assignment_id = a.id AND h.status = 'accepted'
        WHERE a.account_id = $1 AND a.mission_id = $2 AND a.parent_id IS NULL AND h.id = $3`,
      [orbitId, missionId, handoffId],
    );
    return r === null ? null : this.handIn(orbitId, s(r.assignment_id), handoffId);
  }

  // A part its lead accepted at this revision (null: not a part, or not accepted at it).
  async acceptedPart(orbitId: string, assignmentId: string, revision: number): Promise<AcceptedHandIn | null> {
    const r = await this.db.one(
      `SELECT h.id FROM workforce.assignments a
         JOIN workforce.handoffs h ON h.account_id = a.account_id AND h.assignment_id = a.id AND h.status = 'accepted' AND h.revision = $3
        WHERE a.account_id = $1 AND a.id = $2 AND a.parent_id IS NOT NULL`,
      [orbitId, assignmentId, revision],
    );
    return r === null ? null : this.handIn(orbitId, assignmentId, s(r.id));
  }

  private async handIn(orbitId: string, assignmentId: string, handoffId: string): Promise<AcceptedHandIn | null> {
    const r = await this.db.one(
      `SELECT m.id AS mission_id, m.title AS mission_title, m.origin_kind, m.template_id, m.schedule_id, m.occurrence_id,
              a.id AS assignment_id, a.parent_id, a.unit_key, a.employee_id, p.employee_id AS lead_id,
              h.id AS handoff_id, h.revision, h.digest, h.summary, h.review ->> 'at' AS accepted_at, h.review ->> 'by' AS accepted_by,
              pe.department_id AS producer_department,
              (SELECT x.department_id FROM workforce.appointments x WHERE x.account_id = a.account_id AND x.employee_id = a.employee_id AND x.role = 'manager' AND x.state = 'active') AS producer_manages,
              (SELECT x.department_id FROM workforce.appointments x WHERE x.account_id = a.account_id AND x.employee_id = p.employee_id AND x.role = 'manager' AND x.state = 'active') AS lead_manages,
              EXISTS (SELECT 1 FROM workforce.appointments x WHERE x.account_id = a.account_id AND x.employee_id = p.employee_id AND x.role = 'ceo' AND x.state = 'active') AS lead_is_ceo
         FROM workforce.assignments a
         JOIN workforce.missions m ON m.account_id = a.account_id AND m.id = a.mission_id
         JOIN workforce.handoffs h ON h.account_id = a.account_id AND h.assignment_id = a.id AND h.id = $3
         JOIN workforce.employees pe ON pe.account_id = a.account_id AND pe.id = a.employee_id
         LEFT JOIN workforce.assignments p ON p.account_id = a.account_id AND p.id = a.parent_id
        WHERE a.account_id = $1 AND a.id = $2`,
      [orbitId, assignmentId, handoffId],
    );
    if (r === null) return null;
    const files = await this.db.query("SELECT id, name, kind, media_type, size, sha256 FROM workforce.artifacts WHERE account_id = $1 AND handoff_id = $2 ORDER BY name, id", [orbitId, handoffId]);
    const final = r.parent_id === null;
    return {
      missionId: s(r.mission_id),
      missionTitle: s(r.mission_title),
      // A mission made before missions said where they came from reads as a schedule's when an occurrence made it.
      origin: { kind: (maybe(r.origin_kind) ?? (r.occurrence_id === null ? "person" : "schedule")) as MissionOriginKind, templateId: maybe(r.template_id), scheduleId: maybe(r.schedule_id) },
      assignmentId: s(r.assignment_id),
      unitKey: maybe(r.unit_key),
      handoff: { id: s(r.handoff_id), revision: Number(r.revision), digest: s(r.digest), summary: s(r.summary), acceptedAt: maybe(r.accepted_at) ?? new Date().toISOString(), acceptedBy: maybe(r.accepted_by) ?? "unknown" },
      facts: {
        final,
        producer: { employeeId: s(r.employee_id), departmentId: maybe(r.producer_department), managesDepartmentId: maybe(r.producer_manages) },
        lead: final || r.lead_id === null ? null : { employeeId: s(r.lead_id), isCeo: r.lead_is_ceo === true, managesDepartmentId: maybe(r.lead_manages) },
      },
      files: files.map((f) => ({ artifactId: s(f.id), name: s(f.name), kind: s(f.kind) as "deliverable" | "attachment", mediaType: s(f.media_type), size: Number(f.size), sha256: s(f.sha256) })),
    };
  }

  // A record made of one acceptance in one scope, with its files -- once: the same acceptance told again makes nothing
  // (null). The caller holds the transaction.
  async make(orbitId: string, h: AcceptedHandIn, p: PlannedRecord, o: { title: string; seriesKey: string; acceptedBy: string; at: string }): Promise<string | null> {
    const id = randomUUID();
    const made = await this.db.one(
      `INSERT INTO records.documents (id, account_id, scope, department_id, mission_id, assignment_id, handoff_id, handoff_revision, handoff_digest, title, summary, file_names,
          producer_employee_id, producer_department_id, accepted_by, accepted_by_kind, accepted_by_employee_id, accepted_at, origin_kind, template_id, schedule_id, series_key,
          created_at, updated_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $23)
       ON CONFLICT DO NOTHING RETURNING id`,
      [
        id,
        orbitId,
        p.scope,
        p.departmentId,
        h.missionId,
        h.assignmentId,
        h.handoff.id,
        h.handoff.revision,
        h.handoff.digest,
        o.title,
        h.handoff.summary.slice(0, RECORD_LIMITS.summary),
        h.files.map((f) => f.name).join(" ").slice(0, 4000),
        h.facts.producer.employeeId,
        h.facts.producer.departmentId,
        o.acceptedBy,
        p.acceptedByKind,
        p.acceptedByEmployeeId,
        h.handoff.acceptedAt,
        h.origin.kind,
        h.origin.templateId,
        h.origin.scheduleId,
        o.seriesKey,
        o.at,
      ],
    );
    if (made === null) return null;
    for (const f of h.files) {
      await this.db.query("INSERT INTO records.files (id, account_id, document_id, artifact_id, name, kind, media_type, size, sha256) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)", [randomUUID(), orbitId, id, f.artifactId, f.name, f.kind, f.mediaType, f.size, f.sha256]);
    }
    return id;
  }

  // ---- publication -----------------------------------------------------------------------------------------------------

  async forPublication(orbitId: string, id: string): Promise<PublishingRecord | null> {
    const d = await this.db.one("SELECT id, mission_id, publication FROM records.documents WHERE account_id = $1 AND id = $2", [orbitId, id]);
    if (d === null) return null;
    const files = await this.db.query("SELECT id, name, media_type, size, sha256 FROM records.files WHERE account_id = $1 AND document_id = $2 ORDER BY name, id", [orbitId, id]);
    return { id: s(d.id), missionId: s(d.mission_id), publication: s(d.publication) as RecordPublicationState, files: files.map((f) => ({ id: s(f.id), name: s(f.name), mediaType: s(f.media_type), size: Number(f.size), sha256: s(f.sha256) })) };
  }

  // Published: every file read back and verified. Only a record not published yet moves (a straggler changes nothing).
  async published(orbitId: string, id: string, excerpt: string | null, at: string): Promise<boolean> {
    const r = await this.db.one(
      "UPDATE records.documents SET publication = 'published', published_at = $3, excerpt = $4, last_error = NULL, updated_at = $3, version = version + 1 WHERE account_id = $1 AND id = $2 AND publication <> 'published' RETURNING id",
      [orbitId, id, at, excerpt],
    );
    if (r === null) return false;
    await this.db.query("UPDATE records.files SET verified_at = $3 WHERE account_id = $1 AND document_id = $2", [orbitId, id, at]);
    return true;
  }

  // A try that did not end in publication: counted, and its reason kept.
  async tried(orbitId: string, id: string, why: string): Promise<void> {
    await this.db.query("UPDATE records.documents SET attempts = attempts + 1, last_error = $3, updated_at = $4 WHERE account_id = $1 AND id = $2 AND publication = 'pending'", [orbitId, id, why.slice(0, 500), new Date().toISOString()]);
  }

  // Given up on: said as failed, with why. The record and the hand-in it names stay as they are.
  async failed(orbitId: string, id: string, why: string): Promise<{ missionId: string; title: string } | null> {
    const r = await this.db.one(
      "UPDATE records.documents SET publication = 'failed', last_error = $3, updated_at = $4, version = version + 1 WHERE account_id = $1 AND id = $2 AND publication = 'pending' RETURNING mission_id, title",
      [orbitId, id, why.slice(0, 500), new Date().toISOString()],
    );
    return r === null ? null : { missionId: s(r.mission_id), title: s(r.title) };
  }

  // Asked to publish again (a person): a failed record goes back to pending, its tries counted afresh.
  async again(orbitId: string, id: string, version: number): Promise<number | null> {
    const r = await this.db.one(
      "UPDATE records.documents SET publication = 'pending', attempts = 0, updated_at = $4, version = version + 1 WHERE account_id = $1 AND id = $2 AND version = $3 AND publication = 'failed' RETURNING version",
      [orbitId, id, version, new Date().toISOString()],
    );
    return r === null ? null : Number(r.version);
  }

  // Records still to publish (a sweep enqueues their jobs again after a restart).
  async pending(limit = 200): Promise<{ accountId: string; id: string }[]> {
    const rows = await this.db.query(`SELECT account_id, id FROM records.documents WHERE publication = 'pending' AND ${notDeleting("documents.account_id")} ORDER BY created_at LIMIT $1`, [limit]);
    return rows.map((r) => ({ accountId: s(r.account_id), id: s(r.id) }));
  }

  // ---- how a record is kept --------------------------------------------------------------------------------------------

  async keep(orbitId: string, id: string, version: number, change: { classification?: RecordClassification; retention?: { kind: RecordRetention; until: string | null } }): Promise<number | null> {
    const r = await this.db.one(
      `UPDATE records.documents SET classification = coalesce($4, classification),
              retention = coalesce($5, retention), retain_until = CASE WHEN $5::text IS NULL THEN retain_until ELSE $6::timestamptz END,
              updated_at = $7, version = version + 1
        WHERE account_id = $1 AND id = $2 AND version = $3 RETURNING version`,
      [orbitId, id, version, change.classification ?? null, change.retention?.kind ?? null, change.retention?.until ?? null, new Date().toISOString()],
    );
    return r === null ? null : Number(r.version);
  }

  async versionOf(orbitId: string, id: string): Promise<number | null> {
    const r = await this.db.one("SELECT version FROM records.documents WHERE account_id = $1 AND id = $2", [orbitId, id]);
    return r === null ? null : Number(r.version);
  }

  // ---- reads -----------------------------------------------------------------------------------------------------------

  async list(orbitId: string, q: RecordQuery, page: { limit: number; cursor: { at: string; id: string } | null }): Promise<{ records: RecordSummary[]; more: boolean }> {
    const where: string[] = ["d.account_id = $1"];
    const params: Param[] = [orbitId];
    const add = (sql: string, v: Param): void => {
      params.push(v);
      where.push(sql.replace("?", `$${params.length}`));
    };
    if (q.scope !== null) add("d.scope = ?", q.scope);
    if (q.departmentId !== null) add("d.department_id = ?", q.departmentId);
    if (q.missionId !== null) add("d.mission_id = ?", q.missionId);
    if (q.origin !== null) add("d.origin_kind = ?", q.origin);
    if (q.publication !== null) add("d.publication = ?", q.publication);
    if (q.from !== null) add("d.accepted_at >= ?::timestamptz", q.from);
    if (q.to !== null) add("d.accepted_at <= ?::timestamptz", q.to);
    if (q.q !== null) add("d.search @@ websearch_to_tsquery('simple', ?)", q.q);
    if (page.cursor !== null) {
      params.push(page.cursor.at, page.cursor.id);
      where.push(`(d.accepted_at, d.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`);
    }
    params.push(page.limit + 1);
    const rows = await this.db.query(`SELECT ${SUMMARY_COLUMNS} ${SUMMARY_FROM} WHERE ${where.join(" AND ")} ORDER BY d.accepted_at DESC, d.id DESC LIMIT $${params.length}`, params);
    return { records: rows.slice(0, page.limit).map(summaryOf), more: rows.length > page.limit };
  }

  async counts(orbitId: string): Promise<RecordCounts> {
    const totals = await this.db.one(
      `SELECT count(*) FILTER (WHERE scope = 'company') AS company, count(*) FILTER (WHERE scope = 'department') AS department,
              count(*) FILTER (WHERE publication = 'pending') AS pending, count(*) FILTER (WHERE publication = 'failed') AS failed
         FROM records.documents WHERE account_id = $1`,
      [orbitId],
    );
    const departments = await this.db.query(
      `SELECT dd.id, dd.name, count(d.id) AS n, max(d.accepted_at) AS latest
         FROM workforce.departments dd
         LEFT JOIN records.documents d ON d.account_id = dd.account_id AND d.department_id = dd.id AND d.scope = 'department'
        WHERE dd.account_id = $1 AND dd.archived_at IS NULL
        GROUP BY dd.id, dd.name, dd.position ORDER BY dd.position, dd.name`,
      [orbitId],
    );
    return {
      company: Number(totals?.company ?? 0),
      department: Number(totals?.department ?? 0),
      pending: Number(totals?.pending ?? 0),
      failed: Number(totals?.failed ?? 0),
      byDepartment: departments.map((r) => ({ departmentId: s(r.id), departmentName: s(r.name), count: Number(r.n), latestAt: maybe(r.latest) })),
    };
  }

  async detail(orbitId: string, id: string): Promise<RecordDetail | null> {
    const r = await this.db.one(`SELECT ${SUMMARY_COLUMNS}, d.summary, d.excerpt ${SUMMARY_FROM} WHERE d.account_id = $1 AND d.id = $2`, [orbitId, id]);
    if (r === null) return null;
    const summary = summaryOf(r);
    const files = await this.db.query("SELECT id, artifact_id, name, kind, media_type, size, sha256, verified_at FROM records.files WHERE account_id = $1 AND document_id = $2 ORDER BY name, id", [orbitId, id]);
    const versions = await this.db.query(
      `SELECT d.id, d.accepted_at, d.handoff_revision, d.mission_id, m.title AS mission_title, d.publication
         FROM records.documents d JOIN workforce.missions m ON m.account_id = d.account_id AND m.id = d.mission_id
        WHERE d.account_id = $1 AND d.series_key = $2 AND d.scope = $3 AND d.department_id IS NOT DISTINCT FROM $4::uuid AND d.id <> $5
        ORDER BY d.accepted_at DESC, d.id DESC LIMIT $6`,
      [orbitId, summary.seriesKey, summary.scope, summary.departmentId, id, RECORD_LIMITS.versions],
    );
    return {
      ...summary,
      summary: s(r.summary),
      excerpt: maybe(r.excerpt),
      files: files.map(fileOf),
      versions: versions.map((v): RecordVersion => ({ id: s(v.id), acceptedAt: iso(v.accepted_at), handoffRevision: Number(v.handoff_revision), missionId: s(v.mission_id), missionTitle: s(v.mission_title), publication: s(v.publication) as RecordPublicationState })),
    };
  }

  // (0.8.2) What CEO Chat may stand on for the owner's words: records PUBLISHED and INTERNAL only (a restricted record is
  // people's alone, and one not published yet is not the company's record of it yet) -- those the words find first, by
  // rank (`query`: a tsquery of plain words, as domain/context.ts makes it; null: none), then the latest of the rest.
  // Each with what it says: its hand-in's summary, else the text read from its files, cut to `text` characters.
  async forCeo(orbitId: string, query: string | null, limits: { matched: number; latest: number; text: number }): Promise<CeoRecordRow[]> {
    const columns = `d.id, d.title, d.scope, dd.name AS department_name, m.title AS mission_title, pe.name AS producer_name, d.accepted_at,
            left(coalesce(nullif(btrim(d.summary), ''), d.excerpt, ''), $2) AS text`;
    const from = `FROM records.documents d
       JOIN workforce.missions m ON m.account_id = d.account_id AND m.id = d.mission_id
       JOIN workforce.employees pe ON pe.account_id = d.account_id AND pe.id = d.producer_employee_id
       LEFT JOIN workforce.departments dd ON dd.account_id = d.account_id AND dd.id = d.department_id
      WHERE d.account_id = $1 AND d.publication = 'published' AND d.classification = 'internal'`;
    const matched = query === null ? [] : await this.db.query(`SELECT ${columns} ${from} AND d.search @@ to_tsquery('simple', $3) ORDER BY ts_rank(d.search, to_tsquery('simple', $3)) DESC, d.accepted_at DESC, d.id DESC LIMIT $4`, [orbitId, limits.text, query, limits.matched]);
    const latest = await this.db.query(`SELECT ${columns} ${from} AND NOT (d.id = ANY($3::uuid[])) ORDER BY d.accepted_at DESC, d.id DESC LIMIT $4`, [orbitId, limits.text, matched.map((r) => s(r.id)), limits.latest]);
    return [...matched, ...latest].map((r) => ({ id: s(r.id), title: s(r.title), scope: s(r.scope) as RecordScope, departmentName: maybe(r.department_name), missionTitle: s(r.mission_title), producer: s(r.producer_name), acceptedAt: iso(r.accepted_at), text: s(r.text) }));
  }

  async file(orbitId: string, recordId: string, fileId: string): Promise<RecordFile | null> {
    const r = await this.db.one("SELECT id, artifact_id, name, kind, media_type, size, sha256, verified_at FROM records.files WHERE account_id = $1 AND document_id = $2 AND id = $3", [orbitId, recordId, fileId]);
    return r === null ? null : fileOf(r);
  }
}
