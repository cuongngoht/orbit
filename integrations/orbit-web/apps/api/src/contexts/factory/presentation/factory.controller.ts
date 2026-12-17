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
//   GET    /api/factory/requirements/:id               Get requirement and current revision
//   POST   /api/factory/requirements/:id/revisions     Create new immutable revision (If-Match)
//   POST   /api/factory/requirements/:id/accept        Accept exact revision & digest (If-Match, zero missions created)
//   POST   /api/factory/requirements/:id/transfer      Owner-authorized exactly-once transfer (Idempotency-Key + If-Match)
//   GET    /api/factory/orders                         List Software Work Orders
//   GET    /api/factory/orders/:id                     Account-scoped projection of one order
import { Body, Controller, Get, HttpCode, HttpStatus, Inject, Param, Patch, Post, Put, Req, Res } from "@nestjs/common";
import {
  IDEMPOTENCY_HEADER,
  type FactoryEngineStatusView,
  type FactoryEvidenceRecordView,
  type FactoryOrderView,
  type FactoryProvisionResult,
  type FactoryReadinessView,
  type FactoryRequirementView,
  type ProjectBindingView,
} from "@orbit-web/contracts";
import type { Request, Response } from "express";
import { ownerActor } from "../../shared/application/commands.js";
import { expectedVersion } from "../../shared/presentation/http.js";
import { CapabilityFactoryService, type CapabilityRecordView, type DraftCapabilityInput } from "../application/capability-factory.service.js";
import { EngineToolsService } from "../application/engine-tools.service.js";
import { ExternalEffectsService, type ProposeExternalEffectInput, type RecordCiReceiptInput } from "../application/external-effects.service.js";
import { FactoryMetricsService, type FactoryOperationalMetricsView } from "../application/factory-metrics.service.js";
import { FactoryOrchestratorService } from "../application/factory-orchestrator.service.js";
import { FactoryProvisioningService } from "../application/factory-provisioning.service.js";
import { FactoryRequirementsService } from "../application/factory-requirements.service.js";
import { FactoryVerifierService } from "../application/factory-verifier.service.js";
import {
  ReleasePipelineService,
  type ProposeReleaseInput,
  type ProposeRollbackInput,
  type RegisterPipelineInput,
  type VerifyReleaseInput,
} from "../application/release-pipeline.service.js";
import { RuntimeSelectorService, type RuntimeSelectionView, type SelectNextAttemptRuntimeRequest } from "../application/runtime-selector.service.js";

