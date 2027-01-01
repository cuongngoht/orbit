// WHAT AN EVENT STARTS (0.8.2): two durable jobs, each one transaction, so a crash leaves the job to run again and what
// it did meanwhile rolls back with it.
//
// EVALUATION (`trigger.evaluate`, one per event, queued with it): the event held, its rules asked -- each rule of its
// source enabled now, made by the time the event was received, taking its type, as its document stood then -- and the
// first of them whose conditions hold, as many as its source lets one event start (matchesPerEvent), become PENDING
// executions, each with a dispatch of its own; a further match is kept SKIPPED (too_many_matches). The event is then
// evaluated, once.
//
// DISPATCH (`trigger.dispatch`, one per execution): the execution held, and everything it names held to it again as it
// stands NOW (anything may have changed since the event matched). The first that fails ends it:
//
//   its rule enabled, at the revision that matched              skipped  rule_disabled · rule_retired · rule_changed
//   its source taking events                                    skipped  source_paused · source_retired
//   its grant in force -- held, so the dispatches under one grant are counted one after the other
//                                                               refused  automation_grant_revoked · automation_grant_expired
//   its template active; its missions going to a department; the grant covering the source, the template, the department
//                                                               refused  template_retired · department_not_granted · grant_scope
//   an email source's work going to one employee by name, let read the folder the source watches; a Teams source's (0.9.0)
//   to somebody let read its conversation                       refused  email_target_not_employee · mailbox_not_granted ·
//                                                                        teams_target_ceo · teams_target_gone · conversation_not_granted
//   the event no deeper than automation may go, its fields kept refused  too_deep · event_cleared
//   the rule's cooldown past since it last started work         skipped  cooldown
//   the grant's limits not reached                              skipped  grant_limit
//   the event's fields making an input the revision takes       refused  input_invalid (naming fields, never a value)
//   the review it is about still to be prepared, by who may read its repository (0.9.0)
//                                                               refused  (PULL_REVIEWS says as what)
//   the account's policy (automation.execute -- as the automation, under its grant's department):
//     deny → refused policy_denied · require_approval → AWAITING_APPROVAL, its input kept and the approval its own (its id
//     is part of what is approved) · allow → STARTED: the mission made through the one command every template's mission is
//     made by, as the automation, its input as data -- or refused with what the office said (no manager in office, a
//     security incident holding the employee...). A review's work is a second question (review.prepare), asked before
//     anybody is asked to approve: whatever that does not allow is refused.
//
// An approved execution's mission is made when the owner grants it, in the transaction that spends the approval, once its
// rule, its source, its grant and the policy in effect still let it (else the approval stays unspent: action_not_current).
// One whose approval is rejected or expires, or whose making failed, ends so.
//
// A rule makes at most one mission of an event: an execution is kept once per rule and event and decided once (held, and
// only a pending one is decided), the mission's origin is unique per rule and event, and its idempotency key is theirs.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { AUTOMATION_LIMITS, checkTemplateInput, type AutomationGrantView, type MissionTemplateRevisionView, type TemplateInput, type TriggerRuleView } from "@orbit-web/contracts";
import { fingerprintOf } from "@orbit-web/governance-core";
import { randomUUID } from "node:crypto";
import { Db } from "../../../infra/db/db.js";
import { sha256, type ApprovalRecord } from "../../../infra/governance/stores.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { automationActor, type Actor } from "../../shared/application/commands.js";
import { DomainError } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { JobQueue, type JobRecord } from "../../shared/infrastructure/jobs.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { MissionTemplatesService } from "../../work/application/mission-templates.service.js";
import { evaluateConditions } from "../domain/conditions.js";
import { gapWords, grantGaps, limitReached, limitWords } from "../domain/grant-scope.js";
import { mapInput } from "../domain/input-mapping.js";
import { IncomingEventRepository, type EventForRules } from "../infrastructure/events.repository.js";
import { TriggerExecutionRepository, type ExecutionEnd, type ExecutionRow } from "../infrastructure/executions.repository.js";
import { AutomationGrantRepository } from "../infrastructure/grants.repository.js";
import { AutomationOfficeReader } from "../infrastructure/office.reader.js";
import { TriggerRuleRepository } from "../infrastructure/rules.repository.js";
import { EventSourceRepository } from "../infrastructure/sources.repository.js";
import { EVALUATE_JOB } from "./event-keeper.js";
import { EventListeners } from "./event-listeners.js";
import { PULL_REVIEWS, type PullReviews, type ReviewWork } from "./pull-reviews.port.js";
import { ReadingRights } from "./reading-rights.js";

