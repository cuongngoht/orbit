// ONE PIECE OF AN EMPLOYEE'S OWN WORK, BEGUN (0.9.1, ADR 0069): whether anything is in its way, what the account's policy says
// of it, and its mission made -- through the one command every mission is made by, as the employee's own (autonomyActor), so
// what its department's policy says and what was narrowed for it alone decide it too. Nobody begins one but through here: an
// employee whose turn it is, a person who has a responsibility run once, and an approval of one that waited for it.
//
// What may begin is one thing in every detail -- what is to be done, what it is called, what goes along with it -- and an
// approval of it is bound to all of that (`fingerprint`): a word that changed since is a thing nobody approved.
//
// Its mission and its claim to what it is about are made together (claims.repository.ts): where somebody has that already,
// for the same purpose, neither is.
//
// Whoever calls holds the account's audit chain, the employee's profile and the responsibility: what was looked at is what
// the work begins on.
import { HttpStatus, Inject, Injectable } from "@nestjs/common";
import { MAX_MISSION_REPOSITORIES, type FailureClass, type MissionRepositoryRequest, type ResponsibilityDocument } from "@orbit-web/contracts";
import { canonicalJson, fingerprintOf } from "@orbit-web/governance-core";
import { ApiError } from "../../../common/errors.js";
import { CLOCK, type Clock } from "../../../core/clock.js";
import { Db } from "../../../infra/db/db.js";
import { ApprovalStore, sha256, type ApprovalRecord } from "../../../infra/governance/stores.js";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { PolicyService, type Decision } from "../../../modules/governance/policy.service.js";
import { autonomyActor, grantOf, type Actor } from "../../shared/application/commands.js";
import { conflictWith, DomainError, unprocessable } from "../../shared/domain.js";
import type { IdempotencyScope } from "../../shared/infrastructure/idempotency.js";
import type { ConnectorRefusals } from "../../work/application/mission-repositories.port.js";
import { MissionsService } from "../../work/application/missions.service.js";
import { failureOf, TAKEN } from "../domain/evaluation.js";
import { isOfWork } from "../domain/fitness.js";
import { isOneThing, type Occurrence } from "../domain/occurrence.js";
import { cannotHave, CANNOT_WORDS } from "../domain/profile.js";
import type { Responsibility } from "../domain/responsibility.js";
import { showsOf } from "../domain/verification.js";
import { depthOf, inputOf, pressingOf, priorityOf, titleOf, workedOn, worksOn, workOf, type Pressing } from "../domain/work.js";
import { ClaimsRepository } from "../infrastructure/claims.repository.js";
import { AutonomyProfilesRepository, type EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { ReadingsRepository, type Reading } from "../infrastructure/readings.repository.js";
import { ResponsibilitiesRepository } from "../infrastructure/responsibilities.repository.js";
import { purposeNameOf } from "./digest.js";
import { ResponsibilityFitness } from "./fitness.service.js";

export const BEGIN = "autonomy.execute";
const ENVIRONMENT = "local";
// What a connector's own refusal is, among the office's.
const KINDS: Partial<Record<number, string>> = { [HttpStatus.FORBIDDEN]: "forbidden", [HttpStatus.TOO_MANY_REQUESTS]: "limited", [HttpStatus.BAD_GATEWAY]: "unavailable", [HttpStatus.SERVICE_UNAVAILABLE]: "unavailable", [HttpStatus.GATEWAY_TIMEOUT]: "unavailable" };

// What the office or a connector has against something, as an answer: why, and what kind of failure that is (null: it is no refusal).
export function refusalOf(err: unknown): { why: string; failure: FailureClass } | null {
  if (err instanceof DomainError) return { why: err.message, failure: failureOf(err.kind, err.code) };
  return err instanceof ApiError ? { why: err.message, failure: failureOf(KINDS[err.getStatus()] ?? "invalid", err.code) } : null;
}

// One that may begin: what was found, whose it is, and what its responsibility said when it was last looked at.
export interface Start {
  orbitId: string;
  o: Occurrence;
  e: EmployeeOfProfile;
  document: ResponsibilityDocument;
  digest: string;
  // What it brings along of the company's repositories, as a mission names them.
  repositories: readonly MissionRepositoryRequest[];
  // What its employee's AI said of it (null: nothing that is kept).
  reading: Reading | null;
  // How its first attempt stands among everything that waits to run.
  pressing: Pressing;
}

@Injectable()
export class WorkStarts {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(ResponsibilitiesRepository) private readonly responsibilities: ResponsibilitiesRepository,
    @Inject(ReadingsRepository) private readonly readings: ReadingsRepository,
    @Inject(ClaimsRepository) private readonly claims: ClaimsRepository,
    @Inject(ResponsibilityFitness) private readonly fitness: ResponsibilityFitness,
    @Inject(AccessStore) private readonly catalog: AccessStore,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(ApprovalStore) private readonly asked: ApprovalStore,
    @Inject(MissionsService) private readonly missions: MissionsService,
    @Inject(CLOCK) private readonly clock: Clock,
  ) {}

  // Something found, as its work would begin: by what its responsibility said when it was last looked at (null: there is no
  // such thing, or nobody whose it is).
  async of(orbitId: string, o: Occurrence): Promise<Start | null> {
    const said = await this.responsibilities.revision(orbitId, o.responsibilityId, o.revision);
    const e = await this.profiles.employee(orbitId, o.employeeId);
    if (said === null || e === null) return null;
    return { orbitId, o, e, document: said.document, digest: said.digest, repositories: await this.repositories(orbitId, said.document, o), reading: o.readingId === null ? null : await this.readings.get(orbitId, o.readingId), pressing: pressingOf(said.document, o) };
  }

  // What its work brings along: of the repositories it names, those it is about (nothing, where it may read no repository).
  async repositories(orbitId: string, d: ResponsibilityDocument, o: Pick<Occurrence, "repositories">): Promise<MissionRepositoryRequest[]> {
    if (!d.actions.includes("repository.read")) return [];
    const named = await Promise.all(workedOn(d, o).map((id) => this.catalog.entry(orbitId, id)));
    return named.flatMap((r) => (r === null ? [] : [{ source: r.source, id: r.externalId, branch: null }]));
  }

  // What the connectors have against those: asked with no transaction open (`scope`: whoever was answered before asks nobody).
  refusals(scope: IdempotencyScope, repositories: readonly MissionRepositoryRequest[]): Promise<ConnectorRefusals> {
    return this.missions.connectorRefusals(scope, repositories);
  }

  // What is in the way of a piece of a responsibility's work now, whoever wants it begun (null: nothing). What it watches and
  // when it looks is not asked: this is about doing it -- and, of the repositories it names, about those this piece is about.
  // `started`: how many it has begun, ever.
  async barred(orbitId: string, r: Responsibility, e: EmployeeOfProfile, o: Pick<Occurrence, "repositories">, started: number): Promise<DomainError | null> {
    return this.never(r, e) ?? (await this.heldUp(orbitId, e)) ?? this.lacks(orbitId, r, e, o, started);
  }

  // Why nobody could ever do it as it is (null: somebody can).
  never(r: Pick<Responsibility, "problems">, e: EmployeeOfProfile): DomainError | null {
    const cannot = cannotHave(e);
    if (cannot !== null) return unprocessable("autonomy_not_possible", CANNOT_WORDS[cannot], { reason: cannot });
    return r.problems.length === 0 ? null : unprocessable("responsibility_unreadable", `What this responsibility says cannot be read (${r.problems.slice(0, 3).join("; ")}): save it again first.`);
  }

  // What holds everybody, or this employee, for now.
  private async heldUp(orbitId: string, e: EmployeeOfProfile): Promise<DomainError | null> {
    if ((await this.profiles.stop(orbitId)).since !== null) return conflictWith("autonomy_stopped", "The company's emergency stop holds everybody: nothing an employee looks after begins before it is lifted.");
    return e.employment === "active" || e.employment === "probation" ? null : conflictWith("employee_away", `${e.name} does not work now: what it looks after waits until it does.`);
  }

  // What doing it needs, and is not there.
  async lacks(orbitId: string, r: Responsibility, e: EmployeeOfProfile, o: Pick<Occurrence, "repositories">, started: number): Promise<DomainError | null> {
    const repositories = workedOn(r.document, o);
    if (r.document.actions.includes("repository.read") && repositories.length > MAX_MISSION_REPOSITORIES) return unprocessable("too_many_repositories", `One piece of work brings at most ${MAX_MISSION_REPOSITORIES} repositories along, and this one is about ${repositories.length}: with nothing that says which, it cannot be run.`);
    return this.fitness.refusal(orbitId, e, { ...r.document, resources: { ...r.document.resources, repositories } }, started, "run", isOfWork);
  }

  // The account's policy decides whether it may begin (and records the decision).
  decide(s: Start): Promise<Decision> {
    const actor = this.actorOf(s);
    return this.policy.decide(actor.governance, { action: BEGIN, resource: s.e.id, environment: ENVIRONMENT, scope: "ACCOUNT", params: this.paramsOf(s), ...grantOf(actor) });
  }

  // The owner is asked to let exactly this piece of work begin (the policy asks, or its employee does: the same question).
  ask(s: Start, d: Decision, summary: string): Promise<ApprovalRecord> {
    return this.approvals.request(this.actorOf(s).governance, { action: BEGIN, environment: ENVIRONMENT, fingerprint: this.fingerprint(s), params: this.paramsOf(s), summary, decisionId: d.decisionId, workspaceId: null, agentId: null, runId: null, change: null });
  }

  // Whether the owner approved exactly this, and the approval was presented for it.
  async approved(s: Start): Promise<boolean> {
    const a = s.o.approvalId === null ? null : await this.asked.get(s.orbitId, s.o.approvalId);
    return a !== null && a.state === "consumed" && a.fingerprint === this.fingerprint(s);
  }

  // What an approval of it is bound to, as it stands now.
  fingerprint(s: Start): string {
    return fingerprintOf(BEGIN, ENVIRONMENT, this.paramsOf(s), sha256);
  }

  // Its mission, made and its employee at it, and what it is about claimed for it. What the office refuses is thrown as the
  // office says it, and nothing of it is kept. (A try has a key of its own: what one was refused is no answer to the next.)
  make(s: Start, against: ConnectorRefusals): Promise<string> {
    const { o, document, reading, pressing } = s;
    return this.db.tx(async () => {
      const answer = await this.missions.create(
        this.actorOf(s), { ...workOf(s.e.id, document, s.repositories), priority: priorityOf(document, o) }, this.keyOf(s),
        { kind: "responsibility", responsibilityId: o.responsibilityId, occurrenceId: o.id, causalDepth: depthOf(o) },
        { template: null, title: titleOf(document, o), input: inputOf(document, o, reading?.said ?? null), runCeiling: { timeoutMinutes: document.limits.minutesPerAttempt }, shows: showsOf(document, o), ...(pressing === null ? {} : { pressing }) }, null, against,
      );
      const { missionId } = answer.body as { missionId?: unknown };
      if (typeof missionId !== "string") throw conflictWith("not_made", "The office did not make its mission.");
      await this.claimed(s, missionId);
      return missionId;
    });
  }

  // What a mission is about is its employee's from now on, for that purpose -- or nobody makes it: of one thing that was found,
  // all of it. (Of several things it was given to do about, those somebody has meanwhile stay theirs: its owner said yes to
  // all of them.)
  async claimed({ orbitId, o, document }: Pick<Start, "orbitId" | "o" | "document">, missionId: string): Promise<void> {
    const things = worksOn(document, o);
    if (things.length === 0) return;
    const at = this.clock.now().toISOString();
    const purpose = purposeNameOf({ id: o.responsibilityId, document });
    await this.claims.settle(orbitId, things.map((t) => t.subject), purpose, at);
    const one = isOneThing(o);
    const its = await this.claims.claim(orbitId, { purpose, occurrenceId: o.id, responsibilityId: o.responsibilityId, employeeId: o.employeeId, missionId }, things, !one && things.length > 1, at);
    if (one && its < things.length) throw conflictWith(TAKEN, "Somebody began on the same meanwhile.");
  }

  // The same, where what the office or a connector has against it is an answer: why, and what kind of failure that is.
  async tried(s: Start, against: ConnectorRefusals): Promise<{ missionId: string } | { why: string; failure: FailureClass }> {
    try {
      return { missionId: await this.make(s, against) };
    } catch (err) {
      const refused = refusalOf(err);
      if (refused === null) throw err;
      return refused;
    }
  }

  // The request its mission is made by: what was asked of the connectors is kept under it.
  scopeOf(s: Start): IdempotencyScope {
    return { orbitId: s.orbitId, actor: this.actorOf(s).command.actor, operation: "missions.create", key: this.keyOf(s) };
  }

  private keyOf({ o }: Start): string {
    return `${o.id}:${o.version}`;
  }

  actorOf({ orbitId, e, o }: Start): Actor {
    return autonomyActor(orbitId, e, o.correlationId, o.id);
  }

  private paramsOf({ o, e, document, repositories, reading }: Start): ApprovalRecord["params"] {
    const work = { work: workOf(e.id, document, repositories), title: titleOf(document, o), input: inputOf(document, o, reading?.said ?? null) };
    return { occurrence: o.id, employee: o.employeeId, responsibility: o.responsibilityId, revision: o.revision, subject: o.subject, round: o.round, workDigest: sha256(canonicalJson(work)) };
  }
}
