// TAKING WHAT AN EMPLOYEE'S WORK TAUGHT IT (Employee intelligence, 0.8.2). When an attempt hands its work in, the notes
// its employee wrote in the work tree (/work/.orbit/experience/<name>.md) are taken with that hand-in -- never at any other
// moment, never from anywhere else -- and each is held to its format and to its evidence: a note may name, as what it
// rests on, only what its employee was given for that work (a file of /input one of its attempts was handed, a hand-in
// one of them made). What the note rests on beyond that is RECORDED, never declared: every grant its employee's attempts
// of that work used (intelligence.grant_uses). A note that holds is VALIDATED; one that does not is INVALID, each problem
// named.
//
// Then it waits for its mission's end (domain/settlement.ts), settled by whichever comes second of its taking and that
// end -- one writer at a time per mission. A note accepted is kept from there by its own job, asked for in the same
// transaction (experience-publisher.ts). Nothing of the attempt's own outcome ever depends on any of it.
import { Inject, Injectable, Logger, type OnModuleInit } from "@nestjs/common";
import { EXPERIENCE_LIMITS, evidenceText, readExperienceNote, type EvidenceRef, type ExperienceNote, type IntegrationEvent } from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { Db } from "../../../infra/db/db.js";
import type { AttemptRef, ExperienceIntake, NoteCheck, NoteFile } from "../../execution/application/experience-intake.port.js";
import { GRANT_USE, type GrantUses } from "../../execution/application/grant-uses.port.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { settle } from "../domain/settlement.js";
import { ExperienceRepository, INTAKE_ACTOR, type TakenNote } from "../infrastructure/experiences.repository.js";
import { ExperiencePublisher } from "./experience-publisher.js";

// The most grants one note can rest on (more: it is refused, saying so).
const MAX_DEPENDENCIES = 500;
const REASON_CHARS = 2000;

type Work = { assignmentId: string; employeeId: string };
type Verdict = Pick<TakenNote, "kind" | "title" | "summary" | "tags" | "evidence" | "content" | "digest" | "state" | "reason">;

const sha256 = (s: string): string => createHash("sha256").update(s, "utf8").digest("hex");
const reasonOf = (problems: readonly string[]): string => {
  const all = `Refused: ${problems.join("; ")}`;
  return all.length <= REASON_CHARS ? all : `${all.slice(0, REASON_CHARS - 1)}…`;
};

@Injectable()
export class ExperienceIntakeService implements ExperienceIntake, GrantUses, OnModuleInit {
  private readonly logger = new Logger("Experience");

  constructor(
    @Inject(ExperienceRepository) private readonly experiences: ExperienceRepository,
    @Inject(Db) private readonly db: Db,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(ExperiencePublisher) private readonly publisher: ExperiencePublisher,
  ) {}

  onModuleInit(): void {
    this.dispatcher.register({ id: "intelligence.outcomes", types: ["MissionCompleted", "AssignmentCancelled", "AssignmentFailed"], handle: (e) => this.onEnd(e) });
  }

  // ---- grant uses ------------------------------------------------------------------------------------------------------

  async used(orbitId: string, run: AttemptRef, scopes: readonly string[]): Promise<void> {
    const known = scopes.filter((s) => GRANT_USE.test(s));
    if (known.length !== scopes.length) throw new Error(`not a grant use: ${scopes.filter((s) => !GRANT_USE.test(s)).join(", ")}`);
    await this.experiences.used(orbitId, run, known, new Date());
  }

  // ---- taking ----------------------------------------------------------------------------------------------------------

  async handedIn(orbitId: string, runId: string): Promise<boolean> {
    return (await this.experiences.handInOf(orbitId, runId)) !== null;
  }

  async take(orbitId: string, run: AttemptRef, files: readonly NoteFile[], left: readonly string[]): Promise<void> {
    const handIn = await this.experiences.handInOf(orbitId, run.id);
    if (handIn === null) return;
    const work: Work = { assignmentId: handIn.assignmentId, employeeId: handIn.employeeId };
    const taken = await this.db.tx(async () => {
      await this.experiences.lockMission(orbitId, handIn.missionId);
      const at = new Date();
      const used = await this.experiences.usedFor(orbitId, work, MAX_DEPENDENCIES);
      let n = 0;
      for (const f of files.slice(0, EXPERIENCE_LIMITS.notesPerHandIn)) {
        const v = await this.verdictOf(orbitId, work, f, used);
        const note: TakenNote = { id: randomUUID(), employeeId: work.employeeId, missionId: handIn.missionId, assignmentId: work.assignmentId, runId: run.id, revision: handIn.revision, name: f.name, size: f.size, dependencies: used.slice(0, MAX_DEPENDENCIES), ...v };
        if (await this.experiences.take(orbitId, note, at)) n++;
      }
      await this.settleMission(orbitId, handIn.missionId, at);
      return n;
    });
    if (taken > 0 || left.length > 0) this.logger.log(`Run ${run.id} handed in ${taken} note(s) with hand-in ${handIn.revision}${left.length > 0 ? `; not taken: ${left.slice(0, 10).join("; ")}${left.length > 10 ? ` (and ${left.length - 10} more)` : ""}` : ""}`);
  }

