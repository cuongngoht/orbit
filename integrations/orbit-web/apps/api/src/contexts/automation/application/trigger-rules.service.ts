// TRIGGER RULES (0.8.2, Automation › Trigger rules): which events of a source make a mission from which template
// revision, under which automation grant -- the owner's. Only a person changes a rule (`automation.configure`, whose
// ceiling is people); every change of its document is a new revision that never changes; a rule is disabled, enabled
// again or retired for ever, never deleted. A rule takes events received from when it is made, as its document stood when
// each was received: a new revision never fires again on an event its rule already took.
//
// A rule is held to what it names whenever its document says something new and whenever it is to take events again: its
// source takes events of those types, its template revision is there and its input mapped whole, and its grant is in
// force and covers the source, the template and the department the template's missions are started in -- and, for an
// email source, its missions go to one employee by name who is let read the folder the source watches; for a Teams source
// (0.9.0), to somebody who is let read its conversation; for reviews (0.9.0), to whoever may read the repositories it is
// about. An event is held to all of it again when it comes (the dispatch), since anything may have changed meanwhile.
//
// A SIMULATION says what a document would do with an event -- one recorded, or a sample -- and decides nothing: it writes
// nothing, records nothing, and asks the account's policy without a decision.
import { Inject, Injectable } from "@nestjs/common";
import {
  AUTOMATION_LIMITS,
  checkCreateTriggerRule,
  checkSimulateRule,
  checkTemplateInput,
  checkUpdateTriggerRule,
  inputMappingProblems,
  isWorkforceId,
  type EventProjection,
  type EventSourceView,
  type MissionTemplateRevisionView,
  type RuleSimulation,
  type TriggerRuleDocument,
  type TriggerRuleRevisionView,
  type TriggerRuleView,
} from "@orbit-web/contracts";
import { randomUUID } from "node:crypto";
import { accepted } from "../../../common/errors.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { automationActor, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale, unprocessable } from "../../shared/domain.js";
import { requestDigest } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { MissionTemplatesService } from "../../work/application/mission-templates.service.js";
import { evaluateConditions } from "../domain/conditions.js";
import { gapWords, grantGaps, limitReached, limitWords } from "../domain/grant-scope.js";
import { mapInput } from "../domain/input-mapping.js";
import { projectPayload } from "../domain/projection.js";
import type { RuleBlock } from "../domain/rule-block.js";
import { IncomingEventRepository } from "../infrastructure/events.repository.js";
import { AutomationGrantRepository } from "../infrastructure/grants.repository.js";
import { AutomationOfficeReader } from "../infrastructure/office.reader.js";
import { TriggerRuleRepository } from "../infrastructure/rules.repository.js";
import { EventSourceRepository } from "../infrastructure/sources.repository.js";
import { PULL_REVIEWS, type PullReviews } from "./pull-reviews.port.js";
import { ReadingRights } from "./reading-rights.js";

const RULE = "Trigger rule";
const now = (): string => new Date().toISOString();
const sameDocument = (a: TriggerRuleDocument, b: TriggerRuleDocument): boolean => requestDigest(a) === requestDigest(b);
// What a template's missions go to that no department holds: automation starts work in departments only.
const NO_DEPARTMENT = "the template revision's missions go to the CEO, or to an employee in no department: automation starts work in departments only";

// What a rule's document names, as it stands now, and everything of it that is in the way.
interface RuleGround {
  source: EventSourceView | null;
  revision: MissionTemplateRevisionView | null;
  departmentId: string | null;
  policy: RuleSimulation["policy"];
  blocks: RuleBlock[];
}

