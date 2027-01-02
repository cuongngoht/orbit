// WORK MANAGEMENT's commands: the ONE write path for giving work and deciding on its result.
//
// CREATE (POST /api/missions, Idempotency-Key): in ONE transaction, holding the employee's row first -- authorize under
// the account's policy, check eligibility, sources and the execution asked, create the mission and its assignment, and
// either CLAIM the employee now (reservation + run intent + events) or QUEUE it. "Start now" on a busy employee answers
// 409 employee_busy and creates NOTHING; "enqueue" queues it (202). The same key and request answer the same result.
//
// REVIEW: accept and request-revision name the handoff digest the person was looking at, and the assignment version
// (If-Match); a newer handoff or version refuses them. A revision keeps the employee and starts a new attempt under a
// new fence; an acceptance completes the assignment and releases its reservation in the same transaction, after which
// the scheduler gives the employee its next queued work.
//
// TARGETS (ADR 0061 §8): a mission goes to an employee by name, to a DEPARTMENT (its manager in office) or to the CEO --
// resolved in the same transaction from the slot as it is then, and refused when it moved from what the person saw
// (409 target_changed), when nobody holds it (no_ceo, no_manager) or its holder is suspended (appointment_suspended).
//
// RUN OUTCOMES (RunOutcomes, reported by Execution): Work decides what a run's end means for the assignment.
import { SECURITY_HOLDS, type SecurityHolds } from "./security-holds.port.js";
import { FACTORY_VERIFICATION_GATE, type FactoryRefusal, type FactoryVerificationGate } from "./factory-verification-gate.port.js";
import type { AppConfig } from "../../../config/config.js";
import { agingMinutesOf } from "../../../config/scheduling-config.js";
import { cutText } from "../../../common/plain-text.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { Inject, Injectable, type OnModuleInit, Optional } from "@nestjs/common";
import type { Confinement, HandoffAnswers, MissionDelegation, MissionRepositoryRequest, RunPurpose } from "@orbit-web/contracts";
import { MISSION_REPOSITORIES, type ConnectorRefusals, type MissionRepositories, type MissionRepository as ResolvedRepository, type RepositoryHolders } from "./mission-repositories.port.js";
import {
  checkAccept,
  checkHandOver,
  checkAnswer,
  checkCreateMission,
  checkPrioritizeAssignment,
  checkReason,
  checkRequestRevision,
  isIdempotencyKey,
  isWorkforceId,
  type ClarificationKind,
  type CommandResult,
  type EmployeeBusyDetails,
  type ExpectedAssignee,
  type MissionAccepted,
  type MissionTarget,
  type MissionTargetPreview,
} from "@orbit-web/contracts";
import { createHash, randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { Db } from "../../../infra/db/db.js";
import { RunRequests } from "../../execution/application/run-requests.js";
import type { AttemptContext, DelegatedUnit, ResolvedChildArtifact, RunEnd, RunOutcomes, SubmittedHandoff, TeamRoom } from "../../execution/application/run-outcomes.port.js";
import { canDelegate } from "../domain/assistants.js";
import { scopeIsEmpty } from "../domain/authority.js";
import { guardFactoryCreation, guardFactoryHandover, isFactoryDestination } from "../domain/factory-guard.js";
import { CEO_NEEDS_DEPARTMENTS, resolveMissionTarget, sameAssignee, type ResolvedMissionTarget } from "../domain/target.js";
import { currentFactoryTransfer } from "./factory-transfer-context.js";
import { checkingRules, confinedRules, handInRefusal, heldRules, ownRules, rulesOf } from "../domain/roles.js";
import { allEnded, DONE } from "../domain/team.js";
import { retryPurpose, runPurposeIn } from "../domain/run-purpose.js";
import { OrgReader } from "../infrastructure/org.reader.js";
import { ClarificationsService } from "./clarifications.service.js";
import { assertPerson, OfficeGovernance, systemActor, type Actor } from "../../shared/application/commands.js";
import { conflictWith, DomainError, invalid, missing, refused, stale, unprocessable, type RaisedEvent } from "../../shared/domain.js";

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { Idempotency, type IdempotencyScope, type StoredAnswer } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { EmployeeEligibility, type Eligibility } from "../../workforce/application/eligibility.js";
import { HiringService } from "../../workforce/application/hiring.service.js";
import { Assignment, type Pinned } from "../domain/assignment.js";
import { Mission, type MissionData } from "../domain/mission.js";
import { AUTOMATED_ORIGIN_KINDS, isAutomated, isHeldToAYes, originFits, originRecord, type MissionOrigin, type TemplatePin } from "../domain/origin.js";
import { MissionInputRepository, type MissionInput } from "../infrastructure/mission-inputs.js";
import { acceptanceKey, DecisionRepository } from "../infrastructure/decisions.js";
import { AssignmentRepository, HandoffRepository, MissionRepository, type HandoffRecord } from "../infrastructure/repositories.js";
import { SourcesCheck } from "../infrastructure/sources.check.js";
import { AttemptDataService } from "./attempt-data.service.js";
import { CONFINED_WORK, type ConfinedWork } from "./confined-work.port.js";
import { TeamService } from "./team.service.js";

// One hand-in of work that has to show something (0.9.1), as it stands while it waits for somebody's decision.
export interface HandedInResult {
  missionId: string;
  assignmentId: string;
  handoffId: string;
  revision: number;
}

// What a mission is given beside its words: an input, kept as data, never in its brief. A template's mission (0.8.2) names the
// revision it was made from, and its input was held to that revision's schema already; one in a person's own words names
// none (0.9.0: work they gave from what waits for them), nor does what an employee's responsibility found (0.9.1).
export interface GivenInput {
  template: TemplatePin | null;
  // (Null: nothing beside its words.)
  input: MissionInput | null;
  // What only a FIRST request is held to (the template still active): a replay of its key answers what it was answered,
  // whatever became of the template since.
  whenFirst?: () => Promise<void>;
  // (0.9.0) Of one that Orbit Web has made about something of its own finding: what it is called -- made of names Orbit Web
  // checked, where a template has one title for all of its missions -- and what its work may not have.
  title?: string;
  confined?: Confinement;
  // (0.9.1) Of one its employee began by itself: how long an attempt of it may take at most; and whether everything in it
  // comes before all that does not run yet (`critical`), or its first attempt is new work like any other, because somebody
  // asked for it or it waited for days (`asked`) -- else nobody waits for it, and what anybody gave goes before it.
  runCeiling?: MissionData["runCeiling"];
  pressing?: "critical" | "asked";
  // ... and what it has to show with its result (null, or left out: nobody looks at that before its owner does).
  shows?: MissionData["shows"];
}

// Who takes what nobody has to accept.
const BY_ITSELF = "system:orbit-web";

// How much of what an employee began by itself is taken up in one look at their queue: the rest at the next one.
const OWN_CLAIMS_A_PASS = 20;

// The connectors have nothing against what a mission brings: it brings nothing, or they were asked already.
export const NOTHING_AGAINST: ConnectorRefusals = new Map();

const refusedBy = (r: FactoryRefusal): DomainError => new DomainError(r.kind, r.code, r.message, r.details);

const canonical = (v: unknown): string => {
  if (Array.isArray(v)) return `[${v.map(canonical).join(",")}]`;
  if (v !== null && typeof v === "object") return `{${Object.keys(v as object).sort().map((k) => `${JSON.stringify(k)}:${canonical((v as Record<string, unknown>)[k])}`).join(",")}}`;
  return JSON.stringify(v ?? null);
};

// The digest an acceptance names: the handoff's manifest and every artifact's hash (and what was said of its criteria, where
// that was asked).
export const handoffDigest = (o: { assignmentId: string; revision: number; summary: string; artifacts: { name: string; sha256: string; size: number }[]; claims: unknown[]; answers?: HandoffAnswers }): string =>
  createHash("sha256").update(canonical({ ...o, artifacts: [...o.artifacts].sort((a, b) => a.name.localeCompare(b.name)).map((a) => ({ name: a.name, sha256: a.sha256, size: a.size })) })).digest("hex");


// Whose access, besides the employee's own, lets a new mission bring a repository in: the departments the work may be
// passed to -- a department's work, that department; an appointed manager's, the department it manages; the CEO's, any.
function repositoryHolders(target: { kind: string; departmentId?: string }, appointment: { role: "ceo" | "manager"; departmentId: string | null; active: boolean } | null): RepositoryHolders {
  if (target.kind === "ceo" || (appointment?.active === true && appointment.role === "ceo")) return "all";
  if (target.kind === "department" && target.departmentId !== undefined) return [target.departmentId];
  return appointment?.active === true && appointment.departmentId !== null ? [appointment.departmentId] : [];
}
@Injectable()
export class MissionsService implements OnModuleInit, RunOutcomes {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(MissionRepository) private readonly missions: MissionRepository,
    @Inject(AssignmentRepository) private readonly assignments: AssignmentRepository,
    @Inject(HandoffRepository) private readonly handoffs: HandoffRepository,
    @Inject(DecisionRepository) private readonly decisions: DecisionRepository,
    @Inject(EmployeeEligibility) private readonly eligibility: EmployeeEligibility,
    @Inject(HiringService) private readonly hiring: HiringService,
    @Inject(RunRequests) private readonly runs: RunRequests,
    @Inject(SourcesCheck) private readonly sources: SourcesCheck,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(Idempotency) private readonly idempotency: Idempotency,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(TeamService) private readonly team: TeamService,
    @Inject(AttemptDataService) private readonly attemptData: AttemptDataService,
    @Inject(ClarificationsService) private readonly clarifications: ClarificationsService,
    @Inject(OrgReader) private readonly org: OrgReader,
    @Inject(MissionInputRepository) private readonly inputs: MissionInputRepository,
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Optional() @Inject(MISSION_REPOSITORIES) private readonly repositories: MissionRepositories | null = null,
    @Optional() @Inject(SECURITY_HOLDS) private readonly holds: SecurityHolds | null = null,
    @Optional() @Inject(FACTORY_VERIFICATION_GATE) private readonly factoryGate: FactoryVerificationGate | null = null,
    @Optional() @Inject(CONFINED_WORK) private readonly confined: ConfinedWork | null = null,
  ) {}

  onModuleInit(): void {
    // What an employee has is the work that holds them, and what they began by themselves beside it.
    this.hiring.useHeldWork({
      holds: async (orbitId, employeeId) => (await this.assignments.claimedBy(orbitId, employeeId)).length > 0,
      // Work that stands still already, or is ending, is left as it is: whoever stops an employee is never refused for it.
      // (What they began by themselves and handed in waits for its owner, and not for them: it stays where it can be taken.)
      pauseHeld: (actor, employeeId, reason) =>
        this.onClaimed(actor, employeeId, async (a) => (a.state === "PAUSED" || a.state === "CANCELLING" || (a.data.apart && a.state === "AWAITING_ACCEPTANCE") ? null : this.pauseIn(actor, a, reason))),
      cancelHeld: (actor, employeeId, reason) => this.onClaimed(actor, employeeId, async (a) => (a.state === "CANCELLING" ? null : this.cancelIn(actor, a, reason))),
      cancelOpen: (actor, employeeId, reason) => this.cancelOpen(actor, employeeId, reason),
    });
    // THE CASCADE: a lead that ends takes its open parts with it; an asker that ends withdraws its question.
    this.dispatcher.register({ id: "work.cascade", types: ["AssignmentCancelled", "AssignmentFailed"], handle: async (e) => this.cascade(e.accountId, e.aggregateId, e.correlationId, e.id) });
    // THE SCHEDULER: when an employee lets go of an assignment, becomes able to work, or gets queued work, the next item
    // of its queue is claimed through the same claim as a person's "start now".
    this.dispatcher.register({
      id: "work.scheduler",
      types: ["ReservationReleased", "AssignmentQueued", "EmployeeActivated", "SandboxReady", "ConnectionChanged", "EmployeeEmploymentChanged", "AssignmentHandedOver", "SecurityHoldLifted"],
      handle: async (event) => {
        const employeeId = typeof event.payload.employeeId === "string" ? event.payload.employeeId : event.aggregateType === "employee" ? event.aggregateId : null;
        if (employeeId !== null) await this.claimNext(event.accountId, employeeId, event.correlationId, event.id);
        else if (event.type === "ConnectionChanged") for (const id of await this.queuedEmployees(event.accountId)) await this.claimNext(event.accountId, id, event.correlationId, event.id);
      },
    });
  }

  // ---- giving work ------------------------------------------------------------------------------------------------

  // `origin`: who or what gave it (a person, a schedule's occurrence, the CEO conversation) -- said by every caller, and a
  // person's only when the actor is the account's owner. `given`: its input, and the template revision it is made from (a
  // template's mission: its key answers the same template revision and input again). `delegation` (0.8.2): the
  // departments the owner confirmed for a plan the CEO proposed -- kept on the mission, and what its repositories are held
  // to (the CEO passes the work to those departments alone). `against` (0.9.0): what the connectors said of its repositories,
  // from a caller that makes it in a transaction of its own and so asked before (connectorRefusals).
  //
  // (0.9.1) What an employee begins by itself (an origin of a responsibility) is done apart: what they hold is no reason to
  // refuse it or to have it wait, and it holds them from nothing. A CEO's or a manager's own is theirs to do. So is a
  // colleague's check of what came of that.
  async create(actor: Actor, body: unknown, key: unknown, origin: MissionOrigin, given: GivenInput | null = null, delegation: MissionDelegation | null = null, against: ConnectorRefusals | null = null): Promise<StoredAnswer> {
    if (!originFits(origin, actor.principal.kind)) throw refused("origin_not_a_person", "Only a person gives a person's mission: whatever else gives one says where it came from.");
    if (isRecord(body) && body.target !== undefined && body.targetEmployeeId !== undefined) {
      const t = body.target as { kind?: unknown; employeeId?: unknown };
      if (t?.kind !== "employee" || t.employeeId !== body.targetEmployeeId) throw unprocessable("target_conflict", "target and targetEmployeeId name different employees: send one of them.");
    }
    const req = accepted(checkCreateMission(given?.title === undefined || !isRecord(body) ? body : { ...body, title: given.title }));
    if (!isIdempotencyKey(key)) throw invalid("idempotency_key_required", "Send an Idempotency-Key header (8-128 letters, digits, dots, dashes, colons or underscores) with every new mission.");
    const orbitId = actor.command.orbitId;
    const scope: IdempotencyScope = { orbitId, actor: actor.command.actor, operation: "missions.create", key };
    // What the key names: the request -- or, for a template's mission, the template revision and the input (what it is
    // made of then, its deadline among it, follows from them).
    const template = given?.template ?? null;
    const shaped = { ...(given?.title === undefined ? {} : { title: given.title }), ...(given?.confined === undefined ? {} : { confined: given.confined }) };
    const own = isHeldToAYes(origin);
    const asked: unknown = template !== null ? { template, input: given?.input, ...shaped } : { ...req, ...(given === null ? {} : { input: given.input }), ...(delegation === null ? {} : { delegation: delegation.departments }) };
    const refusals = against ?? (await this.connectorRefusals(scope, req.repositories));
    try {
      return await this.governance.command(actor, "mission.create", req.target.kind === "employee" ? req.target.employeeId : req.target.kind, async () => {
        // A replay answers what the first request was answered, even after the slot moved.
        const prior = await this.idempotency.begin(scope, asked);
        if (prior !== null) return prior;
        await given?.whenFirst?.();
        const transferBinding = currentFactoryTransfer();
        // Guard the requested target before slot resolution so unstaffed SOFTWARE_FACTORY is refused as
        // factory_transfer_required rather than no_manager.
        const preFacts = await this.org.factoryDestination(
          orbitId,
          req.target.kind === "department" ? req.target.departmentId : null,
          req.target.kind === "employee" ? req.target.employeeId : null,
        );
        if (isFactoryDestination(preFacts) && transferBinding === null) {
          throw refused("factory_transfer_required", "Software Factory accepts work exclusively through an explicit owner-authorized requirement transfer (/api/factory/requirements/:id/transfer).");
        }
        const resolved = await this.resolveTarget(orbitId, req.target, req.expectedAssignee ?? null);
        const employeeId = resolved.employeeId;
        const resolvedFacts = await this.org.factoryDestination(
          orbitId,
          req.target.kind === "department" ? req.target.departmentId : null,
          employeeId,
        );
        const verdict = guardFactoryCreation(
          orbitId,
          { departmentId: req.target.kind === "department" ? req.target.departmentId : null, employeeId },
          resolvedFacts,
          transferBinding,
        );
        if (!verdict.allowed) {
          throw refused(verdict.code ?? "factory_transfer_required", verdict.message ?? "Software Factory transfer required.");
        }
        await this.governance.authorize(actor, "work.assign", employeeId, { employee: employeeId });
        // Work nobody gave in person goes to nobody a security incident holds for a person's review (0.8.2).
        const hold = isAutomated(origin) ? await this.holds?.employeeHeld(orbitId, employeeId) : null;
        if (hold) throw conflictWith("security_review_required", "A security incident holds this work's employee until a person reviews it: an external system's or an automation's work is not given to it before then.", { incidentId: hold.id });
        const el = await this.eligibility.of(orbitId, employeeId, true);
        if (el === null) throw missing("Employee");
        // A temporary assistant is its lead's, for one mission: nobody gives it a mission of its own.
        if (el.kind === "assistant") throw conflictWith("assistant_not_assignable", `${el.name} is a temporary assistant, engaged for one mission: only its lead gives it work.`, { employeeId });
        // The CEO gives work only to departments (roles.ts): by its slot or by its name, work for it waits for nobody.
        if (!own && el.appointment?.role === "ceo" && el.appointment.active && (await this.org.departmentsManaged(orbitId)) === 0) throw conflictWith("ceo_needs_departments", CEO_NEEDS_DEPARTMENTS, { target: req.target });
        if (req.workspaceId !== null) await this.sources.check(orbitId, req.workspaceId, req.sourceRevisionIds);
        const repositories = await this.repositoriesFor(orbitId, employeeId, req.repositories, delegation !== null ? delegation.departments.map((d) => d.departmentId) : repositoryHolders(req.target, el.appointment), refusals);
        const execution = req.execution === undefined ? el.execution : await this.hiring.executionFor(orbitId, { ...el.execution, ...(req.execution.model !== undefined ? { model: req.execution.model } : {}), ...(req.execution.effort !== undefined ? { effort: req.execution.effort } : {}) }, el.departmentId);
        const held = own ? null : await this.assignments.heldBy(orbitId, employeeId);
        if ((held !== null || !el.eligible) && req.whenBusy === "reject") throw await this.busy(orbitId, employeeId, held, el, actor.command.correlationId);
        const at = new Date().toISOString();
        const mission = Mission.create({ id: randomUUID(), orbitId, title: req.title, goal: req.goal, createdBy: actor.command.actor, acceptanceMode: req.acceptanceMode, acceptanceCriteria: req.acceptanceCriteria, deliverables: req.deliverables, researchWorkspaceId: req.workspaceId, sourceRevisionIds: req.sourceRevisionIds, deadline: req.deadline, priority: req.priority, origin: originRecord(origin, template), delegation, confined: given?.confined ?? null, runCeiling: given?.runCeiling ?? null, critical: given?.pressing === "critical", shows: given?.shows ?? null, createdAt: at });
        const target = { kind: req.target.kind, departmentId: req.target.kind === "department" ? req.target.departmentId : null, appointmentId: resolved.appointmentId, appointmentRevision: resolved.appointmentRevision };
        const a = Assignment.queued({ id: randomUUID(), orbitId, missionId: mission.id, parentId: null, unitKey: "root", employeeId, brief: { goal: req.goal, deliverables: req.deliverables, acceptanceCriteria: req.acceptanceCriteria, revisions: [], answers: [] }, execution: req.execution ?? null, priority: req.priority, eligibleAt: at, deadline: req.deadline, createdBy: actor.command.actor, createdAt: at, target, apart: own });
        await this.missions.insert(mission);
        if (given !== null && given.input !== null) await this.inputs.keep(orbitId, mission.id, given.input, at);
        if (repositories.length > 0) await this.repositories?.keep(orbitId, mission.id, repositories, actor.command.actor);
        const claimNow = held === null && el.eligible;
        // Open the mission's room only once the root assignment is actually claimed (never pre-commit for QUEUED missions).
        if (claimNow && !scopeIsEmpty(await this.team.scope(orbitId, a))) await this.team.ensureRoom(orbitId, mission.id, el.employeeId);
        if (claimNow) a.claim(this.pinOf(el, execution, req.execution ?? null), at);
        await this.assignments.save(a);
        const events: RaisedEvent[] = [...mission.pullEvents(), ...a.pullEvents()];
        if (claimNow) events.push(await this.runs.request({ orbitId, assignmentId: a.id, missionId: mission.id, employeeId: a.data.employeeId, fence: a.data.fence, priority: a.data.priority, execution, purpose: "work", wake: origin.kind === "check" ? "a colleague's result is to be checked" : own ? "its responsibility found this to do" : "given the work", own: own && given?.pressing !== "asked" }));
        await this.outbox.append(actor.command, events);
        const resourceVersion = await this.outbox.touched(orbitId, ["roster", "missions"], mission.id);
        await this.governance.recorded(actor, "mission.create", "mission", mission.id, 1, `${claimNow ? "claimed" : "queued"} for ${el.name}`);
        const answer: StoredAnswer = {
          status: claimNow ? 201 : 202,
          body: { missionId: mission.id, assignmentId: a.id, state: a.state, employeeId: a.data.employeeId, resourceVersion, href: `#/office/mission/${mission.id}`, correlationId: actor.command.correlationId } satisfies MissionAccepted,
        };
        await this.idempotency.complete(scope, asked, answer);
        return answer;
      });
    } catch (err) {
      // A refusal is the answer to this key too: the same request again gets the same answer, without running again.
      // Kept once the outermost transaction ends (a caller's that holds this one cannot take it back), never over an
      // answer the key was given meanwhile.
      if (err instanceof DomainError && ["employee_busy", "employee_ineligible", "target_changed", "no_ceo", "no_manager", "appointment_suspended", "not_working", "ceo_needs_departments", "assistant_not_assignable", "security_review_required"].includes(err.code)) {
        await this.idempotency.refused(scope, asked, { status: 409, body: { error: { code: err.code, message: err.message, details: err.details } } }).catch(() => undefined);
      }
      throw err;
    }
  }

  // What the connectors have against the repositories a new mission would bring, asked before anything is held: no
  // transaction waits for GitHub or Azure DevOps. A request that was answered before (`scope`: its key) asks nobody.
  async connectorRefusals(scope: IdempotencyScope, asked: readonly MissionRepositoryRequest[]): Promise<ConnectorRefusals> {
    if (asked.length === 0 || this.repositories === null) return NOTHING_AGAINST;
    if (this.db.inTransaction()) throw new Error("A mission's repositories are asked about before the transaction that makes it opens.");
    return (await this.idempotency.answered(scope)) ? NOTHING_AGAINST : this.repositories.refusals(scope.orbitId, asked);
  }

  // Who a target names NOW, its slot's row held: refused when nobody holds it, its holder is suspended, or it is not who
  // the person saw before sending (`expected`).
  private async resolveTarget(orbitId: string, target: MissionTarget, expected: ExpectedAssignee | null): Promise<ResolvedMissionTarget> {
    const r = resolveMissionTarget(target, await this.org.slot(orbitId, target, true));
    if ("code" in r) throw conflictWith(r.code, r.message, { target });
    if (expected !== null && !sameAssignee(expected, r)) throw conflictWith("target_changed", "Who is responsible for this target changed since you looked: check, then send it again.", { current: await this.previewOf(orbitId, target, r) });
    return r;
  }

  // GET /api/missions/target: who would be responsible for a target now (or why nobody is), as a person sees it.
  async preview(orbitId: string, target: MissionTarget): Promise<MissionTargetPreview> {
    const preFacts = await this.org.factoryDestination(
      orbitId,
      target.kind === "department" ? target.departmentId : null,
      target.kind === "employee" ? target.employeeId : null,
    );
    if (isFactoryDestination(preFacts)) {
      return {
        target,
        responsible: null,
        code: "factory_transfer_required",
        reason: "Software Factory accepts work exclusively through an explicit owner-authorized requirement transfer.",
        repositories: [],
      };
    }
    const slot = await this.org.slot(orbitId, target, false);
    const r = resolveMissionTarget(target, slot);
    if ("code" in r) return { target, responsible: null, code: r.code, reason: r.message, repositories: [] };
    const resolvedFacts = await this.org.factoryDestination(orbitId, target.kind === "department" ? target.departmentId : null, r.employeeId);
    if (isFactoryDestination(resolvedFacts)) {
      return {
        target,
        responsible: null,
        code: "factory_transfer_required",
        reason: "Software Factory accepts work exclusively through an explicit owner-authorized requirement transfer.",
        repositories: [],
      };
    }
    const responsible = await this.previewOf(orbitId, target, r);
    // What work given to it may bring: held as giving it holds it (its receiver's access, or the departments it may pass it to).
    const el = this.repositories === null ? null : await this.eligibility.of(orbitId, r.employeeId, false);
    const repositories = el === null || this.repositories === null ? [] : await this.repositories.offered(orbitId, r.employeeId, repositoryHolders(target, el.appointment));
    return { target, responsible, code: null, reason: null, repositories };
  }

  private async previewOf(orbitId: string, target: MissionTarget, r: ResolvedMissionTarget): Promise<MissionTargetPreview["responsible"]> {
    const e = await this.db.one("SELECT name FROM workforce.employees WHERE account_id = $1 AND id = $2", [orbitId, r.employeeId]);
    if (e === null) throw missing("Employee");
    const departmentName = target.kind === "department" ? await this.org.departmentName(orbitId, target.departmentId) : null;
    return { employeeId: r.employeeId, appointmentId: r.appointmentId, appointmentRevision: r.appointmentRevision, employeeName: String(e.name), role: target.kind === "ceo" ? "ceo" : target.kind === "department" ? "manager" : null, departmentName };
  }

  private async busy(orbitId: string, employeeId: string, held: Assignment | null, el: Eligibility, correlationId: string): Promise<DomainError> {
    if (held === null) return conflictWith("employee_ineligible", el.reason ?? "This employee cannot take work now.", { employeeId, holding: null, correlationId });
    const m = await this.missions.get(orbitId, held.data.missionId);
    const details: EmployeeBusyDetails = { employeeId, holding: { assignmentId: held.id, missionId: held.data.missionId, title: m?.data.title ?? "", state: held.state, since: held.data.claimedAt ?? held.data.createdAt }, correlationId };
    return conflictWith("employee_busy", `${el.name} is already working on "${details.holding?.title ?? ""}". Choose another employee, or queue it.`, details);
  }

  // The next queued item of an employee, claimed exactly as "start now" claims: the employee's row first, then the queue.
  // (0.9.1) What they began by themselves is claimed as it comes, beside the work that holds them: what they have at once is
  // not what they do at once (admission runs one attempt of an employee at a time). Returns the first one claimed.
  // (0.8.2) While a security incident holds the employee for a person's review, its automated work (an external system's,
  // an automation's) is passed over and says why it waits; once a review lifted the hold (SecurityHoldLifted), it is
  // taken in its turn again.
  async claimNext(orbitId: string, employeeId: string, correlationId: string, causationId: string | null): Promise<string | null> {
    return this.db.tx(async () => {
      const el = await this.eligibility.of(orbitId, employeeId, true);
      if (el === null) return null;
      const hold = (await this.holds?.employeeHeld(orbitId, employeeId)) ?? null;
      await this.setAside(orbitId, employeeId, hold);
      if (!el.eligible) return null;
      const passOver = hold === null ? [] : AUTOMATED_ORIGIN_KINDS;
      const aging = agingMinutesOf(this.config.sourceEnv);
      const actor = systemActor(orbitId, "scheduler", correlationId, causationId);
      const claimed: string[] = [];
      if ((await this.assignments.heldBy(orbitId, employeeId)) === null) {
        const next = await this.assignments.nextQueued(orbitId, employeeId, false, aging, passOver);
        if (next !== null && !(await this.factoryWaits(orbitId, employeeId, next))) claimed.push(await this.claimQueued(actor, el, next));
      }
      for (let n = 0; n < OWN_CLAIMS_A_PASS; n++) {
        const next = await this.assignments.nextQueued(orbitId, employeeId, true, aging, passOver);
        if (next === null) break;
        claimed.push(await this.claimQueued(actor, el, next));
      }
      return claimed[0] ?? null;
    });
  }

  // Whether queued work of the Software Factory may not be taken now: nobody ordered it, or the Factory is suspended.
  private async factoryWaits(orbitId: string, employeeId: string, a: Assignment): Promise<boolean> {
    if (!isFactoryDestination(await this.org.factoryDestination(orbitId, a.data.target?.departmentId ?? null, employeeId))) return false;
    const orderRow = await this.db.one("SELECT id FROM factory.orders WHERE account_id = $1 AND mission_id = $2", [orbitId, a.data.missionId]);
    const posRow = await this.db.one("SELECT suspended_at FROM factory.positions WHERE account_id = $1 AND employee_id = $2", [orbitId, employeeId]);
    return orderRow === null || posRow === null || posRow.suspended_at !== null;
  }

  private async claimQueued(actor: Actor, el: Eligibility, next: Assignment): Promise<string> {
    const orbitId = actor.command.orbitId;
    const execution = next.data.execution === null ? el.execution : { ...el.execution, ...(next.data.execution.model !== undefined ? { model: next.data.execution.model } : {}), ...(next.data.execution.effort !== undefined ? { effort: next.data.execution.effort } : {}) };
    if (next.data.parentId === null && !scopeIsEmpty(await this.team.scope(orbitId, next))) await this.team.ensureRoom(orbitId, next.data.missionId, el.employeeId);
    next.claim(this.pinOf(el, execution, next.data.execution), new Date().toISOString());
    await this.assignments.save(next);
    // Work that was sent back while its employee was at something else comes up as what it is.
    const revised = next.data.brief.revisions.length > 0;
    const wake = revised ? "a revision it was asked for came up" : next.data.parentId === null ? "its queued work came up" : "a part its lead gave it came up";
    const events = [...next.pullEvents(), await this.runs.request({ orbitId, assignmentId: next.id, missionId: next.data.missionId, employeeId: el.employeeId, fence: next.data.fence, priority: next.data.priority, execution, purpose: revised ? "revision" : "work", wake, own: next.data.apart })];
    await this.outbox.append(actor.command, events);
    await this.outbox.touched(orbitId, ["roster", "missions"], next.data.missionId);
    return next.id;
  }

  // The employee's automated queued work, set aside saying why while `hold` holds it -- or no longer.
  private async setAside(orbitId: string, employeeId: string, hold: { id: string; title: string } | null): Promise<void> {
    const reason = hold === null ? null : `It waits: a security incident ("${hold.title.slice(0, 120)}") holds its employee until a person reviews it, and no work an external system or an automation gave goes to it before then.`;
    const queued = await this.assignments.queuedFrom(orbitId, employeeId, AUTOMATED_ORIGIN_KINDS, reason);
    const at = new Date().toISOString();
    const moved = new Set<string>();
    for (const a of queued) {
      if (!a.setAside(reason, at)) continue;
      await this.assignments.save(a);
      moved.add(a.data.missionId);
    }
    for (const missionId of moved) await this.outbox.touched(orbitId, ["roster", "missions"], missionId);
  }

  private async queuedEmployees(orbitId: string): Promise<string[]> {
    return (await this.db.query("SELECT DISTINCT employee_id FROM workforce.assignments WHERE account_id = $1 AND state = 'QUEUED'", [orbitId])).map((r) => String(r.employee_id));
  }

  // What a claim pins: the profile revision, the department, and the execution with the layer each field came from (a
  // mission's own override of the model or effort beats the employee's, which beats its department's and the company's).
  private pinOf(el: Eligibility, execution: Eligibility["execution"], override: { model?: string; effort?: string | null } | null = null): Pinned {
    const sources = { ...el.sources, ...(override?.model !== undefined ? { model: "mission" as const } : {}), ...(override?.effort !== undefined ? { effort: "mission" as const } : {}) };
    return { profileRevision: el.profileRevision, departmentId: el.departmentId, departmentName: el.departmentName, execution, sources };
  }

  // ---- deciding on a result --------------------------------------------------------------------------------------

  async accept(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<CommandResult> {
    const req = accepted(checkAccept(body));
    // What stands outside Orbit Web is read for this very word, before anything is held for it.
    const look = this.factoryGate === null || !isWorkforceId(id) ? null : await this.factoryGate.lookedAt(actor.command.orbitId, id, "acceptance");
    return this.onAssignment(actor, id, expectedVersion, "assignment.accept", async (a) => {
      this.reviewedByOwner(a);
      const h = await this.handoffs.latest(actor.command.orbitId, a.id);
      if (h === null || h.digest !== req.handoffDigest || h.status !== "submitted") throw conflictWith("stale_handoff", "The handoff you reviewed is no longer the one waiting for a decision: load the latest.", { current: h?.digest ?? null });
      const delivery = this.factoryGate === null ? null : await this.factoryGate.judged(actor.command.orbitId, a.id, look);
      if (delivery !== null && delivery.refusal !== null) throw refusedBy(delivery.refusal);
      const at = new Date().toISOString();
      // The attempt that handed in may still be ending: it is asked to stop (its workspace is published once it has).
      await this.runs.stop(actor.command.orbitId, a.id, "accepted");
      a.accept(h.revision, actor.command.actor, at);
      await this.handoffs.review(actor.command.orbitId, a.id, h.revision, "accepted", { by: actor.command.actor, at, note: req.note });
      await this.decisions.closeAllFor(actor.command.orbitId, a.id, "accepted");
      if (delivery !== null) await this.factoryGate?.wasAccepted(actor, delivery, at);
      if (a.data.parentId === null) {
        const m = await this.missions.get(actor.command.orbitId, a.data.missionId, true);
        if (m !== null && m.data.state === "open") {
          // The mission is completed by this acceptance, in its transaction: MissionCompleted names the hand-in accepted.
          m.complete({ assignmentId: a.id, handoffId: h.id, revision: h.revision, digest: h.digest, acceptedBy: actor.command.actor }, at);
          await this.missions.save(m);
          await this.team.freezeRooms(actor.command.orbitId, m.id, at);
          return [...a.pullEvents(), ...m.pullEvents()];
        }
      }
      return [];
    });
  }

  async requestRevision(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<CommandResult> {
    const req = accepted(checkRequestRevision(body));
    return this.onAssignment(actor, id, expectedVersion, "assignment.request_revision", async (a) => {
      this.reviewedByOwner(a);
      const h = await this.handoffs.latest(actor.command.orbitId, a.id);
      if (h === null || h.digest !== req.handoffDigest || h.status !== "submitted") throw conflictWith("stale_handoff", "The handoff you reviewed is no longer the one waiting for a decision: load the latest.", { current: h?.digest ?? null });
      const at = new Date().toISOString();
      const fence = a.requestRevision(req.criteria, actor.command.actor, at);
      await this.handoffs.review(actor.command.orbitId, a.id, h.revision, "revision_requested", { by: actor.command.actor, at, note: req.criteria });
      await this.decisions.close(actor.command.orbitId, acceptanceKey(a.id), "resolved", "revision requested", actor.command.actor);
      // One that let go of its employee waits in their queue: the scheduler claims it.
      return fence === null ? [] : [await this.requestRun(a, fence, "revision", "the person who gave the work asked for a revision")];
    });
  }

  // A part's hand-in is its lead's to review, never the person's: the review follows the tree.
  private reviewedByOwner(a: Assignment): void {
    if (a.data.parentId !== null) throw conflictWith("reviewed_by_lead", "This is a part of a team's work: its lead reviews it. Review the mission's result when its lead hands it in.");
  }

  async cancel(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<CommandResult> {
    const req = accepted(checkReason(body));
    return this.onAssignment(actor, id, expectedVersion, "assignment.cancel", async (a) => this.cancelIn(actor, a, req.reason));
  }

  async pause(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<CommandResult> {
    const req = accepted(checkReason(body));
    return this.onAssignment(actor, id, expectedVersion, "assignment.pause", async (a) => this.pauseIn(actor, a, req.reason));
  }

  // Its place among what waits to begin, as a person says it (0.9.1): in its employee's queue, and -- where its attempt was asked
  // for already -- among everything of the account that waits to run.
  async prioritize(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<CommandResult> {
    const { priority } = accepted(checkPrioritizeAssignment(body));
    return this.onAssignment(actor, id, expectedVersion, "assignment.prioritize", async (a) => {
      a.prioritize(priority);
      await this.runs.prioritize(actor.command.orbitId, a.id, priority);
      return [];
    });
  }

  // A pause undone: work that was acting gets a new attempt; work that waited (a lead for its team, a question for its
  // answer) waits again -- unless what it waited for came while it was paused, and found it paused: a lead whose team
  // handed in or asked is woken for it, an asker whose answer came goes on with it.
  async resume(actor: Actor, id: string, expectedVersion: number): Promise<CommandResult> {
    return this.onAssignment(actor, id, expectedVersion, "assignment.resume", async (a) => {
      await this.assertFactoryAssignmentActive(actor.command.orbitId, a);
      const at = new Date().toISOString();
      const fence = a.resume(at);
      if (fence !== null) return [await this.requestRun(a, fence, runPurposeIn(a.state, "resume"), "resumed by a person")];
      if (a.state === "WAITING_FOR_SUBORDINATES") return this.team.next(a, at);
      return this.clarifications.resumedAsker(a);
    });
  }

  // A blocked assignment tried again (after its reason was dealt with): a new attempt.
  async retry(actor: Actor, id: string, expectedVersion: number): Promise<CommandResult> {
    return this.onAssignment(actor, id, expectedVersion, "assignment.retry", async (a) => {
      await this.assertFactoryAssignmentActive(actor.command.orbitId, a);
      if (a.state === "BLOCKED" && (await this.clarifications.openQuestionOf(actor.command.orbitId, a.id)) !== null) throw conflictWith("waiting_for_answer", "It waits for the answer to its question: answer it (or have its lead answer it) instead of retrying.");
      // A runtime security incident that requires a person's review holds it until a review authorizes the retry.
      const held = (await this.holds?.heldBy(actor.command.orbitId, a.id)) ?? null;
      if (held !== null) throw conflictWith("security_review_required", `A runtime security incident holds this work (${held.title}): review it in Governance → Runtime security, and authorize a retry there.`);
      // Its last attempt may still run somewhere (its end could not be established): a retry now would be a second attempt
      // beside it, waiting on it for as long as nobody knows -- refused, and the item that says so stays open.
      if ((await this.runs.started(actor.command.orbitId, a.id))?.state === "unknown") throw conflictWith("attempt_unknown", "Whether its last attempt still runs could not be established yet: Orbit Web keeps checking. Retry once it says that attempt is gone.");
      const wasRecovering = a.state === "RECOVERING";
      const fence = wasRecovering ? a.recovered(new Date().toISOString()) : a.unblock(new Date().toISOString(), null);
      await this.decisions.closeAllFor(actor.command.orbitId, a.id, "retried");
      return [await this.requestRun(a, fence, retryPurpose(wasRecovering, await this.runs.lastStop(actor.command.orbitId, a.id), a.state), "retried by a person")];
    });
  }

  // A HANDOVER: open work moves to another employee, by a person's act (a replaced appointment moves none by itself).
  // Only before or between attempts: an attempt still running refuses it (pause it first); one asked for and not started
  // is cancelled. Work held is re-pinned to its new holder -- able to take it now -- with a new fence (a late result of the
  // old holder's attempt is refused), and an ASSIGNED one gets a new attempt.
  async handOver(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<CommandResult> {
    const req = accepted(checkHandOver(body));
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "assignment.hand_over", id, async () => {
      await this.governance.holdChain(actor);
      const a = isWorkforceId(id) ? await this.assignments.get(orbitId, id, true) : null;
      if (a === null) throw missing("Assignment");
      assertPerson(actor, "hands work over");
      await this.governance.authorize(actor, "work.assign", req.employeeId, { employee: req.employeeId, from: a.data.employeeId });
      if (a.data.version !== expectedVersion) throw stale("This assignment changed since you read it: load the latest.", { version: a.data.version });
      const fromFacts = await this.org.factoryDestination(orbitId, a.data.target?.departmentId ?? null, a.data.employeeId);
      const toFacts = await this.org.factoryDestination(orbitId, null, req.employeeId);
      const handoverVerdict = guardFactoryHandover(fromFacts, toFacts);
      if (!handoverVerdict.allowed) {
        throw refused(handoverVerdict.code ?? "factory_handover_forbidden", handoverVerdict.message ?? "Software Factory assignments cannot be handed over.");
      }
      // Whoever checks a result had no part in it, and was named for that: it is not handed on to somebody else.
      if (await this.isCheck(a)) throw conflictWith("check_not_handed_over", "This is a colleague's check of somebody's result, and is not handed over: cancel it, and the result comes to you with what Orbit Web found.");
      if ((await this.runs.started(orbitId, a.id)) !== null) throw conflictWith("attempt_live", "An attempt of this work is running (or still stopping): pause it first and let it stop, then hand it over.");
      const el = await this.eligibility.of(orbitId, req.employeeId, true);
      if (el === null) throw missing("Employee");
      // A temporary assistant takes the work of its own mission only.
      if (el.kind === "assistant" && el.missionScope !== a.data.missionId) throw conflictWith("assistant_not_assignable", `${el.name} is a temporary assistant of another mission: it takes no work of this one.`, { employeeId: req.employeeId });
      if (a.claimed && !el.eligible) throw conflictWith("employee_ineligible", el.reason ?? "That employee cannot take work now.", { employeeId: req.employeeId });
      await this.runs.stop(orbitId, a.id, "handed_over");
      const at = new Date().toISOString();
      const from = a.handOver({ employeeId: req.employeeId, pinned: a.claimed ? this.pinOf(el, el.execution) : null }, at);
      const version = await this.assignments.handOver(a, from);
      const events = a.pullEvents();
      if (a.state === "ASSIGNED") events.push(await this.requestRun(a, a.data.fence, "work", "handed over"));
      await this.outbox.append(actor.command, events);
      const resourceVersion = await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], a.data.missionId);
      await this.governance.recorded(actor, "assignment.hand_over", "assignment", a.id, version, `${from} → ${req.employeeId}${req.reason ? `: ${req.reason}` : ""}`);
      return { assignmentId: a.id, state: a.state, version, resourceVersion, correlationId: actor.command.correlationId };
    });
  }

  // A REPIN: work blocked or paused continues on its employee's profile in effect NOW (after a provider changed, say) --
  // a person's choice, never automatic. The brief, its answers and revisions, the hand-ins and the sources are Orbit's
  // records, so the next attempt -- on the new provider -- starts from them.
  async repin(actor: Actor, id: string, expectedVersion: number): Promise<CommandResult> {
    return this.onAssignment(actor, id, expectedVersion, "assignment.repin", async (a) => {
      await this.assertFactoryAssignmentActive(actor.command.orbitId, a);
      const el = await this.eligibility.of(actor.command.orbitId, a.data.employeeId, true);
      if (el === null) throw missing("Employee");
      if (!el.eligible) throw conflictWith("employee_ineligible", el.reason ?? "This employee cannot take work now.", { employeeId: a.data.employeeId });
      a.repin(this.pinOf(el, el.execution, a.data.execution), new Date().toISOString());
      return [];
    });
  }

  // A person's answer to a question asked of THEM (the root's, or one moved up to them); one asked of a lead is the
  // lead's (409 asked_of_lead).
  async answer(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<CommandResult> {
    const req = accepted(checkAnswer(body));
    return this.onAssignment(actor, id, expectedVersion, "assignment.answer", async (a) => this.clarifications.answerByOwner(actor, a, req.answer));
  }

  private async pauseIn(actor: Actor, a: Assignment, reason: string): Promise<RaisedEvent[]> {
    await this.runs.stop(actor.command.orbitId, a.id, "paused");
    a.pause(reason, new Date().toISOString());
    return [];
  }

  // A cancel ends the work, and with it -- in the same transaction -- the question it asked (and a person's item for it).
  private async cancelIn(actor: Actor, a: Assignment, reason: string): Promise<RaisedEvent[]> {
    const live = await this.runs.stop(actor.command.orbitId, a.id, "cancelled");
    a.cancel(live, reason, new Date().toISOString());
    if (a.state === "CANCELLED") await this.endedAssignment(actor, a);
    return this.clarifications.withdrawFor(actor.command.orbitId, a.id);
  }

  // WORK NOTHING WAITS FOR ANY MORE (0.9.0). What Orbit Web had begun by itself it stops by itself too, saying why: its root is
  // cancelled as a person cancels it, and takes its parts with it. Whether there was anything to stop: a mission that is over,
  // or that is ending, stays as it is.
  async stopFor(actor: Actor, missionId: string, why: string): Promise<boolean> {
    const orbitId = actor.command.orbitId;
    const reason = cutText(why, 300);
    return this.governance.command(actor, "mission.stop", missionId, async () => {
      await this.governance.holdChain(actor);
      const root = await this.db.one("SELECT id FROM workforce.assignments WHERE account_id = $1 AND mission_id = $2 AND parent_id IS NULL", [orbitId, missionId]);
      const a = root === null ? null : await this.assignments.get(orbitId, String(root.id), true);
      if (a === null || ["COMPLETED", "CANCELLED", "FAILED_FINAL", "CANCELLING"].includes(a.state)) return false;
      const events = await this.cancelIn(actor, a, reason);
      const version = await this.assignments.save(a);
      await this.outbox.append(actor.command, [...events, ...a.pullEvents()]);
      await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], missionId);
      await this.governance.recorded(actor, "mission.stop", "mission", missionId, version, reason);
      return true;
    });
  }

  private async assertFactoryAssignmentActive(orbitId: string, a: Assignment): Promise<void> {
    const facts = await this.org.factoryDestination(orbitId, a.data.target?.departmentId ?? null, a.data.employeeId);
    if (!isFactoryDestination(facts)) return;
    const orderRow = await this.db.one("SELECT id FROM factory.orders WHERE account_id = $1 AND mission_id = $2", [orbitId, a.data.missionId]);
    if (orderRow === null) {
      throw refused("factory_transfer_required", "This assignment targets Software Factory without an authorized Software Work Order.");
    }
    const posRow = await this.db.one("SELECT suspended_at FROM factory.positions WHERE account_id = $1 AND employee_id = $2", [orbitId, a.data.employeeId]);
    if (posRow !== null && posRow.suspended_at !== null) {
      throw conflictWith("factory_suspended", "Software Factory is suspended: resume Software Factory before resuming or retrying this assignment.");
    }
  }

  private async requestRun(a: Assignment, fence: number, purpose: RunPurpose, wake: string): Promise<RaisedEvent> {
    const execution = a.data.pinned?.execution;
    if (execution === undefined) throw conflictWith("invalid_transition", "This assignment was never claimed.");
    return this.runs.request({ orbitId: a.orbitId, assignmentId: a.id, missionId: a.data.missionId, employeeId: a.data.employeeId, fence, priority: a.data.priority, execution, purpose, wake, own: a.data.apart });
  }

  private async onClaimed(actor: Actor, employeeId: string, work: (a: Assignment) => Promise<RaisedEvent[] | null>): Promise<void> {
    for (const id of await this.assignments.claimedBy(actor.command.orbitId, employeeId)) {
      const a = (await this.assignments.get(actor.command.orbitId, id, true)) as Assignment;
      if (!a.claimed) continue;
      const events = await work(a);
      if (events === null) continue;
      await this.assignments.save(a);
      await this.outbox.append(actor.command, [...events, ...a.pullEvents()]);
    }
  }

  // Every open piece of an employee's work ends -- the one it holds and those queued for it (a temporary assistant whose
  // engagement ended): each is cancelled, which wakes its lead (work.team) and ends what hangs from it (work.cascade). One
  // already ending, or ended, is left as it is.
  private async cancelOpen(actor: Actor, employeeId: string, reason: string): Promise<void> {
    const orbitId = actor.command.orbitId;
    const open = await this.db.query("SELECT id FROM workforce.assignments WHERE account_id = $1 AND employee_id = $2 AND state NOT IN ('COMPLETED', 'CANCELLED', 'FAILED_FINAL', 'CANCELLING') ORDER BY created_at, id", [orbitId, employeeId]);
    for (const row of open) {
      const a = await this.assignments.get(orbitId, String(row.id), true);
      if (a === null || ["COMPLETED", "CANCELLED", "FAILED_FINAL", "CANCELLING"].includes(a.state)) continue;
      const events = await this.cancelIn(actor, a, reason);
      await this.assignments.save(a);
      await this.outbox.append(actor.command, [...events, ...a.pullEvents()]);
      await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], a.data.missionId);
    }
  }

  // One command on one assignment: authorized, the version the person read checked (If-Match), saved with its events. (The
  // account's chain is held before the assignment is: whoever records something of the work holds it, and names the work.)
  private async onAssignment(actor: Actor, id: string, expectedVersion: number, name: string, work: (a: Assignment) => Promise<RaisedEvent[]>): Promise<CommandResult> {
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, name, id, async () => {
      await this.governance.holdChain(actor);
      const a = isWorkforceId(id) ? await this.assignments.get(orbitId, id, true) : null;
      if (a === null) throw missing("Assignment");
      assertPerson(actor, "decides on work in progress -- accepts it, asks for a revision, stops, resumes, retries, answers for it or re-pins it");
      await this.governance.authorize(actor, "work.assign", a.data.employeeId, { employee: a.data.employeeId });
      if (a.data.version !== expectedVersion) throw stale("This assignment changed since you read it: load the latest.", { version: a.data.version });
      const events = await work(a);
      const version = await this.assignments.save(a);
      await this.outbox.append(actor.command, [...events, ...a.pullEvents()]);
      const resourceVersion = await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], a.data.missionId);
      await this.governance.recorded(actor, name, "assignment", a.id, version, a.state);
      return { assignmentId: a.id, state: a.state, version, resourceVersion, correlationId: actor.command.correlationId };
    });
  }

  // ---- what Execution reports (RunOutcomes) -------------------------------------------------------------------------

  async current(orbitId: string, assignmentId: string, fence: number): Promise<AttemptContext | null> {
    const a = await this.assignments.get(orbitId, assignmentId);
    if (a === null) return null;
    const m = await this.missions.get(orbitId, a.data.missionId);
    const el = await this.eligibility.of(orbitId, a.data.employeeId, false);
    const pinned = a.data.pinned?.profileRevision ?? null;
    const profile = el === null ? null : pinned === null || pinned === el.profileRevision ? el.profile : await this.hiring.profileAt(orbitId, a.data.employeeId, pinned);
    const b = a.data.brief;
    // What THIS attempt may read: the mission's sources for its root, what its lead shared for a part (§9).
    const data = await this.attemptData.of(orbitId, a.id);
    const { scope, role, facts, assistants: quota, own } = await this.team.standing(orbitId, a);
    const confined = m?.data.confined ?? null;
    const lets = own?.actions ?? null;
    // (Nobody is engaged for what nobody here has approved.)
    const assistants = confined === null ? quota : null;
    const ordinary = a.data.apart ? ownRules(rulesOf(role, true)) : rulesOf(role, a.data.parentId === null);
    const held = lets === null ? ordinary : heldRules(ordinary, lets);
    const checks = m?.data.origin.kind === "check" ? { criteria: (await this.missions.get(orbitId, m.data.origin.ref ?? ""))?.data.acceptanceCriteria.length ?? 0 } : null;
    const rules = confined !== null ? confinedRules(held) : checks !== null ? checkingRules(held) : held;
    const stopped = confined === null || this.confined === null ? null : await this.confined.standing(orbitId, a.data.missionId);
    const lead = a.data.parentId === null ? null : await this.assignments.get(orbitId, a.data.parentId);
    const leadName = lead === null ? null : await this.employeeName(orbitId, lead.data.employeeId);
    return {
      // Its attempt acts only while it is the current one AND the work is in a state that runs one: an attempt that
      // delegated, asked or handed in has ended its work (its tools close), whatever its CLI still does. Confined work acts
      // only while what it is about still stands, too.
      current: a.acting(fence) && stopped === null,
      missionId: a.data.missionId,
      createdBy: a.data.createdBy,
      missionTitle: m?.data.title ?? "",
      brief: { goal: b.goal, deliverables: b.deliverables, acceptanceCriteria: b.acceptanceCriteria, revisions: b.revisions, answers: b.answers },
      deliverables: b.deliverables,
      sources: data?.sources ?? [],
      data: { handoffs: data?.handoffs ?? [], withheld: data?.withheld ?? [], input: data?.input ?? null, files: data?.files ?? [] },
      confined,
      own: a.data.apart,
      lets,
      shows: a.data.apart ? (m?.data.shows ?? null) : null,
      checks,
      // The mission's repositories come to the root and to delegated parts whose lead shared them (each attempt held again to what its own employee may read).
      repositories: data?.repositories === true && this.repositories !== null ? await this.repositories.of(orbitId, a.data.missionId) : [],
      team: {
        phase: a.state === "REVIEWING" ? "review" : a.state === "ANSWERING" ? "answer" : "work",
        role,
        denied: rules.denied,
        connectorsDenied: rules.connectorsDenied,
        canDelegate: canDelegate(scope, facts.appointment, assistants),
        assistants,
        scope: { employees: scope.employees.map((e) => ({ id: e.id, name: e.name, title: e.title, departmentName: e.departmentName, via: e.via })), departments: scope.departments.map((d) => ({ id: d.id, name: d.name, managerName: d.manager?.name ?? null, via: d.via, plan: d.plan ?? null })) },
        units: await this.team.units(orbitId, a.id),
        questions: (await this.team.openQuestions(orbitId, a.id)).map((q) => ({ id: q.id, askerName: q.askerName, unitKey: q.askerUnit, question: q.question, askedAt: q.askedAt })),
        lead: leadName === null ? null : { name: leadName },
        planCount: a.data.planCount,
        room: await this.team.room(orbitId, a.data.missionId, el?.departmentId ?? null),
      },
      employee: { id: a.data.employeeId, name: el?.name ?? "", departmentId: el?.departmentId ?? null, appointment: el?.appointment ?? null, profile, eligible: el?.eligible ?? false, reason: el === null ? "The employee no longer exists." : el.reason, sandboxId: el?.sandboxId ?? null },
    };
  }

  async roomFor(orbitId: string, assignmentId: string, departmentId: string | null): Promise<TeamRoom | null> {
    const a = await this.assignments.get(orbitId, assignmentId);
    return a === null ? null : this.team.roomFor(orbitId, a.data.missionId, departmentId);
  }

  // The repositories a new mission asks for, each held to what its employee -- or the departments it may pass the work to
  // -- may read.
  private async repositoriesFor(orbitId: string, employeeId: string, asked: readonly MissionRepositoryRequest[], via: RepositoryHolders, against: ConnectorRefusals): Promise<ResolvedRepository[]> {
    if (asked.length === 0) return [];
    if (this.repositories === null) throw invalid("repositories_unavailable", "This installation brings no repository into an employee's work.");
    return this.repositories.resolve(orbitId, employeeId, asked, via, against);
  }

  async started(actor: Actor, assignmentId: string, fence: number): Promise<void> {
    await this.onRun(actor, assignmentId, fence, async (a) => {
      if (a.state === "ASSIGNED" || a.state === "RECOVERING") a.runStarted(fence, new Date().toISOString());
    });
  }

  async handoff(actor: Actor, assignmentId: string, fence: number, h: SubmittedHandoff): Promise<{ revision: number; digest: string; missing: string[] }> {
    const orbitId = actor.command.orbitId;
    const taken = async (): Promise<{ revision: number; digest: string; missing: string[] } | null> => {
      const kept = await this.handoffs.bySubmission(orbitId, h.submissionKey);
      return kept === null ? null : { revision: kept.revision, digest: kept.digest, missing: kept.missing };
    };
    const existing = await taken();
    if (existing !== null) return existing;
    // (What cannot be read outside Orbit Web holds no hand-in back: its owner is told, and it is read again.)
    await this.factoryGate?.lookedAt(orbitId, assignmentId, "hand_in");
    try {
      return await this.takeIn(actor, assignmentId, fence, h);
    } catch (err) {
      // (Sent a second time while the first was still being looked at, it is the first, whatever became of the work since.)
      const meanwhile = await taken();
      if (meanwhile !== null) return meanwhile;
      throw err;
    }
  }

  // Why it does not hand in before it gave parts of this to anybody (null: it may). What is somebody's own is theirs to do; and
  // nobody is made to give away what what it began for lets them give to nobody.
  private async delegatesFirst(orbitId: string, a: Assignment, parts: number): Promise<{ code: string; message: string } | null> {
    if (a.data.apart) return null;
    const { role, scope, own } = await this.team.standing(orbitId, a);
    return own !== null && scopeIsEmpty(scope) ? null : handInRefusal(rulesOf(role, a.data.parentId === null), parts);
  }

  private async takeIn(actor: Actor, assignmentId: string, fence: number, h: SubmittedHandoff): Promise<{ revision: number; digest: string; missing: string[] }> {
    const orbitId = actor.command.orbitId;
    let out = { revision: 0, digest: "", missing: [] as string[] };
    await this.onRun(actor, assignmentId, fence, async (a) => {
      if (!a.acting(fence)) throw conflictWith("stale_fence", "This attempt has ended its work: its hand-in is not taken.");
      const parts = await this.team.units(actor.command.orbitId, a.id);
      const refusal = await this.delegatesFirst(orbitId, a, parts.length);
      if (refusal !== null) throw conflictWith(refusal.code, refusal.message);
      if (!allEnded(parts)) throw conflictWith("parts_not_ended", `Your team's parts are not all ended (${parts.filter((u) => !DONE.includes(u.state)).map((u) => u.key).join(", ")}): review them before you hand in.`);
      const revision = a.data.handoffRevision + 1;
      const required = a.data.brief.deliverables.filter((d) => d.required).map((d) => d.name);
      const missingNames = required.filter((n) => !h.artifacts.some((x) => x.name === n));
      const gate = this.factoryGate === null ? null : await this.factoryGate.evaluateForAssignment(orbitId, assignmentId);
      if (gate !== null && gate.isFactoryOrder && !gate.ok) {
        if (h.diagnosticOnly !== true) {
          throw conflictWith(
            "factory_verification_incomplete",
            `Software Factory hand-in refused: independent verification gate has not passed (${gate.problems.join(" ")}). Pass diagnostic_only: true to record an incomplete diagnostic report without claiming verified completion.`,
            { orderId: gate.orderId, problems: gate.problems },
          );
        }
        if (!missingNames.includes("independent_verification")) missingNames.push("independent_verification");
      }
      const factoryEnrichment =
        gate !== null && gate.isFactoryOrder && this.factoryGate !== null
          ? await this.factoryGate.prepareHandoff(orbitId, assignmentId, { summary: h.summary, missingNames })
          : null;
      if (factoryEnrichment !== null && factoryEnrichment.refusal !== null) {
        if (h.diagnosticOnly !== true) throw refusedBy(factoryEnrichment.refusal);
        if (factoryEnrichment.lacks !== null && !missingNames.includes(factoryEnrichment.lacks)) missingNames.push(factoryEnrichment.lacks);
      }
      const m = a.data.parentId === null ? ((await this.missions.get(orbitId, a.data.missionId))?.data ?? null) : null;
      const confined = this.confined !== null && (m?.confined ?? null) !== null;
      const keep = confined ? await this.confined?.answered(orbitId, a.data.missionId, h.artifacts) : undefined;
      const finalSummary = factoryEnrichment !== null ? factoryEnrichment.summary : h.summary;
      const digest = handoffDigest({ assignmentId, revision, summary: finalSummary, artifacts: h.artifacts, claims: h.claims, ...(h.answers === undefined ? {} : { answers: h.answers }) });
      const at = new Date().toISOString();
      const id = randomUUID();
      await this.handoffs.insert({ id, orbitId, assignmentId, runId: h.runId, revision, digest, summary: finalSummary, status: "submitted", claims: h.claims, missing: missingNames, answers: h.answers ?? null, submissionKey: h.submissionKey, submittedBy: actor.command.actor, submittedAt: at, review: null });
      for (const x of h.artifacts) {
        const sourceId = x.sourceArtifactId ?? null;
        if (sourceId !== null) {
          const ok = await this.db.one(
            `SELECT ar.id FROM workforce.artifacts ar
             JOIN workforce.handoffs hh ON hh.account_id = ar.account_id AND hh.id = ar.handoff_id
             JOIN workforce.assignments ch ON ch.account_id = hh.account_id AND ch.id = hh.assignment_id
             WHERE ar.account_id = $1 AND ar.id = $2 AND ch.parent_id = $3 AND hh.status = 'accepted' AND ar.sha256 = $4`,
            [orbitId, sourceId, a.id, x.sha256],
          );
          if (ok === null) throw conflictWith("unauthorized_artifact_ref", `Artifact "${x.name}" cannot be attached by reference: it is not from an accepted hand-in of a direct part of this assignment.`);
        }
        await this.db.query("UPDATE workforce.blobs SET refcount = refcount + 1 WHERE account_id = $1 AND sha256 = $2", [orbitId, x.sha256]);
        await this.db.query(
          "INSERT INTO workforce.artifacts (id, account_id, handoff_id, name, kind, media_type, size, sha256, created_at, source_artifact_id) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)",
          [randomUUID(), orbitId, id, x.name, x.kind, x.mediaType, x.size, x.sha256, at, sourceId],
        );
      }
      await this.db.query("UPDATE workforce.handoffs SET status = 'superseded' WHERE account_id = $1 AND assignment_id = $2 AND revision < $3 AND status = 'submitted'", [orbitId, assignmentId, revision]);
      await keep?.(id);
      a.handoffSubmitted(revision, digest, fence, at, confined || a.data.apart);
      out = { revision, digest, missing: missingNames };
      // A part of a manager's work is reviewed by that manager (it wakes when every part handed in).
      if (a.data.parentId !== null) return;
      if (m?.origin.kind === "check") return this.concludes(a, revision, at);
      // What it has to show is looked for before its owner is asked about it: whoever asked for that finds it waiting so, and
      // opens its review when that is over (forItsOwner), or has it sent back (sendBack). Its owner may decide meanwhile.
      if (a.data.apart && (m?.shows ?? null) !== null) return;
      const reason =
        factoryEnrichment !== null
          ? factoryEnrichment.decisionReason
          : missingNames.length > 0
            ? `Handed in without the required ${missingNames.join(", ")}.`
            : "A result was handed in for your review.";
      await this.reviewedNext(a, a.nextVersion, { revision, digest, submittedBy: actor.command.actor }, reason);
    }, { admission: true });
    return out;
  }

  // The owner's review of a hand-in, in Needs me.
  private reviewedNext(a: Assignment, version: number, h: Pick<HandoffRecord, "revision" | "digest" | "submittedBy">, reason: string): Promise<void> {
    return this.decisions.open({
      orbitId: a.orbitId,
      kind: "acceptance",
      missionId: a.data.missionId,
      assignmentId: a.id,
      title: `Review revision ${h.revision}`,
      reason,
      waiting: h.submittedBy,
      deadline: a.data.deadline,
      pin: { assignmentVersion: version, handoffDigest: h.digest, deliveryId: null },
      dedupKey: acceptanceKey(a.id),
    });
  }

  // What a colleague says of a result was all that was asked of them: nobody accepts that, and their part in it is over. (Their
  // attempt may still be ending: it is asked to stop.)
  private async concludes(a: Assignment, revision: number, at: string): Promise<void> {
    await this.runs.stop(a.orbitId, a.id, "accepted");
    a.accept(revision, BY_ITSELF, at);
    await this.handoffs.review(a.orbitId, a.id, revision, "accepted", { by: BY_ITSELF, at, note: "" });
    const m = await this.missions.get(a.orbitId, a.data.missionId, true);
    if (m === null || m.data.state !== "open") return;
    m.conclude(at);
    await this.missions.save(m);
    await this.team.freezeRooms(a.orbitId, m.id, at);
  }

  // ---- a result that was looked at first (0.9.1) ----------------------------------------------------------------------

  // A hand-in that still waits for somebody's decision, its work held: whoever began that by themselves has it still, and no
  // later one was handed in (null: it does not).
  private async stillWaiting(orbitId: string, r: HandedInResult): Promise<{ a: Assignment; h: HandoffRecord } | null> {
    const a = await this.assignments.get(orbitId, r.assignmentId, true);
    if (a === null || a.state !== "AWAITING_ACCEPTANCE" || !a.data.apart || a.data.parentId !== null) return null;
    const h = await this.handoffs.latest(orbitId, a.id);
    return h !== null && h.id === r.handoffId && h.status === "submitted" ? { a, h } : null;
  }

  // Its owner is asked about it now, and told what was found. (The answer: whether it still waited for anybody.)
  async forItsOwner(actor: Actor, r: HandedInResult, found: string): Promise<boolean> {
    return this.db.tx(async () => {
      const w = await this.stillWaiting(actor.command.orbitId, r);
      if (w === null) return false;
      await this.reviewedNext(w.a, w.a.data.version, w.h, found);
      await this.outbox.touched(actor.command.orbitId, ["missions", "inbox"], r.missionId);
      return true;
    });
  }

  // It goes back to whoever did it, by itself, as it would at its owner's word. (The answer: whether it still waited for
  // anybody.) Nobody's work goes back so but what they began by themselves.
  async sendBack(actor: Actor, r: HandedInResult, criteria: string): Promise<boolean> {
    const orbitId = actor.command.orbitId;
    return this.governance.command(actor, "assignment.request_revision", r.assignmentId, async () => {
      await this.governance.holdChain(actor);
      const w = await this.stillWaiting(orbitId, r);
      if (w === null) return false;
      const { a, h } = w;
      await this.governance.authorize(actor, "work.assign", a.data.employeeId, { employee: a.data.employeeId });
      const at = new Date().toISOString();
      const fence = a.requestRevision(criteria, actor.command.actor, at);
      await this.handoffs.review(orbitId, a.id, h.revision, "revision_requested", { by: actor.command.actor, at, note: criteria });
      const asked = fence === null ? [] : [await this.requestRun(a, fence, "revision", "what it had to show is not there yet")];
      const version = await this.assignments.save(a);
      await this.outbox.append(actor.command, [...asked, ...a.pullEvents()]);
      await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], r.missionId);
      await this.governance.recorded(actor, "assignment.request_revision", "assignment", a.id, version, a.state);
      return true;
    });
  }

  async handedIn(orbitId: string, assignmentId: string, runId: string): Promise<{ revision: number } | null> {
    const kept = await this.handoffs.ofRun(orbitId, assignmentId, runId);
    return kept === null ? null : { revision: kept.revision };
  }

  // A hand-in is a publication of the employee's work (artifact.publish), decided AS the employee, on its assignment,
  // before anything of it is staged: a policy -- the company's or its department's -- that refuses it stores nothing.
  async mayPublish(actor: Actor, assignmentId: string, fence: number): Promise<void> {
    const a = await this.assignments.get(actor.command.orbitId, assignmentId);
    if (a === null) throw missing("Assignment");
    if (a.data.fence !== fence) throw conflictWith("stale_fence", "This attempt was replaced: its hand-in is not taken.");
    await this.governance.authorize(actor, "artifact.publish", assignmentId, { assignment: assignmentId, mission: a.data.missionId });
  }

  // Resolves an artifact belonging to an accepted hand-in of a DIRECT child of `assignmentId` so a lead (manager, CEO)
  // can attach binary deliverables verbatim without reading them as text or rebuilding them.
  async resolveChildArtifact(orbitId: string, assignmentId: string, fence: number, partKey: string, artifactName: string): Promise<ResolvedChildArtifact> {
    const a = await this.assignments.get(orbitId, assignmentId);
    if (a === null || !a.acting(fence)) return { ok: false, reason: "This attempt has ended its work: it cannot attach child artifacts." };
    const child = await this.db.one("SELECT id, state FROM workforce.assignments WHERE account_id = $1 AND parent_id = $2 AND unit_key = $3 ORDER BY created_at DESC LIMIT 1", [orbitId, assignmentId, partKey]);
    if (child === null) return { ok: false, reason: `No direct part named "${partKey}" belongs to this assignment: you can only attach artifacts from your own direct parts' reviewed hand-ins.` };
    const handoff = await this.db.one("SELECT id, revision FROM workforce.handoffs WHERE account_id = $1 AND assignment_id = $2 AND status = 'accepted' ORDER BY revision DESC LIMIT 1", [orbitId, String(child.id)]);
    if (handoff === null) return { ok: false, reason: `Part "${partKey}" has no accepted hand-in yet (state: ${String(child.state)}): review and accept its hand-in with review_unit before attaching its artifacts.` };
    const files = await this.db.query("SELECT id, name, media_type, size, sha256 FROM workforce.artifacts WHERE account_id = $1 AND handoff_id = $2 ORDER BY name", [orbitId, String(handoff.id)]);
    const found = files.find((f) => String(f.name) === artifactName);
    if (found === undefined) {
      const available = files.map((f) => String(f.name));
      return { ok: false, reason: `Part "${partKey}" (revision ${Number(handoff.revision)}) has no artifact named "${artifactName}"${available.length > 0 ? ` (available: ${available.join(", ")})` : " (it handed in no files)"}.` };
    }
    return { ok: true, artifactId: String(found.id), handoffId: String(handoff.id), revision: Number(handoff.revision), name: String(found.name), mediaType: String(found.media_type), size: Number(found.size), sha256: String(found.sha256) };
  }

  // A question its attempt cannot go on without: to its lead (a part), or to the person who gave the work (the root).
  async question(actor: Actor, assignmentId: string, fence: number, question: string): Promise<void> {
    await this.onRun(actor, assignmentId, fence, async (a) => this.clarifications.ask(actor, a, fence, question));
  }

  async answerQuestion(actor: Actor, assignmentId: string, fence: number, clarificationId: string, answer: string): Promise<string> {
    let text = "";
    await this.onRun(actor, assignmentId, fence, async (a) => {
      const r = await this.clarifications.answerByLead(actor, a, fence, clarificationId, answer);
      text = r.text;
      return r.events;
    });
    return text;
  }

  async escalateQuestion(actor: Actor, assignmentId: string, fence: number, clarificationId: string, kind: ClarificationKind, note: string): Promise<string> {
    let text = "";
    await this.onRun(actor, assignmentId, fence, async (a) => {
      const r = await this.clarifications.escalate(actor, a, fence, clarificationId, kind, note);
      text = r.text;
      return r.events;
    });
    return text;
  }

  // A run ended: what it means for the assignment is decided here. A late result of a replaced attempt changes nothing.
  async ended(actor: Actor, assignmentId: string, fence: number, e: RunEnd): Promise<void> {
    await this.onRun(actor, assignmentId, fence, async (a) => {
      const at = new Date().toISOString();
      if (a.state === "CANCELLING") {
        a.cancelled(at);
        await this.endedAssignment(actor, a);
        return [];
      }
      // Its work ended by design (it delegated, asked, answered): the assignment moved on already.
      if (e.stoppedFor === "handed_over") return [];
      // Reconciliation verified an interrupted attempt is gone: exit RECOVERING or any acting state cleanly
      // (auto-retry bounded consecutive pre-start interruptions while preserving REVIEWING/ANSWERING and their
      // review/answer/integration purpose; otherwise move cleanly to BLOCKED with a retryable Needs-me item).
      if (e.stoppedFor === "reconciled") {
        if (!["RECOVERING", "ASSIGNED", "RUNNING", "REVIEWING", "ANSWERING"].includes(a.state)) return [];
        await this.decisions.close(actor.command.orbitId, `reconciliation:${a.id}`, "resolved", "reconciled", actor.command.actor);
        if (await this.mayGoAgain(a, e)) return this.resumeReconciled(a, at, "reconciled after temporary sandbox interruption");
        const why = e.detail ?? "The previous attempt was interrupted and verified stopped. Retry it to continue.";
        a.block(why, "owner", at);
        await this.openBlocked(actor.command.orbitId, a, why);
        return [];
      }
      const interrupted = e.stoppedFor === "recover" || e.stoppedFor === "pause" || e.stoppedFor === "cancel";
      if (interrupted) return [];
      if (!["ASSIGNED", "RUNNING", "RECOVERING", "REVIEWING", "ANSWERING"].includes(a.state)) return [];
      // A technical failure (timeout, OOM, CLI error, auth/sandbox refusal, access revoked, worker crash) is always
      // reported as itself -- never masked as a lead leaving parts undecided or a question unanswered.
      if (e.state === "interrupted" && (await this.mayGoAgain(a, e))) return this.resumeReconciled(a, at, "its attempt was stopped with the server");
      if (e.state !== "succeeded") {
        const why =
          e.stoppedFor === "timeout"
            ? `The attempt ran past its time limit. ${e.detail ?? ""}`.trim()
            : `The attempt ${e.state}${e.detail ? `: ${e.detail}` : "."}`;
        a.block(why, "owner", at);
        await this.openBlocked(actor.command.orbitId, a, why);
        return [];
      }
      if (a.state === "RECOVERING") {
        await this.decisions.close(actor.command.orbitId, `reconciliation:${a.id}`, "resolved", "reconciled", actor.command.actor);
      }
      const effectiveState = a.state === "RECOVERING" ? (a.data.recoveredFrom ?? "ASSIGNED") : a.state;
      // A lead's answering attempt that left its team's questions unanswered: counted, moved up after the last wake.
      if (effectiveState === "ANSWERING") return this.clarifications.answeringEnded(a, at);
      if (effectiveState === "REVIEWING") {
        const next = await this.team.reviewEnded(a, at, { startedAt: e.startedAt ?? null, reviewedUnits: e.reviewedUnits });
        if (next.kind === "waiting") return this.team.next(a, at);
        if (next.kind === "again") return [await this.team.wakeAgain(a, at)];
        a.block(next.why, "owner", at);
        await this.openBlocked(actor.command.orbitId, a, next.why);
        return [];
      }
      const why = "The employee ended its run without handing in a result.";
      a.block(why, "owner", at);
      await this.openBlocked(actor.command.orbitId, a, why);
      return [];
    }, { endOfRun: true });
  }

  // (A colleague's check is asked of them again, or left, by whoever asked for it: its owner has nothing to decide there.)
  private async openBlocked(orbitId: string, a: Assignment, reason: string): Promise<void> {
    if (await this.isCheck(a)) return;
    await this.decisions.open({ orbitId, kind: "blocked", missionId: a.data.missionId, assignmentId: a.id, title: "Work is blocked", reason, waiting: null, deadline: a.data.deadline, pin: { assignmentVersion: a.nextVersion, handoffDigest: null, deliveryId: null }, dedupKey: `blocked:${a.id}` });
  }

  // A lead that ended (cancelled, failed): its open parts end with it, and the question it asked is withdrawn -- as is
  // that of any part that ends. A PART that ended without being accepted ends the parts that wait for it: they could
  // never start (a part starts only once every part it waits for is accepted), and its lead would wait for them for ever.
  private async cascade(orbitId: string, assignmentId: string, correlationId: string, causationId: string): Promise<void> {
    const actor = systemActor(orbitId, "cascade", correlationId, causationId);
    await this.db.tx(async () => {
      const events = await this.clarifications.withdrawFor(orbitId, assignmentId);
      const open = await this.db.query("SELECT id FROM workforce.assignments WHERE account_id = $1 AND parent_id = $2 AND state NOT IN ('COMPLETED', 'CANCELLED', 'FAILED_FINAL', 'CANCELLING') ORDER BY created_at, id", [orbitId, assignmentId]);
      for (const row of open) {
        const part = await this.assignments.get(orbitId, String(row.id), true);
        if (part === null) continue;
        events.push(...(await this.cancelIn(actor, part, "Its lead's work ended, and with it this part.")));
        await this.assignments.save(part);
        events.push(...part.pullEvents());
      }
      events.push(...(await this.endWaiting(actor, assignmentId)));
      if (events.length > 0) await this.outbox.append(actor.command, events);
    });
  }

  // The queued parts that wait for a part that was cancelled or failed: each is cancelled, saying which part it waited
  // for (and its own end ends those that wait for it in turn).
  private async endWaiting(actor: Actor, assignmentId: string): Promise<RaisedEvent[]> {
    const orbitId = actor.command.orbitId;
    const ended = await this.db.one("SELECT parent_id, unit_key, state FROM workforce.assignments WHERE account_id = $1 AND id = $2", [orbitId, assignmentId]);
    if (ended === null || ended.parent_id === null || ended.unit_key === null || (ended.state !== "CANCELLED" && ended.state !== "FAILED_FINAL")) return [];
    const why = `It waited for the part "${String(ended.unit_key)}", which ${ended.state === "CANCELLED" ? "was cancelled" : "failed"}: it could not start.`;
    const waiting = await this.db.query("SELECT id FROM workforce.assignments WHERE account_id = $1 AND parent_id = $2 AND state = 'QUEUED' AND brief->'dependsOn' ? $3 ORDER BY created_at, id", [orbitId, String(ended.parent_id), String(ended.unit_key)]);
    const events: RaisedEvent[] = [];
    for (const row of waiting) {
      const part = await this.assignments.get(orbitId, String(row.id), true);
      if (part === null || part.state !== "QUEUED") continue;
      events.push(...(await this.cancelIn(actor, part, why)));
      await this.assignments.save(part);
      events.push(...part.pullEvents());
    }
    if (waiting.length > 0) await this.outbox.touched(orbitId, ["roster", "missions"]);
    return events;
  }

  private async employeeName(orbitId: string, employeeId: string): Promise<string> {
    const r = await this.db.one("SELECT name FROM workforce.employees WHERE account_id = $1 AND id = $2", [orbitId, employeeId]);
    return r === null ? "" : String(r.name);
  }

  // When an assignment ends: open items about it close, and a root assignment's mission ends with it.
  private async endedAssignment(actor: Actor, a: Assignment): Promise<void> {
    await this.decisions.closeAllFor(actor.command.orbitId, a.id, a.state.toLowerCase());
    if (a.data.parentId !== null) return;
    const m = await this.missions.get(actor.command.orbitId, a.data.missionId, true);
    if (m === null || m.data.state !== "open") return;
    const at = new Date().toISOString();
    m.end(a.state === "CANCELLED" ? "cancelled" : "failed", at);
    await this.missions.save(m);
    await this.team.freezeRooms(actor.command.orbitId, m.id, at);
  }

  async recovering(actor: Actor, assignmentId: string, fence: number, reason: string): Promise<void> {
    await this.onRun(actor, assignmentId, fence, async (a) => {
      if (!["ASSIGNED", "RUNNING", "REVIEWING", "ANSWERING"].includes(a.state)) return;
      a.recovering(reason, new Date().toISOString());
      if (await this.isCheck(a)) return;
      await this.decisions.open({ orbitId: actor.command.orbitId, kind: "reconciliation", missionId: a.data.missionId, assignmentId, title: "A run needs reconciling", reason, waiting: null, deadline: null, pin: { assignmentVersion: a.nextVersion, handoffDigest: null, deliveryId: null }, dedupKey: `reconciliation:${assignmentId}` });
    });
  }

  // Level-triggered recovery for assignments whose run intent was never created or whose CANCELLING run already ended:
  // re-verifies every invariant under the assignment's row lock so nothing is ever duplicated or dropped.
  async settleOrphaned(actor: Actor, assignmentId: string, fence: number): Promise<void> {
    const orbitId = actor.command.orbitId;
    await this.db.tx(async () => {
      const a = await this.assignments.get(orbitId, assignmentId, true);
      if (a === null) return;
      const at = new Date().toISOString();
      if (a.state === "CANCELLING") {
        if ((await this.runs.started(orbitId, a.id)) !== null) return;
        const pending = await this.db.one(
          "SELECT 1 AS one FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 AND state IN ('requested', 'waiting_for_resources', 'unschedulable') LIMIT 1",
          [orbitId, a.id],
        );
        if (pending !== null) return;
        a.cancelled(at);
        await this.endedAssignment(actor, a);
        await this.assignments.save(a);
        await this.outbox.append(actor.command, a.pullEvents());
        await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], a.data.missionId);
        return;
      }
      if (!["ASSIGNED", "RUNNING", "REVIEWING", "ANSWERING"].includes(a.state) || a.data.fence !== fence) return;
      const existing = await this.db.one(
        "SELECT 1 AS one FROM workforce.runs WHERE account_id = $1 AND assignment_id = $2 AND (fence = $3 OR state IN ('requested', 'waiting_for_resources', 'unschedulable', 'starting', 'running', 'unknown')) LIMIT 1",
        [orbitId, a.id, fence],
      );
      if (existing !== null) return;
      if (a.data.pinned === null) {
        const why = "The assignment lost its pinned execution profile before an attempt started.";
        a.block(why, "owner", at);
        await this.openBlocked(orbitId, a, why);
        await this.assignments.save(a);
        await this.outbox.append(actor.command, a.pullEvents());
        await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], a.data.missionId);
        return;
      }
      const events = await this.resumeReconciled(a, at, "recovered missing attempt request");
      await this.assignments.save(a);
      await this.outbox.append(actor.command, [...events, ...a.pullEvents()]);
      await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], a.data.missionId);
    });
  }

  private async isCheck(a: Assignment): Promise<boolean> {
    return (await this.missions.get(a.orbitId, a.data.missionId))?.data.origin.kind === "check";
  }

  // Whether an attempt that was stopped from outside is simply made again: one that never started did nothing, and one of
  // work kept apart (0.9.0), or of a check (0.9.1), left nothing anywhere but in its own workspace. Of any other nobody knows
  // what it did: a person decides.
  private async mayGoAgain(a: Assignment, e: RunEnd): Promise<boolean> {
    const m = (await this.missions.get(a.orbitId, a.data.missionId))?.data;
    const apart = m !== undefined && (m.confined !== null || m.origin.kind === "check");
    return (e.startedAt === null || apart) && (await this.consecutiveInterruptions(a.orbitId, a.id, apart)) <= 2;
  }

  // Consecutive interruptions since the last attempt that ended otherwise (`started`: also of attempts that ran; else one
  // that ran ends the count too): stops crash loops after 2 retries without penalizing long-lived leads that succeed
  // across many review turns.
  private async consecutiveInterruptions(orbitId: string, assignmentId: string, started: boolean): Promise<number> {
    const row = await this.db.one(
      `SELECT count(*)::int AS n
       FROM workforce.runs
       WHERE account_id = $1 AND assignment_id = $2 AND state = 'interrupted' AND ($3::boolean OR started_at IS NULL)
         AND attempt_no > COALESCE((
           SELECT max(attempt_no) FROM workforce.runs
           WHERE account_id = $1 AND assignment_id = $2 AND NOT (state = 'interrupted' AND ($3::boolean OR started_at IS NULL))
         ), 0)`,
      [orbitId, assignmentId, started],
    );
    return Number(row?.n ?? 0);
  }

  // Re-arms an acting/recovering assignment under a new fence with the purpose matching what it is doing right now:
  // REVIEWING stays REVIEWING (review or integration, or WAITING_FOR_SUBORDINATES if nothing awaits review anymore),
  // ANSWERING stays ANSWERING (answer, or WAITING_FOR_SUBORDINATES if answered meanwhile), and work becomes ASSIGNED.
  private async resumeReconciled(a: Assignment, at: string, wake: string): Promise<RaisedEvent[]> {
    const target = a.state === "RECOVERING" ? (a.data.recoveredFrom ?? "ASSIGNED") : a.state;
    if (target === "REVIEWING") {
      const units = await this.team.units(a.orbitId, a.id);
      const hasAwaiting = units.some((u) => u.state === "AWAITING_ACCEPTANCE");
      const finished = units.length > 0 && allEnded(units);
      if (!hasAwaiting && !finished) {
        a.waitForTeam(at);
        return this.team.next(a, at);
      }
      const fence = a.reattempt(at);
      return [await this.requestRun(a, fence, finished && !hasAwaiting ? "integration" : "review", wake)];
    }
    if (target === "ANSWERING") {
      const open = await this.team.openQuestions(a.orbitId, a.id);
      if (open.length === 0) {
        a.waitForTeam(at);
        return this.team.next(a, at);
      }
      const fence = a.reattempt(at);
      return [await this.requestRun(a, fence, "answer", wake)];
    }
    const fence = a.reattempt(at);
    return [await this.requestRun(a, fence, "recovery", wake)];
  }

  // Releases any QUEUED part whose dependencies are all COMPLETED (or cancels one whose dependency ended cancelled/failed):
  // level-triggered safety net for TeamService.release and cascade.endWaiting.
  async reconcileQueuedPart(orbitId: string, assignmentId: string, correlationId: string): Promise<"released" | "cancelled" | "noop"> {
    return this.db.tx(async () => {
      const part = await this.assignments.get(orbitId, assignmentId, true);
      if (part === null || part.state !== "QUEUED" || part.data.parentId === null) return "noop";
      const deps = part.data.brief.dependsOn ?? [];
      if (deps.length === 0) return "noop";
      const siblings = await this.team.units(orbitId, part.data.parentId);
      const byKey = new Map(siblings.map((u) => [u.key, u.state]));
      const failedDep = deps.find((d) => byKey.get(d) === "CANCELLED" || byKey.get(d) === "FAILED_FINAL");
      const at = new Date().toISOString();
      const actor = systemActor(orbitId, "liveness", correlationId);
      if (failedDep !== undefined) {
        const st = byKey.get(failedDep);
        const why = `It waited for the part "${failedDep}", which ${st === "CANCELLED" ? "was cancelled" : "failed"}: it could not start.`;
        const events = await this.cancelIn(actor, part, why);
        await this.assignments.save(part);
        await this.outbox.append(actor.command, [...events, ...part.pullEvents()]);
        await this.outbox.touched(orbitId, ["roster", "missions"], part.data.missionId);
        return "cancelled";
      }
      if (!deps.every((d) => byKey.get(d) === "COMPLETED")) return "noop";
      const updated = await this.db.one(
        "UPDATE workforce.assignments SET eligible_at = $3, updated_at = $3, version = version + 1 WHERE account_id = $1 AND id = $2 AND state = 'QUEUED' AND eligible_at > $3 RETURNING priority, version",
        [orbitId, part.id, at],
      );
      if (updated === null) return "noop";
      await this.outbox.append(actor.command, [
        { type: "AssignmentQueued", aggregateType: "assignment", aggregateId: part.id, aggregateVersion: Number(updated.version), missionId: part.data.missionId, payload: { employeeId: part.data.employeeId, priority: Number(updated.priority), released: true } },
      ]);
      await this.outbox.touched(orbitId, ["roster", "missions"], part.data.missionId);
      return "released";
    });
  }

  // The worker's report about the CURRENT attempt only: an older fence is refused (and said), except that the end of a
  // cancelled assignment's run always closes it.
  // ---- teams (TeamService decides; these are Execution's doors to it) -------------------------------------------------------

  // A plan refused is refused once its transaction committed what it decided (the lead's decisions, a quota's NO_GRANT
  // among them, stay on the record) -- and nothing else: no part, no assistant.
  async delegate(actor: Actor, assignmentId: string, fence: number, units: DelegatedUnit[]): Promise<{ parts: number; engaged: string[] }> {
    let parts = 0;
    let engaged: string[] = [];
    let problems: string[] = [];
    await this.onRun(actor, assignmentId, fence, async (a) => {
      if (!a.acting(fence)) throw conflictWith("stale_fence", "This attempt has ended its work: its plan was not given.");
      if (units.some((u) => u.hire !== undefined) && ((await this.missions.get(actor.command.orbitId, a.data.missionId))?.data.confined ?? null) !== null) throw conflictWith("confined_work", "This work is about something nobody here has approved: nobody is engaged for it. Give its parts to the colleagues you have.");
      const plan = await this.team.delegate(actor, a, fence, units);
      if (!plan.given) {
        problems = plan.problems;
        return [];
      }
      parts = units.length;
      engaged = plan.engaged;
      return plan.events;
    }, { recorded: true });
    if (problems.length > 0) throw invalid("plan_refused", `The plan was not given: ${problems.join(" ")}`, { problems });
    return { parts, engaged };
  }

  async reviewUnit(actor: Actor, assignmentId: string, fence: number, unitKey: string, decision: "accept" | "revise", criteria: string, digest: string | null = null): Promise<string> {
    let text = "";
    await this.onRun(
      actor,
      assignmentId,
      fence,
      async (a) => {
        const r = await this.team.review(actor, a, unitKey, decision, criteria, digest);
        text = r.text;
        return r.events;
      },
      { admission: true },
    );
    return text;
  }

  teamRoomChanged(orbitId: string, roomId: string, by: { runId: string; assignmentId: string; employeeId: string }, files: { path: string; sha256: string; size: number }[]): Promise<number> {
    return this.db.tx(() => this.team.roomChanged(orbitId, roomId, by, files));
  }

  // `admission`: a transaction that may make a review ready (a hand-in, a lead's decision) takes the admission fence first.
  // `recorded`: one that is decided on and recorded while the assignment is held (a plan) holds the account's chain before.
  private async onRun(actor: Actor, assignmentId: string, fence: number, work: (a: Assignment) => Promise<void | RaisedEvent[]>, { endOfRun = false, admission = false, recorded = false } = {}): Promise<void> {
    const orbitId = actor.command.orbitId;
    await this.db.tx(async () => {
      if (admission) await this.runs.fence();
      if (recorded) await this.governance.holdChain(actor);
      const a = await this.assignments.get(orbitId, assignmentId, true);
      if (a === null) throw missing("Assignment");
      const cancelling = endOfRun && a.state === "CANCELLING";
      if (a.data.fence !== fence && !cancelling) {
        await this.outbox.append(actor.command, [{ type: "StaleResultRejected", aggregateType: "assignment", aggregateId: a.id, aggregateVersion: a.data.version, missionId: a.data.missionId, payload: { fence, current: a.data.fence } }]);
        throw conflictWith("stale_fence", "This attempt was replaced: its result is kept as history, not acted on.");
      }
      const extra = (await work(a)) ?? [];
      const events = [...extra, ...a.pullEvents()];
      if (events.length === 0 && a.loadedState === a.state) return;
      await this.assignments.save(a);
      await this.outbox.append(actor.command, events);
      await this.outbox.touched(orbitId, ["roster", "missions", "inbox"], a.data.missionId);
    });
  }
}
