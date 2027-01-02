// SOFTWARE FACTORY HTTP ROUTES (Factory context, presentation; ADR 0065 §6):
// All routes are authenticated under /api and owner-only for mutations.
//   GET    /api/factory/readiness                      Live readiness of built-in SOFTWARE_FACTORY & single engineer
//   POST   /api/factory/provision                      Owner-only idempotent provisioning for compatible companies
//   POST   /api/factory/engineer                       Owner explicit setup of the single permanent engineer
//   PATCH  /api/factory/engineer                       Owner runtime/model/effort/resource reconfiguration (If-Match)
//   POST   /api/factory/suspend                        Owner suspension (stops new work, settles attempt, closes tool door)
//   POST   /api/factory/resume                         Owner explicit resumption
//   POST   /api/factory/disable                        Owner disables optional Software Factory (reversible via provision)
//   GET    /api/factory/bindings                       List account project bindings
//   POST   /api/factory/bindings                       Create versioned project binding
//   PATCH  /api/factory/bindings/:id                   Update project binding (If-Match)
//   GET    /api/factory/requirements                   List frozen requirements
//   POST   /api/factory/requirements                   Draft requirement (direct or CEO research-backed)
//   POST   /api/factory/requirements/from-result       Draft the requirement an accepted result prepared (requirement.json)
//   GET    /api/factory/requirements/:id               Get requirement and current revision
//   POST   /api/factory/requirements/:id/revisions     Create new immutable revision (If-Match)
//   POST   /api/factory/requirements/:id/accept        Accept exact revision & digest (If-Match, zero missions created)
//   POST   /api/factory/requirements/:id/transfer      Owner-authorized exactly-once transfer (Idempotency-Key + If-Match)
//   GET    /api/factory/orders                         List Software Work Orders
//   GET    /api/factory/orders/:id                     Account-scoped projection of one order
//   GET    /api/factory/orders/:id/proposals           What was proposed outside Orbit Web for it, and what became of it
//   POST   /api/factory/orders/:id/proposals           Propose an effect of one step (never a pull request: its engineer does)
//   POST   /api/factory/proposals/:id/cancel           Call one off
//   POST   /api/factory/proposals/:id/again            (0.9.0) Propose a pull request that came to nothing again, as it was
//   POST   /api/factory/intents/:id/dispatch           Carry a one-step effect out (Orbit Web opens pull requests by itself)
//   POST   /api/factory/intents/:id/reconcile          Read back what is out there; it writes nothing out there. (0.9.0) Of
//                                                      a pull request that is open: where it and its checks stand now
//   POST   /api/factory/intents/:id/decision           (0.9.0) What becomes of a pull request only a person can settle
//   GET    /api/factory/repositories/:id/workflows     (0.9.0) The checks a repository has, for a project to require
//   GET    /api/factory/orders/:id/ci-receipts         What a person noted of its checks
//   POST   /api/factory/orders/:id/ci-receipts         Note what a check came to (0.9.0: a note alone, it opens no gate)
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Put, Query, Req, Res } from "@nestjs/common";
import {
  checkFactoryCancelProposal,
  checkFactoryCapabilityActivation,
  checkFactoryCapabilityDraft,
  checkFactoryCapabilityEnd,
  checkFactoryCapabilityTrial,
  checkFactoryIntentDecision,
  checkFactoryPipeline,
  checkFactoryProposal,
  checkFactoryRelease,
  checkFactoryRollback,
  checkFactoryRuntimeChoice,
  IDEMPOTENCY_HEADER,
  type CapabilityActivationResult,
  type CapabilityRecordView,
  type FactoryCheckNoteView,
  type FactoryEffectView,
  type FactoryEngineStatusView,
  type FactoryEvidenceRecordView,
  type FactoryOperationalMetricsView,
  type FactoryOrderView,
  type FactoryPipelineView,
  type FactoryProvisionResult,
  type FactoryPullRequestAnswer,
  type FactoryReadinessView,
  type FactoryRequirementView,
  type ProjectBindingView,
  type RepositoryWorkflowsView,
  type RuntimeSelectionView,
} from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { accepted } from "../../../common/errors.js";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { CapabilityFactoryService } from "../application/capability-factory.service.js";
import { CheckNotes } from "../application/check-notes.service.js";
import { DeliveryChecks } from "../application/delivery-checks.service.js";
import { EngineToolsService } from "../application/engine-tools.service.js";
import { ExternalEffectsService } from "../application/external-effects.service.js";
import { FactoryMetricsService } from "../application/factory-metrics.service.js";
import { FactoryOrchestratorService } from "../application/factory-orchestrator.service.js";
import { FactoryProvisioningService } from "../application/factory-provisioning.service.js";
import { FactoryRequirementsService } from "../application/factory-requirements.service.js";
import { PreparedRequirements } from "../application/prepared-requirements.service.js";
import { FactoryVerifierService } from "../application/factory-verifier.service.js";
import { PullRequestsService } from "../application/pull-requests.service.js";
import { ReleasePipelineService } from "../application/release-pipeline.service.js";
import { RuntimeSelectorService } from "../application/runtime-selector.service.js";
import { FactoryRepository } from "../infrastructure/factory.repository.js";

