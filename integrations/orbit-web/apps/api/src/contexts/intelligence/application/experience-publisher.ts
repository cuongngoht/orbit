// KEEPING WHAT A PERSON ACCEPTED (Employee intelligence, 0.8.2). A note its mission's owner accepted becomes what its
// employee recalls only once it is written into that employee's desk -- `<desk area>/experience/<experience id>.md`,
// beside its files: never seeded into a work tree, never published over, never shown in a person's desk look -- and read
// back by its digest. A durable job does it (`experience.publish`, asked for in the transaction that accepts the note),
// one note a try, the provider never asked inside a transaction:
//   1. under the note's lock (its account's chain held first, then the lock on its employee's notes of that name), the
//      note is looked at again: anything but accepted is nothing to do. Its employee gone or its desk frozen or deleted
//      retires it; a desk that cannot take it now makes it wait; a note of the same name accepted after it and kept
//      retires it; a grant it rests on no longer standing quarantines it; then the account's policy is asked
//      (`intelligence.promote`, decided as Orbit Web's own intelligence task) -- anything but allow retires it, with that
//      decision. A note ended here is never written now;
//   2. with no transaction open, its text is written (the provider writes it whole, then reads it back): a desk with no
//      room, or frozen, retires it; a provider that gave no answer (an outage) makes it wait as a desk that cannot take
//      it now does -- the try not counted, so an outage never ends a note; a failure that IS an answer fails the try,
//      which is tried again -- the same bytes, so a write repeated is the write made once -- and a job that dies of
//      them retires the note, saying why;
//   3. under the same locks again: a note that moved meanwhile has its file removed -- by a removal of this write's own,
//      asked for after it landed; one read back otherwise than it was taken fails the try (the next try writes it
//      again); otherwise, held again to everything in (1) but the policy, the kept notes of that name before it are
//      retired (each one's file removed), and it is published, then active.
// A file is removed by a job of its own (`experience.unpublish`), only for a note no longer kept: a desk being deleted,
// or deleted, has nothing left to remove; a frozen one keeps it until it is deleted; one that cannot answer now, or a
// provider that gave no answer, is asked again later. Every note ended once it may have been written has its file
// removed.
import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { Db } from "../../../infra/db/db.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { providerOutage, SANDBOX_PROVIDER, type ExperiencePut, type SandboxProvider } from "../../execution/application/sandbox.port.js";
import { systemActor } from "../../shared/application/commands.js";
import { JobQueue, type JobOutcome, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { gaveUp, KEPT, promotion, refusedBy, replacedBy, standingOf, WRITTEN, type Standing } from "../domain/publication.js";
import { ExperienceRepository, INTAKE_ACTOR, type NoteToKeep } from "../infrastructure/experiences.repository.js";
import { ExperienceGrants } from "./experience-grants.js";

export const PUBLISH_JOB = "experience.publish";
export const UNPUBLISH_JOB = "experience.unpublish";
const ACTION = "intelligence.promote";
const ENVIRONMENT = "local";
// One try writes ONE note: the provider's own deadline for it (3 minutes) is well inside the try's.
const DEADLINE_MS = 5 * 60_000;
const MAX_ATTEMPTS = 6;
// A desk that cannot take a note now (being provisioned again, or failed), or a provider that gave no answer, is asked
// again in this long.
export const NOT_READY_MS = 15 * 60_000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const HEX64 = /^[0-9a-f]{64}$/;

const later = (ms: number): string => new Date(Date.now() + ms).toISOString();
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));
const idOf = (job: JobRecord): string | null => (typeof job.payload.experienceId === "string" && ID.test(job.payload.experienceId) ? job.payload.experienceId : null);

type Prepared = { kind: "write"; note: NoteToKeep & { sandboxId: string }; decisionId: string } | { kind: "wait" } | { kind: "none" };

