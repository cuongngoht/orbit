// WHAT BECOMES OF WHAT WAS FOUND, when its responsibility is not what it was (0.9.1, ADR 0069): a person changed it, switched
// it off, retired it or gave it to somebody else, or its employee left. What is not settled is settled then, in the same
// transaction, or looked at again under what the responsibility says now. Work that was begun goes on: it is a mission like
// any other.
//
// A yes to one piece of work (a person had it run once) is its own, and ends with that piece. Nobody is asked any more for an
// approval of what was put aside, or of what is over: the end of the request cannot be one transaction with this (a decision
// takes an approval first and the account's audit chain after it, and this goes the other way round), so a job left behind
// here does it. Until then, an approval of what waits no more is refused when it is presented.
//
// And what a person says becomes of one of them, whatever its rules would: not now, now after all, never, or somebody else
// does it (finding-moves.ts).
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { isWorkforceId } from "@orbit-web/contracts";
import { putOffUntil } from "../domain/evaluation.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { JobQueue } from "../../shared/infrastructure/jobs.js";
import { isByHand, type Gathering, type Occurrence } from "../domain/occurrence.js";
import { reasonOf, type ReasonCode } from "../domain/reasons.js";
import { OccurrencesRepository, type StepNote } from "../infrastructure/occurrences.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";

const WITHDRAW_JOB = "autonomy.approval.withdraw";
// How much is found again at most, of what was put aside.
const AT_ONCE = 100;
// When what is put off until somebody says otherwise is looked at all the same.
const LATER_MS = 3_600_000;

export interface Since {
  orbitId: string;
  // Who did it, and when.
  by: StepNote["by"] & { id: string };
  at: string;
}