@Controller("factory")
export class FactoryController {
  constructor(
    @Inject(FactoryProvisioningService) private readonly provisioning: FactoryProvisioningService,
    @Inject(FactoryRequirementsService) private readonly requirements: FactoryRequirementsService,
    @Inject(PreparedRequirements) private readonly prepared: PreparedRequirements,
    @Inject(EngineToolsService) private readonly engineTools: EngineToolsService,
    @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService,
    @Inject(FactoryVerifierService) private readonly verifier: FactoryVerifierService,
    @Inject(CapabilityFactoryService) private readonly capabilities: CapabilityFactoryService,
    @Inject(RuntimeSelectorService) private readonly runtimeSelector: RuntimeSelectorService,
    @Inject(ExternalEffectsService) private readonly externalEffects: ExternalEffectsService,
    @Inject(PullRequestsService) private readonly pullRequests: PullRequestsService,
    @Inject(DeliveryChecks) private readonly checks: DeliveryChecks,
    @Inject(CheckNotes) private readonly notes: CheckNotes,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(ReleasePipelineService) private readonly pipelines: ReleasePipelineService,
    @Inject(FactoryMetricsService) private readonly metrics: FactoryMetricsService,
  ) {}

  @Get("readiness")
  readiness(): Promise<FactoryReadinessView> {
    return this.provisioning.readiness(ownerActor().command.orbitId);
  }

  @Get("metrics")
  operationalMetrics(): Promise<FactoryOperationalMetricsView> {
    return this.metrics.snapshot(ownerActor().command.orbitId);
  }

  @Post("provision")
  @HttpCode(HttpStatus.OK)
  provision(): Promise<FactoryProvisionResult> {
    return this.provisioning.provision(ownerActor());
  }

  @Post("engineer")
  @HttpCode(HttpStatus.CREATED)
  setupEngineer(@Body() body: unknown): Promise<FactoryReadinessView> {
    return this.provisioning.setupEngineer(ownerActor(), body);
  }

  @Patch("engineer")
  updateEngineer(@Body() body: unknown, @Req() req: Request): Promise<FactoryReadinessView> {
    return this.provisioning.updateEngineer(ownerActor(), body, expectedVersion(req));
  }

  @Post("suspend")
  @HttpCode(HttpStatus.OK)
  suspend(@Body() body: unknown): Promise<FactoryReadinessView> {
    return this.provisioning.suspend(ownerActor(), body);
  }

  @Post("resume")
  @HttpCode(HttpStatus.OK)
  resume(@Body() body: unknown): Promise<FactoryReadinessView> {
    return this.provisioning.resume(ownerActor(), body);
  }

