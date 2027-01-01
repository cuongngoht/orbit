// ONE PIECE OF AN EMPLOYEE'S OWN WORK, BEGUN (0.9.1, ADR 0069): whether anything is in its way, what the account's policy says
// of it, and its mission made -- through the one command every mission is made by, as the employee's own (autonomyActor), so
// what its department's policy says and what was narrowed for it alone decide it too. Nobody begins one but through here: a
// person who has a responsibility run once, and an approval of one that waited for it.
//
// Whoever calls holds the account's audit chain, the employee's profile and the responsibility: what was looked at is what
// the work begins on.
import { Inject, Injectable } from "@nestjs/common";
import { MAX_MISSION_REPOSITORIES, type MissionRepositoryRequest, type ResponsibilityDocument } from "@orbit-web/contracts";
import { canonicalJson, fingerprintOf } from "@orbit-web/governance-core";
import { AccessStore } from "../../../modules/employee-access/access.store.js";
import { ApprovalService } from "../../../modules/governance/approvals.service.js";
import { PolicyService, type Decision } from "../../../modules/governance/policy.service.js";
import { sha256, type ApprovalRecord } from "../../../infra/governance/stores.js";
import { autonomyActor, grantOf, type Actor } from "../../shared/application/commands.js";
import { conflictWith, unprocessable, type DomainError } from "../../shared/domain.js";
import type { IdempotencyScope } from "../../shared/infrastructure/idempotency.js";
import type { ConnectorRefusals } from "../../work/application/mission-repositories.port.js";
import { MissionsService } from "../../work/application/missions.service.js";
import { isOfWork } from "../domain/fitness.js";
import type { Occurrence } from "../domain/occurrence.js";
import { cannotHave, CANNOT_WORDS } from "../domain/profile.js";
import type { Responsibility } from "../domain/responsibility.js";
import { workOf } from "../domain/work.js";
import { AutonomyProfilesRepository, type EmployeeOfProfile } from "../infrastructure/profiles.repository.js";
import { ResponsibilityFitness } from "./fitness.service.js";

export const BEGIN = "autonomy.execute";
const ENVIRONMENT = "local";

// One that may begin: what was found, whose it is, and what its responsibility said of it then.
export interface Start {
  orbitId: string;
  o: Occurrence;
  e: EmployeeOfProfile;
  document: ResponsibilityDocument;
  // What it brings along of the company's repositories, as a mission names them.
  repositories: readonly MissionRepositoryRequest[];
}

@Injectable()
export class WorkStarts {
  constructor(
    @Inject(AutonomyProfilesRepository) private readonly profiles: AutonomyProfilesRepository,
    @Inject(ResponsibilityFitness) private readonly fitness: ResponsibilityFitness,
    @Inject(AccessStore) private readonly catalog: AccessStore,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(MissionsService) private readonly missions: MissionsService,
  ) {}

  // What its work brings along (nothing, where it may read no repository).
  async repositories(orbitId: string, d: ResponsibilityDocument): Promise<MissionRepositoryRequest[]> {
    if (!d.actions.includes("repository.read")) return [];
    const named = await Promise.all(d.resources.repositories.map((id) => this.catalog.entry(orbitId, id)));
    return named.flatMap((r) => (r === null ? [] : [{ source: r.source, id: r.externalId, branch: null }]));
  }

  // What the connectors have against those: asked with no transaction open (`scope`: whoever was answered before asks nobody).
  refusals(scope: IdempotencyScope, repositories: readonly MissionRepositoryRequest[]): Promise<ConnectorRefusals> {
    return this.missions.connectorRefusals(scope, repositories);
  }