@Injectable()
export class OpenFindings implements OnModuleInit {
  constructor(
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(JobQueue) private readonly jobs: JobQueue,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: WITHDRAW_JOB, deadlineMs: 60_000, handle: (job) => this.takeBack(job.accountId, job.payload.occurrenceId, job.payload.approvalId) });
  }

  // Everything open of a responsibility is over (`which`: of it, only this). Returns how much that was.
  async end(s: Since, responsibilityId: string, to: "SUPERSEDED" | "CANCELLED", why: ReasonCode, which: (o: Occurrence) => boolean = () => true): Promise<number> {
    const open = (await this.occurrences.open(s.orbitId, responsibilityId)).filter(which);
    for (const o of open) await this.putAside(s, o, to, why);
    return open.length;
  }

  // What it says changed, and a person said yes to that too: what it found goes on, looked at again -- but what was asked, or
  // was about to begin, was about what it said before.
  async again(s: Since, responsibilityId: string): Promise<void> {
    for (const o of await this.occurrences.open(s.orbitId, responsibilityId)) {
      if (isByHand(o)) await this.putAside(s, o, "SUPERSEDED", "changed");
      else if (o.state === "WAITING_APPROVAL" || o.state === "READY") {
        await this.occurrences.step(s.orbitId, o, "DEFERRED", "system", { decision: "DEFER", reason: reasonOf("changed"), dueAt: s.at }, s.at, { by: s.by });
        await this.askNoMore(s, o);
      }
    }
  }

  // ---- as a person says it -------------------------------------------------------------------------------------------

  // Not now: until then, or until they say otherwise (null).
  async putOff(s: Since, o: Occurrence, until: string | null): Promise<void> {
    await this.occurrences.step(s.orbitId, o, "DEFERRED", "person", { decision: "DEFER", reason: putOffUntil(until), dueAt: until ?? new Date(Date.parse(s.at) + LATER_MS).toISOString(), putOff: { until } }, s.at, { by: s.by });
    await this.askNoMore(s, o);
  }

  // Now after all.
  async takeUp(s: Since, o: Occurrence): Promise<void> {
    await this.occurrences.step(s.orbitId, o, "DEFERRED", "person", { decision: "DEFER", reason: reasonOf("taken_up"), dueAt: s.at, putOff: null }, s.at, { by: s.by });
  }

  // Never.
  callOff(s: Since, o: Occurrence): Promise<void> {
    return this.putAside(s, o, "CANCELLED", "called_off");
  }

  // Somebody else does it, as this mission. (`gathered`: what there was to do about, which that was given.)
  async givenAway(s: Since, o: Occurrence, missionId: string, gathered: Gathering | null): Promise<void> {
    await this.occurrences.step(s.orbitId, o, "LINKED", "person", { decision: "LINK_EXISTING_WORK", reason: reasonOf("reassigned"), missionId, ...(gathered === null ? {} : { gathered }) }, s.at, { by: s.by, evidence: { mission: missionId } });
    await this.askNoMore(s, o);
  }

  // Its owner did not answer in time. A question nobody answered is no "no": it is looked at again, and asked again in its
  // turn if it is still so.
  async unanswered(s: Since, o: Occurrence): Promise<void> {
    await this.occurrences.step(s.orbitId, o, "DEFERRED", "system", { decision: "DEFER", reason: reasonOf("not_answered"), dueAt: s.at }, s.at, { by: s.by, evidence: { approval: o.approvalId } });
  }

  // Something else stands in the place of one of them.
  giveWay(s: Since, o: Occurrence, why: "newer" | "later_time"): Promise<void> {
    return this.putAside(s, o, "SUPERSEDED", why);
  }

  // What was put aside when its responsibility changed is found again, now that somebody said yes to what it says since.
  // (Nobody finds it a second time by themselves: what happened happened before.)
  async back(s: Since, r: { id: string; employeeId: string; revision: number }, since: string): Promise<number> {
    let n = 0;
    for (const o of await this.occurrences.putAside(s.orbitId, r.id, since, AT_ONCE)) {
      if ((await this.occurrences.found(s.orbitId, { responsibilityId: r.id, employeeId: r.employeeId, revision: r.revision }, o, s.at, { by: s.by, evidence: { before: o.id } })) !== null) n += 1;
    }
    return n;
  }

  // One of them is over, and with it the yes that was to it alone.
  async over(s: Since, o: Occurrence, to: "SUPERSEDED" | "CANCELLED" | "NO_ACTION", reason: { code: ReasonCode; words: string }): Promise<void> {
    await this.occurrences.step(s.orbitId, o, to, "system", { reason }, s.at, { by: s.by });
    if (isByHand(o) && o.authorizationId !== null) await this.responsibilities.endOnce(s.orbitId, o.authorizationId, s.by.id, reason.words.slice(0, 300), s.at);
  }

  private async putAside(s: Since, o: Occurrence, to: "SUPERSEDED" | "CANCELLED", why: ReasonCode): Promise<void> {
    await this.over(s, o, to, reasonOf(why));
    await this.askNoMore(s, o);
  }

  // Its owner is not asked about it any more, where they were. (`o`: as it was. What was ready, and waited for room among what
  // is asked about, may have it now.)
  async askNoMore({ orbitId, at }: Pick<Since, "orbitId" | "at">, o: Occurrence): Promise<void> {
    if (o.state !== "WAITING_APPROVAL" || o.approvalId === null) return;
    await this.jobs.enqueue(orbitId, WITHDRAW_JOB, o.approvalId, { occurrenceId: o.id, approvalId: o.approvalId });
    await this.occurrences.wake(orbitId, { responsibilityId: o.responsibilityId, reason: "approvals_waiting" }, ["READY"], at);
  }

  private async takeBack(orbitId: string, occurrenceId: unknown, approvalId: unknown): Promise<undefined> {
    const o = isWorkforceId(occurrenceId) ? await this.occurrences.get(orbitId, occurrenceId) : null;
    if (o === null || typeof approvalId !== "string" || (o.state === "WAITING_APPROVAL" && o.approvalId === approvalId)) return undefined;
    // (One that was spent, rejected or ran out by now ended by itself.)
    await this.approvals.withdraw(orbitId, approvalId, o.reason?.words ?? "What it was asked for waits no more.");
    return undefined;
  }
}
