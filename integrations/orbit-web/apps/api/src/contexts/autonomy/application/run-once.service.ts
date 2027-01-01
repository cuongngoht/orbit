// A RESPONSIBILITY RUN ONCE, because a person says so (0.9.1, ADR 0069): one piece of its work, now, whenever it looks for it
// by itself, and whether or not it or its employee is switched on. It is a yes to this one piece -- to exactly what the
// responsibility says now, named by its digest -- and switches nothing on: where no yes of somebody's covers that already,
// one is kept for this piece alone, and ends with it.
//
// What it is about is whatever there is to do about, where its work is that: by the hour, or whenever a person says so. It is
// gathered as every time's is -- since the last of them; where there never was one, of the day before -- and where nothing is
// there, nothing begins; where a source cannot be read, that is the answer. What waits for one thing to happen is about that
// thing, and nobody here knows which the person means: their having it run says what they want by its words alone.
//
// It goes the way everything an employee begins by itself goes: the account's policy decides it as the employee's own work
// (and where the policy asks for an approval, it waits for one), its mission is done apart from what the employee is given,
// and what it then reaches and does is decided as it does it. It counts among what the employee began today; no limit of
// how often anything begins by itself holds a person back from it. One at a time: the one before has to be done first.
import { Inject, Injectable } from "@nestjs/common";
import { checkRunResponsibility, IDEMPOTENCY_HEADER, isIdempotencyKey } from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, invalid, missing, refused } from "../../shared/domain.js";
import { Idempotency, type IdempotencyScope, type StoredAnswer } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import type { ConnectorRefusals } from "../../work/application/mission-repositories.port.js";
import { anythingToDo } from "../domain/evaluation.js";
import { BY_HAND, type Gathering, type Occurrence } from "../domain/occurrence.js";
import { reasonOf } from "../domain/reasons.js";
import { assertMay, covers, type Responsibility } from "../domain/responsibility.js";
import { pressingOf } from "../domain/work.js";
import { AutonomyReader } from "../infrastructure/autonomy.reader.js";
import { OccurrencesRepository, type StepNote } from "../infrastructure/occurrences.repository.js";
import { AutonomyProfilesRepository } from "../infrastructure/profiles.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { Judging } from "./judging.js";
import { ResponsibilityViews } from "./responsibility-views.js";
import { Standings, type Stand } from "./standings.js";
import { WorkStarts, type Start } from "./work-starts.js";

const COMMAND = "responsibility.run_once";
// How long a yes to one piece of work holds, at most: until it is done, however often that is sent back.
const YES_MS = 30 * 86_400_000;
// How long it is in hand here: one transaction.
const IN_HAND_MS = 60_000;
// (A person says what they want done by the responsibility itself: nothing was found anywhere.)
const NOWHERE = { repositories: [] };

function saidOf({ state, missionId, gathered }: Occurrence, name: string): string {
  if (state === "LINKED") return `mission ${missionId} begun for ${name}`;
  if (state !== "NO_ACTION") return `${name} waits for an approval to begin`;
  return gathered !== null && gathered.taken.length > 0 ? `somebody is at everything there was for ${name} to do` : `there was nothing for ${name} to do`;
}

@Injectable()
export class RunOnce {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(OccurrencesRepository) private readonly occurrences: OccurrencesRepository,
    @Inject(AutonomyReader) private readonly reader: AutonomyReader,
    @Inject(ResponsibilityViews) private readonly views: ResponsibilityViews,
    @Inject(Standings) private readonly standings: Standings,
    @Inject(Judging) private readonly judging: Judging,
    @Inject(WorkStarts) private readonly starts: WorkStarts,
    @Inject(Idempotency) private readonly idempotency: Idempotency,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  async run(actor: Actor, id: string, body: unknown, key: unknown): Promise<StoredAnswer> {
    assertPerson(actor, "has a responsibility run");
    const { digest } = accepted(checkRunResponsibility(body));
    if (!isIdempotencyKey(key)) throw invalid("idempotency_key_required", `Send ${IDEMPOTENCY_HEADER} (8-128 letters, digits, dots, dashes, colons or underscores) with every run.`);
    const { orbitId, actor: who } = actor.command;
    const seen = await this.views.known(orbitId, id);
    const scope: IdempotencyScope = { orbitId, actor: who, operation: "responsibilities.run", key };
    const repositories = await this.starts.repositories(orbitId, seen.document, NOWHERE);
    const against = await this.starts.refusals(scope, repositories);
    return this.governance.command(actor, COMMAND, seen.id, async () => {
      const request = { id: seen.id, digest };
      const prior = await this.idempotency.begin(scope, request);
      if (prior !== null) return prior;
      await this.governance.authorize(actor, "autonomy.configure", seen.employeeId, { subject: seen.id });
      const r = await this.held(orbitId, seen, digest);
      const e = await this.views.employee(orbitId, r.employeeId);
      const barred = await this.starts.barred(orbitId, r, e, NOWHERE, await this.views.started(orbitId, r.id));
      if (barred !== null) throw barred;
      const at = this.clock.now().toISOString();
      const by: StepNote["by"] = { kind: "person", id: who };
      const gathered = await this.toDo(orbitId, r, Date.parse(at));
      const o = await this.asked(actor, r, gathered, at, by);
      const nothing = anythingToDo(gathered);
      const after =
        nothing?.to === "NO_ACTION"
          ? await this.occurrences.step(orbitId, o, "NO_ACTION", "sweep", { decision: nothing.decision, reason: nothing.reason }, at, { by })
          : await this.begin({ orbitId, o, e, document: r.document, digest: r.digest, repositories, reading: null, pressing: pressingOf(r.document, o) }, await this.yes(orbitId, r, who, at), against, at, by);
      await this.outbox.touched(orbitId, ["autonomy"]);
      await this.governance.recorded(actor, COMMAND, "responsibility", r.id, r.version, saidOf(after, e.name));
      const answer: StoredAnswer = { status: 201, body: await this.reader.occurrence(orbitId, o.id) };
      await this.idempotency.complete(scope, request, answer);
      return answer;
    });
  }

