// WHAT A RESULT OF AN EMPLOYEE'S OWN WORK CAME TO, FOR WHOEVER READS IT (0.9.1, ADR 0069): each of its hand-ins that was looked at,
// with what its employee says of every criterion, what Orbit Web found under each name it gives for that, and what a colleague says.
import { Inject, Injectable } from "@nestjs/common";
import { isWorkforceId, usualAutonomySettings, type ResultCheckView, type ShownView, type WorkVerificationView } from "@orbit-web/contracts";
import { missing } from "../../shared/domain.js";
import { reviewerOf, timesBack } from "../domain/verification.js";
import { HandedInReader, type SaidOfThem } from "../infrastructure/handed-in.reader.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { OutsideWritesRepository, type Pull } from "../infrastructure/outside-writes.repository.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { proposedIn } from "../infrastructure/proposed-checks.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { VerificationsRepository, type Verification } from "../infrastructure/verifications.repository.js";

@Injectable()
export class ResultViews {
  constructor(
    @Inject(VerificationsRepository) private readonly verifications: VerificationsRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(HandedInReader) private readonly handed: HandedInReader,
    @Inject(OutsideWritesRepository) private readonly writes: OutsideWritesRepository,
  ) {}

  async one(orbitId: string, missionId: string): Promise<WorkVerificationView> {
    const view = isWorkforceId(missionId) ? await this.of(orbitId, missionId) : null;
    if (view === null) throw missing("Work an employee began by itself");
    return view;
  }

  // (null: no employee began it by itself.)
  async of(orbitId: string, missionId: string): Promise<WorkVerificationView | null> {
    const o = await this.occurrences.begunAs(orbitId, missionId);
    const said = o === null ? null : await this.handed.saidOf(orbitId, missionId);
    if (o === null || said === null) return null;
    const [began, now, profile, looks] = await Promise.all([this.responsibilities.revision(orbitId, o.responsibilityId, o.revision), this.responsibilities.get(orbitId, o.responsibilityId), this.profiles.get(orbitId, o.employeeId), this.verifications.ofMission(orbitId, missionId)]);
    if (began === null) return null;
    const { verification } = began.document;
    const reviewer = said.shows === null ? null : reviewerOf(now === null || now.problems.length > 0 ? null : now.document, began.document);
    const names = new Map((await this.profiles.employees(orbitId, looks.flatMap((v) => v.reviewerId ?? []))).map((e) => [e.id, e.name]));
    const [newest] = looks;
    const made = newest === undefined ? 0 : timesBack(looks, newest.then?.to === "employee" ? newest.handoffRevision + 1 : newest.handoffRevision);
    return {
      missionId, by: said.shows === null ? "nobody" : reviewer !== null ? "employee" : verification.by === "employee" ? "employee" : "evidence", evidence: said.shows ?? [],
      sentBack: { made, most: (profile?.settings ?? usualAutonomySettings("UTC")).limits.revisionCycles },
      repositories: await this.handed.pinned(orbitId, said.assignmentId),
      results: await Promise.all(looks.map(async (v) => viewOf(v, said, names, await this.writes.standingFor(orbitId, missionId, v.handoffRevision, v.settledAt)))),
    };
  }
}

function viewOf(v: Verification, { criteria, said: all }: SaidOfThem, names: ReadonlyMap<string, string>, pulls: readonly Pull[]): ResultCheckView {
  const said = all.get(v.handoffId)?.answers ?? null;
  const shownBy = (ref: string): ShownView => ({ ref, there: v.shown[ref]?.there ?? null, words: v.shown[ref]?.words ?? "", at: v.shown[ref]?.at ?? null });
  return {
    handoffRevision: v.handoffRevision, state: v.state, outcome: v.outcome,
    evidence: v.evidence.map(({ of, outcome, words, details, asOf = null }) => ({ of, outcome, words, details: [...details], asOf })),
    criteria: criteria.map((criterion, i) => {
      const its = said?.criteria.find((a) => a.n === i + 1) ?? null;
      const theirs = v.verdict?.criteria.find((c) => c.n === i + 1) ?? null;
      return {
        n: i + 1, criterion,
        said: its === null ? null : { met: its.met, how: its.how, shownBy: its.shownBy.map(shownBy) },
        colleague: theirs === null ? null : { met: theirs.met, why: theirs.why },
      };
    }),
    limits: said === null ? [] : [...said.limits],
    claims: (all.get(v.handoffId)?.claims ?? []).map((c) => ({ text: c.text, from: c.from.map(shownBy) })),
    proposed: pulls.map(proposedIn).map(({ where, branch, commit, files, at }) => ({ where, branch, commit, files: [...files], at })),
    colleague: v.reviewerId === null ? null : { employeeId: v.reviewerId, name: names.get(v.reviewerId) ?? "", missionId: v.checkMissionId, summary: v.verdict?.summary ?? null },
    then: v.then, corrections: [...v.corrections], askedAt: v.askedAt, settledAt: v.settledAt,
  };
}
