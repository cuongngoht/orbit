// WHAT THE SOFTWARE FACTORY SHOWS ITS OWNER OF ITSELF (0.9.0; ADR 0065; ADR 0067, "One contract for a request"): how it does,
// which AI an attempt was given, what it may use, where it may release to, and which databases it may read. The server
// answers with these and the pages are compiled against them: each had a copy of its own in 0.8.2, and one of those copies
// named fields that no server had ever sent.
import type { RuntimeKind } from "./ai-connections.js";
import type {
  CapabilityCommandDef,
  CapabilityEnding,
  CapabilityKind,
  CapabilityScope,
  DatabaseEngine,
  DatabaseEnvironment,
  DatabaseTlsMode,
  PipelineEnvironment,
  PipelineProvider,
  RuntimeSelectionMode,
} from "./factory-requests.js";

// How it does (what a subscription costs is not known, and is never shown as nothing).
export interface FactoryOperationalMetricsView {
  readonly asOf: string;
  readonly ordersTotal: number;
  readonly ordersActive: number;
  readonly ordersDelivered: number;
  readonly queueWaitMsAvg: number | null;
  readonly queueWaitSamples: number;
  readonly reviewWaitMsAvg: number | null;
  readonly reviewWaitSamples: number;
  readonly resourceReleasesCount: number;
  readonly unsettledRunsCount: number;
  readonly staleApprovalsCount: number;
  readonly timeToFirstVerifiedCandidateMsAvg: number | null;
  readonly verifiedCandidateCount: number;
  readonly totalRepairCount: number;
  readonly avgRepairsPerOrder: number | null;
  readonly activeCapabilitiesCount: number;
  readonly adapterReuseCount: number;
  readonly overdueUnknownEffectsCount: number;
  readonly pendingHumanReconciliationsCount: number;
  readonly publicationFailuresCount: number;
  readonly subscriptionCost: "UNKNOWN";
}

// The AI an attempt was given, why it, and why none of the others.
export type CostVisibility = "MEASURED" | "UNKNOWN";

export interface ExcludedCandidate {
  readonly connectionId: string;
  readonly runtime: RuntimeKind;
  readonly reason: string;
}

export interface RuntimeSelectionView {
  readonly id: string;
  readonly orderId: string;
  readonly assignmentId: string;
  readonly fence: number;
  readonly selectionMode: RuntimeSelectionMode;
  readonly selectedRuntime: RuntimeKind;
  readonly connectionId: string;
  readonly model: string;
  readonly effort: string | null;
  readonly costVisibility: CostVisibility;
  readonly reasons: string[];
  readonly excludedCandidates: ExcludedCandidate[];
  readonly previousRuntime: RuntimeKind | null;
  readonly decidedBy: string;
  readonly createdAt: string;
}

export type FactoryCapabilityState = "draft" | "validated" | "active" | CapabilityEnding;
export type FactoryCapabilityVerdict = "pending" | "allowed" | "requires_consent" | "denied";

// What a draft was found to do when it was tried on a database: each thing it is held to, and what came of it.
export interface CapabilityTrialCheck {
  readonly name: string;
  readonly passed: boolean;
  readonly detail: string;
}

export interface CapabilityTrialReport {
  readonly capabilityId: string;
  readonly digest: string;
  readonly passed: boolean;
  readonly checks: CapabilityTrialCheck[];
  readonly testedAt: string;
}

export interface CapabilityRecordView {
  readonly id: string;
  readonly capabilityKey: string;
  readonly version: string;
  readonly kind: CapabilityKind;
  readonly transport: string;
  readonly semanticContract: string;
  readonly scope: CapabilityScope;
  readonly projectBindingId: string | null;
  readonly employeeId: string | null;
  readonly dependencyClosure: string[];
  readonly digest: string;
  readonly effects: string[];
  readonly commandSchemas: CapabilityCommandDef[];
  readonly sourceManifest: Record<string, unknown>;
  // How its last trial went (null: it was never tried).
  readonly conformanceWitness: CapabilityTrialReport | null;
  readonly policyVerdict: FactoryCapabilityVerdict;
  readonly state: FactoryCapabilityState;
  readonly generationDepth: number;
  readonly repairAttempts: number;
  readonly consentBy: string | null;
  readonly consentAt: string | null;
  readonly activatedAt: string | null;
  readonly revokedAt: string | null;
  readonly revokedReason: string | null;
  readonly previousRevisionId: string | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CapabilityActivationResult {
  readonly capability: CapabilityRecordView;
  // The checkpoint the work order that waited for it goes on from (null: none waited).
  readonly resumedCheckpointId: string | null;
}

export interface FactoryPipelineView {
  readonly id: string;
  readonly name: string;
  readonly provider: PipelineProvider;
  readonly repositoryRef: string;
  readonly workflowKey: string;
  readonly workflowRevision: string;
  readonly environment: PipelineEnvironment;
  readonly targetKey: string;
  readonly verifiesPinnedInput: boolean;
  readonly rollbackPolicy: Record<string, unknown>;
  // What last ran there and was found well: the only thing a rollback may go back to.
  readonly lastVerifiedRevision: string | null;
  readonly lastVerifiedArtifactDigest: string | null;
  readonly lastVerifiedAt: string | null;
  readonly archivedAt: string | null;
  readonly version: number;
}

// Who a database's sign-in turned out to be, and what of it is more than a reader may have.
export interface PgAttestationReport {
  readonly passed: boolean;
  readonly serverVersion: string | null;
  readonly effectiveDatabase: string | null;
  readonly effectiveRole: string | null;
  readonly isSuperuser: boolean;
  readonly isBypassRls: boolean;
  readonly isDbOwner: boolean;
  readonly isSchemaOwner: boolean;
  readonly memberships: string[];
  readonly excessivePrivileges: string[];
  readonly tlsVerified: boolean;
  readonly rejectionReasons: string[];
  readonly attestedAt: string;
}

// (Never its sign-in, nor where that is kept.)
export interface DatabaseConnectionView {
  readonly id: string;
  readonly name: string;
  readonly engine: DatabaseEngine;
  readonly environment: DatabaseEnvironment;
  readonly host: string;
  readonly port: number;
  readonly databaseName: string;
  readonly tlsMode: DatabaseTlsMode;
  readonly credentialVersion: number;
  readonly allowedSchemas: string[];
  readonly allowedTables: string[];
  readonly allowedViews: string[];
  readonly allowedFunctions: string[];
  readonly maskedColumns: Record<string, string>;
  readonly tenantFilterColumn: string | null;
  readonly tenantFilterValue: string | null;
  readonly allowProviderExport: boolean;
  readonly maxRows: number;
  readonly maxBytes: number;
  readonly statementTimeoutMs: number;
  readonly lockTimeoutMs: number;
  readonly maxConcurrency: number;
  readonly lastAttestation: PgAttestationReport | null;
  readonly createdBy: string;
  readonly createdAt: string;
  readonly updatedAt: string;
  readonly version: number;
}