@Controller("factory")
export class FactoryController {
  constructor(
    @Inject(FactoryProvisioningService) private readonly provisioning: FactoryProvisioningService,
    @Inject(FactoryRequirementsService) private readonly requirements: FactoryRequirementsService,
    @Inject(EngineToolsService) private readonly engineTools: EngineToolsService,
    @Inject(FactoryOrchestratorService) private readonly orchestrator: FactoryOrchestratorService,
    @Inject(FactoryVerifierService) private readonly verifier: FactoryVerifierService,
    @Inject(CapabilityFactoryService) private readonly capabilities: CapabilityFactoryService,
    @Inject(RuntimeSelectorService) private readonly runtimeSelector: RuntimeSelectorService,
    @Inject(ExternalEffectsService) private readonly externalEffects: ExternalEffectsService,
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
  listOrders(): Promise<FactoryOrderView[]> {
    return this.requirements.listOrders(ownerActor().command.orbitId);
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
  selectRuntime(@Param("id") id: string, @Body() body: SelectNextAttemptRuntimeRequest): Promise<RuntimeSelectionView> {
    return this.runtimeSelector.selectForNextAttempt(ownerActor(), id, body ?? {});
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
  draftCapability(@Body() body: DraftCapabilityInput): Promise<CapabilityRecordView> {
    return this.capabilities.draftCandidate(ownerActor(), body);
  }

  @Post("capabilities/:id/activate")
  @HttpCode(HttpStatus.OK)
  activateCapability(
    @Param("id") id: string,
    @Body() body: { expectedDigest: string; resumeOrderId?: string; reason?: string },
  ) {
    return this.capabilities.activateCapability(ownerActor(), id, body);
  }

  @Post("capabilities/:id/revoke")
  @HttpCode(HttpStatus.OK)
  revokeCapability(@Param("id") id: string, @Body() body: { reason?: string; state?: "revoked" | "retired" | "rolled_back" }): Promise<CapabilityRecordView> {
    return this.capabilities.revokeCapability(ownerActor(), id, body?.reason ?? "Revoked by owner", body?.state ?? "revoked");
  }

  // ---- durable external-effect protocol, governed Git/PR & trusted CI/merge (ADR 0065 §§15, 16.1) -----------------

  @Get("orders/:id/proposals")
  listOrderProposals(@Param("id") id: string) {
    return this.externalEffects.listProposalsForOrder(ownerActor().command.orbitId, id);
  }

  @Post("orders/:id/proposals")
  @HttpCode(HttpStatus.CREATED)
  proposeExternalEffect(@Param("id") id: string, @Body() body: ProposeExternalEffectInput) {
    return this.externalEffects.propose(ownerActor(), id, body);
  }

  @Post("proposals/:id/cancel")
  @HttpCode(HttpStatus.OK)
  cancelProposal(@Param("id") id: string, @Body() body: { reason?: string }) {
    return this.externalEffects.cancelProposal(ownerActor(), id, body?.reason ?? "Cancelled by owner");
  }

  @Post("intents/:id/dispatch")
  @HttpCode(HttpStatus.OK)
  dispatchIntent(@Param("id") id: string) {
    return this.externalEffects.dispatchIntent(ownerActor(), id);
  }

  @Post("intents/:id/reconcile")
  @HttpCode(HttpStatus.OK)
  reconcileIntent(@Param("id") id: string) {
    return this.externalEffects.reconcileUnknown(ownerActor(), id);
  }

  @Get("orders/:id/ci-receipts")
  listCiReceipts(@Param("id") id: string) {
    return this.externalEffects.listCiReceipts(ownerActor().command.orbitId, id);
  }

  @Post("orders/:id/ci-receipts")
  @HttpCode(HttpStatus.CREATED)
  recordCiReceipt(@Param("id") id: string, @Body() body: RecordCiReceiptInput) {
    return this.externalEffects.recordCiReceipt(ownerActor(), id, body);
  }

  // ---- registered pipelines, staging/production releases, verification & rollback (ADR 0065 §§16.2–16.4) ---------

  @Get("pipelines")
  listPipelines() {
    return this.pipelines.listPipelines(ownerActor().command.orbitId);
  }

  @Post("pipelines")
  @HttpCode(HttpStatus.CREATED)
  registerPipeline(@Body() body: RegisterPipelineInput) {
    return this.pipelines.registerPipeline(ownerActor(), body);
  }

  @Get("orders/:id/releases")
  listOrderReleases(@Param("id") id: string) {
    return this.pipelines.listOrderReleases(ownerActor().command.orbitId, id);
  }

  @Post("orders/:id/releases/staging")
  @HttpCode(HttpStatus.CREATED)
  proposeStagingDeploy(@Param("id") id: string, @Body() body: ProposeReleaseInput) {
    return this.pipelines.proposeRelease(ownerActor(), id, "staging_deploy", body);
  }

  @Post("orders/:id/releases/production")
  @HttpCode(HttpStatus.CREATED)
  proposeProductionDeploy(@Param("id") id: string, @Body() body: ProposeReleaseInput) {
    return this.pipelines.proposeRelease(ownerActor(), id, "production_deploy", body);
  }

  @Post("orders/:id/releases/production-migrate")
  @HttpCode(HttpStatus.CREATED)
  proposeProductionMigrate(@Param("id") id: string, @Body() body: ProposeReleaseInput) {
    return this.pipelines.proposeRelease(ownerActor(), id, "production_migrate", body);
  }

  @Post("orders/:id/releases/rollback")
  @HttpCode(HttpStatus.CREATED)
  proposeRollback(@Param("id") id: string, @Body() body: ProposeRollbackInput) {
    return this.pipelines.proposeRollback(ownerActor(), id, body);
  }

  @Post("releases/:id/verify")
  @HttpCode(HttpStatus.OK)
  verifyRelease(@Param("id") id: string, @Body() body: VerifyReleaseInput) {
    return this.pipelines.verifyRelease(ownerActor(), id, body);
  }
}
