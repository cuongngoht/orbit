// A RULE ABOUT REVIEWS, WRITTEN AS ONE THING. What it stands on are four ordinary things of Automation -- Orbit Web's own
// event source, a mission template with the words of the work, a grant with its limits, and the rule -- and one command
// makes or changes them through whoever keeps each, held to everything each of them is held to. All of it, or none.
//
// The rule is made disabled: its owner reads it, tries it, and enables it where every rule is. What they changed on the
// pages of the others -- the words of the work, how long it rests between two starts, its conditions -- stays as they made
// it. A grant that another rule works under too is not changed for this one: this one gets its own.
import { Inject, Injectable } from "@nestjs/common";
import { checkSaveReviewRule, isWorkforceId, REVIEW_EVENT_TYPE, type AutomationGrantView, type MissionTarget, type ReviewRuleView, type SaveReviewRule, type TriggerRuleView } from "@orbit-web/contracts";
import { accepted } from "../../../common/errors.js";
import { Db } from "../../../infra/db/db.js";
import { AutomationGrantsService } from "../../automation/application/automation-grants.service.js";
import { EventSourcesService } from "../../automation/application/event-sources.service.js";
import { TriggerRulesService } from "../../automation/application/trigger-rules.service.js";
import { AutomationGrantRepository } from "../../automation/infrastructure/grants.repository.js";
import { AutomationOfficeReader } from "../../automation/infrastructure/office.reader.js";
import { TriggerRuleRepository } from "../../automation/infrastructure/rules.repository.js";
import { assertPerson, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, missing, stale, unprocessable } from "../../shared/domain.js";
import { MissionTemplatesService } from "../../work/application/mission-templates.service.js";
import { reviewInput, reviewTemplate } from "../domain/asking.js";
import { isAboutReviews, type ReviewRule } from "./review-starts.js";

const RULE = "Trigger rule";
const SOURCE = { name: "Reviews that wait for you", description: "Orbit Web's own: the review of a pull request has waited for you longer than a rule of yours lets it." };
const GRANT = "What the rule about reviews of the same name may start.";

export const targetOf = (r: Pick<SaveReviewRule, "departmentId" | "employeeId">): MissionTarget => (r.employeeId === null ? { kind: "department", departmentId: r.departmentId } : { kind: "employee", employeeId: r.employeeId });
const sameTarget = (a: MissionTarget, b: MissionTarget): boolean => a.kind === b.kind && (a.kind !== "department" || a.departmentId === (b as typeof a).departmentId) && (a.kind !== "employee" || a.employeeId === (b as typeof a).employeeId);

