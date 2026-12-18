// THE COMPANY'S RECORDS (0.8.2 operational hardening, P10): accepted work kept by the company, apart from any desk.
//
// MADE from the acceptances the office already announces -- `MissionCompleted` (the owner accepted a mission's final
// result: a COMPANY record, whatever the mission's origin and whoever it was given to) and `AssignmentAccepted` (a part a
// department's manager, or the CEO above it, accepted: a DEPARTMENT record) -- each in the transaction that records the
// event handled, once: an event told again finds its record made. No CEO run publishes anything.
//
// PUBLISHED by a durable job (`records.publish`): every file the record names is read back from the artifact store and
// verified against its hash and size, and the text it holds is kept to be searched -- then, and only then, the record is
// published. A try that fails is retried with backoff; a record that cannot be published is said in Needs me, and stays
// accepted: the hand-in and its bytes are never touched by a publication. A sweep asks again for every record still
// pending (a restart loses nothing).
//
// READ by a person only (records.read, people-only), every read audited with what was read -- never what it holds.
import { HttpStatus, Inject, Injectable, type OnApplicationBootstrap, type OnApplicationShutdown, type OnModuleInit } from "@nestjs/common";
import { checkRecordQuery, checkUpdateRecord, isWorkforceId, RECORD_LIMITS, type IntegrationEvent, type RecordDetail, type RecordList } from "@orbit-web/contracts";
import { conflictWith, invalid } from "../../shared/domain.js";
import { Db } from "../../../infra/db/db.js";
import { ApiError, notFound } from "../../../common/errors.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { docxOf } from "../../../modules/research/ingestion/extract/docx.js";
import { pdfOf } from "../../../modules/research/ingestion/extract/pdf.js";
import { markdownOf, textOf } from "../../../modules/research/ingestion/extract/text.js";
import { ArtifactStore } from "../../execution/infrastructure/artifact-store.js";
import { type Actor, OfficeGovernance } from "../../shared/application/commands.js";
import { nextCursorOf, pageOf } from "../../shared/application/paging.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { JobQueue, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { DecisionRepository } from "../../work/infrastructure/decisions.js";
import { excerptOf, readerOf, recordsOfAcceptance, seriesKeyOf, titleOf, type TextReader } from "../domain/records.js";
import { RecordsRepository, type AcceptedHandIn } from "../infrastructure/records.repository.js";

export const RECORD_PUBLISH_JOB = "records.publish";
const PUBLISH_DEADLINE_MS = 120_000;
const PUBLISH_ATTEMPTS = 6;
// How often records still pending are asked for again (a job lost to a restart, a publication a person asked for).
const SWEEP_MS = 5 * 60_000;
const recordItem = (id: string): string => `record:${id}`;
const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

// The text of one file, by the reader its type names; a file nothing reads keeps none (it is still verified and kept).
async function textOfFile(reader: TextReader, bytes: Buffer): Promise<string> {
  if (reader === null) return "";
  const read = reader === "markdown" ? markdownOf(bytes) : reader === "text" ? textOf(bytes) : reader === "docx" ? docxOf(bytes) : await pdfOf(bytes);
  return read.blocks.map((b) => b.text).join("\n");
}