  // Asked before the work is handed in: the hand-in about to be made -- this work's next -- is what a note taken with it
  // may name too, so it is said as not made yet, never as a problem.
  async check(orbitId: string, run: AttemptRef, bytes: Buffer): Promise<NoteCheck> {
    const work: Work = { assignmentId: run.assignmentId, employeeId: run.employeeId };
    const read = readExperienceNote(bytes);
    if (!read.ok) return { ok: false, problems: read.errors };
    const next = await this.experiences.nextRevision(orbitId, work.assignmentId);
    const upcoming = read.value.evidence.some((r) => r.kind === "revision" && r.revision === next) ? next : null;
    const problems = (await this.resolvedRefs(orbitId, work, read.value.evidence, upcoming)).problems;
    if ((await this.experiences.usedFor(orbitId, work, MAX_DEPENDENCIES)).length > MAX_DEPENDENCIES) problems.push(`your attempts of this work used more than ${MAX_DEPENDENCIES} grants: no note of it can record what it rests on`);
    return problems.length > 0 ? { ok: false, problems } : { ok: true, kind: read.value.kind, title: read.value.title, evidence: read.value.evidence.length, upcoming };
  }

  // What a note's file makes of it: what it says and the evidence it names resolved -- or every reason it is refused.
  private async verdictOf(orbitId: string, work: Work, f: NoteFile, used: readonly string[]): Promise<Verdict> {
    const refused = (problems: string[]): Verdict => ({ kind: null, title: null, summary: null, tags: [], evidence: [], content: null, digest: null, state: "invalid", reason: reasonOf(problems) });
    if (f.bytes === null) return refused([`the note is larger than ${EXPERIENCE_LIMITS.fileBytes / 1024} KiB`]);
    const read = readExperienceNote(f.bytes);
    if (!read.ok) return refused(read.errors);
    const resolved = await this.resolved(orbitId, work, read.value);
    const problems = resolved.problems;
    if (used.length > MAX_DEPENDENCIES) problems.push(`its employee's attempts of its work used more than ${MAX_DEPENDENCIES} grants: what it rests on cannot be recorded`);
    if (problems.length > 0) return refused(problems);
    const v = read.value;
    return { kind: v.kind, title: v.title, summary: v.summary, tags: v.tags, evidence: resolved.evidence, content: v.text, digest: sha256(v.text), state: "validated", reason: "Its format held, and its evidence names what its employee was given for its work." };
  }

  private async resolved(orbitId: string, work: Work, note: ExperienceNote): Promise<{ evidence: unknown[]; problems: string[] }> {
    return this.resolvedRefs(orbitId, work, note.evidence);
  }

  // Each reference, found among what the employee was given for this work -- or why it is not. `upcoming`: a hand-in not
  // made yet that is let stand (check, before the work is handed in).
  private async resolvedRefs(orbitId: string, work: Work, refs: readonly EvidenceRef[], upcoming: number | null = null): Promise<{ evidence: unknown[]; problems: string[] }> {
    const evidence: unknown[] = [];
    const problems: string[] = [];
    for (const ref of refs) {
      const text = evidenceText(ref);
      if (ref.kind === "input") {
        const found = await this.experiences.inputOf(orbitId, work, ref.name);
        if (found === null) problems.push(`evidence ${text}: no attempt of yours at this work was given /input/${ref.name}`);
        else evidence.push({ ref: text, record: { kind: "input", runId: found.runId, origin: found.origin, ref: found.ref } });
        continue;
      }
      if (ref.revision === upcoming) continue;
      const found = await this.experiences.handInBy(orbitId, work, ref.revision);
      if (found === null) problems.push(`evidence ${text}: you have made no hand-in ${ref.revision} of this work (name only hand-ins already made)`);
      else evidence.push({ ref: text, record: { kind: "hand-in", handoffId: found.handoffId, digest: found.digest } });
    }
    return { evidence, problems };
  }

  // ---- a mission's end -------------------------------------------------------------------------------------------------

  private async onEnd(e: IntegrationEvent): Promise<void> {
    const missionId = e.aggregateType === "mission" ? e.aggregateId : e.aggregateType === "assignment" ? await this.experiences.missionOf(e.accountId, e.aggregateId) : null;
    if (missionId === null) return;
    await this.experiences.lockMission(e.accountId, missionId);
    await this.settleMission(e.accountId, missionId, new Date());
  }

  // Under the mission's lock: what its end, as it stands, makes of the notes still waiting for it.
  private async settleMission(orbitId: string, missionId: string, at: Date): Promise<void> {
    const end = await this.experiences.missionEnd(orbitId, missionId);
    if (end === null) return;
    const waiting = await this.experiences.waitingIn(orbitId, missionId);
    if (waiting.length === 0) return;
    const work = await this.experiences.workOf(orbitId, missionId);
    for (const s of settle(end, waiting, work)) {
      const moved = await this.experiences.move(orbitId, s.id, ["validated"], s.state, s.reason, INTAKE_ACTOR, null, at);
      if (moved !== null && s.state === "accepted") await this.publisher.accepted(orbitId, s.id);
    }
  }
}
