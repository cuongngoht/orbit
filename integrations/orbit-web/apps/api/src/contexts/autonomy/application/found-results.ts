// THE RESULTS AN EMPLOYEE'S OWN WORK BEGAN ABOUT, GIVEN TO IT TO READ (Work's port, own-work-results.port.ts). What was found
// said that something was handed in, of whom and when; a manager who looks after what their team hands in has to read it too.
// How far that goes is the responsibility's own reach, asked again every time of who its employee is NOW: whoever manages
// nobody any more reads nobody's results -- and where a person narrowed what it watches since, as far as both reach.
//
// Whoever works on something once more -- an issue that was opened again, a check that fails as it did before -- is given what
// they handed in about it then: their own, and nobody else's.
//
// Whoever checks what came of such work is given the very hand-in they check, with everything in it, for as long as that waits
// for them -- and of the results it was about those that are theirs to know of by who they are, as anybody's would be.
import { Inject, Injectable } from "@nestjs/common";
import type { OrbitReach } from "@orbit-web/contracts";
import { CLOCK, type Clock } from "../../../core/clock.js";
import type { OwnWorkResults } from "../../work/application/own-work-results.port.js";
import { stillNamed } from "../domain/authority.js";
import { TO_CHECK } from "../domain/checking.js";
import { isOneThing, type Occurrence } from "../domain/occurrence.js";
import { askedFor, given, RESULTS_GIVEN, type Given } from "../domain/results.js";
import { ClaimsRepository } from "../infrastructure/claims.repository.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import { OrbitFactsReader } from "../infrastructure/orbit-facts.reader.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository, type Authorization } from "../infrastructure/responsibilities.repository.js";
import { ResultsReader } from "../infrastructure/results.reader.js";
import { VerificationsRepository } from "../infrastructure/verifications.repository.js";
import { reaches } from "./orbit-source.js";

type Answer = Awaited<ReturnType<OwnWorkResults["of"]>>;
const NOTHING: Answer = { handoffs: [], withheld: [] };
const filesOf = ({ results, withheld }: Given, called: (n: number) => string): Answer => ({
  handoffs: results.map(({ of: h, full, about }) => ({
    handoffId: h.handoffId, assignmentId: h.assignmentId, unitKey: called(h.n), revision: h.revision, digest: h.digest, summary: h.summary, mode: full ? "full" : "summary", origin: "mission", ref: null, about,
    artifacts: full ? h.files.map(({ name, sha256 }) => ({ name, sha256 })) : [],
  })),
  withheld,
});
const reachesOf = (y: Authorization): OrbitReach[] => y.scope.sources.flatMap((x) => (x.kind === "orbit" ? [x.reach] : []));

@Injectable()
export class FoundResults implements OwnWorkResults {
  constructor(
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(OrbitFactsReader) private readonly facts: OrbitFactsReader,
    @Inject(ClaimsRepository) private readonly claims: ClaimsRepository,
    @Inject(ResultsReader) private readonly results: ResultsReader,
    @Inject(VerificationsRepository) private readonly verifications: VerificationsRepository,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async of(orbitId: string, missionId: string, employeeId: string): ReturnType<OwnWorkResults["of"]> {
    const o = await this.occurrences.begunAs(orbitId, missionId);
    return o === null ? this.toCheck(orbitId, missionId, employeeId) : this.about(orbitId, missionId, employeeId, o);
  }

  // What a colleague checks, and what that was about.
  private async toCheck(orbitId: string, missionId: string, employeeId: string): Promise<Answer> {
    const v = await this.verifications.checkedBy(orbitId, missionId);
    if (v === null) return NOTHING;
    const its = filesOf(given(await this.results.of(orbitId, missionId, [{ n: 1, assignmentId: v.assignmentId, revision: v.handoffRevision, before: false }]), 1), () => TO_CHECK);
    const o = await this.occurrences.begunAs(orbitId, v.missionId);
    const about = o === null ? NOTHING : await this.about(orbitId, v.missionId, employeeId, o, false);
    return { handoffs: [...its.handoffs, ...about.handoffs], withheld: [...its.withheld, ...about.withheld] };
  }

  // What a mission was begun about, as its work is given it. (`again`: and what its own employee handed in about the same before.)
  private async about(orbitId: string, missionId: string, employeeId: string, o: Occurrence, again = true): Promise<Answer> {
    const asked = askedFor(o.gathered?.items ?? [o]);
    const earlier = again && isOneThing(o) ? await this.claims.before(orbitId, missionId, RESULTS_GIVEN.before) : [];
    if (asked.length + earlier.length === 0) return NOTHING;
    const first = asked.slice(0, RESULTS_GIVEN.results);
    const known = await this.known(orbitId, missionId, employeeId, first.flatMap((a) => a.assignmentId ?? []), first.flatMap((a) => a.missionId ?? []));
    const own = await this.own(orbitId, employeeId, earlier);
    const wanted = [
      ...first.flatMap(({ n, revision, ...a }) => {
        const assignmentId = a.assignmentId !== null ? (known.assignments.has(a.assignmentId) ? a.assignmentId : null) : (known.roots.get(a.missionId ?? "") ?? null);
        return assignmentId === null ? [] : [{ n, assignmentId, revision, before: false }];
      }),
      ...earlier.flatMap((id, n) => {
        const assignmentId = own.get(id);
        return assignmentId === undefined ? [] : [{ n: first.length + n + 1, assignmentId, revision: null, before: true }];
      }),
    ];
    return filesOf(given(await this.results.of(orbitId, missionId, wanted), asked.length + earlier.length), String);
  }

  // Of these missions, those that are its employee's own work still: each by what it hangs on.
  private async own(orbitId: string, employeeId: string, missions: readonly string[]): Promise<Map<string, string>> {
    const e = missions.length === 0 ? null : await this.profiles.employee(orbitId, employeeId);
    const whose = e === null ? null : reaches({ e }, "own");
    const work = whose === null ? [] : await this.facts.work(orbitId, whose, { missions });
    return new Map(work.filter((x) => x.root).map((x) => [x.missionId, x.assignmentId]));
  }

  // Of these, the pieces of work that are its employee's to know of now.
  private async known(orbitId: string, missionId: string, employeeId: string, assignments: string[], missions: string[]): Promise<{ assignments: Set<string>; roots: Map<string, string> }> {
    const [held, e] = await Promise.all([this.responsibilities.heldTo(orbitId, missionId), this.profiles.employee(orbitId, employeeId)]);
    const began = held?.yes ?? null;
    if (began === null || e === null) return { assignments: new Set(), roots: new Map() };
    const { standing } = await this.responsibilities.thenAndNow(orbitId, began.id);
    const whose = [...new Set(stillNamed({ began, standing, stopped: false }, this.clock.now().getTime(), reachesOf))].flatMap((reach) => reaches({ e }, reach) ?? []);
    const work = (await Promise.all(whose.map((w) => this.facts.work(orbitId, w, { assignments, missions })))).flat().filter((x) => x.root);
    return { assignments: new Set(work.map((x) => x.assignmentId)), roots: new Map(work.map((x) => [x.missionId, x.assignmentId])) };
  }
}