@Injectable()
export class RecordsService implements OnModuleInit, OnApplicationBootstrap, OnApplicationShutdown {
  private timer: NodeJS.Timeout | null = null;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(RecordsRepository) private readonly records: RecordsRepository,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(ArtifactStore) private readonly store: ArtifactStore,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: RECORD_PUBLISH_JOB, deadlineMs: PUBLISH_DEADLINE_MS, maxAttempts: PUBLISH_ATTEMPTS, handle: (job) => this.publishJob(job), dead: (job, why) => this.givenUp(job, why) });
    this.dispatcher.register({ id: "records.completed", types: ["MissionCompleted"], handle: (e) => this.onCompleted(e) });
    this.dispatcher.register({ id: "records.accepted", types: ["AssignmentAccepted"], handle: (e) => this.onAccepted(e) });
  }

  onApplicationBootstrap(): void {
    this.timer = setInterval(() => void this.sweep().catch(() => undefined), SWEEP_MS);
    this.timer.unref();
  }

  onApplicationShutdown(): void {
    if (this.timer !== null) clearInterval(this.timer);
    this.timer = null;
  }

  // ---- made from acceptances -------------------------------------------------------------------------------------------

  // The owner accepted a mission's final result: a company record (and its producer's department's), whatever the origin.
  private async onCompleted(e: IntegrationEvent): Promise<void> {
    const handoffId = e.payload.handoffId;
    if (e.aggregateType !== "mission" || !isWorkforceId(e.aggregateId) || typeof handoffId !== "string" || !isWorkforceId(handoffId)) return;
    const h = await this.records.finalHandIn(e.accountId, e.aggregateId, handoffId);
    if (h === null) return;
    const acceptedBy = typeof e.payload.acceptedBy === "string" ? e.payload.acceptedBy : h.handoff.acceptedBy;
    await this.made(e.accountId, h, acceptedBy);
  }

  // A lead accepted a part: a department record when the lead is that department's manager, or the CEO accepting what a
  // manager integrated. A mission's final result is the completion's to keep (above).
  private async onAccepted(e: IntegrationEvent): Promise<void> {
    const revision = e.payload.handoffRevision;
    if (e.aggregateType !== "assignment" || !isWorkforceId(e.aggregateId) || typeof revision !== "number") return;
    const h = await this.records.acceptedPart(e.accountId, e.aggregateId, revision);
    if (h === null) return;
    const acceptedBy = typeof e.payload.by === "string" ? e.payload.by : h.handoff.acceptedBy;
    await this.made(e.accountId, h, acceptedBy);
  }

  private async made(orbitId: string, h: AcceptedHandIn, acceptedBy: string): Promise<void> {
    const at = new Date().toISOString();
    // A mission's final result is the mission's own (its root's key names no part); a part is named by its key.
    const part = h.facts.final ? null : h.unitKey;
    const title = titleOf(h.missionTitle, part);
    const seriesKey = seriesKeyOf({ missionId: h.missionId, templateId: h.origin.templateId, scheduleId: h.origin.scheduleId, unitKey: part });
    let made = 0;
    for (const p of recordsOfAcceptance(h.facts)) {
      const id = await this.records.make(orbitId, h, p, { title, seriesKey, acceptedBy, at });
      if (id === null) continue;
      made += 1;
      await this.jobs.enqueue(orbitId, RECORD_PUBLISH_JOB, `record:${id}`, { recordId: id });
    }
    if (made > 0) await this.outbox.touched(orbitId, ["records"], h.missionId);
  }

  // ---- publication -----------------------------------------------------------------------------------------------------

  private async publishJob(job: JobRecord): Promise<void> {
    const id = job.payload.recordId;
    if (typeof id !== "string" || !isWorkforceId(id)) return;
    const r = await this.records.forPublication(job.accountId, id);
    if (r === null || r.publication !== "pending") return;
    try {
      const texts: { name: string; text: string }[] = [];
      for (const f of r.files) {
        const bytes = this.store.read(job.accountId, f.sha256);
        if (bytes === null) throw new Error(`${f.name}: its bytes are missing from the artifact store or no longer match their hash`);
        if (bytes.length !== f.size) throw new Error(`${f.name}: it holds ${bytes.length} bytes, its hand-in said ${f.size}`);
        texts.push({ name: f.name, text: await textOfFile(readerOf(f.mediaType, f.name), bytes).catch(() => "") });
      }
      const excerpt = excerptOf(texts);
      await this.db.tx(async () => {
        if (!(await this.records.published(job.accountId, id, excerpt, new Date().toISOString()))) return;
        await this.decisions.close(job.accountId, recordItem(id), "resolved", "published", null);
        await this.outbox.touched(job.accountId, ["records", "inbox"], r.missionId);
      });
    } catch (err) {
      await this.records.tried(job.accountId, id, messageOf(err));
      throw err;
    }
  }

  // The publication was given up on: the record is said failed, and a person is told in Needs me. Nothing is deleted.
  private async givenUp(job: JobRecord, why: string): Promise<void> {
    const id = job.payload.recordId;
    if (typeof id !== "string" || !isWorkforceId(id)) return;
    const r = await this.records.failed(job.accountId, id, why);
    if (r === null) return;
    await this.decisions.open({
      orbitId: job.accountId,
      kind: "record_publication",
      missionId: r.missionId,
      assignmentId: null,
      title: `Record: ${r.title}`.slice(0, 200),
      reason: `This accepted work could not be published to the company's records (${why.slice(0, 300)}). It stays accepted and its files are kept; publish it again once its files can be read.`,
      waiting: null,
      deadline: null,
      pin: { assignmentVersion: null, handoffDigest: null, deliveryId: null },
      dedupKey: recordItem(id),
    });
    await this.outbox.touched(job.accountId, ["records", "inbox"], r.missionId);
  }

  // Every record still pending gets its job asked for again (one per record and hour: a job already waiting is kept).
  async sweep(): Promise<void> {
    const hour = Math.floor(Date.now() / 3_600_000);
    for (const r of await this.records.pending()) await this.jobs.enqueue(r.accountId, RECORD_PUBLISH_JOB, `sweep:${r.id}:${hour}`, { recordId: r.id });
  }

  // ---- a person's commands ---------------------------------------------------------------------------------------------

  // A failed publication asked for again.
  async publishAgain(actor: Actor, id: string, expected: number): Promise<RecordDetail> {
    if (!isWorkforceId(id)) throw notFound("The record");
    return this.governance.command(actor, "record.publish", id, async () => {
      await this.governance.authorize(actor, "records.manage", `record:${id}`, { record: id });
      const current = await this.records.versionOf(actor.command.orbitId, id);
      if (current === null) throw notFound("The record");
      const version = await this.records.again(actor.command.orbitId, id, expected);
      if (version === null) throw current !== expected ? conflictWith("stale_version", "The record changed since you read it: read it again.") : conflictWith("not_failed", "Only a record whose publication failed is published again.");
      await this.jobs.enqueue(actor.command.orbitId, RECORD_PUBLISH_JOB, `again:${id}:${version}`, { recordId: id });
      await this.governance.recorded(actor, "record.publish", "record", id, version);
      await this.outbox.touched(actor.command.orbitId, ["records"]);
      return (await this.records.detail(actor.command.orbitId, id)) as RecordDetail;
    });
  }

  // How the company keeps a record (its classification, its retention): what it keeps never changes.
  async update(actor: Actor, id: string, body: unknown, expected: number): Promise<RecordDetail> {
    if (!isWorkforceId(id)) throw notFound("The record");
    const c = checkUpdateRecord(body);
    if (!c.ok) throw invalid("invalid_request", c.errors.join("; "));
    // A date already past keeps nothing: Orbit never removes a record, so a retention says how long it is meant to be kept.
    const until = c.value.retention?.until;
    if (until !== undefined && until !== null && Date.parse(until) <= Date.now()) throw invalid("invalid_request", "retention.until must be a date still to come");
    return this.governance.command(actor, "record.update", id, async () => {
      await this.governance.authorize(actor, "records.manage", `record:${id}`, { record: id });
      const current = await this.records.versionOf(actor.command.orbitId, id);
      if (current === null) throw notFound("The record");
      const version = await this.records.keep(actor.command.orbitId, id, expected, c.value);
      if (version === null) throw conflictWith("stale_version", "The record changed since you read it: read it again.");
      await this.governance.recorded(actor, "record.update", "record", id, version, JSON.stringify(c.value));
      await this.outbox.touched(actor.command.orbitId, ["records"]);
      return (await this.records.detail(actor.command.orbitId, id)) as RecordDetail;
    });
  }

  // ---- a person's reads (authorized, audited) --------------------------------------------------------------------------

  async list(actor: Actor, query: Record<string, unknown>): Promise<RecordList> {
    const q = checkRecordQuery(query);
    if (!q.ok) throw invalid("invalid_request", q.errors.join("; "));
    const page = pageOf({ cursor: query.cursor, limit: query.limit ?? RECORD_LIMITS.page });
    return this.read(actor, { what: "list", recordId: null, fileId: null, scope: q.value.scope }, async () => {
      const { records, more } = await this.records.list(actor.command.orbitId, q.value, page);
      const last = records[records.length - 1];
      return { value: { records, nextCursor: nextCursorOf(more, last === undefined ? undefined : { at: last.acceptedAt, id: last.id }), counts: await this.records.counts(actor.command.orbitId) }, count: records.length };
    });
  }

  async detail(actor: Actor, id: string): Promise<RecordDetail> {
    if (!isWorkforceId(id)) throw notFound("The record");
    return this.read(actor, { what: "record", recordId: id, fileId: null, scope: null }, async () => {
      const d = await this.records.detail(actor.command.orbitId, id);
      if (d === null) throw notFound("The record");
      return { value: d, count: 1 };
    });
  }

  // One file's bytes, verified against their hash before they are sent.
  async file(actor: Actor, id: string, fileId: string): Promise<{ name: string; mediaType: string; sha256: string; bytes: Buffer }> {
    if (!isWorkforceId(id) || !isWorkforceId(fileId)) throw notFound("The file");
    return this.read(actor, { what: "file", recordId: id, fileId, scope: null }, async () => {
      const f = await this.records.file(actor.command.orbitId, id, fileId);
      if (f === null) throw notFound("The file");
      const bytes = this.store.read(actor.command.orbitId, f.sha256);
      if (bytes === null) throw new ApiError(HttpStatus.CONFLICT, "artifact_unavailable", "The file's bytes are missing or do not match their hash: restore them from a backup.");
      return { value: { name: f.name, mediaType: f.mediaType, sha256: f.sha256, bytes }, count: 1 };
    });
  }

  // A read: decided by the account's policy and recorded in its audit chain with what was read, in one transaction.
  private async read<T>(actor: Actor, look: { what: "list" | "record" | "file"; recordId: string | null; fileId: string | null; scope: string | null }, work: () => Promise<{ value: T; count: number }>): Promise<T> {
    return this.db.tx(async () => {
      await this.governance.authorize(actor, "records.read", look.recordId === null ? "records" : `record:${look.recordId}`, { record: look.recordId ?? "*" });
      const { value, count } = await work();
      await this.audit.record(actor.governance, { type: "office.records.read", outcome: "done", data: { what: look.what, recordId: look.recordId, fileId: look.fileId, count, scope: look.scope } });
      return value;
    });
  }
}