export const DISPATCH_JOB = "trigger.dispatch";
const ACTION = "automation.execute";
const REVIEW_ACTION = "review.prepare";
const ENVIRONMENT = "local";
// Both jobs read and write a few rows; a minute is long.
const DEADLINE_MS = 60_000;
const NO_DEPARTMENT = "its template revision's missions go to the CEO, or to an employee in no department: automation starts work in departments only";

// What an execution's approval binds: the execution (its id, so two executions are two approvals), its grant, its rule,
// its template and the department its mission would be started in.
const paramsOf = (x: Pick<ExecutionRow, "id" | "grantId" | "ruleId" | "templateId" | "departmentId">): ApprovalRecord["params"] => ({
  executionId: x.id,
  grant: x.grantId,
  rule: x.ruleId,
  template: x.templateId,
  department: x.departmentId,
});

// The thread an execution's work is followed by: the event's own correlation, else the event.
const correlationOf = (e: Pick<EventForRules, "id" | "correlationId">): string => e.correlationId ?? `event:${e.id}`;

// What is wrong, the first few named and the rest counted (the reason a row keeps is bounded).
const SHOWN_PROBLEMS = 3;
const problems = (errors: readonly string[]): string =>
  `${errors.slice(0, SHOWN_PROBLEMS).join("; ")}${errors.length > SHOWN_PROBLEMS ? `; and ${errors.length - SHOWN_PROBLEMS} more` : ""}`;

// A sentence said inside another: its first letter small, its full stop dropped.
const clause = (sentence: string): string => `${sentence.charAt(0).toLowerCase()}${sentence.slice(1)}`.replace(/\.$/, "");
// A clause said by itself.
const sentence = (words: string): string => `${words.charAt(0).toUpperCase()}${words.slice(1)}.`;

const ended = (state: "skipped" | "refused", reasonCode: string, reason: string, more: Omit<ExecutionEnd, "state" | "reasonCode" | "reason"> = {}): ExecutionEnd => ({ state, reasonCode, reason, ...more });

// What a rule, its source, its grant and its template say of an execution as they stand now: why it ends, or what it
// starts in (the department) and from (the template revision).
type Standing = { end: ExecutionEnd } | { ok: { rule: TriggerRuleView; grant: AutomationGrantView; revision: MissionTemplateRevisionView; departmentId: string } };