  // The responsibility, held: still what the person read, and with none of theirs under way.
  private async held(orbitId: string, seen: Responsibility, digest: string): Promise<Responsibility> {
    await this.profiles.get(orbitId, seen.employeeId, true);
    const r = await this.responsibilities.get(orbitId, seen.id, true);
    if (r === null) throw missing("Responsibility");
    assertMay(r.state, "run once");
    if (r.digest !== digest || r.digest !== seen.digest) throw conflictWith("digest_changed", "What you say yes to is not what this responsibility says now: read it again.", { digest: r.digest });
    const before = await this.reader.byHand(orbitId, r.id);
    if (before !== null) throw conflictWith("already_running", before.missionId === null ? "You had it run already: that waits for your approval." : "You had it run already, and it is still at that.", before);
    return r;
  }

  // What there is to do about (null: it looks nowhere, or waits for one thing at a time).
  private async toDo(orbitId: string, r: Responsibility, now: number): Promise<Gathering | null> {
    const { trigger, sources } = r.document;
    if (sources.length === 0 || (trigger.kind !== "time" && trigger.kind !== "manual")) return null;
    const s = (await this.standings.of(orbitId, r.employeeId, now)) as Stand;
    const g = await this.judging.gather({ orbitId, r, s, now });
    if ("failing" in g) throw conflictWith("source_unavailable", `What there is to do is not known: ${g.failing}`);
    return g;
  }

  // What the person asked for, as everything found is kept -- and in hand here until it is decided.
  private async asked(actor: Actor, r: Responsibility, gathered: Gathering | null, at: string, by: StepNote["by"]): Promise<Occurrence> {
    const { orbitId, correlationId } = actor.command;
    const o = await this.occurrences.found(orbitId, { responsibilityId: r.id, employeeId: r.employeeId, revision: r.revision }, { subject: `run:${randomUUID()}`, round: "1", what: BY_HAND, workType: null, title: r.document.name, url: null, facts: {}, source: "person", entry: null, correlationId, causalDepth: 0, reference: "", repositories: [] }, at, { by });
    return this.occurrences.step(orbitId, o as Occurrence, "EVALUATING", "sweep", { hand: randomUUID(), dueAt: new Date(Date.parse(at) + IN_HAND_MS).toISOString(), ...(gathered === null ? {} : { gathered }) }, at);
  }

  // The yes it rests on: the one in force, where that is to what it says now, else this person's to this one piece.
  private async yes(orbitId: string, r: Responsibility, who: string, at: string): Promise<string> {
    const kept = await this.responsibilities.authorization(orbitId, r.id);
    if (kept !== null && covers(kept, r.digest, Date.parse(at))) return kept.id;
    const id = randomUUID();
    const { actions, sources, resources, limits } = r.document;
    await this.responsibilities.authorize(orbitId, { id, once: true, responsibilityId: r.id, employeeId: r.employeeId, revision: r.revision, digest: r.digest, actions, scope: { sources, resources, limits }, grantedBy: who, grantedAt: at, expiresAt: new Date(Date.parse(at) + YES_MS).toISOString() });
    return id;
  }

  private async begin(s: Start, authorizationId: string, against: ConnectorRefusals, at: string, by: StepNote["by"]): Promise<Occurrence> {
    const d = await this.starts.decide(s);
    const evidence = { decision: d.decisionId };
    if (d.verdict === "deny") throw this.governance.refusedOn(d, refused("policy_denied", `The account's policy does not let ${s.e.name} begin this (${d.reasonCodes.join(", ")}). Decision ${d.decisionId}.`, { decisionId: d.decisionId, reasonCodes: d.reasonCodes }));
    if (d.verdict === "require_approval") {
      const approval = await this.starts.ask(s, d, `${s.e.name} would begin one piece of work for its responsibility "${s.document.name}", because you had it run.`);
      return this.occurrences.step(s.orbitId, s.o, "WAITING_APPROVAL", "sweep", { decision: "CREATE_NEW_WORK", reason: reasonOf("policy_asks"), authorizationId, approvalId: approval.id }, at, { by, evidence });
    }
    const missionId = await this.starts.make(s, against);
    return this.occurrences.step(s.orbitId, s.o, "LINKED", "sweep", { decision: "CREATE_NEW_WORK", reason: reasonOf("started"), authorizationId, missionId, began: true }, at, { by, evidence });
  }
}
