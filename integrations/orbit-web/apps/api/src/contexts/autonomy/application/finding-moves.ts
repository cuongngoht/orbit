// WHAT A PERSON SAYS BECOMES OF ONE THING AN EMPLOYEE FOUND (0.9.1, ADR 0069), whatever its rules would make of it. Each is a
// signed-in person's, the policy's to allow (`autonomy.configure`), made against the version they read, and written down
// beside what Orbit Web decided.
//
//   PRIORITY   its place among the others of its employee. It is part of no approval, so nobody is asked again for it.
//   PUT OFF    not now: until a time, or until they say otherwise. Whoever was asked about it is asked no more.
//   TAKE UP    now after all: it is looked at at once, as it stands by then.
//   CALL OFF   never. (Found in another round -- another commit, another life of an issue -- it is another thing.)
//   GIVE AWAY  somebody else does it: a mission of the person's own, like any they give, about exactly what was found. Only
//              somebody who may read where it was found is given it; and it stands for the work on that, so nobody begins the
//              same beside it.
//
// What somebody had run themselves stands in no line: that can only be called off while it waits for its approval. And what
// work was begun for is a mission, with everything a person can do to one.
import { Inject, Injectable } from "@nestjs/common";
import { checkNothing, checkPrioritizeOccurrence, checkPutOffOccurrence, checkReassignOccurrence, isWorkforceId, type AutonomyOccurrenceDetail } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, refused, stale, unprocessable } from "../../shared/domain.js";
import type { IdempotencyScope } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { MissionsService } from "../../work/application/missions.service.js";
import { anythingToDo } from "../domain/evaluation.js";
import { isByHand, type Gathering, type Occurrence } from "../domain/occurrence.js";
import type { Responsibility } from "../domain/responsibility.js";
import { isStale, TIME } from "../domain/time-findings.js";
import { inputOf, priorityOf, titleOf, toBeRead, workOf } from "../domain/work.js";
import { OccurrencesRepository } from "../infrastructure/occurrences.repository.js";
import type { EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { ResponsibilityFitness } from "./fitness.service.js";
import { Judging } from "./judging.js";
import { OpenFindings, type Since } from "./open-findings.js";
import { AutonomyQueues } from "./queue.js";
import { ResponsibilityViews } from "./responsibility-views.js";
import { Standings, type Stand } from "./standings.js";
import { WorkStarts } from "./work-starts.js";

const VERBS = {
  prioritize: "gives what an employee found its place",
  put_off: "puts off what an employee found",
  take_up: "takes up what an employee found",
  call_off: "calls off what an employee found",
  reassign: "gives what an employee found to somebody else",
} as const;
type Verb = keyof typeof VERBS;

// What is not the receiver's to read, of where it was found and what it is about.
const NOT_THEIRS = ["repository_not_readable", "source_not_readable"];

// One thing found, held with its employee's profile and its responsibility, and who says what of it.
interface Found {
  since: Since;
  o: Occurrence;
  r: Responsibility;
  s: Stand;
  now: number;
}

@Injectable()
export class FindingMoves {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(OpenFindings) private readonly findings: OpenFindings,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(ResponsibilityFitness) private readonly fitness: ResponsibilityFitness,
    @Inject(Judging) private readonly judging: Judging,
    @Inject(WorkStarts) private readonly starts: WorkStarts,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(AutonomyQueues) private readonly queues: AutonomyQueues,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  prioritize(actor: Actor, id: string, body: unknown, expected: number): Promise<AutonomyOccurrenceDetail> {
    const { priority } = accepted(checkPrioritizeOccurrence(body));
    return this.move(actor, "prioritize", id, expected, async ({ since, o }) => {
      if (o.priority !== priority) await this.occurrences.prioritize(since.orbitId, o, priority, since.at, { by: since.by });
      return priority === null ? "its responsibility's own priority" : `priority ${priority}`;
    });
  }

  putOff(actor: Actor, id: string, body: unknown, expected: number): Promise<AutonomyOccurrenceDetail> {
    const { until } = accepted(checkPutOffOccurrence(body, this.clock.now().getTime()));
    return this.move(actor, "put_off", id, expected, async ({ since, o }) => {
      await this.findings.putOff(since, o, until);
      return until === null ? "until somebody says otherwise" : `until ${until}`;
    });
  }

  takeUp(actor: Actor, id: string, body: unknown, expected: number): Promise<AutonomyOccurrenceDetail> {
    accepted(checkNothing(body));
    return this.move(actor, "take_up", id, expected, async ({ since, o }) => {
      // (What waits for a person's word goes on with it, as well as what they put off.)
      if (o.putOff === null && o.failure !== "HUMAN_DECISION") throw conflictWith("invalid_transition", "Nobody put this off: it goes on by itself.");
      await this.findings.takeUp(since, o);
      return "looked at now";
    });
  }

  callOff(actor: Actor, id: string, body: unknown, expected: number): Promise<AutonomyOccurrenceDetail> {
    accepted(checkNothing(body));
    return this.move(actor, "call_off", id, expected, async ({ since, o }) => {
      await this.findings.callOff(since, o);
      return "nothing is begun for it";
    });
  }

  async reassign(actor: Actor, id: string, body: unknown, expected: number): Promise<AutonomyOccurrenceDetail> {
    const { employeeId } = accepted(checkReassignOccurrence(body));
    const { orbitId, actor: who } = actor.command;
    const seen = await this.known(orbitId, id);
    // (The connectors are asked with nothing held. What keeps it from being given twice is the version it was read at: the
    // request has a key of its own, so what one try was refused is no answer to the next.)
    const scope: IdempotencyScope = { orbitId, actor: who, operation: "missions.create", key: `finding:${randomUUID()}` };
    const against = await this.starts.refusals(scope, await this.starts.repositories(orbitId, (await this.views.known(orbitId, seen.responsibilityId)).document, seen));
    return this.move(actor, "reassign", id, expected, async (f) => {
      const { o, r, since } = f;
      const to = await this.receiver(f, employeeId);
      const gathered = await this.toDo(f);
      const it = { ...o, gathered: gathered ?? o.gathered };
      const { document } = r;
      const answer = await this.missions.create(
        actor, { ...workOf(to.id, document, await this.starts.repositories(orbitId, document, o)), whenBusy: "enqueue", priority: priorityOf(document, o) }, scope.key, { kind: "person" },
        { template: null, title: titleOf(document, o), input: inputOf(document, it) }, null, against,
      );
      const { missionId } = answer.body as { missionId: string };
      await this.starts.claimed({ orbitId, o: { ...it, employeeId: to.id }, document }, missionId);
      await this.findings.givenAway(since, o, missionId, gathered);
      return `mission ${missionId} given to ${to.name}`;
    });
  }

  // ---- inside --------------------------------------------------------------------------------------------------------

  // Who is given it: somebody else, who may read where it was found.
  private async receiver({ since: { orbitId }, o, r }: Found, employeeId: string): Promise<EmployeeOfProfile> {
    const to = await this.views.employee(orbitId, employeeId);
    if (r.problems.length > 0) throw unprocessable("responsibility_unreadable", `What its responsibility says cannot be read (${r.problems.slice(0, 3).join("; ")}): nobody can be told what to do with it.`);
    if (to.id === o.employeeId) throw unprocessable("same_employee", `${to.name} found it, and does it already when its turn comes.`);
    const problem = (await this.fitness.of(orbitId, to, toBeRead(r.document, o), 0)).problems.find((p) => NOT_THEIRS.includes(p.code));
    if (problem !== undefined) throw refused("not_theirs_to_read", `${to.name} may not read where this was found: change that in its access first, or give it to somebody who may.`, { problem });
    return to;
  }

  // What there is to do about, where its time came and there is somewhere to look (null: it is about what was found).
  private async toDo({ since: { orbitId }, o, r, s, now }: Found): Promise<Gathering | null> {
    if (o.what !== TIME || r.document.sources.length === 0) return null;
    const g = o.gathered !== null && !isStale(o, now) ? o.gathered : await this.judging.gather({ orbitId, r, s, now });
    if ("failing" in g) throw conflictWith("source_unavailable", `What there is to do is not known: ${g.failing}`);
    if (anythingToDo(g) !== null) throw conflictWith("nothing_to_do", "There is nothing to do about now.");
    return g;
  }

  // One move of one of them, decided, compared with what was read, made and recorded together (`work`: makes it, and says in
  // a few words what it was).
  private async move(actor: Actor, verb: Verb, id: string, expected: number, work: (f: Found) => Promise<string>): Promise<AutonomyOccurrenceDetail> {
    assertPerson(actor, VERBS[verb]);
    const { orbitId, actor: who } = actor.command;
    const seen = await this.known(orbitId, id);
    await this.governance.command(actor, `finding.${verb}`, seen.id, async () => {
      await this.governance.authorize(actor, "autonomy.configure", seen.employeeId, { subject: seen.id });
      const at = this.clock.now();
      const s = await this.standings.of(orbitId, seen.employeeId, at.getTime(), true);
      const r = await this.responsibilities.get(orbitId, seen.responsibilityId, true);
      const o = await this.occurrences.get(orbitId, seen.id, true);
      if (s === null || r === null || o === null) throw missing("What was found");
      if (o.version !== expected) throw stale("It has moved on since you read it: look at it as it is now.", { version: o.version });
      if (o.settledAt !== null) throw conflictWith("already_settled", o.missionId === null ? "It is settled already: nothing of it waits." : "Work on it was begun already: that is a mission, and you can do with it what you can with any.", { missionId: o.missionId });
      if (isByHand(o) && verb !== "call_off") throw conflictWith("run_by_hand", "You had this run yourself, so it stands in no line: it waits for your approval, or you call it off.");
      const said = await work({ since: { orbitId, by: { kind: "person", id: who }, at: at.toISOString() }, o, r, s, now: at.getTime() });
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, `finding.${verb}`, "occurrence", o.id, o.version, said);
    });
    return this.queues.occurrence(orbitId, seen.id);
  }

  private async known(orbitId: string, id: string): Promise<Occurrence> {
    const o = isWorkforceId(id) ? await this.occurrences.get(orbitId, id) : null;
    if (o === null) throw missing("What was found");
    return o;
  }
}
