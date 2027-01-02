// THE VIRTUAL OFFICE (ADR 0061), as one Nest module over its bounded contexts -- Workforce (office, departments,
// employees, their Personal Sandboxes), Work (missions, assignments, handoffs, Needs me), Execution (runs, admission,
// the worker, the tool plane's door, artifacts), Executive (CEO Chat, ADR 0062: the owner's conversations with the AI
// CEO) and what they share (the outbox, the consumers, idempotency, the office governance of commands). The contexts talk through their ports (RUN_OUTCOMES, the sandbox provider, the connection
// secrets); this module only binds them.
//
// The sandbox provider and the connections' credential store are bound by whoever composes the application (the
// container provider in a deployment, a fake in tests); without a provider employees are hired and their work waits.
import { type DynamicModule, Module, type Provider } from "@nestjs/common";
import type { AppConfig } from "../config/config.js";
import { APP_CONFIG, PUBLIC_HTTPS } from "../core/tokens.js";
import { CredentialStore } from "../infra/connections/credentials.js";
import type { HttpPort } from "../infra/egress/https.js";
import { allowedPrivate } from "../infra/egress/proxy.js";
import { MicrosoftApps } from "../infra/microsoft/app-in-use.js";
import { GRAPH_TOKENS, GraphTransport } from "../infra/microsoft/graph.transport.js";
import { TeamsApi } from "../infra/microsoft/teams.api.js";
import { AGENT_PROCESS_PORT, type ProcessPort } from "../infra/process/process.port.js";
import { ConnectionsModule } from "../modules/connections/connections.module.js";
import { MissionRepositoryGrants } from "../modules/employee-access/mission-repositories.js";
import { EmployeeTools } from "../modules/employee-access/employee-tools.js";
import { EmployeeAccessModule } from "../modules/employee-access/employee-access.module.js";
import { McpServersModule } from "../modules/mcp-servers/mcp-servers.module.js";
import { DbIntelligenceController } from "../modules/db-intelligence/db-intelligence.controller.js";
import { DATABASES_GIVEN } from "../modules/db-intelligence/databases-given.port.js";
import { PgBrokerService } from "../modules/db-intelligence/pg-broker.service.js";
import { RepositoryMirror } from "../modules/employee-access/repository-mirror.js";
import { PgWriteBrokerService } from "../modules/db-intelligence/pg-write-broker.service.js";
import { GovernanceModule } from "../modules/governance/governance.module.js";
import { MicrosoftModule } from "../modules/microsoft/microsoft.module.js";
import { SourcesModule } from "../modules/sources/sources.module.js";
import { AccessWatch } from "./execution/application/access-watch.js";
import { AttemptInputs } from "./execution/application/attempt-inputs.js";
import { AttemptManifest } from "./execution/infrastructure/attempt-manifest.js";
import { AttemptSeenReader } from "./execution/infrastructure/attempt-seen.reader.js";
import { composeTools, CONNECTOR_TOOLS } from "./execution/application/connector-tools.port.js";
import { MANAGED_REPOSITORIES } from "./execution/application/managed-repositories.port.js";
import { MISSION_REPOSITORIES } from "./work/application/mission-repositories.port.js";
import { SECURITY_HOLDS } from "./work/application/security-holds.port.js";
import { FACTORY_VERIFICATION_GATE } from "./work/application/factory-verification-gate.port.js";
import { FACTORY_TRANSFERRED_RECORDS } from "./work/application/factory-transferred-records.port.js";
import { RuntimeSecurityIngestion } from "./runtime-security/application/ingestion.service.js";
import { RuntimeSecurityService } from "./runtime-security/application/runtime-security.service.js";
import { SecurityRepository } from "./runtime-security/infrastructure/security.repository.js";
import { RuntimeSecurityController } from "./runtime-security/presentation/runtime-security.controller.js";
import { AdmissionService } from "./execution/application/admission.service.js";
import { OWN_WORK_ROOM } from "./execution/application/own-work-room.port.js";
import { OwnWorkReader } from "./execution/infrastructure/own-work.reader.js";
import { CONNECTION_SECRETS } from "./execution/application/connection-secrets.port.js";
import { SANDBOX_PROVIDER } from "./execution/application/sandbox.port.js";
import { ConnectionWatch } from "./execution/application/connection-watch.js";
import { ConnectionReadiness } from "./workforce/application/connection-readiness.js";
import { ExecutionWorker } from "./execution/application/execution.worker.js";
import { ResourcesService } from "./execution/application/resources.service.js";
import { ResearchInputs } from "./execution/application/research-inputs.js";
import { ATTEMPT_DATA, RUN_OUTCOMES } from "./execution/application/run-outcomes.port.js";
import { RunRequests } from "./execution/application/run-requests.js";
import { CompanyStop } from "./execution/application/company-stop.js";
import { RunViews } from "./execution/application/run-views.js";
import { ToolsService } from "./execution/application/tools.service.js";
import { WorkspacePublisher } from "./execution/application/workspace-publisher.js";
import { ArtifactStore } from "./execution/infrastructure/artifact-store.js";
import { ModelPlaneEgress } from "./execution/infrastructure/model-plane-egress.js";
import { sandboxProviderOf } from "./execution/infrastructure/sandbox-provider.factory.js";
import { RunRepository } from "./execution/infrastructure/runs.repository.js";
import { ToolsController } from "./execution/presentation/tools.controller.js";
import { OfficeGovernance } from "./shared/application/commands.js";
import { EventDispatcher } from "./shared/infrastructure/consumers.js";
import { Idempotency } from "./shared/infrastructure/idempotency.js";
import { JobQueue } from "./shared/infrastructure/jobs.js";
import { Maintenance } from "./shared/infrastructure/maintenance.js";
import { Outbox } from "./shared/infrastructure/outbox.js";
import { DeadLettersController } from "./shared/presentation/dead-letters.controller.js";
import { DeliveriesService } from "./delivery/application/deliveries.service.js";
import { DeliveryEngine } from "./delivery/application/delivery-engine.js";
import { DELIVERY_MAIL } from "./delivery/application/delivery-mail.port.js";
import { DeliverySender } from "./delivery/application/delivery-sender.js";
import { DestinationsService } from "./delivery/application/destinations.service.js";
import { WEBHOOK_TRANSPORT } from "./delivery/application/webhook-transport.port.js";
import { DeliveryRepository } from "./delivery/infrastructure/deliveries.repository.js";
import { DestinationRepository } from "./delivery/infrastructure/destinations.repository.js";
import { PinnedWebhookTransport } from "./delivery/infrastructure/webhook-transport.js";
import { DeliveriesController } from "./delivery/presentation/deliveries.controller.js";
import { DestinationsController } from "./delivery/presentation/destinations.controller.js";
import { DESTINATION_CHECK } from "./work/application/destination-check.port.js";
import { NoticesService } from "./work/application/notices.service.js";
import { MissionQueries } from "./work/application/mission.queries.js";
import { PendingReviewsQueries } from "./work/application/pending-reviews.queries.js";
import { SchedulesService } from "./work/application/schedules.service.js";
import { MissionTemplatesService } from "./work/application/mission-templates.service.js";
import { AttemptDataService } from "./work/application/attempt-data.service.js";
import { ClarificationsService } from "./work/application/clarifications.service.js";
import { ClarificationRepository } from "./work/infrastructure/clarifications.repository.js";
import { OrgReader } from "./work/infrastructure/org.reader.js";
import { ReceiverAccess } from "./work/application/receiver-access.js";
import { MissionInputRepository } from "./work/infrastructure/mission-inputs.js";
import { MissionTemplateRepository } from "./work/infrastructure/mission-templates.repository.js";
import { OWN_WORK_RESULTS } from "./work/application/own-work-results.port.js";
import { STANDING_DUTIES } from "./work/application/standing-duties.port.js";
import { TeamFacts } from "./work/application/team-facts.service.js";
import { TeamService } from "./work/application/team.service.js";
import { TeamFactsReader } from "./work/infrastructure/team-facts.reader.js";
import { WorkLivenessService } from "./work/application/work-liveness.service.js";
import { MissionsService } from "./work/application/missions.service.js";
import { DecisionRepository } from "./work/infrastructure/decisions.js";
import { AssignmentRepository, HandoffRepository, MissionRepository } from "./work/infrastructure/repositories.js";
import { SourcesCheck } from "./work/infrastructure/sources.check.js";
import { MissionsController } from "./work/presentation/missions.controller.js";
import { ReviewsController } from "./work/presentation/reviews.controller.js";
import { SchedulesController } from "./work/presentation/schedules.controller.js";
import { TemplatesController } from "./work/presentation/templates.controller.js";
import { EnterpriseReadsService } from "./enterprise/application/external-reads.service.js";
import { EnterpriseIntakeService } from "./enterprise/application/intake.service.js";
import { ServiceAccountsService } from "./enterprise/application/service-accounts.service.js";
import { EnterpriseOfficeReader } from "./enterprise/infrastructure/office.reader.js";
import { EnterpriseRequestRepository } from "./enterprise/infrastructure/requests.repository.js";
import { ServiceAccountRepository } from "./enterprise/infrastructure/service-accounts.repository.js";
import { EnterpriseApiController } from "./enterprise/presentation/enterprise-api.controller.js";
import { EnterpriseRequestsController } from "./enterprise/presentation/enterprise-requests.controller.js";
import { ServiceAccountsController } from "./enterprise/presentation/service-accounts.controller.js";
import { AppointmentsService } from "./workforce/application/appointments.service.js";
import { AssistantReleases } from "./workforce/application/assistant-releases.js";
import { EmployeeEligibility } from "./workforce/application/eligibility.js";
import { DeskService } from "./workforce/application/desk.service.js";
import { CompanyDeletionService } from "./workforce/application/company-deletion.service.js";
import { COMPANY_FILES, type CompanyFiles } from "./workforce/application/company-files.port.js";
import { CompanyDeletionRepository } from "./workforce/infrastructure/company-deletion.repository.js";
import { ManagedRepositoriesService } from "./workforce/application/managed-repositories.service.js";
import { EmployeeQueries } from "./workforce/application/employee.queries.js";
import { HiringService } from "./workforce/application/hiring.service.js";
import { OfficeService } from "./workforce/application/office.service.js";
import { SandboxProvisioner } from "./workforce/application/sandbox-provisioner.js";
import { AppointmentRepository } from "./workforce/infrastructure/appointments.repository.js";
import { ConnectionsReader } from "./workforce/infrastructure/connections.reader.js";
import { DepartmentRepository, EmployeeRepository, OfficeRepository, SandboxRepository } from "./workforce/infrastructure/repositories.js";
import { AppointmentsController } from "./workforce/presentation/appointments.controller.js";
import { DeskController } from "./workforce/presentation/desk.controller.js";
import { RepositoriesController } from "./workforce/presentation/repositories.controller.js";
import { OfficeController } from "./workforce/presentation/office.controller.js";
import { CONVERSATION_DISPATCH } from "./execution/application/conversation-dispatch.port.js";
import { ConversationRouter } from "./execution/application/conversation-router.js";
import { TEAM_KNOWN } from "./execution/application/team-known.port.js";
import { WorkerSignals } from "./execution/application/worker-signals.js";
import { ConversationRunRepository } from "./execution/infrastructure/conversation-runs.repository.js";
import { ExecutiveContext } from "./executive/application/executive-context.js";
import { ExecutivePlans } from "./executive/application/executive-plans.js";
import { ExecutiveReports } from "./executive/application/executive-reports.js";
import { ExecutiveService } from "./executive/application/executive.service.js";
import { ExecutiveNotices } from "./executive/application/notices.consumer.js";
import { TurnRunner } from "./executive/application/turn-runner.js";
import { CeoInOffice } from "./executive/application/ceo-in-office.js";
import { ToollessRuns } from "./executive/application/toolless-runs.js";
import { DayGate } from "./executive/application/day-gate.js";
import { DayKeepings } from "./executive/application/day-keepings.js";
import { DayPlanRunner } from "./executive/application/day-plan-runner.js";
import { DayPlanner } from "./executive/application/day-planner.js";
import { DayReading } from "./executive/application/day-reading.js";
import { DayService } from "./executive/application/day.service.js";
import { DaySettingsService } from "./executive/application/day-settings.service.js";
import { DayRepository } from "./executive/infrastructure/day.repository.js";
import { StaffingRunner } from "./executive/application/staffing.js";
import { ProfileDrafts } from "./executive/application/drafts.js";
import { TurnTasks } from "./executive/application/turn-tasks.js";
import { DraftRepository } from "./executive/infrastructure/drafts.repository.js";
import { StaffingRepository } from "./executive/infrastructure/staffing.repository.js";
import { ExecutiveTurns } from "./executive/application/turns.js";
import { ExecutiveRepository } from "./executive/infrastructure/executive.repository.js";
import { ExecutiveStream } from "./executive/infrastructure/executive-stream.js";
import { ExecutiveDayController } from "./executive/presentation/day.controller.js";
import { ExecutiveController } from "./executive/presentation/executive.controller.js";
import { EventSourcesService } from "./automation/application/event-sources.service.js";
import { EventKeeper } from "./automation/application/event-keeper.js";
import { EventListeners } from "./automation/application/event-listeners.js";
import { HookIntakeService } from "./automation/application/hook-intake.service.js";
import { HookRefusals } from "./automation/application/hook-refusals.js";
import { InternalEvents } from "./automation/application/internal-events.consumer.js";
import { ConversationEventKeeper } from "./automation/application/conversation-events.js";
import { MailEventKeeper } from "./automation/application/mail-events.js";
import { ReadingRights } from "./automation/application/reading-rights.js";
import { TEAMS_SOURCES } from "./automation/application/teams-sources.port.js";
import { IncomingEventRepository } from "./automation/infrastructure/events.repository.js";
import { EventSourceRepository } from "./automation/infrastructure/sources.repository.js";
import { AutomationGrantsService } from "./automation/application/automation-grants.service.js";
import { TriggerRulesService } from "./automation/application/trigger-rules.service.js";
import { TriggerDispatchService } from "./automation/application/trigger-dispatch.service.js";
import { TriggerExecutionsService } from "./automation/application/trigger-executions.service.js";
import { TriggerExecutionRepository } from "./automation/infrastructure/executions.repository.js";
import { AutomationGrantRepository } from "./automation/infrastructure/grants.repository.js";
import { AutomationOfficeReader } from "./automation/infrastructure/office.reader.js";
import { TriggerRuleRepository } from "./automation/infrastructure/rules.repository.js";
import { AutomationGrantsController } from "./automation/presentation/automation-grants.controller.js";
import { EventSourcesController } from "./automation/presentation/event-sources.controller.js";
import { TriggerRulesController } from "./automation/presentation/trigger-rules.controller.js";
import { TriggerExecutionsController } from "./automation/presentation/trigger-executions.controller.js";
import { HooksController } from "./automation/presentation/hooks.controller.js";
import { EmailAccess } from "./email/application/email-access.js";
import { EmailBroker } from "./email/application/email-broker.js";
import { DeliveryMailer } from "./email/application/delivery-mail.js";
import { EmailConnectionsService } from "./email/application/email-connections.service.js";
import { MailboxMicrosoftApp } from "./email/application/microsoft-app-use.js";
import { EmailSendTools } from "./email/application/email-send-tools.js";
import { EMAIL_PROVIDERS } from "./email/application/email-provider.port.js";
import { MailboxGrantsService } from "./email/application/mailbox-grants.service.js";
import { MailCursors } from "./email/application/mail-cursors.js";
import { MailboxReader } from "./email/application/mailbox-reader.js";
import { MAIL_EVENTS } from "./email/application/mail-events.port.js";
import { MailSync } from "./email/application/mail-sync.js";
import { MailboxTurns } from "./email/application/mailbox-turns.js";
import { OutboundService } from "./email/application/outbound.service.js";
import { SourceFolders } from "./email/application/source-folders.js";
import { EmailConnectionRepository } from "./email/infrastructure/connections.repository.js";
import { MailDocuments } from "./email/infrastructure/mail-documents.js";
import { MailboxGrantRepository } from "./email/infrastructure/mailbox-grants.repository.js";
import { ReadableMailboxes } from "./email/application/readable-mailboxes.js";
import { OutboundRepository } from "./email/infrastructure/outbound.repository.js";
import { MailboxProviders } from "./email/infrastructure/providers.js";
import { EmailSignInRepository } from "./email/infrastructure/sign-ins.repository.js";
import { WatchedFolderRepository } from "./email/infrastructure/watched-folders.repository.js";
import { EMAIL_SOURCES } from "./automation/application/email-sources.port.js";
import { PROVIDER_SIGNALS, type ProviderSignalListener } from "./automation/application/provider-signals.port.js";
import { EmailController } from "./email/presentation/email.controller.js";
import { EXPERIENCE_INTAKE } from "./execution/application/experience-intake.port.js";
import { GRANT_USES } from "./execution/application/grant-uses.port.js";
import { ExperienceIntakeService } from "./intelligence/application/experience-intake.js";
import { ExperienceBroker } from "./intelligence/application/experience-broker.js";
import { ExperienceLifecycle } from "./intelligence/application/experience-lifecycle.js";
import { ExperiencePublisher } from "./intelligence/application/experience-publisher.js";
import { ExperiencesService } from "./intelligence/application/experiences.service.js";
import { ExperienceRepository } from "./intelligence/infrastructure/experiences.repository.js";
import { ExperienceGrants } from "./intelligence/application/experience-grants.js";
import { ExperiencesController } from "./intelligence/presentation/experiences.controller.js";
import { PerformanceService } from "./performance/application/performance.service.js";
import { PerformanceReader } from "./performance/infrastructure/performance.reader.js";
import { PerformanceController } from "./performance/presentation/performance.controller.js";
import { ObjectiveEvaluator } from "./objectives/application/objective-evaluator.js";
import { ObjectivesService } from "./objectives/application/objectives.service.js";
import { ObjectivesRepository } from "./objectives/infrastructure/objectives.repository.js";
import { ObjectivesController } from "./objectives/presentation/objectives.controller.js";
import { RecordsService } from "./records/application/records.service.js";
import { RecordsRepository } from "./records/infrastructure/records.repository.js";
import { RecordsController } from "./records/presentation/records.controller.js";
import { CapabilityFactoryService } from "./factory/application/capability-factory.service.js";
import { EngineToolsService } from "./factory/application/engine-tools.service.js";
import { EXTERNAL_EFFECT_DRIVER, EXTERNAL_EFFECT_FAULT } from "./factory/application/effect-driver.port.js";
import { ExternalEffectsService } from "./factory/application/external-effects.service.js";
import { FactoryMetricsService } from "./factory/application/factory-metrics.service.js";
import { FactoryOrchestratorService } from "./factory/application/factory-orchestrator.service.js";
import { FactoryPrGateAdapter } from "./factory/application/factory-pr-gate.adapter.js";
import { FactoryTransferredRecordsAdapter } from "./factory/application/factory-transferred-records.adapter.js";
import { FactoryProvisioningService } from "./factory/application/factory-provisioning.service.js";
import { FactoryRequirementsService, FACTORY_TRANSFER_FAULT } from "./factory/application/factory-requirements.service.js";
import { PreparedRequirements } from "./factory/application/prepared-requirements.service.js";
import { CheckNotes } from "./factory/application/check-notes.service.js";
import { DeliveryChecks } from "./factory/application/delivery-checks.service.js";
import { DeliveryGate } from "./factory/application/delivery-gate.js";
import { DeliveryStanding } from "./factory/application/delivery-standing.js";
import { FactoryVerifierService } from "./factory/application/factory-verifier.service.js";
import { FactoryWorkflowToolsService } from "./factory/application/factory-workflow-tools.service.js";
import { ProposalApprovals } from "./factory/application/proposal-approvals.js";
import { PullRequestApprovals } from "./factory/application/pull-request-approvals.js";
import { PullRequestProposals } from "./factory/application/pull-request-proposals.service.js";
import { PullRequestRecord } from "./factory/application/pull-request-record.js";
import { PullRequestRights } from "./factory/application/pull-request-rights.js";
import { PullRequestWorker } from "./factory/application/pull-request-worker.js";
import { PullRequestsService } from "./factory/application/pull-requests.service.js";
import { ReleasePipelineService } from "./factory/application/release-pipeline.service.js";
import { RuntimeSelectorService } from "./factory/application/runtime-selector.service.js";
import { WorkspacePatches } from "./factory/application/workspace-patch.js";
import { CandidateGit } from "./factory/infrastructure/candidate-git.js";
import { CheckHosts } from "./factory/infrastructure/check.hosts.js";
import { DeliveryChecksRepository } from "./factory/infrastructure/delivery-checks.repository.js";
import { EffectsRepository } from "./factory/infrastructure/effects.repository.js";
import { FactoryRepository } from "./factory/infrastructure/factory.repository.js";
import { PreparedRequirementsReader } from "./factory/infrastructure/prepared-requirements.reader.js";
import { ProviderEffectDriver } from "./factory/infrastructure/provider-effect.driver.js";
import { PullRequestHosts } from "./factory/infrastructure/pull-request.hosts.js";
import { FactoryController } from "./factory/presentation/factory.controller.js";
import { PULL_REVIEWS } from "./automation/application/pull-reviews.port.js";
import { Asking } from "./autonomy/application/asking.js";
import { AutonomyEngine } from "./autonomy/application/autonomy-engine.js";
import { CompanyAutonomyService } from "./autonomy/application/company-autonomy.service.js";
import { CompanyUse } from "./autonomy/application/company-use.js";
import { EmployeeAutonomyService } from "./autonomy/application/employee-autonomy.service.js";
import { EmployeePolicy } from "./autonomy/application/employee-policy.js";
import { DraftRunner } from "./autonomy/application/draft-runner.js";
import { Duties } from "./autonomy/application/duties.js";
import { Failures } from "./autonomy/application/failures.js";
import { FoundResults } from "./autonomy/application/found-results.js";
import { Leads } from "./autonomy/application/leads.js";
import { AutonomyEmployment } from "./autonomy/application/employment.consumer.js";
import { EVENT_READERS, EventSourceSource, type EventReader } from "./autonomy/application/event-sources.js";
import { ExistingWork } from "./autonomy/application/existing-work.js";
import { FindingMoves } from "./autonomy/application/finding-moves.js";
import { FindingText } from "./autonomy/application/finding-text.js";
import { ResponsibilityFitness } from "./autonomy/application/fitness.service.js";
import { Judging } from "./autonomy/application/judging.js";
import { Looking } from "./autonomy/application/looking.js";
import { MessageEvents } from "./autonomy/application/message-events.js";
import { OpenFindings } from "./autonomy/application/open-findings.js";
import { OrbitSource } from "./autonomy/application/orbit-source.js";
import { OwnDoing } from "./autonomy/application/own-doing.js";
import { OwnRoom } from "./autonomy/application/own-room.js";
import { OwnWork } from "./autonomy/application/own-work.js";
import { Places } from "./autonomy/application/places.js";
import { ProviderEvents } from "./autonomy/application/provider-events.js";
import { Chains } from "./autonomy/application/chains.js";
import { Checking } from "./autonomy/application/checking.js";
import { GoingOn } from "./autonomy/application/going-on.js";
import { ResultViews } from "./autonomy/application/result-views.js";
import { Reviewers } from "./autonomy/application/reviewers.js";
import { Verifying } from "./autonomy/application/verifying.js";
import { HandedInReader } from "./autonomy/infrastructure/handed-in.reader.js";
import { ProposedChecks } from "./autonomy/infrastructure/proposed-checks.js";
import { VerificationsRepository } from "./autonomy/infrastructure/verifications.repository.js";
import { AutonomyQueues } from "./autonomy/application/queue.js";
import { ReadingRunner } from "./autonomy/application/reading-runner.js";
import { ResponsibilitiesService } from "./autonomy/application/responsibilities.service.js";
import { ResponsibilityDrafts } from "./autonomy/application/responsibility-drafts.service.js";
import { ResponsibilityViews } from "./autonomy/application/responsibility-views.js";
import { Room } from "./autonomy/application/room.js";
import { RunOnce } from "./autonomy/application/run-once.service.js";
import { ResponsibilitySimulations } from "./autonomy/application/simulation.service.js";
import { Standings } from "./autonomy/application/standings.js";
import { StartApprovals } from "./autonomy/application/start-approvals.js";
import { TodaySource } from "./autonomy/application/today-source.js";
import { Trying } from "./autonomy/application/trying.js";
import { Turns } from "./autonomy/application/turns.js";
import { AutonomyWakes } from "./autonomy/application/wakes.consumer.js";
import { Watching } from "./autonomy/application/watching.js";
import { WebhookEvents } from "./autonomy/application/webhook-events.js";
import { WhatIsHere } from "./autonomy/application/what-is-here.js";
import { WORK_SOURCES, type WorkSource } from "./autonomy/application/work-sources.js";
import { WorkStarts } from "./autonomy/application/work-starts.js";
import { AutonomyReader } from "./autonomy/infrastructure/autonomy.reader.js";
import { InHandReader } from "./autonomy/infrastructure/in-hand.reader.js";
import { ChainReader } from "./autonomy/infrastructure/chain.reader.js";
import { ClaimsRepository } from "./autonomy/infrastructure/claims.repository.js";
import { CompanySettingsRepository } from "./autonomy/infrastructure/company-settings.repository.js";
import { DraftsRepository } from "./autonomy/infrastructure/drafts.repository.js";
import { ExistingWorkReader } from "./autonomy/infrastructure/existing-work.reader.js";
import { MomentsRepository } from "./autonomy/infrastructure/moments.repository.js";
import { OccurrencesRepository } from "./autonomy/infrastructure/occurrences.repository.js";
import { OrbitFactsReader } from "./autonomy/infrastructure/orbit-facts.reader.js";
import { ResultsReader } from "./autonomy/infrastructure/results.reader.js";
import { OutsideWritesRepository } from "./autonomy/infrastructure/outside-writes.repository.js";
import { OwnUseReader } from "./autonomy/infrastructure/own-use.reader.js";
import { AutonomyProfilesRepository } from "./autonomy/infrastructure/profiles.repository.js";
import { ReadingsRepository } from "./autonomy/infrastructure/readings.repository.js";
import { ResponsibilitiesRepository } from "./autonomy/infrastructure/responsibilities.repository.js";
import { SourceReadsRepository } from "./autonomy/infrastructure/source-reads.repository.js";
import { TodayFindings } from "./autonomy/infrastructure/today-findings.repository.js";
import { TodayToldReader } from "./autonomy/infrastructure/today-told.reader.js";
import { CompanyAutonomyController } from "./autonomy/presentation/company-autonomy.controller.js";
import { EmployeeAutonomyController } from "./autonomy/presentation/employee-autonomy.controller.js";
import { OccurrencesController } from "./autonomy/presentation/occurrences.controller.js";
import { ResultsController } from "./autonomy/presentation/results.controller.js";
import { EmployeeResponsibilitiesController, ResponsibilitiesController } from "./autonomy/presentation/responsibilities.controller.js";
import { EmployeeDraftsController, ResponsibilityDraftsController } from "./autonomy/presentation/responsibility-drafts.controller.js";
import { ReviewStanding } from "./pull-reviews/application/review-standing.js";
import { ReviewAccess } from "./pull-reviews/application/review-access.js";
import { ReviewChecks } from "./pull-reviews/application/review-checks.js";
import { ReviewEndings } from "./pull-reviews/application/review-endings.js";
import { GitRoom } from "./pull-reviews/application/review-jobs.js";
import { PullReviewKeeper } from "./pull-reviews/application/review-keeper.js";
import { ReviewOutlookService } from "./pull-reviews/application/review-outlook.service.js";
import { ReviewRulesService } from "./pull-reviews/application/review-rules.service.js";
import { ReviewSnapshots } from "./pull-reviews/application/review-snapshots.js";
import { ReviewStarts } from "./pull-reviews/application/review-starts.js";
import { ReviewsToCome } from "./pull-reviews/application/reviews-to-come.js";
import { PullReviewsService } from "./pull-reviews/application/pull-reviews.service.js";
import { ChangeGit } from "./pull-reviews/infrastructure/change-git.js";
import { ReviewFiles } from "./pull-reviews/infrastructure/review-files.js";
import { ReviewRepository } from "./pull-reviews/infrastructure/reviews.repository.js";
import { PullReviewsController } from "./pull-reviews/presentation/pull-reviews.controller.js";
import { ActivityService } from "./activity/application/activity.service.js";
import { ActivityLogReader } from "./activity/infrastructure/activity-log.reader.js";
import { StandingReader } from "./activity/infrastructure/standing.reader.js";
import { ActivityController } from "./activity/presentation/activity.controller.js";
import { ReviewRequestReader } from "./today/infrastructure/review-requests.reader.js";
import { CONFINED_WORK } from "./work/application/confined-work.port.js";
import { ProviderProfiles } from "../infra/providers/profiles.js";
import { ProvidersModule } from "../infra/providers/providers.module.js";
import { TodayBoardService } from "./today/application/board.service.js";
import { TodayBriefingMaker } from "./today/application/briefing-maker.js";
import { TodayBriefingsService } from "./today/application/briefings.service.js";
import { ConnectionAccess } from "./today/application/connection-access.js";
import { ConnectionEndings } from "./today/application/connection-endings.js";
import { TodayConnectionsService } from "./today/application/connections.service.js";
import { TodayConversationsService } from "./today/application/conversations.service.js";
import { TodayReceivers } from "./today/application/delegation-receivers.js";
import { TodayDelegationTerms } from "./today/application/delegation-terms.js";
import { TodayDelegationService } from "./today/application/delegation.service.js";
import { TodayItemLook } from "./today/application/item-look.js";
import { TodayLinksService } from "./today/application/links.service.js";
import { OrbitWorkReader } from "./today/application/orbit-work.js";
import { TodayDayKeeper } from "./today/application/day-keeper.js";
import { TodayMicrosoftKeeper } from "./today/application/microsoft-app-keeper.js";
import { TodayNoticesService } from "./today/application/notices.service.js";
import { TodayPlanService } from "./today/application/plan.service.js";
import { TodayPreferencesService } from "./today/application/preferences.service.js";
import { TodayProviderEvents } from "./today/application/provider-events.js";
import { TODAY_PROVIDER_PORTS, type TodayProviderPort } from "./today/application/provider.port.js";
import { TodayReminderKeeper } from "./today/application/reminder-keeper.js";
import { TodaySignInService } from "./today/application/sign-in.service.js";
import { SourceReading } from "./today/application/source-reading.js";
import { TodaySourcesService } from "./today/application/sources.service.js";
import { TodaySyncRunner } from "./today/application/sync-runner.js";
import { TodaySyncService } from "./today/application/sync.service.js";
import { everyWriting, TODAY_WRITINGS, type TodayWritings } from "./today/application/writings.port.js";
import { TeamsAccess } from "./today/application/teams-access.js";
import { TEAMS_COMPANY } from "./today/application/teams-company.port.js";
import { TeamsNotificationsService } from "./today/application/teams-notifications.service.js";
import { TeamsSignInService } from "./today/application/teams-sign-in.service.js";
import { TeamsSubscriptionsService } from "./today/application/teams-subscriptions.service.js";
import { AzureTodayAdapter } from "./today/infrastructure/azure.adapter.js";
import { TodayBoardReader } from "./today/infrastructure/board.reader.js";
import { TodayBriefingRepository } from "./today/infrastructure/briefings.repository.js";
import { TodayConnectionRepository } from "./today/infrastructure/connections.repository.js";
import { GitHubTodayAdapter } from "./today/infrastructure/github.adapter.js";
import { TodayHappeningsReader } from "./today/infrastructure/happenings.reader.js";
import { TodayItemRepository } from "./today/infrastructure/items.repository.js";
import { TodayKeepings } from "./today/infrastructure/keepings.repository.js";
import { TodayLinkReader } from "./today/infrastructure/links.reader.js";
import { TodayLinkRepository } from "./today/infrastructure/links.repository.js";
import { TodayPlanRepository } from "./today/infrastructure/plans.repository.js";
import { TodayPreferencesRepository } from "./today/infrastructure/preferences.repository.js";
import { TodayReminderRepository } from "./today/infrastructure/reminders.repository.js";
import { TodayRunRepository } from "./today/infrastructure/runs.repository.js";
import { TodaySourceRepository } from "./today/infrastructure/sources.repository.js";
import { TeamsSignInRepository } from "./today/infrastructure/teams-sign-ins.repository.js";
import { TeamsSubscriptionRepository } from "./today/infrastructure/teams-subscriptions.repository.js";
import { TeamsTodayAdapter } from "./today/infrastructure/teams.adapter.js";
import { TeamsConversations } from "./today/infrastructure/teams.conversations.js";
import { TodayWakeRepository } from "./today/infrastructure/wakes.repository.js";
import { WorkPlacesReader } from "./today/infrastructure/work-places.reader.js";
import { TeamsHookController } from "./today/presentation/teams-hook.controller.js";
import { TodayController } from "./today/presentation/today.controller.js";
import { CompanyConversations } from "./teams/application/company-conversations.js";
import { ConversationDirectory } from "./teams/application/conversation-directory.js";
import { CONVERSATION_EVENTS } from "./teams/application/conversation-events.port.js";
import { ConversationGrantsService } from "./teams/application/conversation-grants.service.js";
import { ConversationListener } from "./teams/application/conversation-listener.js";
import { ConversationWatches } from "./teams/application/conversation-watches.js";
import { ReadableConversations } from "./teams/application/readable-conversations.js";
import { TeamsAccounts } from "./teams/application/teams-accounts.js";
import { TeamsTools } from "./teams/application/teams-tools.js";
import { OutboundApprovals } from "./teams/application/outbound-approvals.js";
import { OutboundProposals } from "./teams/application/outbound-proposals.js";
import { OutboundRights } from "./teams/application/outbound-rights.js";
import { OutboundSender } from "./teams/application/outbound-sender.js";
import { OutboundService as TeamsOutboundService } from "./teams/application/outbound.service.js";
import { TeamsSendTools } from "./teams/application/teams-send-tools.js";
import { TeamsOutboundRepository } from "./teams/infrastructure/outbound.repository.js";
import { ConversationGrantRepository } from "./teams/infrastructure/conversation-grants.repository.js";
import { WatchRepository } from "./teams/infrastructure/watches.repository.js";
import { TeamsController } from "./teams/presentation/teams.controller.js";