@Injectable()
export class TriggerRulesService {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(TriggerRuleRepository) private readonly rules: TriggerRuleRepository,
    @Inject(AutomationGrantRepository) private readonly grants: AutomationGrantRepository,
    @Inject(EventSourceRepository) private readonly sources: EventSourceRepository,
    @Inject(IncomingEventRepository) private readonly events: IncomingEventRepository,
    @Inject(MissionTemplatesService) private readonly templates: MissionTemplatesService,
    @Inject(AutomationOfficeReader) private readonly office: AutomationOfficeReader,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(ReadingRights) private readonly rights: ReadingRights,
    @Inject(PULL_REVIEWS) private readonly reviews: PullReviews,
  ) {}

  // ---- reading ------------------------------------------------------------------------------------------------------

  list(orbitId: string): Promise<TriggerRuleView[]> {
    return this.rules.list(orbitId);
  }

  async get(orbitId: string, id: string): Promise<TriggerRuleView> {
    const r = isWorkforceId(id) ? await this.rules.get(orbitId, id) : null;
    if (r === null) throw missing(RULE);
    return r;
  }

  async revisions(orbitId: string, id: string): Promise<TriggerRuleRevisionView[]> {
    await this.get(orbitId, id);
    return this.rules.revisions(orbitId, id);
  }

  // ---- changing (a person's) -----------------------------------------------------------------------------------------

  async create(actor: Actor, body: unknown): Promise<TriggerRuleView> {
    const req = accepted(checkCreateTriggerRule(body));
    const orbitId = actor.command.orbitId;
    const id = randomUUID();
    await this.governance.command(actor, "trigger_rule.create", id, async () => {
      await this.governance.authorize(actor, "automation.configure", id, { subject: `trigger_rule:${id}` });
      if ((await this.rules.countLocked(orbitId)) >= AUTOMATION_LIMITS.rules) throw conflictWith("trigger_rule_limit", `An account has at most ${AUTOMATION_LIMITS.rules} trigger rules: retire one it no longer needs first.`);
      await this.assertDocument(orbitId, req.document);
      await this.rules.insert(orbitId, id, req, actor.command.actor, now());
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "trigger_rule.create", "trigger_rule", id, 1, `${req.state}, revision 1`);
    });
    return this.get(orbitId, id);
  }

  // A new name or description, enabled, disabled or retired (for ever), a new revision of its document (only when it says
  // something new).
  async update(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<TriggerRuleView> {
    const req = accepted(checkUpdateTriggerRule(body));
    const orbitId = actor.command.orbitId;
    await this.governance.command(actor, "trigger_rule.update", id, async () => {
      const r = isWorkforceId(id) ? await this.rules.get(orbitId, id, "update") : null;
      if (r === null) throw missing(RULE);
      if (r.version !== expectedVersion) throw stale("This trigger rule changed since you read it: load the latest.", { version: r.version });
      await this.governance.authorize(actor, "automation.configure", id, { subject: `trigger_rule:${id}` });
      if (r.state === "retired") throw conflictWith("trigger_rule_retired", "This trigger rule is retired: it changes no more. Add a new one.");
      const document = req.document === undefined || sameDocument(req.document, r.document) ? null : req.document;
      const state = req.state ?? r.state;
      if (document !== null || (state === "enabled" && r.state !== "enabled")) await this.assertDocument(orbitId, document ?? r.document);
      const revision = await this.rules.update(r, orbitId, { name: req.name ?? r.name, description: req.description ?? r.description, state, document }, actor.command.actor, now());
      await this.outbox.touched(orbitId, ["automation"]);
      await this.governance.recorded(actor, "trigger_rule.update", "trigger_rule", id, r.version + 1, `${state}, revision ${revision}`);
    });
    return this.get(orbitId, id);
  }

  // What a document names is this account's and fits together (see the head of this file). The first thing that does not
  // is the answer: 404 for what is not there, 409 for what is there and may not be used, 422 for what does not fit.
  private async assertDocument(orbitId: string, d: TriggerRuleDocument): Promise<void> {
    const at = now();
    const source = await this.sources.get(orbitId, d.sourceId, at);
    if (source === null) throw missing("The event source");
    if (source.state === "retired") throw conflictWith("event_source_retired", "That event source is retired: it takes no event again.");
    const foreign = source.settings.eventTypes.length === 0 ? [] : d.eventTypes.filter((t) => !source.settings.eventTypes.includes(t));
    if (foreign.length > 0) throw unprocessable("event_type_unknown", `${source.name} takes only ${source.settings.eventTypes.join(", ")}.`, { eventTypes: foreign });
    const template = await this.templates.get(orbitId, d.templateId);
    if (template.state !== "active") throw conflictWith("template_retired", "That mission template is retired: it makes no mission.");
    const revision = await this.templates.revision(orbitId, d.templateId, d.templateRevision);
    if (revision === null) throw missing(`Revision ${d.templateRevision} of that mission template`);
    const problems = inputMappingProblems(revision.document.inputSchema, d.input);
    if (problems.length > 0) throw unprocessable("input_mapping_invalid", `The input does not fit the template revision: ${problems.join("; ")}`, { errors: problems });
    const grant = await this.grants.get(orbitId, d.grantId, at);
    if (grant === null) throw missing("The automation grant");
    if (grant.state !== "active") throw conflictWith(`automation_grant_${grant.state}`, `That automation grant is ${grant.state}: it lets nothing start.`);
    const departmentId = await this.office.departmentOf(orbitId, revision.document.target);
    if (departmentId === null) throw unprocessable("department_not_granted", `Automation cannot start this work: ${NO_DEPARTMENT}.`);
    const gaps = grantGaps(grant.scope, { sourceId: d.sourceId, templateId: d.templateId, departmentId });
    if (gaps.length > 0) throw unprocessable("grant_scope", `The automation grant does not cover ${gapWords(gaps)}.`, { gaps });
    const unread = await this.rights.gap(orbitId, source, revision.document.target);
    if (unread !== null) throw unprocessable(unread.code, `${unread.what === "mail" ? "Mail" : "Messages"} of ${source.name} cannot start this work: ${unread.words}.`);
    if (d.review === null) return;
    if (source.kind !== "internal") throw unprocessable("review_source_not_internal", `${source.name} is an outside system's: which reviews wait is known by Orbit Web alone, so a rule about them takes its events from an internal source.`);
    const gap = await this.reviews.gap(orbitId, d.review, revision.document.target);
    if (gap !== null) throw unprocessable(gap.code, `Reviews cannot be prepared there: ${gap.words}.`);
  }

  // ---- simulating (writes nothing) -----------------------------------------------------------------------------------

  async simulate(orbitId: string, body: unknown): Promise<RuleSimulation> {
    const req = accepted(checkSimulateRule(body));
    const d = req.document;
    const at = now();
    const blockers: string[] = [];
    const event = await this.eventFor(orbitId, req.event, d, blockers);
    const typeMatched = d.eventTypes.includes(event.type);
    const conditions = evaluateConditions(d.conditions, event.projection);
    const { source, revision, departmentId, policy, blocks } = await this.ground(orbitId, d, at);
    const said = (...of: RuleBlock["of"][]): string[] => blocks.filter((b) => of.includes(b.of)).map((b) => b.words);
    blockers.push(...said("source"));
    if (source?.state === "active" && source.settings.eventTypes.length > 0 && !source.settings.eventTypes.includes(event.type)) blockers.push(`the event source takes only ${source.settings.eventTypes.join(", ")}`);
    blockers.push(...said("template"));
    let input: RuleSimulation["input"] = { ok: false, errors: ["the template revision is not there"] };
    let mission: RuleSimulation["mission"] = null;
    if (revision !== null) {
      const mapped = mapInput(revision.document.inputSchema, d.input, event.projection);
      const fit = mapped.ok ? checkTemplateInput(revision.document.inputSchema, mapped.value) : null;
      input = !mapped.ok ? mapped : fit !== null && fit.ok ? { ok: true, value: fit.value } : { ok: false, errors: fit?.ok === false ? fit.errors : [] };
      if (!input.ok) blockers.push("the event's fields do not make an input the template revision takes");
      mission = { title: revision.document.title, templateId: d.templateId, templateRevision: d.templateRevision, target: revision.document.target, departmentId };
    }
    blockers.push(...said("department", "grant", "limit", "reading", "review", "policy"));
    return { event, typeMatched, conditionsHold: conditions.holds, matched: typeMatched && conditions.holds, trace: conditions.trace, input, mission, policy, blockers };
  }

  // What keeps a rule with this document from starting anything now, whichever event it is given (none: nothing does).
  // Asked by whoever shows what goes on by itself; it decides nothing.
  async blocksOf(orbitId: string, d: TriggerRuleDocument): Promise<RuleBlock[]> {
    return (await this.ground(orbitId, d, now())).blocks;
  }

  private async ground(orbitId: string, d: TriggerRuleDocument, at: string): Promise<RuleGround> {
    const blocks: RuleBlock[] = [];
    const inTheWay = (of: RuleBlock["of"], words: string, id: string | null = null): void => void blocks.push({ of, id, words });
    const source = await this.sources.get(orbitId, d.sourceId, at);
    if (source === null) inTheWay("source", "the event source is not this account's");
    else if (source.state !== "active") inTheWay("source", `the event source is ${source.state}`, source.id);
    const revision = await this.templates.revision(orbitId, d.templateId, d.templateRevision);
    const template = revision === null ? null : await this.templates.get(orbitId, d.templateId);
    if (revision === null) inTheWay("template", "the template revision is not this account's");
    else if (template?.state !== "active") inTheWay("template", "the mission template is retired", d.templateId);
    const departmentId = revision === null ? null : await this.office.departmentOf(orbitId, revision.document.target);
    if (revision !== null && departmentId === null) inTheWay("department", NO_DEPARTMENT);
    const grant = await this.grants.get(orbitId, d.grantId, at);
    if (grant === null) inTheWay("grant", "the automation grant is not this account's");
    else if (grant.state !== "active") inTheWay("grant", `the automation grant is ${grant.state}`, grant.id);
    else {
      const gaps = grantGaps(grant.scope, { sourceId: d.sourceId, templateId: d.templateId, departmentId }).filter((g) => g !== "department" || departmentId !== null);
      if (gaps.length > 0) inTheWay("grant", `the automation grant does not cover ${gapWords(gaps)}`, grant.id);
      const limit = limitReached(grant.scope.limits, grant.usage);
      if (limit !== null) inTheWay("limit", limitWords(limit, grant.scope.limits), grant.id);
    }
    const unread = source === null || revision === null ? null : await this.rights.gap(orbitId, source, revision.document.target);
    if (unread !== null) inTheWay("reading", unread.words);
    const gap = d.review === null || revision === null ? null : await this.reviews.gap(orbitId, d.review, revision.document.target);
    if (gap !== null) inTheWay("review", gap.words);
    // What the policy in effect would say now, asked as the dispatch would ask -- recording nothing.
    const policy = grant === null || departmentId === null ? null : await this.policyNow(orbitId, grant.id, departmentId, "automation.execute");
    if (policy?.verdict === "deny") inTheWay("policy", `the account's policy does not allow automation.execute (${policy.reasonCodes.join(", ")})`);
    const prepare = d.review === null || grant === null || departmentId === null ? null : await this.policyNow(orbitId, grant.id, departmentId, "review.prepare");
    if (prepare !== null && prepare.verdict !== "allow") inTheWay("policy", `the account's policy does not allow review.prepare (${prepare.reasonCodes.join(", ")})`);
    return { source, revision, departmentId, policy, blocks };
  }

  // The event a simulation is about: a recorded one of this account (its fields as kept), or a sample read the way an
  // event's body is.
  private async eventFor(orbitId: string, e: { id: string } | { type: string; payload: Record<string, unknown> }, d: TriggerRuleDocument, blockers: string[]): Promise<{ id: string | null; type: string; projection: EventProjection }> {
    if (!("id" in e)) return { id: null, type: e.type, projection: projectPayload(e.payload) ?? {} };
    const recorded = await this.events.view(orbitId, e.id);
    if (recorded === null) throw missing("Event");
    if (recorded.projection === null) throw conflictWith("event_fields_unavailable", "That event's fields are not kept (too large, not JSON, or cleared since): simulate it with a sample.");
    if (recorded.sourceId !== d.sourceId) blockers.push("the event came from another source than the rule's");
    if (recorded.causalDepth > AUTOMATION_LIMITS.maxCausalDepth) blockers.push(`the event is ${recorded.causalDepth} automated steps deep: deeper than ${AUTOMATION_LIMITS.maxCausalDepth} starts nothing`);
    return { id: recorded.id, type: recorded.eventType, projection: recorded.projection };
  }

  // What the account's policy says now of one of these done under a grant for a department. Nothing is decided by it.
  async policyNow(orbitId: string, grantId: string, departmentId: string, action: "automation.execute" | "review.prepare"): Promise<RuleSimulation["policy"]> {
    const actor = automationActor(orbitId, grantId, departmentId, `simulation:${randomUUID()}`);
    return this.policy.preview(actor.governance, { action, resource: "simulation", scope: "ACCOUNT", grantDepartmentId: departmentId }, actor.principal);
  }
}