@Injectable()
export class ExperiencePublisher implements OnModuleInit {
  private readonly logger = new Logger("Experience");
  // How long a note waits for a desk that cannot take it now, or for a provider that gave no answer (a test shortens it).
  notReadyMs = NOT_READY_MS;

  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(ExperienceRepository) private readonly experiences: ExperienceRepository,
    @Inject(ExperienceGrants) private readonly grants: ExperienceGrants,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(SANDBOX_PROVIDER) private readonly provider: SandboxProvider,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: PUBLISH_JOB, deadlineMs: DEADLINE_MS, maxAttempts: MAX_ATTEMPTS, handle: (job) => this.publishJob(job), dead: (job, why) => this.abandoned(job, why) });
    this.jobs.register({ kind: UNPUBLISH_JOB, deadlineMs: DEADLINE_MS, handle: (job) => this.unpublishJob(job) });
  }

  // Inside the transaction that accepts or restores a note: its keeping asked for, once (`version`: set on restore so a
  // previously published note gets a fresh job key).
  async accepted(orbitId: string, id: string, version: number | null = null): Promise<void> {
    const key = version === null ? `publish:${id}` : `publish:${id}:v${version}`;
    await this.jobs.enqueue(orbitId, PUBLISH_JOB, key, { experienceId: id });
  }

  // Enqueue removal of a non-kept note's desk file (for lifecycle sweeps and owner moderation).
  async removeFor(orbitId: string, id: string, version: number): Promise<void> {
    await this.removeLater(orbitId, id, version);
  }

  // Wake any deferred publish/unpublish jobs for an employee's notes (called when its desk becomes READY).
  async wakeEmployee(orbitId: string, employeeId: string): Promise<number> {
    const ids = await this.experiences.idsOfEmployee(orbitId, employeeId);
    if (ids.length === 0) return 0;
    const pub = await this.jobs.wakePayload(orbitId, PUBLISH_JOB, "experienceId", ids);
    const unpub = await this.jobs.wakePayload(orbitId, UNPUBLISH_JOB, "experienceId", ids);
    return pub + unpub;
  }

  // ---- one note kept: prepared, written, settled ---------------------------------------------------------------------

  private async publishJob(job: JobRecord): Promise<JobOutcome> {
    const id = idOf(job);
    if (id === null) return undefined;
    const orbitId = job.accountId;
    const p = await this.db.tx(() => this.prepare(orbitId, id, job));
    if (p.kind === "wait") return { deferUntil: later(this.notReadyMs) };
    if (p.kind === "none") return undefined;
    const written = await this.answered(`Experience ${id}`, () => this.write(orbitId, p.note));
    if (written === null) return { deferUntil: later(this.notReadyMs) };
    await this.db.tx(() => this.settle(orbitId, p.note, written, p.decisionId, `${job.id}:${job.attempts}`));
    return undefined;
  }

  // What the provider answered -- or null when it gave no answer (an outage: asked again later, the try not counted).
  // A failure that is an answer is thrown: it counts.
  private async answered<T>(what: string, ask: () => Promise<T>): Promise<T | null> {
    try {
      return await ask();
    } catch (err) {
      if (!providerOutage(err)) throw err;
      this.logger.warn(`${what} waits: its employee's desk gave no answer (${said(err)})`);
      return null;
    }
  }

  // (1) Whether the note is to be written now, under its locks: what its employee, its desk, the notes kept beside it,
  // its grants and the account's policy make of it. Ended here, it is never written now.
  private async prepare(orbitId: string, id: string, job: JobRecord): Promise<Prepared> {
    const n = await this.locked(orbitId, id, true);
    if (n === null || n.state !== "accepted") return { kind: "none" };
    const at = new Date();
    const standing = await this.standing(orbitId, n, false);
    if (standing.kind === "wait") return { kind: "wait" };
    if (standing.kind === "end") return this.ended(orbitId, n, standing, null, at);
    const actor = systemActor(orbitId, "intelligence", `experience:${id}`, job.id);
    const v = await this.policy.decide(actor.governance, { action: ACTION, resource: `experience:${id}`, environment: ENVIRONMENT, scope: "ACCOUNT", params: { employee: n.employeeId, experience: n.id, contentDigest: n.digest ?? "" } });
    const promoted = promotion(v.verdict, v.reasonCodes, v.decisionId);
    if (promoted.kind === "end") return this.ended(orbitId, n, promoted, v.decisionId, at);
    if (n.sandboxId === null) return { kind: "none" };
    return { kind: "write", note: { ...n, sandboxId: n.sandboxId }, decisionId: v.decisionId };
  }

  // (2) Its text written whole into its employee's desk and read back -- or the desk's refusal. A desk that gave no
  // answer, or an answer that is none, fails the try: it is tried again.
  private async write(orbitId: string, n: NoteToKeep & { sandboxId: string }): Promise<ExperiencePut> {
    const r = await this.provider.putExperience({ orbitId, employeeId: n.employeeId, sandboxId: n.sandboxId }, n.id, Buffer.from(n.content ?? "", "utf8"));
    if (r.written && !HEX64.test(r.digest)) throw new Error("the desk answered written without naming what it holds (a digest)");
    if (!r.written && r.refusal !== "quota" && r.refusal !== "frozen") throw new Error(`the desk answered neither written nor a refusal it may give (${String(r.refusal)})`);
    return r;
  }

  // (3) What the write came to, under the note's locks again. `written` names this try: a note that moved meanwhile has
  // its file removed by a removal of this write's own -- one asked for when it moved may have run before the write landed.
  private async settle(orbitId: string, taken: NoteToKeep, w: ExperiencePut, decisionId: string, written: string): Promise<void> {
    const n = await this.locked(orbitId, taken.id, false);
    if (n === null) return;
    const at = new Date();
    if (!w.written) {
      await this.ended(orbitId, n, { kind: "end", state: "retired", reason: refusedBy(w.refusal) }, null, at);
      return;
    }
    if (n.state === "published" || n.state === "active") return;
    if (n.state !== "accepted") return this.removeLater(orbitId, n.id, n.version, written);
    if (w.digest !== n.digest) throw new Error(`the desk read the note back as ${w.digest}, not as it was taken (${String(n.digest)}): it is written again`);
    const standing = await this.standing(orbitId, n, true);
    if (standing.kind === "end") {
      await this.ended(orbitId, n, standing, null, at);
      return;
    }
    for (const older of await this.experiences.keptBefore(orbitId, n)) {
      const v = await this.experiences.move(orbitId, older, ["published", "active"], "retired", replacedBy(n.id), INTAKE_ACTOR, null, at);
      if (v !== null) await this.removeLater(orbitId, older, v);
    }
    await this.experiences.move(orbitId, n.id, ["accepted"], "published", WRITTEN, INTAKE_ACTOR, null, at);
    await this.experiences.move(orbitId, n.id, ["published"], "active", KEPT, INTAKE_ACTOR, decisionId, at);
  }

  // The note, locked: its account's chain held first when a decision may be recorded (a command that records first holds
  // it from its start), then its employee's notes of that name, then the note. Null: there is no such note.
  private async locked(orbitId: string, id: string, deciding: boolean): Promise<NoteToKeep | null> {
    const owner = await this.experiences.ownerOf(orbitId, id);
    if (owner === null) return null;
    if (deciding) await this.audit.holdChain(orbitId);
    await this.experiences.lockName(orbitId, owner.employeeId, owner.name);
    return this.experiences.toKeep(orbitId, id);
  }

  // What its employee, its desk, the notes kept beside it and its grants make of it now (`written`: it is in the desk).
  private async standing(orbitId: string, n: NoteToKeep, written: boolean): Promise<Standing> {
    const plain = standingOf({ employment: n.employment, sandbox: n.sandbox, newerKept: null, ungranted: [] }, written);
    if (plain.kind !== "go") return plain;
    return standingOf({ employment: n.employment, sandbox: n.sandbox, newerKept: await this.experiences.newerKept(orbitId, n), ungranted: await this.grants.ungranted(orbitId, n.employeeId, n.dependencies) }, written);
  }

  // An accepted note ended, saying why (and by which decision): an earlier try may have written it, so its file goes.
  private async ended(orbitId: string, n: NoteToKeep, s: Extract<Standing, { kind: "end" }>, decisionId: string | null, at: Date): Promise<{ kind: "none" }> {
    const v = await this.experiences.move(orbitId, n.id, ["accepted"], s.state, s.reason, INTAKE_ACTOR, decisionId, at);
    if (v !== null) await this.removeLater(orbitId, n.id, v);
    return { kind: "none" };
  }

  // The job died (its last try failed, or its worker stopped during it): a note still accepted is retired, saying why --
  // inside the transaction that makes the job dead -- and whatever a try may have written goes. A note its try kept, or
  // ended, stays as it is.
  private async abandoned(job: JobRecord, why: string): Promise<void> {
    const id = idOf(job);
    if (id === null) return;
    const n = await this.locked(job.accountId, id, false);
    if (n === null || n.state !== "accepted") return;
    await this.ended(job.accountId, n, { kind: "end", state: "retired", reason: gaveUp(why) }, null, new Date());
    this.logger.warn(`Experience ${id} was not kept: ${why}`);
  }

  // ---- a kept note no longer recalled -------------------------------------------------------------------------------

  // A kept or accepted note quarantined, saying why, and its file removed -- under its name's lock, then its own, in a
  // transaction of its own. False: it was not in `states` (any more).
  async quarantine(orbitId: string, id: string, reason: string, states: readonly string[] = ["published", "active"]): Promise<boolean> {
    return this.db.tx(async () => {
      if ((await this.locked(orbitId, id, false)) === null) return false;
      const v = await this.experiences.move(orbitId, id, states, "quarantined", reason, INTAKE_ACTOR, null, new Date());
      if (v === null) return false;
      await this.removeLater(orbitId, id, v);
      return true;
    });
  }

  // A note retired by a lifecycle event (employee departed, desk deleted/frozen), under its name's lock, removing its
  // desk file if one may exist.
  async retireSystem(orbitId: string, id: string, reason: string, states: readonly string[] = ["accepted", "published", "active"]): Promise<boolean> {
    return this.db.tx(async () => {
      if ((await this.locked(orbitId, id, false)) === null) return false;
      const v = await this.experiences.move(orbitId, id, states, "retired", reason, INTAKE_ACTOR, null, new Date());
      if (v === null) return false;
      await this.removeLater(orbitId, id, v);
      return true;
    });
  }

  // ---- a file removed ------------------------------------------------------------------------------------------------

  // Once a note no longer kept moved to `version`; `after`: once a write of it landed after it moved (that try's own).
  private async removeLater(orbitId: string, id: string, version: number, after: string | null = null): Promise<void> {
    await this.jobs.enqueue(orbitId, UNPUBLISH_JOB, after === null ? `unpublish:${id}:${version}` : `unpublish:${id}:${version}:after:${after}`, { experienceId: id });
  }

  // A note no longer kept: its file removed from its employee's desk. A note kept again since keeps it; a desk being
  // deleted, or deleted, holds nothing to remove; one that cannot answer now, or a provider that gave no answer, is asked
  // again later -- the try not counted.
  private async unpublishJob(job: JobRecord): Promise<JobOutcome> {
    const id = idOf(job);
    if (id === null) return undefined;
    const n = await this.experiences.toRemove(job.accountId, id);
    if (n === null || n.state === "published" || n.state === "active") return undefined;
    if (n.sandboxId === null || n.sandbox === "DELETING" || n.sandbox === "DELETED") return undefined;
    if (n.sandbox !== "READY" && n.sandbox !== "ARCHIVED") return { deferUntil: later(this.notReadyMs) };
    const ids = { orbitId: job.accountId, employeeId: n.employeeId, sandboxId: n.sandboxId };
    const removed = await this.answered(`Removing the file of experience ${id}`, () => this.provider.removeExperience(ids, [id]));
    return removed === null ? { deferUntil: later(this.notReadyMs) } : undefined;
  }
}