const PROVIDERS: Provider[] = [
  // runtime security (ADR 0063)
  SecurityRepository,
  RuntimeSecurityService,
  RuntimeSecurityIngestion,
  // shared
  Outbox,
  Idempotency,
  EventDispatcher,
  JobQueue,
  Maintenance,
  OfficeGovernance,
  // workforce
  OfficeRepository,
  DepartmentRepository,
  EmployeeRepository,
  SandboxRepository,
  AppointmentRepository,
  ConnectionsReader,
  OfficeService,
  AppointmentsService,
  HiringService,
  EmployeeEligibility,
  EmployeeQueries,
  DeskService,
  ManagedRepositoriesService,
  SandboxProvisioner,
  // The company deleted by its owner (0.9.1, ADR 0068): what of it runs is ended, and whoever keeps files of it lets go.
  CompanyDeletionRepository,
  CompanyStop,
  { provide: COMPANY_FILES, useFactory: (...keepers: CompanyFiles[]) => keepers, inject: [ArtifactStore, ReviewFiles, RepositoryMirror, PgBrokerService] },
  CompanyDeletionService,
  AssistantReleases,
  // work
  MissionRepository,
  AssignmentRepository,
  HandoffRepository,
  DecisionRepository,
  SourcesCheck,
  MissionsService,
  MissionQueries,
  PendingReviewsQueries,
  SchedulesService,
  MissionTemplatesService,
  MissionTemplateRepository,
  ServiceAccountsService,
  ServiceAccountRepository,
  EnterpriseOfficeReader,
  EnterpriseRequestRepository,
  EnterpriseReadsService,
  EnterpriseIntakeService,
  MissionInputRepository,
  NoticesService,
  TeamService,
  TeamFacts,
  TeamFactsReader,
  WorkLivenessService,
  AttemptDataService,
  OrgReader,
  ReceiverAccess,
  ClarificationRepository,
  ClarificationsService,
  // automation (0.8.2): event sources and the events they send; the grants, rules and executions that make work of them
  EventSourceRepository,
  IncomingEventRepository,
  EventSourcesService,
  EventKeeper,
  EventListeners,
  HookRefusals,
  HookIntakeService,
  InternalEvents,
  MailEventKeeper,
  ConversationEventKeeper,
  ReadingRights,
  AutomationGrantRepository,
  TriggerRuleRepository,
  TriggerExecutionRepository,
  AutomationOfficeReader,
  AutomationGrantsService,
  TriggerRulesService,
  TriggerDispatchService,
  TriggerExecutionsService,
  // email (0.8.2): the account's mailbox connections, the sign-ins that connect them, what each employee may read of them
  // (filling the Access page's mailboxes), the email tools that read them, and the mail employees propose with the tools
  // that propose it; every read of a mailbox -- and every hand-over of a mail -- takes its turn among that mailbox's calls
  EmailConnectionRepository,
  EmailSignInRepository,
  EmailAccess,
  EmailConnectionsService,
  MailboxMicrosoftApp,
  MailboxGrantRepository,
  ReadableMailboxes,
  { provide: MailboxTurns, useFactory: () => new MailboxTurns() },
  MailboxReader,
  MailSync,
  MailboxGrantsService,
  MailCursors,
  MailDocuments,
  EmailBroker,
  OutboundRepository,
  OutboundService,
  EmailSendTools,
  WatchedFolderRepository,
  SourceFolders,
  // teams (0.9.0, ADR 0067 F9): which conversations of a person's Teams accounts a department's employees, or one employee,
  // may read (filling the Access page's Teams conversations), and the tools that read them; which conversation an event
  // source listens to, and who does; the messages employees propose, their approval and their sending. The accounts are Orbit
  // Today's.
  TeamsAccounts,
  ConversationDirectory,
  ConversationGrantRepository,
  ConversationGrantsService,
  ReadableConversations,
  TeamsTools,
  WatchRepository,
  ConversationWatches,
  ConversationListener,
  TeamsOutboundRepository,
  OutboundRights,
  OutboundProposals,
  OutboundApprovals,
  OutboundSender,
  TeamsOutboundService,
  TeamsSendTools,
  CompanyConversations,
  { provide: TEAMS_COMPANY, useExisting: CompanyConversations },
  // delivery (0.8.2): where accepted results go outside the office, and each delivery of them -- decided, sent by a job of
  // its own (a mail through the email context's mailbox), approved by the owner when the policy asks
  DestinationRepository,
  DestinationsService,
  DeliveryRepository,
  DeliveryEngine,
  DeliverySender,
  DeliveriesService,
  DeliveryMailer,
  // execution
  RunRepository,
  RunRequests,
  RunViews,
  ResourcesService,
  OwnWorkReader,
  // What employees' own work may have (0.9.1, ADR 0069), as the autonomy context keeps and counts it.
  { provide: OWN_WORK_ROOM, useExisting: OwnRoom },
  AdmissionService,
  ArtifactStore,
  ResearchInputs,
  AttemptManifest,
  AttemptSeenReader,
  ToolsService,
  WorkspacePublisher,
  ExecutionWorker,
  ConnectionWatch,
  ConnectionReadiness,
  AccessWatch,
  ModelPlaneEgress,
  ConversationRunRepository,
  WorkerSignals,
  { provide: RUN_OUTCOMES, useExisting: MissionsService },
  { provide: ATTEMPT_DATA, useExisting: AttemptDataService },
  // executive (CEO Chat, ADR 0062): its conversation runs are admitted and recovered by Execution, run here.
  ExecutiveRepository,
  ExecutiveStream,
  ExecutiveTurns,
  ExecutiveReports,
  ExecutiveContext,
  ExecutivePlans,
  StaffingRepository,
  StaffingRunner,
  DraftRepository,
  ProfileDrafts,
  TurnTasks,
  // A run without tools, whoever it is asked of and whatever for: a CEO's words (ADR 0062), or what an employee's AI says
  // that something is (0.9.1, ADR 0069).
  ToollessRuns,
  CeoInOffice,
  TurnRunner,
  ExecutiveService,
  ExecutiveNotices,
  // The owner's day and their CEO (0.9.0, ADR 0067 F6): what of Orbit Today it is given, the plan it prepares, and what
  // goes of its words when what they were written from does.
  DayRepository,
  DayReading,
  DayGate,
  DayPlanRunner,
  DayPlanner,
  DaySettingsService,
  DayService,
  DayKeepings,
  // ... and whoever else keeps what was made from a thing on Today is told when that is let go of.
  // What work that began by itself was given by name, for the broker that lets it ask.
  { provide: DATABASES_GIVEN, useExisting: OwnWork },
  { provide: TODAY_WRITINGS, useFactory: (...all: TodayWritings[]) => everyWriting(all), inject: [DayKeepings, ReviewRepository, TodayFindings] },
  // Whose a run without tools is, by what it is for.
  { provide: CONVERSATION_DISPATCH, useFactory: (runs: ConversationRunRepository, answer: TurnRunner, day_plan: DayPlanRunner, triage: ReadingRunner, draft: DraftRunner) => new ConversationRouter(runs, { answer, day_plan, triage, draft }), inject: [ConversationRunRepository, TurnRunner, DayPlanRunner, ReadingRunner, DraftRunner] },
  // employee intelligence (0.8.2): the notes a hand-in takes, what its mission's end makes of them, the grants an
  // attempt used, the notes a person accepted kept in their employee's desk, what an employee recalls of them, their
  // lifecycle sweep, and what the owner inspects and moderates.
  ExperienceRepository,
  ExperienceGrants,
  ExperiencePublisher,
  ExperienceIntakeService,
  ExperienceBroker,
  ExperienceLifecycle,
  ExperiencesService,
  // performance (0.8.2, P7): live company, department and employee performance measures governed by performance.read.
  PerformanceReader,
  PerformanceService,
  // autonomy (0.9.1, ADR 0069): whether an employee may begin work by itself, what it looks after, and what it found; where
  // that is looked for, and the one sweep that looks, judges what was found and lets it begin in its employee's turn.
  AutonomyProfilesRepository,
  ResponsibilitiesRepository,
  OccurrencesRepository,
  SourceReadsRepository,
  ClaimsRepository,
  ExistingWorkReader,
  OutsideWritesRepository,
  VerificationsRepository,
  HandedInReader,
  ProposedChecks,
  AutonomyReader,
  OwnUseReader,
  CompanySettingsRepository,
  InHandReader,
  OrbitFactsReader,
  ResultsReader,
  MomentsRepository,
  TodayToldReader,
  TodayFindings,
  ReadingsRepository,
  EmployeePolicy,
  Leads,
  EmployeeAutonomyService,
  AutonomyEmployment,
  Reviewers,
  ResponsibilityFitness,
  ResponsibilityViews,
  OpenFindings,
  ResponsibilitiesService,
  WorkStarts,
  OwnWork,
  Duties,
  FoundResults,
  RunOnce,
  Trying,
  ResponsibilitySimulations,
  StartApprovals,
  // (where they look: Orbit Web itself, what Automation's sources are sent, and the owner's Orbit Today where they let it)
  Places,
  WebhookEvents,
  ProviderEvents,
  MessageEvents,
  { provide: EVENT_READERS, useFactory: (...readers: EventReader[]) => readers, inject: [WebhookEvents, ProviderEvents, MessageEvents] },
  OrbitSource,
  EventSourceSource,
  TodaySource,
  OwnDoing,
  { provide: WORK_SOURCES, useFactory: (...sources: WorkSource[]) => sources, inject: [OrbitSource, EventSourceSource, TodaySource] },
  Watching,
  Standings,
  Looking,
  ExistingWork,
  Failures,
  Judging,
  FindingText,
  Asking,
  ReadingRunner,
  // (what a person says in their own words that an employee is to look after)
  DraftsRepository,
  WhatIsHere,
  DraftRunner,
  ResponsibilityDrafts,
  CompanyUse,
  OwnRoom,
  CompanyAutonomyService,
  Room,
  Turns,
  // (what comes of their work, looked at before its owner is asked)
  GoingOn,
  Checking,
  Verifying,
  ResultViews,
  ChainReader,
  Chains,
  AutonomyQueues,
  FindingMoves,
  AutonomyEngine,
  AutonomyWakes,
  // objectives (0.8.2, P8): company and department OKRs, key results, periodic/manual evaluations, and governed work proposals.
  ObjectivesRepository,
  ObjectiveEvaluator,
  ObjectivesService,
  // records (0.8.2 operational hardening, P10): the company's and its departments' records of accepted work.
  RecordsRepository,
  RecordsService,
  // software factory (0.8.2, ADR 0065): built-in department, single permanent engineer, frozen requirements, transfer, governed Engine tools, orchestrator, independent verifier & DB broker.
  FactoryRepository,
  EngineToolsService,
  PgBrokerService,
  PgWriteBrokerService,
  FactoryOrchestratorService,
  FactoryVerifierService,
  FactoryWorkflowToolsService,
  // (0.9.0, ADR 0067 F8) what the Factory does outside Orbit Web: kept in one place, and a pull request -- proposed by its
  // engineer, let go by a person or the policy, made and read back by one worker with this installation's own sign-ins.
  EffectsRepository,
  CandidateGit,
  CheckHosts,
  DeliveryChecksRepository,
  DeliveryStanding,
  DeliveryChecks,
  DeliveryGate,
  CheckNotes,
  PullRequestHosts,
  ProviderEffectDriver,
  ProposalApprovals,
  PullRequestRecord,
  PullRequestRights,
  WorkspacePatches,
  PullRequestProposals,
  PullRequestApprovals,
  PullRequestWorker,
  PullRequestsService,
  FactoryPrGateAdapter,
  FactoryTransferredRecordsAdapter,
  CapabilityFactoryService,
  RuntimeSelectorService,
  ExternalEffectsService,
  ReleasePipelineService,
  FactoryMetricsService,
  FactoryProvisioningService,
  FactoryRequirementsService,
  PreparedRequirementsReader,
  PreparedRequirements,
  { provide: FACTORY_TRANSFER_FAULT, useValue: null },
  // Microsoft Graph (0.9.0, ADR 0067), which has no CLI for this, asked with the token Today's Teams accounts give it
  // (GitHub and Azure DevOps: ProvidersModule).
  ProviderProfiles,
  { provide: GRAPH_TOKENS, useExisting: TeamsAccess },
  GraphTransport,
  TeamsApi,
  // orbit today (0.9.0, ADR 0067): a person's own day -- how it runs, who they are at each provider and what is watched
  // there, and what Orbit found for them: when each source is read, and what a reading keeps. What waits in Orbit itself is
  // read where it is decided, and kept nowhere else.
  TodayPreferencesRepository,
  TodayPreferencesService,
  GitHubTodayAdapter,
  AzureTodayAdapter,
  TeamsAccess,
  TeamsConversations,
  TeamsTodayAdapter,
  TodayConnectionRepository,
  TodaySourceRepository,
  TodayWakeRepository,
  TodayRunRepository,
  TodayItemRepository,
  TodayKeepings,
  ConnectionAccess,
  SourceReading,
  TodaySyncRunner,
  TodaySignInService,
  TeamsSignInRepository,
  TeamsSignInService,
  TeamsSubscriptionRepository,
  TeamsSubscriptionsService,
  TeamsNotificationsService,
  ConnectionEndings,
  TodayMicrosoftKeeper,
  TodayConnectionsService,
  TodaySourcesService,
  TodaySyncService,
  TodayProviderEvents,
  WorkPlacesReader,
  OrbitWorkReader,
  // ... and all of it as one list, made each time it is looked at.
  TodayBoardReader,
  TodayHappeningsReader,
  TodayLinkReader,
  TodayLinkRepository,
  TodayPlanRepository,
  TodayReminderRepository,
  TodayBriefingRepository,
  TodayBoardService,
  TodayReminderKeeper,
  TodayConversationsService,
  TodayPlanService,
  TodayNoticesService,
  TodayBriefingMaker,
  TodayBriefingsService,
  TodayDayKeeper,
  // What is made of it: who could take it, on what terms, and what became of it.
  TodayItemLook,
  TodayReceivers,
  TodayDelegationTerms,
  TodayDelegationService,
  TodayLinksService,
  // reviews prepared for a person (0.9.0, ADR 0067 F7): which version of which pull request a draft is about, the change laid
  // out for whoever works on it, and the draft held to it. The rule that asks for it is Automation's, the work Work's.
  ReviewRequestReader,
  ReviewFiles,
  ChangeGit,
  ReviewRepository,
  ReviewAccess,
  ReviewStanding,
  { provide: PULL_REVIEWS, useExisting: ReviewStanding },
  { provide: CONFINED_WORK, useExisting: ReviewStanding },
  GitRoom,
  ReviewStarts,
  ReviewsToCome,
  ReviewEndings,
  ReviewSnapshots,
  ReviewChecks,
  PullReviewKeeper,
  StandingReader,
  ActivityLogReader,
  ActivityService,
  PullReviewsService,
  ReviewRulesService,
  ReviewOutlookService,
];