  // What is in the way of a piece of a responsibility's work now, whoever wants it begun (null: nothing). What it watches and
  // when it looks is not asked: this is about doing it. `started`: how many it has begun, ever.
  async barred(orbitId: string, r: Responsibility, e: EmployeeOfProfile, started: number): Promise<DomainError | null> {
    const cannot = cannotHave(e);
    if (cannot !== null) return unprocessable("autonomy_not_possible", CANNOT_WORDS[cannot], { reason: cannot });
    if (r.problems.length > 0) return unprocessable("responsibility_unreadable", `What this responsibility says cannot be read (${r.problems.slice(0, 3).join("; ")}): save it again first.`);
    if ((await this.profiles.stop(orbitId)).since !== null) return conflictWith("autonomy_stopped", "The company's emergency stop holds everybody: nothing an employee looks after begins before it is lifted.");
    if (e.employment !== "active" && e.employment !== "probation") return conflictWith("employee_away", `${e.name} does not work now: what it looks after waits until it does.`);
    if (r.document.actions.includes("repository.read") && r.document.resources.repositories.length > MAX_MISSION_REPOSITORIES) return unprocessable("too_many_repositories", `One piece of work brings at most ${MAX_MISSION_REPOSITORIES} repositories along, and it names ${r.document.resources.repositories.length}: with nothing found that says which, it cannot be run.`);
    return this.fitness.refusal(orbitId, e, r.document, started, "run", isOfWork);
  }

  // The account's policy decides whether it may begin (and records the decision).
  decide(s: Start): Promise<Decision> {
    const actor = this.actorOf(s);
    return this.policy.decide(actor.governance, { action: BEGIN, resource: s.e.id, environment: ENVIRONMENT, scope: "ACCOUNT", params: this.paramsOf(s), ...grantOf(actor) });
  }

  // The owner is asked to let exactly this piece of work begin.
  ask(s: Start, d: Decision, summary: string): Promise<ApprovalRecord> {
    return this.approvals.request(this.actorOf(s).governance, { action: BEGIN, environment: ENVIRONMENT, fingerprint: d.fingerprint as string, params: this.paramsOf(s), summary, decisionId: d.decisionId, workspaceId: null, agentId: null, runId: null, change: null });
  }

  // What an approval of it is bound to, as it stands now.
  fingerprint(s: Start): string {
    return fingerprintOf(BEGIN, ENVIRONMENT, this.paramsOf(s), sha256);
  }

  // Its mission, made and its employee at it. What the office refuses is thrown as the office says it, and nothing of it
  // is kept. (A try has a key of its own: what one was refused is no answer to the next.)
  async make(s: Start, against: ConnectorRefusals): Promise<string> {
    const { o, document } = s;
    const answer = await this.missions.create(
      this.actorOf(s), workOf(s.e.id, document, s.repositories), this.keyOf(s),
      { kind: "responsibility", responsibilityId: o.responsibilityId, occurrenceId: o.id, causalDepth: o.causalDepth },
      { template: null, input: null, runCeiling: { timeoutMinutes: document.limits.minutesPerAttempt } }, null, against,
    );
    const { missionId } = answer.body as { missionId?: unknown };
    if (typeof missionId !== "string") throw conflictWith("not_made", "The office did not make its mission.");
    return missionId;
  }

  // The request its mission is made by: what was asked of the connectors is kept under it.
  scopeOf(s: Start): IdempotencyScope {
    return { orbitId: s.orbitId, actor: this.actorOf(s).command.actor, operation: "missions.create", key: this.keyOf(s) };
  }

  private keyOf({ o }: Start): string {
    return `${o.id}:${o.tries}`;
  }

  actorOf({ orbitId, e, o }: Start): Actor {
    return autonomyActor(orbitId, e, o.correlationId, o.id);
  }

  private paramsOf({ o, e, document, repositories }: Start): ApprovalRecord["params"] {
    return { occurrence: o.id, employee: o.employeeId, responsibility: o.responsibilityId, revision: o.revision, subject: o.subject, round: o.round, workDigest: sha256(canonicalJson(workOf(e.id, document, repositories))) };
  }
}
