// PURE CANONICAL DIGESTS FOR SOFTWARE FACTORY (Factory domain, ADR 0065 §6):
// Uses @orbit-web/governance-core canonicalJson + digestOf; zero Node crypto imports.
// Set-like arrays are canonically sorted and deduplicated; ordered lists preserve their declared order.
// Decision identities (transferDecisionId, orderId) are intentionally excluded from the signed bytes.
import { FACTORY_DIGEST_FORMAT_VERSION, type AcceptanceCriterionSpec, type Deliverable, type DeliveryTarget, type FactoryStage, type ProjectBindingConfig, type RequirementSourceKind } from "@orbit-web/contracts";
import { digestOf, type Sha256 } from "@orbit-web/governance-core";

const sortedSet = (items: readonly string[]): string[] => [...new Set(items)].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

export interface RequirementDigestInput {
  formatRevision?: number;
  sourceKind: RequirementSourceKind;
  conversationId: string | null;
  proposalId: string | null;
  sourceMissionIds: readonly string[];
  sourceRecordIds: readonly string[];
  handoffHashes: readonly string[];
  fileHashes: readonly string[];
  objective: string;
  functionalRequirements: readonly string[];
  nonFunctionalRequirements: readonly string[];
  acceptanceCriteria: readonly AcceptanceCriterionSpec[];
  constraints: readonly string[];
  exclusions: readonly string[];
  risks: readonly string[];
  deliverables: readonly Deliverable[];
  projectBindingId: string | null;
}

export function computeRequirementDigest(input: RequirementDigestInput, sha256: Sha256): string {
  return digestOf(
    {
      kind: "factory.requirement",
      formatRevision: input.formatRevision ?? FACTORY_DIGEST_FORMAT_VERSION,
      sourceKind: input.sourceKind,
      conversationId: input.conversationId,
      proposalId: input.proposalId,
      sourceMissionIds: sortedSet(input.sourceMissionIds),
      sourceRecordIds: sortedSet(input.sourceRecordIds),
      handoffHashes: sortedSet(input.handoffHashes),
      fileHashes: sortedSet(input.fileHashes),
      objective: input.objective,
      functionalRequirements: [...input.functionalRequirements],
      nonFunctionalRequirements: [...input.nonFunctionalRequirements],
      acceptanceCriteria: input.acceptanceCriteria.map((c) => ({ id: c.id, description: c.description })),
      constraints: [...input.constraints],
      exclusions: [...input.exclusions],
      risks: [...input.risks],
      deliverables: input.deliverables.map((d) => ({ name: d.name, required: d.required })),
      projectBindingId: input.projectBindingId,
    },
    sha256,
  );
}

export function computeBindingDigest(config: ProjectBindingConfig, sha256: Sha256): string {
  return digestOf(
    {
      kind: "factory.project_binding",
      formatRevision: FACTORY_DIGEST_FORMAT_VERSION,
      allowedRepositoryIds: sortedSet(config.allowedRepositoryIds),
      allowedBranches: sortedSet(config.allowedBranches),
      environments: sortedSet(config.environments),
      permittedApis: sortedSet(config.permittedApis),
      mcpServerIds: sortedSet(config.mcpServerIds),
      databaseConnectionIds: sortedSet(config.databaseConnectionIds),
      observabilityResources: sortedSet(config.observabilityResources),
      dependencySources: sortedSet(config.dependencySources),
      pipelineIds: sortedSet(config.pipelineIds),
      deploymentTargets: sortedSet(config.deploymentTargets),
      protectedPaths: sortedSet(config.protectedPaths),
      gateDefinitions: sortedSet(config.gateDefinitions),
      rollbackConstraints: sortedSet(config.rollbackConstraints),
      dataExportPolicy: {
        allowedProviders: sortedSet(config.dataExportPolicy.allowedProviders),
        allowRawDataExport: config.dataExportPolicy.allowRawDataExport,
      },
      maxDurationMinutes: config.maxDurationMinutes,
      maxSpendUsd: config.maxSpendUsd,
    },
    sha256,
  );
}

export interface TransferDigestInput {
  requirementDigest: string;
  projectBindingId: string | null;
  bindingRevision: number | null;
  bindingDigest: string | null;
  deliveryTarget: DeliveryTarget;
  mandatoryChecks: readonly string[];
  excludedStages: readonly { stage: FactoryStage; reason: string }[];
  priority: number;
  deadline: string | null;
  workOrderCpuCeilingMillis: number | null;
  workOrderMemoryCeilingMiB: number | null;
}

export function computeTransferDigest(input: TransferDigestInput, sha256: Sha256): string {
  return digestOf(
    {
      kind: "factory.transfer",
      formatRevision: FACTORY_DIGEST_FORMAT_VERSION,
      requirementDigest: input.requirementDigest,
      projectBindingId: input.projectBindingId,
      bindingRevision: input.bindingRevision,
      bindingDigest: input.bindingDigest,
      deliveryTarget: input.deliveryTarget,
      mandatoryChecks: sortedSet(input.mandatoryChecks),
      excludedStages: [...input.excludedStages].sort((a, b) => a.stage.localeCompare(b.stage)),
      priority: input.priority,
      deadline: input.deadline,
      workOrderCpuCeilingMillis: input.workOrderCpuCeilingMillis,
      workOrderMemoryCeilingMiB: input.workOrderMemoryCeilingMiB,
    },
    sha256,
  );
}

export interface CandidateManifestInput {
  transferDigest: string;
  baseSha: string;
  candidateCommit: string;
  candidateTree: string;
  patchDigest: string;
  suites: readonly string[];
  inputArtifacts: readonly { name: string; sha256: string }[];
}

export function computeCandidateManifestDigest(input: CandidateManifestInput, sha256: Sha256): string {
  return digestOf(
    {
      kind: "factory.candidate_manifest",
      formatRevision: FACTORY_DIGEST_FORMAT_VERSION,
      transferDigest: input.transferDigest,
      baseSha: input.baseSha,
      candidateCommit: input.candidateCommit,
      candidateTree: input.candidateTree,
      patchDigest: input.patchDigest,
      suites: sortedSet(input.suites),
      inputArtifacts: [...input.inputArtifacts].sort((a, b) => a.name.localeCompare(b.name)),
    },
    sha256,
  );
}

export interface ActionFingerprintInput {
  action: string;
  accountId: string;
  orderId: string;
  candidateOrArtifact: string;
  destination: string;
  approvedParameters: Record<string, unknown>;
  preconditions: Record<string, unknown>;
}

export function computeActionFingerprint(input: ActionFingerprintInput, sha256: Sha256): string {
  return digestOf(
    {
      kind: "factory.action_fingerprint",
      formatRevision: FACTORY_DIGEST_FORMAT_VERSION,
      ...input,
    },
    sha256,
  );
}