@Module({})
export class OfficeModule {
  // `bindings`: the sandbox provider (SANDBOX_PROVIDER) and the connections' secrets (CONNECTION_SECRETS), when there are.
  static forRoot(bindings: Provider[] = []): DynamicModule {
    const bound = new Set(bindings.map((b) => (typeof b === "object" && "provide" in b ? b.provide : b)));
    // The sandbox provider this configuration names (a test overrides it by its token); the connections' keys are read
    // from the Connections context's own credential store.
    const defaults: Provider[] = [
      ...(bound.has(SANDBOX_PROVIDER) ? [] : [{ provide: SANDBOX_PROVIDER, useFactory: (config: AppConfig, inputs: AttemptInputs, process: ProcessPort) => sandboxProviderOf(config, (p) => inputs.read(p), process), inject: [APP_CONFIG, AttemptInputs, AGENT_PROCESS_PORT] }]),
      ...(bound.has(CONNECTION_SECRETS) ? [] : [{ provide: CONNECTION_SECRETS, useExisting: CredentialStore }]),
      // An employee's tools beyond everyone's: the connectors', the knowledge bases', the mailboxes' and the Teams
      // conversations' it was let use, and the notes it keeps.
      ...(bound.has(CONNECTOR_TOOLS)
        ? []
        : [{ provide: CONNECTOR_TOOLS, useFactory: (employee: EmployeeTools, email: EmailBroker, sending: EmailSendTools, teams: TeamsTools, writing: TeamsSendTools, kept: ExperienceBroker, factoryEngine: EngineToolsService, factoryWorkflow: FactoryWorkflowToolsService, dbBroker: PgBrokerService, capFactory: CapabilityFactoryService) => composeTools([employee, email, sending, teams, writing, kept, factoryEngine, factoryWorkflow, dbBroker, capFactory]), inject: [EmployeeTools, EmailBroker, EmailSendTools, TeamsTools, TeamsSendTools, ExperienceBroker, EngineToolsService, FactoryWorkflowToolsService, PgBrokerService, CapabilityFactoryService] }]),
      // What a lead is told of those it may give a part to, and what those look after by themselves (0.9.1).
      ...(bound.has(TEAM_KNOWN) ? [] : [{ provide: TEAM_KNOWN, useExisting: TeamFacts }]),
      ...(bound.has(STANDING_DUTIES) ? [] : [{ provide: STANDING_DUTIES, useExisting: Duties }]),
      // What was handed in that an employee's own work began about, given to it to read (0.9.1).
      ...(bound.has(OWN_WORK_RESULTS) ? [] : [{ provide: OWN_WORK_RESULTS, useExisting: FoundResults }]),
      // A mission's repositories: the company's registered ones its employee (or the departments it passes the work to) may
      // read, brought into its attempts as the employee's OWN managed copies (P13) -- each held again to what that
      // attempt's employee may read, synced by the control plane, mounted read-only, cloned into the work tree.
      ...(bound.has(MISSION_REPOSITORIES) ? [] : [{ provide: MISSION_REPOSITORIES, useExisting: MissionRepositoryGrants }]),
      ...(bound.has(MANAGED_REPOSITORIES) ? [] : [{ provide: MANAGED_REPOSITORIES, useExisting: ManagedRepositoriesService }]),
      // A runtime security incident that needs a person holds its assignment from a Retry.
      ...(bound.has(SECURITY_HOLDS) ? [] : [{ provide: SECURITY_HOLDS, useExisting: SecurityRepository }]),
      // Independent verification gate enforced on both Factory handoffs and owner acceptances (ADR 0065 §§14, 17).
      ...(bound.has(FACTORY_VERIFICATION_GATE) ? [] : [{ provide: FACTORY_VERIFICATION_GATE, useExisting: DeliveryGate }]),
      // Governed staging of accepted Company Records explicitly transferred with a Software Work Order (ADR 0065 §6).
      ...(bound.has(FACTORY_TRANSFERRED_RECORDS) ? [] : [{ provide: FACTORY_TRANSFERRED_RECORDS, useExisting: FactoryTransferredRecordsAdapter }]),
      // What does the Factory's effects out there: pull requests at GitHub and Azure DevOps, and a plain refusal of any other
      // (a test binds one of its own).
      ...(bound.has(EXTERNAL_EFFECT_DRIVER) ? [] : [{ provide: EXTERNAL_EFFECT_DRIVER, useExisting: ProviderEffectDriver }]),
      ...(bound.has(EXTERNAL_EFFECT_FAULT) ? [] : [{ provide: EXTERNAL_EFFECT_FAULT, useValue: null }]),
      // Where Orbit Today finds a person's work, by provider.
      ...(bound.has(TODAY_PROVIDER_PORTS) ? [] : [{ provide: TODAY_PROVIDER_PORTS, useFactory: (...ports: TodayProviderPort[]) => new Map(ports.map((p) => [p.provider, p])), inject: [GitHubTodayAdapter, AzureTodayAdapter, TeamsTodayAdapter] }]),
      // Who hears that something happened at GitHub or Azure DevOps, when a webhook the account set up says so.
      ...(bound.has(PROVIDER_SIGNALS) ? [] : [{ provide: PROVIDER_SIGNALS, useFactory: (...listeners: ProviderSignalListener[]) => listeners, inject: [TodayProviderEvents, DeliveryChecks] }]),
      // The mailbox providers Orbit Web is registered with here: by its operator, or Microsoft through the installation's one
      // app (a test binds fakes).
      ...(bound.has(EMAIL_PROVIDERS) ? [] : [{ provide: EMAIL_PROVIDERS, useFactory: (config: AppConfig, http: HttpPort, apps: MicrosoftApps) => new MailboxProviders(config, http, apps), inject: [APP_CONFIG, PUBLIC_HTTPS, MicrosoftApps] }]),
      // The folder an email source watches, kept and read by the email context.
      ...(bound.has(EMAIL_SOURCES) ? [] : [{ provide: EMAIL_SOURCES, useExisting: SourceFolders }]),
      ...(bound.has(MAIL_EVENTS) ? [] : [{ provide: MAIL_EVENTS, useExisting: MailEventKeeper }]),
      // The conversation a Teams source listens to, kept and read by the Teams context.
      ...(bound.has(TEAMS_SOURCES) ? [] : [{ provide: TEAMS_SOURCES, useExisting: ConversationWatches }]),
      ...(bound.has(CONVERSATION_EVENTS) ? [] : [{ provide: CONVERSATION_EVENTS, useExisting: ConversationEventKeeper }]),
      // The destinations a template names, kept and checked by the delivery context.
      ...(bound.has(DESTINATION_CHECK) ? [] : [{ provide: DESTINATION_CHECK, useExisting: DestinationsService }]),
      // A delivery's mail goes out through the email context; a webhook's post through Orbit Web's one way out, to the
      // internal ranges this installation names, if any (a test binds receivers of its own).
      ...(bound.has(DELIVERY_MAIL) ? [] : [{ provide: DELIVERY_MAIL, useExisting: DeliveryMailer }]),
      ...(bound.has(WEBHOOK_TRANSPORT)
        ? []
        : [{ provide: WEBHOOK_TRANSPORT, useFactory: (config: AppConfig) => new PinnedWebhookTransport(config.delivery.privateAllow.length === 0 ? null : allowedPrivate(config.delivery.privateAllow)), inject: [APP_CONFIG] }]),
      // What an employee's work taught it is taken with its hand-ins, and what its attempts used under a grant recorded, by
      // the intelligence context.
      ...(bound.has(EXPERIENCE_INTAKE) ? [] : [{ provide: EXPERIENCE_INTAKE, useExisting: ExperienceIntakeService }]),
      ...(bound.has(GRANT_USES) ? [] : [{ provide: GRANT_USES, useExisting: ExperienceIntakeService }]),
    ];
    return {
      module: OfficeModule,
      imports: [GovernanceModule, ConnectionsModule, EmployeeAccessModule, McpServersModule, MicrosoftModule, ProvidersModule, SourcesModule],
      providers: [...PROVIDERS, AttemptInputs, ...defaults, ...bindings],
      controllers: [OfficeController, AppointmentsController, DeskController, RepositoriesController, MissionsController, ReviewsController, SchedulesController, TemplatesController, EventSourcesController, AutomationGrantsController, TriggerRulesController, TriggerExecutionsController, HooksController, EmailController, DestinationsController, DeliveriesController, ServiceAccountsController, EnterpriseApiController, EnterpriseRequestsController, ToolsController, ExecutiveController, RuntimeSecurityController, DeadLettersController, ExperiencesController, PerformanceController, ObjectivesController, RecordsController, FactoryController, DbIntelligenceController, TodayController, TeamsHookController, TeamsController, ExecutiveDayController, PullReviewsController, ActivityController, CompanyAutonomyController, EmployeeAutonomyController, OccurrencesController, ResultsController, EmployeeDraftsController, ResponsibilityDraftsController, EmployeeResponsibilitiesController, ResponsibilitiesController],
      exports: [Outbox, EventDispatcher, JobQueue, ResourcesService, ExecutionWorker, SandboxProvisioner, MissionsService, SchedulesService, MissionTemplatesService, ArtifactStore, ResearchInputs, AttemptInputs, RuntimeSecurityService, RuntimeSecurityIngestion, ExperienceLifecycle, PerformanceService, ObjectivesService, ObjectiveEvaluator, RecordsService, FactoryProvisioningService, FactoryRequirementsService, EngineToolsService, FactoryOrchestratorService, FactoryVerifierService, PgBrokerService, PgWriteBrokerService, CapabilityFactoryService, RuntimeSelectorService, ExternalEffectsService, ReleasePipelineService, FactoryMetricsService],
    };
  }
}