  @Post("disable")
  @HttpCode(HttpStatus.OK)
  disable(@Body() body: unknown): Promise<FactoryReadinessView> {
    return this.provisioning.disable(ownerActor(), body);
  }

  // ---- project bindings --------------------------------------------------------------------------------------------

  @Get("bindings")
  listBindings(): Promise<ProjectBindingView[]> {
    return this.requirements.listBindings(ownerActor().command.orbitId);
  }

  @Post("bindings")
  @HttpCode(HttpStatus.CREATED)
  createBinding(@Body() body: unknown): Promise<ProjectBindingView> {
    return this.requirements.createBinding(ownerActor(), body);
  }

  @Patch("bindings/:id")
  updateBinding(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<ProjectBindingView> {
    return this.requirements.updateBinding(ownerActor(), id, body, expectedVersion(req));
  }

  // ---- frozen requirements & exactly-once transfer -----------------------------------------------------------------

  @Get("requirements")
  listRequirements(): Promise<FactoryRequirementView[]> {
    return this.requirements.listRequirements(ownerActor().command.orbitId);
  }

  @Post("requirements")
  @HttpCode(HttpStatus.CREATED)
  draftRequirement(@Body() body: unknown): Promise<FactoryRequirementView> {
    return this.requirements.draftRequirement(ownerActor(), body);
  }

  @Post("requirements/from-result")
  @HttpCode(HttpStatus.CREATED)
  draftFromResult(@Body() body: unknown): Promise<FactoryRequirementView> {
    return this.prepared.draft(ownerActor(), body);
  }

  @Get("requirements/:id")
  getRequirement(@Param("id") id: string): Promise<FactoryRequirementView> {
    return this.requirements.getRequirement(ownerActor().command.orbitId, id);
  }

  @Post("requirements/:id/revisions")
  @HttpCode(HttpStatus.CREATED)
  addRevision(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<FactoryRequirementView> {
    return this.requirements.addRevision(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("requirements/:id/accept")
  @HttpCode(HttpStatus.OK)
  acceptRequirement(@Param("id") id: string, @Body() body: unknown, @Req() req: Request): Promise<FactoryRequirementView> {
    return this.requirements.acceptRequirement(ownerActor(), id, body, expectedVersion(req));
  }

  @Post("requirements/:id/transfer")
  async transfer(@Param("id") id: string, @Body() body: unknown, @Req() req: Request, @Res({ passthrough: true }) res: Response): Promise<unknown> {
    const answer = await this.requirements.transfer(ownerActor(), id, body, req.header(IDEMPOTENCY_HEADER), expectedVersion(req));
    res.status(answer.status);
    return answer.body;
  }

  // ---- work orders -------------------------------------------------------------------------------------------------

  @Get("orders")
  listOrders(@Query("mission") mission: unknown): Promise<FactoryOrderView[]> {
    return this.requirements.listOrders(ownerActor().command.orbitId, mission);
  }

  @Get("orders/:id")
  getOrder(@Param("id") id: string): Promise<FactoryOrderView> {
    return this.requirements.getOrder(ownerActor().command.orbitId, id);
  }

  @Get("orders/:id/gate")
  getOrderGate(@Param("id") id: string) {
    return this.verifier.checkOrderGate(ownerActor().command.orbitId, id);
  }

  @Post("orders/:id/evidence")
  @HttpCode(HttpStatus.CREATED)
  recordEvidence(@Param("id") id: string, @Body() body: unknown): Promise<FactoryEvidenceRecordView> {
    return this.orchestrator.recordEvidence(ownerActor(), id, body);
  }

  @Get("orders/:id/runtime-selections")
  listRuntimeSelections(@Param("id") id: string): Promise<RuntimeSelectionView[]> {
    return this.runtimeSelector.listSelections(ownerActor().command.orbitId, id);
  }

  @Post("orders/:id/select-runtime")
  @HttpCode(HttpStatus.OK)
  selectRuntime(@Param("id") id: string, @Body() body: unknown): Promise<RuntimeSelectionView> {
    return this.runtimeSelector.selectForNextAttempt(ownerActor(), id, accepted(checkFactoryRuntimeChoice(body ?? {})));
  }

  // ---- governed Orbit Engine subset status & consent ---------------------------------------------------------------

  @Get("engine")
  engineStatus(): Promise<FactoryEngineStatusView> {
    return this.engineTools.engineStatus(ownerActor().command.orbitId);
  }

  @Put("engine/consent")
  @HttpCode(HttpStatus.OK)
  setEngineConsent(@Body() body: unknown): Promise<FactoryEngineStatusView> {
    return this.engineTools.setEngineConsent(ownerActor(), body);
  }

  // ---- governed capability registry (ADR 0065 §12) -----------------------------------------------------------------

  @Get("capabilities")
  listCapabilities(): Promise<CapabilityRecordView[]> {
    return this.capabilities.listCapabilities(ownerActor().command.orbitId);
  }

  @Post("capabilities/draft")
  @HttpCode(HttpStatus.CREATED)
  draftCapability(@Body() body: unknown): Promise<CapabilityRecordView> {
    return this.capabilities.draftCandidate(ownerActor(), accepted(checkFactoryCapabilityDraft(body)));
  }

  @Post("capabilities/:id/trial")
  @HttpCode(HttpStatus.OK)
  tryCapability(@Param("id") id: string, @Body() body: unknown): Promise<CapabilityRecordView> {
    return this.capabilities.tryDraft(ownerActor(), id, accepted(checkFactoryCapabilityTrial(body)));
  }

  @Post("capabilities/:id/activate")
  @HttpCode(HttpStatus.OK)
  activateCapability(@Param("id") id: string, @Body() body: unknown): Promise<CapabilityActivationResult> {
    return this.capabilities.activateCapability(ownerActor(), id, accepted(checkFactoryCapabilityActivation(body)));
  }

  @Post("capabilities/:id/revoke")
  @HttpCode(HttpStatus.OK)
  revokeCapability(@Param("id") id: string, @Body() body: unknown): Promise<CapabilityRecordView> {
    const { reason, state } = accepted(checkFactoryCapabilityEnd(body ?? {}));
    return this.capabilities.revokeCapability(ownerActor(), id, reason ?? "Revoked by owner", state ?? "revoked");
  }

  // ---- effects outside Orbit Web, pull requests and the checks that ran on them (ADR 0065 §§15, 16.1; ADR 0067 F8) --

  @Get("orders/:id/proposals")
  async listOrderProposals(@Param("id") id: string): Promise<FactoryEffectView[]> {
    const order = await this.requirements.getOrder(ownerActor().command.orbitId, id);
    return this.factory.listOrderActions(ownerActor().command.orbitId, order.id);
  }

  @Post("orders/:id/proposals")
  @HttpCode(HttpStatus.CREATED)
  proposeExternalEffect(@Param("id") id: string, @Body() body: unknown) {
    return this.externalEffects.propose(ownerActor(), id, accepted(checkFactoryProposal(body)));
  }

  @Post("proposals/:id/cancel")
  @HttpCode(HttpStatus.OK)
  async cancelProposal(@Param("id") id: string, @Body() body: unknown) {
    const { reason } = accepted(checkFactoryCancelProposal(body));
    const actor = ownerActor();
    return (await this.pullRequests.isOne(actor.command.orbitId, { proposalId: id })) ? this.answered(await this.pullRequests.cancel(actor, id, reason)) : this.externalEffects.cancelProposal(actor, id, reason);
  }

  @Post("proposals/:id/again")
  @HttpCode(HttpStatus.OK)
  async proposeAgain(@Param("id") id: string): Promise<FactoryPullRequestAnswer> {
    return this.answered(await this.pullRequests.again(ownerActor(), id));
  }

  @Post("intents/:id/dispatch")
  @HttpCode(HttpStatus.OK)
  dispatchIntent(@Param("id") id: string) {
    return this.externalEffects.dispatchIntent(ownerActor(), id);
  }

  @Post("intents/:id/reconcile")
  @HttpCode(HttpStatus.OK)
  async reconcileIntent(@Param("id") id: string) {
    const actor = ownerActor();
    return (await this.pullRequests.isOne(actor.command.orbitId, { intentId: id })) ? this.answered(await this.pullRequests.look(actor, id)) : this.externalEffects.reconcileUnknown(actor, id);
  }

  @Post("intents/:id/decision")
  @HttpCode(HttpStatus.OK)
  async decideIntent(@Param("id") id: string, @Body() body: unknown): Promise<FactoryPullRequestAnswer> {
    return this.answered(await this.pullRequests.decide(ownerActor(), id, accepted(checkFactoryIntentDecision(body)).decision));
  }

  private async answered(done: { orderId: string; said?: string }): Promise<FactoryPullRequestAnswer> {
    return { order: await this.requirements.getOrder(ownerActor().command.orbitId, done.orderId), said: done.said ?? null };
  }

  @Get("repositories/:id/workflows")
  workflowsOf(@Param("id") id: string): Promise<RepositoryWorkflowsView> {
    return this.checks.workflowsOf(ownerActor().command.orbitId, id);
  }

  @Get("orders/:id/ci-receipts")
  checkNotes(@Param("id") id: string): Promise<FactoryCheckNoteView[]> {
    return this.notes.ofOrder(ownerActor().command.orbitId, id);
  }

  @Post("orders/:id/ci-receipts")
  @HttpCode(HttpStatus.CREATED)
  noteCheck(@Param("id") id: string, @Body() body: unknown): Promise<FactoryCheckNoteView> {
    return this.notes.noted(ownerActor(), id, body);
  }

  // ---- registered pipelines, staging/production releases, verification & rollback (ADR 0065 §§16.2–16.4) ---------

  @Get("pipelines")
  listPipelines(): Promise<FactoryPipelineView[]> {
    return this.pipelines.listPipelines(ownerActor().command.orbitId);
  }

  @Post("pipelines")
  @HttpCode(HttpStatus.CREATED)
  registerPipeline(@Body() body: unknown): Promise<FactoryPipelineView> {
    return this.pipelines.registerPipeline(ownerActor(), accepted(checkFactoryPipeline(body)));
  }

  @Get("orders/:id/releases")
  listOrderReleases(@Param("id") id: string) {
    return this.pipelines.listOrderReleases(ownerActor().command.orbitId, id);
  }

  @Post("orders/:id/releases/staging")
  @HttpCode(HttpStatus.CREATED)
  proposeStagingDeploy(@Param("id") id: string, @Body() body: unknown) {
    return this.pipelines.proposeRelease(ownerActor(), id, "staging_deploy", accepted(checkFactoryRelease(body)));
  }

  @Post("orders/:id/releases/production")
  @HttpCode(HttpStatus.CREATED)
  proposeProductionDeploy(@Param("id") id: string, @Body() body: unknown) {
    return this.pipelines.proposeRelease(ownerActor(), id, "production_deploy", accepted(checkFactoryRelease(body)));
  }

  @Post("orders/:id/releases/production-migrate")
  @HttpCode(HttpStatus.CREATED)
  proposeProductionMigrate(@Param("id") id: string, @Body() body: unknown) {
    return this.pipelines.proposeRelease(ownerActor(), id, "production_migrate", accepted(checkFactoryRelease(body)));
  }

  @Post("orders/:id/releases/rollback")
  @HttpCode(HttpStatus.CREATED)
  proposeRollback(@Param("id") id: string, @Body() body: unknown) {
    return this.pipelines.proposeRollback(ownerActor(), id, accepted(checkFactoryRollback(body)));
  }

  @Post("releases/:id/verify")
  @HttpCode(HttpStatus.OK)
  verifyRelease(@Param("id") id: string, @Body() body: unknown) {
    return this.pipelines.verifyRelease(ownerActor(), id, body);
  }
}