@Injectable()
export class TriggerDispatchService implements OnModuleInit, Executor {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(JobQueue) private readonly jobs: JobQueue,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(IncomingEventRepository) private readonly events: IncomingEventRepository,
    @Inject(TriggerRuleRepository) private readonly rules: TriggerRuleRepository,
    @Inject(TriggerExecutionRepository) private readonly executions: TriggerExecutionRepository,
    @Inject(AutomationGrantRepository) private readonly grants: AutomationGrantRepository,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(MissionTemplatesService) private readonly templates: MissionTemplatesService,
    @Inject(AutomationOfficeReader) private readonly office: AutomationOfficeReader,
    @Inject(ReadingRights) private readonly rights: ReadingRights,
    @Inject(PULL_REVIEWS) private readonly reviews: PullReviews,
    @Inject(EventListeners) private readonly listeners: EventListeners,
  ) {}

  onModuleInit(): void {
    this.jobs.register({ kind: EVALUATE_JOB, deadlineMs: DEADLINE_MS, handle: (job) => this.evaluate(job) });
    this.jobs.register({ kind: DISPATCH_JOB, deadlineMs: DEADLINE_MS, handle: (job) => this.dispatch(job) });
    this.approvals.registerExecutor(ACTION, this);
    // An execution waiting for an approval that was rejected, expired, or whose making failed: it ends so.
    this.dispatcher.register({
      id: "automation.executions",
      types: ["ApprovalSettled"],
      handle: async (e) => {
        if (e.payload.action !== ACTION) return;
        const state = String(e.payload.state);
        if (state !== "rejected" && state !== "expired" && state !== "failed") return;
        await this.endWaiting(e.accountId, String(e.payload.approvalId), state);
      },
    });
  }

  // ---- evaluation ----------------------------------------------------------------------------------------------------

  // Runs in the job's own transaction (see the head of this file).
  private async evaluate(job: JobRecord): Promise<void> {
    const orbitId = job.accountId;
    const eventId = String(job.payload.eventId);
    await this.db.tx(async () => {
      const e = await this.events.forRules(orbitId, eventId, true);
      if (e === null || e.state !== "received") return;
      // A review that waits is one rule's to prepare, and its event names that rule: no other of its source takes it.
      const matching = (await this.rules.forEvent(orbitId, e.sourceId, e.eventType, e.receivedAt))
        .filter((r) => r.document.review === null || e.projection?.rule === r.id)
        .filter((r) => evaluateConditions(r.document.conditions, e.projection ?? {}).holds);
      const at = new Date().toISOString();
      let taken = 0;
      for (const r of matching) {
        const over = taken >= e.matchesPerEvent;
        const id = randomUUID();
        const skipped = over ? { reasonCode: "too_many_matches", reason: `More rules matched this event than its source lets one event start (${e.matchesPerEvent}): the rules made first took it.` } : null;
        const created = await this.executions.insert(orbitId, { id, ruleId: r.id, ruleRevision: r.revision, eventId: e.id, grantId: r.document.grantId, templateId: r.document.templateId, templateRevision: r.document.templateRevision, causalDepth: e.causalDepth, skipped }, at);
        if (!created || over) continue;
        taken += 1;
        await this.jobs.enqueue(orbitId, DISPATCH_JOB, id, { executionId: id });
      }
      await this.events.evaluated(orbitId, e.id, taken, at);
      await this.listeners.came({ orbitId, sourceId: e.sourceId, eventId: e.id });
      await this.outbox.touched(orbitId, ["automation"]);
    });
  }

  // ---- dispatch ------------------------------------------------------------------------------------------------------

  private async dispatch(job: JobRecord): Promise<void> {
    const orbitId = job.accountId;
    const executionId = String(job.payload.executionId);
    await this.db.tx(async () => {
      const x = await this.executions.locked(orbitId, executionId);
      if (x === null || x.state !== "pending") return;
      const end = await this.decide(orbitId, x);
      await this.executions.settle(orbitId, x.id, end, new Date().toISOString());
      await this.outbox.touched(orbitId, ["automation"]);
    });
  }

  // How a pending execution ends (or waits for the owner's approval): see the head of this file, in its order.
  private async decide(orbitId: string, x: ExecutionRow): Promise<ExecutionEnd> {
    const standing = await this.standing(orbitId, x, "dispatch");
    if ("end" in standing) return standing.end;
    const { rule, grant, revision, departmentId } = standing.ok;
    const at = { departmentId };
    const e = await this.events.forRules(orbitId, x.eventId);
    if (e === null || e.projection === null) return ended("refused", "event_cleared", "The event's fields are no longer kept: nothing can be made of them.", at);
    if (e.causalDepth > AUTOMATION_LIMITS.maxCausalDepth) return ended("refused", "too_deep", `The event is ${e.causalDepth} automated steps deep: deeper than ${AUTOMATION_LIMITS.maxCausalDepth} starts nothing.`, at);
    const last = await this.executions.lastStarted(orbitId, rule.id);
    const now = Date.now();
    if (last !== null && rule.document.cooldownSeconds > 0 && now - Date.parse(last) < rule.document.cooldownSeconds * 1000) return ended("skipped", "cooldown", `The rule started work less than ${rule.document.cooldownSeconds} seconds ago (its cooldown).`, at);
    const limit = limitReached(grant.scope.limits, grant.usage);
    if (limit !== null) return ended("skipped", "grant_limit", `Nothing more starts under this grant now: ${limitWords(limit, grant.scope.limits)}.`, at);
    const input = this.inputOf(revision, rule, e);
    if (!input.ok) return ended("refused", "input_invalid", `The event's fields do not make an input the template revision takes: ${problems(input.errors)}`, at);
    const review = rule.document.review === null ? null : await this.reviews.asked(orbitId, x.eventId, false);
    if (review !== null && "code" in review) return ended("refused", review.code, sentence(review.words), at);
    const actor = automationActor(orbitId, grant.id, departmentId, correlationOf(e), x.id);
    const decision = await this.policy.decide(actor.governance, { action: ACTION, resource: x.id, environment: ENVIRONMENT, scope: "ACCOUNT", params: paramsOf({ ...x, departmentId }), grantDepartmentId: departmentId });
    const decided = { departmentId, decisionId: decision.decisionId };
    if (decision.verdict === "deny") return ended("refused", "policy_denied", `The account's policy does not let automation start this work (${decision.reasonCodes.join(", ")}).`, decided);
    const barred = review === null ? null : await this.mayPrepare(actor, x, review, departmentId);
    if (barred !== null) return ended("refused", "policy_denied", barred.words, { departmentId, decisionId: barred.decisionId });
    if (decision.verdict === "require_approval") {
      const template = await this.templates.get(orbitId, x.templateId);
      const summary = `The trigger rule "${rule.name}" matched a ${e.eventType} event: automation under the grant "${grant.name}" would start a mission from the template "${template.name}" (revision ${x.templateRevision}).`;
      const approval = await this.approvals.request(actor.governance, { action: ACTION, environment: ENVIRONMENT, fingerprint: decision.fingerprint as string, params: paramsOf({ ...x, departmentId }), summary, decisionId: decision.decisionId, workspaceId: null, agentId: null, runId: null, change: null });
      return { state: "awaiting_approval", ...decided, input: input.value, approvalId: approval.id };
    }
    const made = await this.make(actor, x, input.value, review !== null);
    if ("missionId" in made) return { state: "started", ...decided, missionId: made.missionId };
    return ended("refused", made.code, made.message, { departmentId, decisionId: made.decisionId ?? decision.decisionId });
  }

  // Why the account's policy does not let this review be prepared (null: it does). It has nothing that waits for an
  // approval of its own: a rule that asks for one refuses it.
  private async mayPrepare(actor: Actor, x: ExecutionRow, review: ReviewWork, departmentId: string): Promise<{ words: string; decisionId: string } | null> {
    const d = await this.policy.decide(actor.governance, { action: REVIEW_ACTION, resource: review.resource, environment: ENVIRONMENT, scope: "ACCOUNT", params: { grant: x.grantId, rule: x.ruleId, ...review.params }, grantDepartmentId: departmentId });
    if (d.verdict === "allow") return null;
    return { words: `The account's policy does not let the draft of a review be prepared by itself (${d.reasonCodes.join(", ")}).`, decisionId: d.decisionId };
  }

  // What its rule, source, grant and template say of an execution now (`purpose`: a dispatch, or an approval being
  // spent -- which holds what the dispatch held, so neither runs on what the other changes). The grant is held.
  private async standing(orbitId: string, x: ExecutionRow, purpose: "dispatch" | "approval"): Promise<Standing> {
    const rule = await this.rules.get(orbitId, x.ruleId, "share");
    if (rule === null || rule.state === "retired") return { end: ended("skipped", "rule_retired", "Its trigger rule is retired.") };
    if (rule.state === "disabled") return { end: ended("skipped", "rule_disabled", "Its trigger rule is disabled.") };
    if (rule.revision !== x.ruleRevision) return { end: ended("skipped", "rule_changed", `Its trigger rule changed since the event matched (revision ${x.ruleRevision}, now ${rule.revision}).`) };
    const source = await this.sources.held(orbitId, rule.document.sourceId);
    if (source?.state !== "active") return { end: ended("skipped", source?.state === "paused" ? "source_paused" : "source_retired", `Its event source is ${source?.state ?? "gone"}.`) };
    const grant = await this.grants.get(orbitId, x.grantId, new Date().toISOString(), "update");
    if (grant === null || grant.state !== "active") return { end: ended("refused", `automation_grant_${grant?.state ?? "revoked"}`, `Its automation grant is ${grant?.state ?? "gone"}: it lets nothing start.`) };
    const template = await this.templates.get(orbitId, x.templateId);
    if (template.state !== "active") return { end: ended("refused", "template_retired", "Its mission template is retired: it makes no mission.") };
    const revision = await this.templates.revision(orbitId, x.templateId, x.templateRevision);
    if (revision === null) return { end: ended("refused", "template_retired", `Revision ${x.templateRevision} of its mission template is not there.`) };
    const departmentId = await this.office.departmentOf(orbitId, revision.document.target);
    if (departmentId === null) return { end: ended("refused", "department_not_granted", `Automation cannot start this work: ${NO_DEPARTMENT}.`) };
    // An approval is spent only on the department it was asked for.
    if (purpose === "approval" && departmentId !== x.departmentId) return { end: ended("refused", "department_changed", "Its template revision's missions now go to another department than the one approved.") };
    const gaps = grantGaps(grant.scope, { sourceId: rule.document.sourceId, templateId: x.templateId, departmentId });
    if (gaps.length > 0) return { end: ended("refused", "grant_scope", `Its automation grant no longer covers ${gapWords(gaps)}.`, { departmentId }) };
    const unread = await this.rights.gap(orbitId, { id: rule.document.sourceId, kind: source.kind }, revision.document.target);
    if (unread !== null) return { end: ended("refused", unread.code, `Its ${unread.what} may not start this work: ${unread.words}.`, { departmentId }) };
    return { ok: { rule, grant, revision, departmentId } };
  }

  // The input, mapped from the event's fields and held to the template revision's schema (naming fields, never a value).
  private inputOf(revision: MissionTemplateRevisionView, rule: TriggerRuleView, e: EventForRules): { ok: true; value: TemplateInput } | { ok: false; errors: string[] } {
    const mapped = mapInput(revision.document.inputSchema, rule.document.input, e.projection ?? {});
    if (!mapped.ok) return mapped;
    const checked = checkTemplateInput(revision.document.inputSchema, mapped.value);
    return checked.ok ? { ok: true, value: checked.value } : { ok: false, errors: checked.errors };
  }

  // The mission, made through the one command every template's mission is made by -- as the automation under its grant,
  // from the revision the rule pinned, its input as data. What the office refuses is said by its code and its words (its
  // own records of the refusal stay: the command keeps them in a savepoint of its own). A review's is made for that review,
  // held from here on: confined to what was laid out of it, and named by what Orbit Web itself knows of it.
  private async make(actor: Actor, x: ExecutionRow, input: TemplateInput, reviewed: boolean): Promise<{ missionId: string } | { code: string; message: string; decisionId: string | null }> {
    const orbitId = actor.command.orbitId;
    const origin = { kind: "trigger" as const, ruleId: x.ruleId, executionId: x.id, eventId: x.eventId, grantId: x.grantId, causalDepth: x.causalDepth };
    const review = reviewed ? await this.reviews.asked(orbitId, x.eventId, true) : null;
    if (review !== null && "code" in review) return { code: review.code, message: sentence(review.words), decisionId: null };
    try {
      const answer = await this.templates.createMission(actor, { id: x.templateId, revision: x.templateRevision }, input, `trigger:${x.ruleId}:${x.eventId}`, origin, review === null ? {} : { title: review.title, confined: review.confined });
      const body = answer.body as { missionId?: unknown; error?: { code?: unknown; message?: unknown } };
      if (typeof body.missionId === "string") {
        if (review !== null) await this.reviews.began(orbitId, review.reviewId, body.missionId);
        return { missionId: body.missionId };
      }
      return { code: typeof body.error?.code === "string" ? body.error.code : "not_made", message: typeof body.error?.message === "string" ? body.error.message : "The office did not make the mission.", decisionId: null };
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      const decisionId = (err.details as { decisionId?: unknown } | undefined)?.decisionId;
      return { code: err.code, message: err.message, decisionId: typeof decisionId === "string" ? decisionId : null };
    }
  }

  // ---- an approved execution (the approval's executor) ----------------------------------------------------------------

  async fingerprintNow(approval: ApprovalRecord): Promise<string> {
    const x = await this.executions.byApproval(approval.accountId, approval.id);
    if (x === null || x.state !== "awaiting_approval") throw new Error("the execution this approval was asked for no longer waits for it");
    return fingerprintOf(ACTION, ENVIRONMENT, paramsOf(x), sha256);
  }

  // Whether its mission may still be made: its rule, its source, its grant and its template as they stand now (held, as
  // a dispatch holds them) -- and the policy in effect, asked again AS the automation under its grant (never as the
  // person who approved), not denying it. Its grant's limits are not counted again: it holds its place in them already.
  async revalidate(approval: ApprovalRecord): Promise<string | null> {
    const orbitId = approval.accountId;
    const x = await this.executions.byApproval(orbitId, approval.id, true);
    if (x === null || x.state !== "awaiting_approval" || x.departmentId === null) return "the execution no longer waits for this approval";
    const standing = await this.standing(orbitId, x, "approval");
    if ("end" in standing) return clause(standing.end.reason ?? "It may no longer start.");
    const e = await this.events.forRules(orbitId, x.eventId);
    const actor = automationActor(orbitId, x.grantId, x.departmentId, e === null ? `approval:${approval.id}` : correlationOf(e), x.id);
    const d = await this.policy.decide(actor.governance, { action: ACTION, resource: x.id, environment: ENVIRONMENT, scope: "ACCOUNT", params: paramsOf(x), grantDepartmentId: x.departmentId });
    if (d.verdict === "deny") return `the account's policy in effect denies it now (decision ${d.decisionId})`;
    const review = standing.ok.rule.document.review === null ? null : await this.reviews.asked(orbitId, x.eventId, false);
    if (review === null) return null;
    return "code" in review ? review.words : clause((await this.mayPrepare(actor, x, review, x.departmentId))?.words ?? "") || null;
  }

  // Inside the transaction that spends the approval: the mission made, as the automation -- or the execution ends failed,
  // saying why.
  async commitInConsume(approval: ApprovalRecord): Promise<ExecutionResult> {
    const orbitId = approval.accountId;
    const x = await this.executions.byApproval(orbitId, approval.id, true);
    if (x === null || x.state !== "awaiting_approval" || x.input === null || x.departmentId === null) return { ok: false, outcome: "the execution no longer waits for this approval" };
    const e = await this.events.forRules(orbitId, x.eventId);
    const actor = automationActor(orbitId, x.grantId, x.departmentId, e === null ? `approval:${approval.id}` : correlationOf(e), x.id);
    const made = await this.make(actor, x, x.input, ((await this.rules.get(orbitId, x.ruleId))?.document.review ?? null) !== null);
    const at = new Date().toISOString();
    if (!("missionId" in made)) {
      await this.executions.settle(orbitId, x.id, { state: "failed", reasonCode: made.code, reason: made.message, decisionId: made.decisionId }, at);
      await this.outbox.touched(orbitId, ["automation"]);
      return { ok: false, outcome: `its mission was not made: ${made.code}` };
    }
    await this.executions.settle(orbitId, x.id, { state: "started", missionId: made.missionId }, at);
    await this.outbox.touched(orbitId, ["automation"]);
    return { ok: true, outcome: `mission ${made.missionId} made` };
  }

  // An execution waiting for an approval that ended without its action: it ends so (once; a later word changes nothing).
  private async endWaiting(orbitId: string, approvalId: string, state: "rejected" | "expired" | "failed"): Promise<void> {
    const x = await this.executions.byApproval(orbitId, approvalId, true);
    if (x === null || x.state !== "awaiting_approval") return;
    const reason = state === "rejected" ? "The account's owner did not approve it." : state === "expired" ? "Nobody approved it in time." : "It was approved, but its mission could not be made.";
    await this.executions.settle(orbitId, x.id, { state, reasonCode: `approval_${state}`, reason }, new Date().toISOString());
    await this.outbox.touched(orbitId, ["automation"]);
  }
}