@Injectable()
export class ReviewRulesService {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(EventSourcesService) private readonly sources: EventSourcesService,
    @Inject(MissionTemplatesService) private readonly templates: MissionTemplatesService,
    @Inject(AutomationGrantsService) private readonly grants: AutomationGrantsService,
    @Inject(TriggerRulesService) private readonly rules: TriggerRulesService,
    @Inject(TriggerRuleRepository) private readonly heldRules: TriggerRuleRepository,
    @Inject(AutomationGrantRepository) private readonly heldGrants: AutomationGrantRepository,
    @Inject(AutomationOfficeReader) private readonly office: AutomationOfficeReader,
  ) {}

  // One of them, as it stands now: what it was written with, wherever each part of it is kept.
  async one(actor: Actor, id: string): Promise<ReviewRuleView> {
    assertPerson(actor, "reads a rule about their reviews");
    const { orbitId } = actor.command;
    return this.db.snapshot(async () => {
      const rule = isWorkforceId(id) ? await this.heldRules.get(orbitId, id) : null;
      if (rule === null) throw missing(RULE);
      if (!isAboutReviews(rule)) throw aboutOthers();
      const { templateId, templateRevision, grantId } = rule.document;
      const template = await this.templates.revision(orbitId, templateId, templateRevision);
      const grant = await this.heldGrants.get(orbitId, grantId, new Date().toISOString());
      if (template === null || grant === null) throw missing(RULE);
      const { target } = template.document;
      return {
        rule,
        departmentId: await this.office.departmentOf(orbitId, target),
        employeeId: target.kind === "employee" ? target.employeeId : null,
        limits: grant.scope.limits,
        grant: { state: grant.state, expiresAt: grant.expiresAt },
      };
    });
  }

  async create(actor: Actor, body: unknown): Promise<TriggerRuleView> {
    const req = accepted(checkSaveReviewRule(body));
    return this.governance.command(actor, "review_rule.create", "new", async () => {
      await this.assertTheirs(actor, req);
      const sourceId = await this.source(actor);
      const template = await this.templates.create(actor, { name: req.name, document: reviewTemplate(targetOf(req)) });
      const grant = await this.grants.create(actor, { name: req.name, description: GRANT, scope: scopeOf(req, sourceId, template.id), expiresInDays: req.expiresInDays ?? null });
      const document = { sourceId, eventTypes: [REVIEW_EVENT_TYPE], conditions: { all: [] }, templateId: template.id, templateRevision: template.revision, input: reviewInput(), grantId: grant.id, cooldownSeconds: 0, review: req.review };
      return this.rules.create(actor, { name: req.name, description: "", state: "disabled", document });
    });
  }

  async update(actor: Actor, id: string, body: unknown, expectedVersion: number): Promise<TriggerRuleView> {
    const req = accepted(checkSaveReviewRule(body));
    return this.governance.command(actor, "review_rule.update", id, async () => {
      // The rule, then its grant, then the account's audit chain -- which the change of its template takes: as a start of
      // work holds them (automation/application/trigger-dispatch.service.ts).
      const rule = await this.held(actor.command.orbitId, id, expectedVersion);
      const grant = await this.heldGrants.get(actor.command.orbitId, rule.document.grantId, new Date().toISOString(), "update");
      await this.assertTheirs(actor, req);
      const template = await this.template(actor, rule, req);
      const source = await this.sources.get(actor.command.orbitId, rule.document.sourceId);
      const sourceId = source.state === "retired" ? await this.source(actor) : source.id;
      const grantId = await this.grant(actor, rule, grant, req, sourceId, template.id);
      return this.rules.update(actor, id, { name: req.name, document: { ...rule.document, sourceId, templateRevision: template.revision, grantId, review: req.review } }, expectedVersion);
    });
  }

  private async held(orbitId: string, id: string, expectedVersion: number): Promise<ReviewRule> {
    const rule = isWorkforceId(id) ? await this.heldRules.get(orbitId, id, "update") : null;
    if (rule === null) throw missing(RULE);
    if (!isAboutReviews(rule)) throw aboutOthers();
    if (rule.version !== expectedVersion) throw stale("This trigger rule changed since you read it: load the latest.", { version: rule.version });
    return rule;
  }

  // The employee it names is of the department it names: its grant covers that department.
  private async assertTheirs(actor: Actor, req: SaveReviewRule): Promise<void> {
    if (req.employeeId === null) return;
    const departmentId = await this.office.departmentOf(actor.command.orbitId, targetOf(req));
    if (departmentId !== req.departmentId) throw unprocessable("employee_not_in_department", "That employee is not in the department you chose.");
  }

  // Orbit Web's own source of reviews that wait: the one there is that takes nothing else, or a new one.
  private async source(actor: Actor): Promise<string> {
    const there = (await this.sources.list(actor.command.orbitId)).find((s) => s.kind === "internal" && s.state === "active" && s.settings.eventTypes.length === 1 && s.settings.eventTypes[0] === REVIEW_EVENT_TYPE);
    return there?.id ?? (await this.sources.create(actor, { ...SOURCE, kind: "internal", settings: { eventTypes: [REVIEW_EVENT_TYPE] } })).source.id;
  }

  // Its template goes to whom the rule names now: the words its owner gave it stay. One that is used by nothing else is
  // called what its rule is.
  private async template(actor: Actor, rule: ReviewRule, req: SaveReviewRule): Promise<{ id: string; revision: number }> {
    const { orbitId } = actor.command;
    const { templateId, templateRevision } = rule.document;
    const t = await this.templates.get(orbitId, templateId);
    const pinned = await this.templates.revision(orbitId, templateId, templateRevision);
    const target = targetOf(req);
    const renamed = t.name === rule.name && t.name !== req.name ? { name: req.name } : {};
    const moved = pinned !== null && !sameTarget(pinned.document.target, target) ? { document: { ...pinned.document, target } } : {};
    if (Object.keys({ ...renamed, ...moved }).length === 0) return { id: templateId, revision: templateRevision };
    const { revision } = await this.templates.update(actor, templateId, { ...renamed, ...moved }, t.version);
    return { id: templateId, revision: "document" in moved ? revision : templateRevision };
  }

  private async grant(actor: Actor, rule: ReviewRule, grant: AutomationGrantView | null, req: SaveReviewRule, sourceId: string, templateId: string): Promise<string> {
    const scope = scopeOf(req, sourceId, templateId);
    const theirs = (await this.rules.list(actor.command.orbitId)).filter((r) => r.id !== rule.id && r.state !== "retired" && r.document.grantId === rule.document.grantId);
    if (grant === null || grant.state === "revoked" || theirs.length > 0) return (await this.grants.create(actor, { name: req.name, description: GRANT, scope, expiresInDays: req.expiresInDays ?? null })).id;
    const { id } = await this.grants.update(actor, grant.id, { name: grant.name === rule.name ? req.name : grant.name, scope, ...(req.expiresInDays === undefined ? {} : { expiresInDays: req.expiresInDays }) }, grant.version);
    return id;
  }
}

const aboutOthers = () => conflictWith("trigger_rule_not_about_reviews", "This trigger rule is not about reviews: change it on its own page.");
const scopeOf = (req: SaveReviewRule, sourceId: string, templateId: string) => ({ sourceIds: [sourceId], templateIds: [templateId], departmentIds: [req.departmentId], limits: req.limits });
