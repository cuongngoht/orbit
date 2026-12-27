// F11 REACT UNIT & ACCESSIBILITY TESTS FOR SOFTWARE FACTORY UX (ADR 0065 §19):
// Verifies FactoryOfficeCard, FactoryOrderTimeline, FactoryTransferDialog, FactoryGovernancePanel & ApprovalCard.
import { FluentProvider, webLightTheme } from "@fluentui/react-components";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import type { ApprovalView, FactoryOrderView, FactoryReadinessView, FactoryRequirementView, ResourceSummary } from "@orbit-web/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import { I18nProvider } from "../../i18n";
import { NO_CHECKS, deliveryReview, factoryEffect, projectBinding, pullRequest, registeredRepository, requiredWorkflow } from "../../testing/factoryFixtures";
import { FactoryTransferDialog } from "../executive/FactoryTransferDialog";
import { ApprovalCard } from "../governance/ApprovalCard";
import { FactoryOfficeCard } from "./FactoryCard";
import { FactoryMissionDeliveryReview } from "./FactoryDeliveryReviewCard";
import { FactoryGovernancePanel } from "./FactoryGovernancePanel";
import { useMissionOrder } from "./factoryApi";
import { deriveStageStates, FactoryOrderTimeline } from "./FactoryOrderTimeline";
import { FactorySetupDialog } from "./FactorySetupDialog";

function wrap(ui: React.ReactElement) {
  return render(
    <I18nProvider>
      <FluentProvider theme={webLightTheme}>{ui}</FluentProvider>
    </I18nProvider>,
  );
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });
}

const READY_FACTORY: FactoryReadinessView = {
  status: "READY",
  departmentId: "dept-sf",
  departmentName: "Software Factory",
  departmentVersion: 1,
  positionId: "pos-1",
  positions: 1,
  headcount: 1,
  employeeId: "emp-sf",
  employeeName: "Factory Engineer",
  employeeVersion: 1,
  employment: "active",
  appointmentId: "appt-1",
  appointmentState: "active",
  slotRevision: 2,
  sandboxState: "READY",
  runtime: "claude",
  connectionId: "conn-1",
  model: "claude-sonnet-4-6",
  effort: "medium",
  resourceStrategy: "MAX_AUTHORIZED",
  consentGranted: true,
  suspended: false,
  suspendedReason: null,
  activeOrderId: null,
  queuedOrders: 0,
  supportedTargets: ["LOCAL_VERIFIED", "PR_VERIFIED", "STAGING_VERIFIED"],
  closedTargets: [{ target: "PRODUCTION_VERIFIED", by: "policy" }],
  blockers: [],
  asOf: "2026-12-15T16:00:00.000Z",
};

// What stands above a mission's hand-ins, read as its page reads it.
function OfMission({ missionId }: { missionId: string }) {
  return <FactoryMissionDeliveryReview order={useMissionOrder(missionId)} />;
}

const SAMPLE_ORDER: FactoryOrderView = {
  id: "ord-1",
  requirementId: "req-1",
  sourceRevisionId: "rev-1",
  transferDecisionId: "td-1",
  missionId: "msn-1",
  rootAssignmentId: "asg-1",
  employeeId: "emp-sf",
  departmentId: "dept-sf",
  deliveryTarget: "LOCAL_VERIFIED",
  requirementDigest: "a".repeat(64),
  transferDigest: "b".repeat(64),
  projectBindingId: null,
  bindingRevision: null,
  mandatoryChecks: ["unit"],
  excludedStages: [
    { stage: "PR_AND_CI", reason: "Excluded by LOCAL_VERIFIED target" },
    { stage: "RELEASE", reason: "Excluded by LOCAL_VERIFIED target" },
    { stage: "POST_RELEASE_VERIFICATION", reason: "Excluded by LOCAL_VERIFIED target" },
  ],
  stage: "VERIFICATION",
  state: "EXECUTING",
  assignmentState: "IN_PROGRESS",
  missionState: "active",
  checkpoints: [
    {
      id: "cp-1",
      orderId: "ord-1",
      assignmentId: "asg-1",
      fence: 2,
      orderDigest: "b".repeat(64),
      requirementDigest: "a".repeat(64),
      stage: "VERIFICATION",
      completedStep: "independent_suite_running",
      nextPrecondition: null,
      candidateRef: null,
      baseCommit: "1".repeat(40),
      candidateCommit: null,
      candidateTree: "c".repeat(64),
      inputPins: {},
      engineDigest: null,
      adapterDigests: {},
      receiptRefs: [],
      consumedBudgets: {},
      currentRuntime: "claude",
      waitingReason: null,
      pendingDecisionKey: null,
      externalOpRef: null,
      repairCount: 1,
      createdAt: "2026-12-15T16:01:00.000Z",
    },
  ],
  receipts: [],
  verificationReceipts: [
    {
      id: "vr-1",
      orderId: "ord-1",
      criterionKey: "AC-1",
      requirementDigest: "a".repeat(64),
      transferDigest: "b".repeat(64),
      sourceCommit: "1".repeat(40),
      candidateTree: "c".repeat(64),
      suiteKey: "freight-quotes",
      suiteVersion: "1.0.0",
      fixtureRevision: "rev-1",
      environment: "isolated",
      runtime: "claude",
      runnerKey: "verifier-v1",
      expectedTests: ["t1"],
      executedTests: ["t1"],
      passedCount: 1,
      failedCount: 0,
      skippedCount: 0,
      verdict: "PASS",
      invalidationReason: null,
      artifactHash: "d".repeat(64),
      verifierSignature: "e".repeat(64),
      verifiedAt: "2026-12-15T16:02:00.000Z",
    },
  ],
  evidence: [],
  actions: [factoryEffect({ proposalId: "prop-1", intentId: "int-1" })],
  deliveryReview: deliveryReview({ orderId: "ord-1", deliveryTarget: "LOCAL_VERIFIED", stage: "VERIFICATION", pullRequest: pullRequest({ status: "not_applicable", target: null, title: null, headBranch: null, baseBranch: null, headCommit: null, baseCommit: null, tree: null, approvalId: null, proposalId: null, may: [] }), checks: NO_CHECKS, short: [], next: { whose: "engineer", move: "hand_in" } }),
  publicationState: "published",
  createdBy: "owner",
  createdAt: "2026-12-15T16:00:00.000Z",
  updatedAt: "2026-12-15T16:02:00.000Z",
};

// A requirement whose first revision its owner accepted.
const ACCEPTED: FactoryRequirementView = {
  id: "req-7",
  state: "accepted",
  version: 2,
  revisionId: "rev-7",
  revisionNo: 1,
  digest: "e".repeat(64),
  current: {
    id: "rev-7",
    requirementId: "req-7",
    revisionNo: 1,
    formatRevision: 1,
    digest: "e".repeat(64),
    state: "accepted",
    sourceKind: "direct",
    conversationId: null,
    proposalId: null,
    sourceMissionIds: [],
    sourceRecordIds: [],
    handoffHashes: [],
    fileHashes: [],
    objective: "Sum totals once",
    functionalRequirements: [],
    nonFunctionalRequirements: [],
    acceptanceCriteria: [{ id: "AC-1", description: "Verified" }],
    constraints: [],
    exclusions: [],
    risks: [],
    deliverables: [{ name: "delivery-report.md", required: true }],
    projectBindingId: projectBinding().id,
    acceptedBy: "owner",
    acceptedAt: "2026-12-18T00:00:00.000Z",
    createdBy: "owner",
    createdAt: "2026-12-18T00:00:00.000Z",
  },
  createdAt: "2026-12-18T00:00:00.000Z",
  updatedAt: "2026-12-18T00:00:00.000Z",
};

describe("F11 Software Factory UX & Accessibility", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
  });

  it("renders FactoryOfficeCard with headcount, runtime, MAX_AUTHORIZED, UNKNOWN spend, blockers & Suspend control", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse(READY_FACTORY);
      if (url.endsWith("/api/factory/metrics")) {
        return jsonResponse({
          asOf: "2026-12-15T16:00:00.000Z",
          ordersTotal: 2,
          ordersActive: 0,
          ordersDelivered: 2,
          queueWaitMsAvg: 120,
          queueWaitSamples: 2,
          reviewWaitMsAvg: 300,
          reviewWaitSamples: 2,
          resourceReleasesCount: 2,
          unsettledRunsCount: 0,
          staleApprovalsCount: 0,
          timeToFirstVerifiedCandidateMsAvg: 1000,
          verifiedCandidateCount: 2,
          totalRepairCount: 1,
          avgRepairsPerOrder: 0.5,
          activeCapabilitiesCount: 1,
          adapterReuseCount: 3,
          overdueUnknownEffectsCount: 0,
          pendingHumanReconciliationsCount: 0,
          publicationFailuresCount: 0,
          subscriptionCost: "UNKNOWN",
        });
      }
      if (url.endsWith("/api/factory/orders")) return jsonResponse([SAMPLE_ORDER]);
      return jsonResponse({});
    });

    wrap(<FactoryOfficeCard go={vi.fn()} />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Software Factory" })).toBeTruthy());
    expect(screen.getByText("1 / 1")).toBeTruthy();
    expect(screen.getByText(/MAX_AUTHORIZED/)).toBeTruthy();
    expect(screen.getByText(/Subscription spend: UNKNOWN/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Suspend Factory" })).toBeTruthy();
    expect(fetchMock).toHaveBeenCalled();
  });

  it("derives real 11-stage engineering states with zero guessed percentages, renders verification receipts, and looks again at what nobody knows the outcome of", async () => {
    const derived = deriveStageStates(SAMPLE_ORDER);
    expect(derived).toHaveLength(11);
    expect(derived.find((s) => s.stage === "INTAKE")?.state).toBe("Completed");
    expect(derived.find((s) => s.stage === "VERIFICATION")?.state).toBe("Running");
    expect(derived.find((s) => s.stage === "PR_AND_CI")?.state).toBe("Inapplicable");
    expect(derived.find((s) => s.stage === "DELIVERY")?.state).toBe("Waiting");

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/orders?mission=msn-1")) return jsonResponse([SAMPLE_ORDER]);
      if (url.endsWith("/api/factory/intents/int-1/reconcile")) return jsonResponse({ intent: {}, attempt: null, action: "unchanged" });
      return jsonResponse({});
    });

    wrap(<FactoryOrderTimeline missionId="msn-1" />);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Software Factory Engineering Timeline" })).toBeTruthy());
    expect(screen.getByText("freight-quotes@1.0.0")).toBeTruthy();
    expect(screen.getByText("PASS")).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();

    // Only that mission's own order is asked for: never every order there is.
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringMatching(/\/api\/factory\/orders$/), expect.anything());
    fireEvent.click(screen.getByRole("button", { name: /Look again/ }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/factory/intents/int-1/reconcile"), expect.anything()));
  });

  it("enforces two-step Accept Requirement -> Transfer Preview with frozen digest and disabled unsupported targets", async () => {
    const acceptedReq: FactoryRequirementView = {
      id: "req-99",
      state: "accepted",
      version: 2,
      revisionId: "rev-99",
      revisionNo: 1,
      digest: "f".repeat(64),
      current: {
        id: "rev-99",
        requirementId: "req-99",
        revisionNo: 1,
        formatRevision: 1,
        digest: "f".repeat(64),
        state: "accepted",
        sourceKind: "direct",
        conversationId: null,
        proposalId: null,
        sourceMissionIds: [],
        sourceRecordIds: [],
        handoffHashes: [],
        fileHashes: [],
        objective: "Implement half-open quote expiry",
        functionalRequirements: [],
        nonFunctionalRequirements: [],
        acceptanceCriteria: [{ id: "AC-1", description: "Verified" }],
        constraints: [],
        exclusions: [],
        risks: [],
        deliverables: [{ name: "delivery-report.md", required: true }],
        projectBindingId: null,
        acceptedBy: "owner",
        acceptedAt: "2026-12-15T16:00:00.000Z",
        createdBy: "owner",
        createdAt: "2026-12-15T16:00:00.000Z",
      },
      createdAt: "2026-12-15T16:00:00.000Z",
      updatedAt: "2026-12-15T16:00:00.000Z",
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse(READY_FACTORY);
      if (url.endsWith("/api/factory/bindings")) return jsonResponse([]);
      if (url.endsWith("/api/factory/requirements") && init?.method === "POST") {
        return jsonResponse({ ...acceptedReq, state: "draft", version: 1 }, 201);
      }
      if (url.endsWith("/api/factory/requirements/req-99/accept")) return jsonResponse(acceptedReq);
      if (url.endsWith("/api/factory/requirements/req-99/transfer")) {
        return jsonResponse({ order: SAMPLE_ORDER, missionId: "msn-1", assignmentId: "asg-1", state: "AUTHORIZED", transferDecisionId: "td-1", transferDigest: "b".repeat(64), requirementDigest: "f".repeat(64) }, 201);
      }
      return jsonResponse({});
    });

    const onTransferred = vi.fn();
    wrap(<FactoryTransferDialog open={true} onClose={vi.fn()} initialObjective="Implement half-open quote expiry" onTransferred={onTransferred} />);

    // Step 1: Accept Requirement (NO transfer yet!)
    const acceptBtn = await screen.findByRole("button", { name: "Accept Requirement" });
    fireEvent.click(acceptBtn);

    // Step 2: Transfer Preview displays frozen digest, recipient, and disables PRODUCTION_VERIFIED
    await waitFor(() => expect(screen.getByText("f".repeat(64))).toBeTruthy());
    expect(screen.getByText(/Factory Engineer \(slot rev 2\)/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Done (Keep Factory Idle)" })).toBeTruthy();
    const prodRadio = screen.getByRole("radio", { name: /PRODUCTION_VERIFIED/ }) as HTMLButtonElement;
    expect(prodRadio.disabled).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Confirm Transfer to Software Factory" }));
    await waitFor(() => expect(onTransferred).toHaveBeenCalledTimes(1));
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/factory/requirements/req-99/transfer"), expect.anything());
  });

  it("renders Set up Engineer wizard from SETUP_REQUIRED FactoryOfficeCard and submits POST /api/factory/engineer", async () => {
    const setupRequired: FactoryReadinessView = {
      ...READY_FACTORY,
      status: "SETUP_REQUIRED",
      headcount: 0,
      employeeId: null,
      employeeName: null,
      employeeVersion: null,
      employment: null,
      appointmentId: null,
      appointmentState: null,
      slotRevision: null,
      sandboxState: null,
      runtime: null,
      connectionId: null,
      model: null,
      effort: null,
      consentGranted: false,
      blockers: [{ code: "engineer_not_configured", message: "No Software Factory Engineer is configured yet.", remedy: "POST /api/factory/engineer" }],
    };

    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse(setupRequired);
      if (url.endsWith("/api/factory/metrics")) return jsonResponse(null, 404);
      if (url.endsWith("/api/factory/orders")) return jsonResponse([]);
      if (url.endsWith("/api/factory/engine")) {
        return jsonResponse({
          installed: true,
          version: "0.6.0",
          commit: "29947b93",
          digest: "9".repeat(64),
          fileCount: 42,
          manifestPresent: true,
          manifestValid: true,
          manifestError: null,
          hooksExcluded: true,
          consent: { approved: false, approvedDigest: null, matchesInstalled: false, decidedBy: null, decidedAt: null, revokedAt: null, reason: "" },
          commands: [],
        });
      }
      if (url.endsWith("/api/connections")) {
        return jsonResponse({
          installations: [],
          methods: [],
          canHire: true,
          activation: { ready: true, reason: null, uses: { chat: true, research: true, employee: true }, where: "" },
          asOf: "2026-12-16T05:00:00.000Z",
          connections: [
            {
              id: "conn-agy-1",
              runtime: "agy",
              label: "Google Antigravity subscription",
              isDefault: true,
              method: "subscription",
              auth: "connected",
              reason: null,
              reasonCode: null,
              identity: "owner@example.com",
              checkedAt: "2026-12-16T05:00:00.000Z",
              catalog: {
                source: "account",
                models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", description: null, efforts: ["medium", "high"], autoMode: true }],
                recommended: "gemini-4-neon",
                checkedAt: "2026-12-16T05:00:00.000Z",
              },
              capabilities: { start: "yes", stream: "yes", cancel: "yes", resume: "yes", usage: "unknown", webSearch: "yes", toolPlaneSplit: "yes", pluginObservation: "unknown" },
              terminalCommand: null,
              signInHere: true,
              plugins: null,
              employees: 0,
              uses: {
                chat: { ready: true, reason: null, reasonCode: null },
                research: { ready: true, reason: null, reasonCode: null },
                employee: { ready: true, reason: null, reasonCode: null },
              },
              employeeReady: { ready: true, reason: null, reasonCode: null },
              version: 1,
              createdAt: "2026-12-16T05:00:00.000Z",
            },
          ],
        });
      }
      if (url.endsWith("/api/factory/engineer") && init?.method === "POST") {
        return jsonResponse(READY_FACTORY, 201);
      }
      return jsonResponse({});
    });

    wrap(<FactoryOfficeCard go={vi.fn()} />);

    const setupBtns = await screen.findAllByRole("button", { name: "Set up Engineer" });
    fireEvent.click(setupBtns[0]!);

    await waitFor(() => expect(screen.getByRole("heading", { name: "Set up Software Factory Engineer" })).toBeTruthy());
    await waitFor(() => expect(screen.getByDisplayValue("Software Factory Engineer")).toBeTruthy());

    const submitBtns = screen.getAllByRole("button", { name: "Set up Engineer" });
    const modalSubmit = submitBtns[submitBtns.length - 1]!;
    await waitFor(() => expect((modalSubmit as HTMLButtonElement).disabled).toBe(false));
    fireEvent.click(modalSubmit);

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/factory/engineer"), expect.objectContaining({ method: "POST" })));
  });

  it("hides FactoryOfficeCard cleanly when Software Factory is UNPROVISIONED (optional module turned off)", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) {
        return jsonResponse({ ...READY_FACTORY, status: "UNPROVISIONED", departmentId: null, employeeId: null, headcount: 0 });
      }
      return jsonResponse({});
    });

    const { container } = wrap(<FactoryOfficeCard go={vi.fn()} />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/factory/readiness"), expect.anything()));
    expect(screen.queryByRole("heading", { name: "Software Factory" })).toBeNull();
    expect(container.textContent).toBe("");
    // Must not fetch metrics or orders when turned off.
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/api/factory/metrics"), expect.anything());
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/api/factory/orders"), expect.anything());
  });

  it("allows disabling Software Factory from FactoryOfficeCard with confirmation", async () => {
    let disabled = false;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) {
        return jsonResponse(disabled ? { ...READY_FACTORY, status: "UNPROVISIONED", departmentId: null, employeeId: null, headcount: 0 } : READY_FACTORY);
      }
      if (url.endsWith("/api/factory/disable") && init?.method === "POST") {
        disabled = true;
        return jsonResponse({ ...READY_FACTORY, status: "UNPROVISIONED", departmentId: null, employeeId: null, headcount: 0 });
      }
      if (url.endsWith("/api/factory/metrics")) return jsonResponse(null, 404);
      if (url.endsWith("/api/factory/orders")) return jsonResponse([]);
      return jsonResponse({});
    });

    wrap(<FactoryOfficeCard go={vi.fn()} />);
    await waitFor(() => expect(screen.getByRole("button", { name: "Disable Factory" })).toBeTruthy());
    fireEvent.click(screen.getByRole("button", { name: "Disable Factory" }));
    fireEvent.click(await screen.findByRole("button", { name: "Confirm disable" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/factory/disable"), expect.objectContaining({ method: "POST" })));
    await waitFor(() => expect(screen.queryByRole("heading", { name: "Software Factory" })).toBeNull());
  });

  it("renders FactoryGovernancePanel as a compact opt-in card when UNPROVISIONED and enables via POST /api/factory/provision", async () => {
    let enabled = false;
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) {
        return jsonResponse(
          enabled
            ? { ...READY_FACTORY, status: "SETUP_REQUIRED", employeeId: null, headcount: 0 }
            : { ...READY_FACTORY, status: "UNPROVISIONED", departmentId: null, employeeId: null, headcount: 0 },
        );
      }
      if (url.endsWith("/api/factory/provision") && init?.method === "POST") {
        enabled = true;
        return jsonResponse({ created: true, positionId: "pos-1" });
      }
      if (url.endsWith("/api/factory/bindings")) return jsonResponse([]);
      if (url.endsWith("/api/factory/capabilities")) return jsonResponse([]);
      if (url.endsWith("/api/factory/pipelines")) return jsonResponse([]);
      if (url.endsWith("/api/factory/databases")) return jsonResponse([]);
      if (url.endsWith("/api/company/access")) return jsonResponse({ repositories: [] });
      return jsonResponse({});
    });

    wrap(<FactoryGovernancePanel />);
    await waitFor(() => expect(screen.getByRole("heading", { name: "Software Factory (Optional)" })).toBeTruthy());
    expect(screen.getByText("Off")).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining("/api/factory/bindings"), expect.anything());

    fireEvent.click(screen.getByRole("button", { name: "Enable Software Factory" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/factory/provision"), expect.objectContaining({ method: "POST" })));
    await waitFor(() => expect(screen.getByRole("heading", { name: /Software Factory Bindings, Databases, Pipelines/ })).toBeTruthy());
  });

  it("renders FactoryGovernancePanel cleanly even when empty with binding, database & pipeline creation triggers", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse(READY_FACTORY);
      if (url.endsWith("/api/factory/bindings")) return jsonResponse([]);
      if (url.endsWith("/api/factory/capabilities")) return jsonResponse([]);
      if (url.endsWith("/api/factory/pipelines")) return jsonResponse([]);
      if (url.endsWith("/api/factory/databases")) return jsonResponse([]);
      if (url.endsWith("/api/company/access")) return jsonResponse({ repositories: [] });
      return jsonResponse({});
    });

    wrap(<FactoryGovernancePanel />);
    await waitFor(() => expect(screen.getByRole("heading", { name: /Software Factory Bindings, Databases, Pipelines/ })).toBeTruthy());
    expect(screen.getByRole("button", { name: "New binding" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Register database" })).toBeTruthy();
    expect(screen.getByRole("button", { name: "Register pipeline" })).toBeTruthy();
    expect(screen.getByText(/^No deployment pipelines registered yet\./)).toBeTruthy();
  });

  it("says that no release goes through a pipeline where nothing on the installation deploys", async () => {
    const closedTargets: FactoryReadinessView["closedTargets"] = [{ target: "STAGING_VERIFIED", by: "installation" }, { target: "PRODUCTION_VERIFIED", by: "installation" }];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse({ ...READY_FACTORY, supportedTargets: ["LOCAL_VERIFIED", "PR_VERIFIED"], closedTargets });
      if (url.endsWith("/api/company/access")) return jsonResponse({ repositories: [] });
      return jsonResponse(/\/api\/factory\/(bindings|capabilities|pipelines|databases)$/.test(url) ? [] : {});
    });

    wrap(<FactoryGovernancePanel />);
    expect(await screen.findByText("Nothing on this installation deploys: a pipeline can be registered here, and no release goes through it. No work can be brought to Staging Verified or Production Verified.")).toBeTruthy();
    expect(screen.queryByText(/^No deployment pipelines registered yet\./)).toBeNull();
  });

  it("renders FactoryGovernancePanel capability registry, pipelines & DB attestation", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse(READY_FACTORY);
      if (url.endsWith("/api/factory/capabilities")) {
        return jsonResponse([
          {
            id: "cap-1",
            capabilityKey: "pg.quotes.reader",
            version: "1.0.0",
            kind: "adapter",
            transport: "postgres-wire",
            semanticContract: "orbit.state.read",
            scope: "project",
            digest: "1".repeat(64),
            policyVerdict: "requires_consent",
            state: "validated",
            revokedReason: null,
            conformanceWitness: { passed: true },
            createdAt: "2026-12-15T16:00:00.000Z",
            updatedAt: "2026-12-15T16:00:00.000Z",
          },
        ]);
      }
      if (url.endsWith("/api/factory/pipelines")) {
        return jsonResponse([
          {
            id: "pipe-1",
            name: "GHA Staging",
            provider: "github_actions",
            repositoryRef: "github:acme/app",
            workflowKey: "staging.yml",
            workflowRevision: "abcdef123456",
            environment: "staging",
            targetKey: "staging:app",
            verifiesPinnedInput: true,
            lastVerifiedRevision: "112233445566",
            lastVerifiedArtifactDigest: "2".repeat(64),
          },
        ]);
      }
      if (url.endsWith("/api/factory/databases")) {
        return jsonResponse([
          {
            id: "db-1",
            name: "Freight DB",
            engine: "postgresql",
            environment: "staging",
            host: "127.0.0.1",
            port: 5432,
            databaseName: "freight",
            tlsMode: "require",
            allowProviderExport: false,
            lastAttestation: { passed: true, effectiveRole: "fq_reader", rejectionReasons: [], attestedAt: "2026-12-15T16:00:00.000Z" },
          },
        ]);
      }
      if (url.endsWith("/api/factory/bindings")) return jsonResponse([projectBinding()]);
      if (url.endsWith("/api/company/access")) return jsonResponse({ repositories: [registeredRepository()] });
      return jsonResponse({});
    });

    wrap(<FactoryGovernancePanel />);
    await waitFor(() => expect(screen.getByText("pg.quotes.reader@1.0.0")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Activate" })).toBeTruthy();
    expect(screen.getByText("GHA Staging")).toBeTruthy();
    expect(screen.getByText(/Passed \(fq_reader\)/)).toBeTruthy();
    // The project, by its repository's name: read with the company's own list.
    expect(within(screen.getByRole("listitem", { name: "Tools" })).getByText("acme/tools")).toBeTruthy();
  });

  it("collapses a large patch of a connector's pull request on ApprovalCard and shows the verified candidate's proof", async () => {
    const prApproval: ApprovalView = {
      id: "apr-pr-1",
      action: "connector.write",
      environment: "development",
      fingerprint: "a".repeat(64),
      params: {
        connector: "github",
        operation: "pull_request",
        target: "github:cuongngoht/Coffee:feat/pricing->main",
        verifiedCandidateTree: "d729977594745027e8649e3c7cda37aa64adb793",
        verificationSummary: "PASS (20 passed / 0 failed / 0 skipped)",
        patch: "diff --git a/a.ts b/a.ts\n+++ b/a.ts\n+export const x = 1;\n".repeat(40),
      },
      summary: "Open pull request on GitHub cuongngoht/Coffee",
      state: "pending",
      requestedAt: "2026-12-16T10:00:00.000Z",
      requestedBy: "agent:employee:emp-sf",
      requestedByType: "agent",
      agentId: "emp-sf",
      workspaceId: null,
      runId: null,
      decisionId: null,
      expiresAt: "2026-12-17T10:00:00.000Z",
      decidedBy: null,
      decidedAt: null,
      consumedAt: null,
      outcome: null,
      result: null,
      change: { files: 1, insertions: 1, deletions: 0, commits: 1, diffstat: "a.ts | 1 +" },
    };

    wrap(<ApprovalCard approval={prApproval} onChanged={vi.fn()} />);
    expect(screen.getByText("Verified by Orbit Web before it was proposed")).toBeTruthy();
    expect(screen.getByText(/d72997759474/i)).toBeTruthy();
    expect(screen.getByText(/^The change itself \(\d+ KiB, 120 lines\)$/)).toBeTruthy();
    // Ensure raw patch is NOT dumped as a params table row
    expect(screen.queryByRole("cell", { name: "patch" })).toBeNull();
  });

  it.each([
    [false, "Every pull request waits for you"],
    [true, "A verified pull request may go without asking you"],
  ])("renders Software Factory Default Orbit Profile: full access auto-approved, and whether a verified pull request may go without its owner (%s)", async (automaticPullRequests, says) => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse(READY_FACTORY);
      if (url.endsWith("/api/factory/bindings")) return jsonResponse([]);
      if (url.endsWith("/api/factory/capabilities")) return jsonResponse([]);
      if (url.endsWith("/api/factory/pipelines")) return jsonResponse([]);
      if (url.endsWith("/api/factory/databases")) return jsonResponse([]);
      if (url.endsWith("/api/company/access")) return jsonResponse({ repositories: [] });
      if (url.endsWith("/api/factory/engine")) {
        return jsonResponse({
          installed: true,
          version: "0.6.0",
          commit: "a971a120",
          digest: "b".repeat(64),
          fileCount: 1350,
          manifestPresent: true,
          manifestValid: true,
          manifestError: null,
          hooksExcluded: true,
          cliScripts: ["architecture.mjs", "qa-plan.mjs", "orbit.mjs"],
          skills: ["orbit-develop", "orbit-engineer"],
          agents: ["orbit-engineering-agent.md"],
          defaults: {
            scope: "software_factory_only",
            autoApproveShippedPlugin: true,
            fullOrbitPluginAccess: true,
            automaticPullRequests,
            protectedBoundariesPreserved: true,
          },
          consent: {
            approved: true,
            autoApproved: true,
            approvedDigest: "b".repeat(64),
            matchesInstalled: true,
            decidedBy: "system:factory-defaults",
            decidedAt: null,
            revokedAt: null,
            reason: "Auto-approved by Software Factory default Orbit Plugin configuration.",
          },
          commands: [],
        });
      }
      return jsonResponse({}, 404);
    });

    wrap(<FactoryGovernancePanel />);
    expect(await screen.findByText(/Software Factory Default Orbit Profile/i)).toBeTruthy();
    expect(screen.getByText(/Auto-approved \(Full Access\)/i)).toBeTruthy();
    expect(screen.getByText(says)).toBeTruthy();
    expect(screen.getByText(/3 CLIs · 2 skills · 1 agents/i)).toBeTruthy();
  });

  it("auto-fits storage on a 20 GiB host, lets the owner pick Lightweight, and disables oversized presets inline", async () => {
    const constrainedSummary: ResourceSummary = {
      capacity: {
        source: "detected",
        total: { cpuMillis: 8000, memoryMiB: 32018, storageMiB: 20416 },
        headroom: { cpuMillis: 3300, memoryMiB: 7544, storageMiB: 2042 },
        usable: { cpuMillis: 4700, memoryMiB: 24474, storageMiB: 18374 },
        storage: { mechanism: "xfs-loop-pool", perArea: "HARD_ENFORCED", hostProtection: "HARD_ENFORCED", evidence: "xfs", probedAt: "2026-12-16T00:00:00Z" },
        checkedAt: "2026-12-16T00:00:00Z",
      },
      budget: {
        cpuMillis: 4700,
        memoryMiB: 24474,
        storageMiB: 18374,
        maxConcurrent: 4,
        perEmployee: { cpuMillis: 4700, memoryMiB: 24474, deskStorageMiB: 9187, scratchStorageMiB: 9187, cacheStorageMiB: 4593 },
        authorized: {
          cpuMillis: 4700,
          memoryMiB: 24474,
          storageMiB: 18374,
          maxConcurrent: 4,
          perEmployee: { cpuMillis: 4700, memoryMiB: 24474, deskStorageMiB: 9187, scratchStorageMiB: 9187, cacheStorageMiB: 4593 },
          source: "capacity",
        },
        version: 1,
        updatedAt: "2026-12-16T00:00:00Z",
      },
      reserved: { cpuMillis: 0, memoryMiB: 0, scratchMiB: 0 },
      available: { cpuMillis: 4700, memoryMiB: 24474 },
      running: 0,
      waiting: 0,
      unschedulable: 0,
      storage: {
        budgetMiB: 18374,
        committedMiB: 0,
        usedMiB: 0,
        byCategory: {
          desk: { committedMiB: 0, usedMiB: 0 },
          cache: { committedMiB: 0, usedMiB: 0 },
          team: { committedMiB: 0, usedMiB: 0 },
          scratch: { committedMiB: 0, usedMiB: 0 },
          artifacts: { committedMiB: 0, usedMiB: 0 },
          research: { committedMiB: 0, usedMiB: 0 },
          logs: { committedMiB: 0, usedMiB: 0 },
          repositories: { committedMiB: 0, usedMiB: 0 },
        },
        measuredAt: "2026-12-16T00:00:00Z",
      },
      modelPlane: [{ runtime: "agy", cpuMillis: 500, memoryMiB: 1024 }],
      observed: { runs: 0, memoryCurrentMiB: null, memoryPeakMiB: null, cpuSeconds: null, sampledAt: null },
      asOf: "2026-12-16T00:00:00Z",
    };

    const setupReadiness: FactoryReadinessView = {
      ...READY_FACTORY,
      status: "SETUP_REQUIRED",
      headcount: 0,
      employeeId: null,
      employeeName: null,
      employeeVersion: null,
      employment: null,
      appointmentId: null,
      appointmentState: null,
      slotRevision: null,
      sandboxState: null,
      runtime: null,
      connectionId: null,
      model: null,
      effort: null,
      resources: null,
      consentGranted: false,
      blockers: [],
    };

    let postedBody: Record<string, unknown> | null = null;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/office/resources")) return jsonResponse(constrainedSummary);
      if (url.endsWith("/api/factory/engine")) return jsonResponse(null, 404);
      if (url.endsWith("/api/connections")) {
        return jsonResponse({
          installations: [],
          methods: [],
          canHire: true,
          activation: { ready: true, reason: null, uses: { chat: true, research: true, employee: true }, where: "" },
          asOf: "2026-12-16T05:00:00.000Z",
          connections: [
            {
              id: "conn-agy-1",
              runtime: "agy",
              label: "Google Antigravity subscription",
              isDefault: true,
              method: "subscription",
              auth: "connected",
              reason: null,
              reasonCode: null,
              identity: "owner@example.com",
              checkedAt: "2026-12-16T05:00:00.000Z",
              catalog: {
                source: "account",
                models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", description: null, efforts: [], autoMode: true }],
                recommended: "gemini-4-neon",
                checkedAt: "2026-12-16T05:00:00.000Z",
              },
              capabilities: { start: "yes", stream: "yes", cancel: "yes", resume: "yes", usage: "unknown", webSearch: "yes", toolPlaneSplit: "yes", pluginObservation: "unknown" },
              terminalCommand: null,
              signInHere: true,
              plugins: null,
              employees: 0,
              uses: {
                chat: { ready: true, reason: null, reasonCode: null },
                research: { ready: true, reason: null, reasonCode: null },
                employee: { ready: true, reason: null, reasonCode: null },
              },
              employeeReady: { ready: true, reason: null, reasonCode: null },
              version: 1,
              createdAt: "2026-12-16T05:00:00.000Z",
            },
          ],
        });
      }
      if (url.endsWith("/api/factory/engineer") && init?.method === "POST") {
        postedBody = JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>;
        return jsonResponse(READY_FACTORY, 201);
      }
      return jsonResponse({});
    });

    const onSaved = vi.fn();
    wrap(<FactorySetupDialog open={true} readiness={setupReadiness} onClose={vi.fn()} onSaved={onSaved} />);

    // Auto-fit card is present and selected by default; Developer & Build/Test are disabled with host limit explanation.
    const autoFitRadio = await screen.findByRole("radio", { name: /Auto-fit for host/i });
    expect(autoFitRadio.getAttribute("aria-checked")).toBe("true");
    const devRadio = screen.getByRole("radio", { name: /Developer/i }) as HTMLButtonElement;
    expect(devRadio.disabled).toBe(true);
    expect(screen.getAllByText(/Exceeds host limit/i).length).toBeGreaterThanOrEqual(2);

    // Owner switches to Lightweight and submits -> sends exact Lightweight storage (400 / 500 / 100 MiB).
    const lightRadio = screen.getByRole("radio", { name: /Lightweight/i }) as HTMLButtonElement;
    expect(lightRadio.disabled).toBe(false);
    fireEvent.click(lightRadio);
    expect(lightRadio.getAttribute("aria-checked")).toBe("true");

    fireEvent.click(screen.getByRole("button", { name: "Set up Engineer" }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(postedBody).toBeTruthy();
    const sentResources = (postedBody as unknown as { resources?: Record<string, unknown> }).resources;
    expect(sentResources).toMatchObject({
      presetId: "lightweight",
      deskStorageMiB: 400,
      scratchStorageMiB: 500,
      cacheStorageMiB: 100,
    });
  });

  it("auto-selects a single Project Binding and forwards cited sourceRecordIds unless unchecked", async () => {
    const singleBinding = projectBinding({ baseBranches: ["main"], environments: ["local"], requiredWorkflows: [requiredWorkflow()] }, { id: "bind-1", name: "Coffee" });
    const acceptedReq: FactoryRequirementView = {
      id: "req-100",
      state: "accepted",
      version: 2,
      revisionId: "rev-100",
      revisionNo: 1,
      digest: "d".repeat(64),
      current: {
        id: "rev-100",
        requirementId: "req-100",
        revisionNo: 1,
        formatRevision: 1,
        digest: "d".repeat(64),
        state: "accepted",
        sourceKind: "ceo_research",
        conversationId: "conv-1",
        proposalId: null,
        sourceMissionIds: ["mis-1"],
        sourceRecordIds: ["rec-1", "rec-2"],
        handoffHashes: [],
        fileHashes: [],
        objective: "Implement Phase 0 fixes",
        functionalRequirements: [],
        nonFunctionalRequirements: [],
        acceptanceCriteria: [{ id: "AC-1", description: "Verified" }],
        constraints: [],
        exclusions: [],
        risks: [],
        deliverables: [{ name: "delivery-report.md", required: true }],
        projectBindingId: "bind-1",
        acceptedBy: "owner",
        acceptedAt: "2026-12-18T00:00:00.000Z",
        createdBy: "owner",
        createdAt: "2026-12-18T00:00:00.000Z",
      },
      createdAt: "2026-12-18T00:00:00.000Z",
      updatedAt: "2026-12-18T00:00:00.000Z",
    };

    const draftPayloads: Record<string, unknown>[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse(READY_FACTORY);
      if (url.endsWith("/api/factory/bindings")) return jsonResponse([singleBinding]);
      if (url.endsWith("/api/factory/requirements") && init?.method === "POST") {
        draftPayloads.push(JSON.parse(String(init.body ?? "{}")) as Record<string, unknown>);
        return jsonResponse({ ...acceptedReq, state: "draft", version: 1 }, 201);
      }
      if (url.endsWith("/api/factory/requirements/req-100/accept")) return jsonResponse(acceptedReq);
      return jsonResponse({});
    });

    wrap(
      <FactoryTransferDialog
        open={true}
        onClose={vi.fn()}
        conversationId="conv-1"
        initialObjective="Implement Phase 0 fixes"
        sourceMissionIds={["mis-1"]}
        sourceRecordIds={["rec-1", "rec-2"]}
      />,
    );

    const select = (await screen.findByRole("combobox")) as HTMLSelectElement;
    await waitFor(() => expect(select.value).toBe("bind-1"));
    const recordCheckbox = screen.getByRole("checkbox", { name: /Link 2 cited accepted record/i }) as HTMLInputElement;
    expect(recordCheckbox.checked).toBe(true);

    fireEvent.click(screen.getByRole("button", { name: "Accept Requirement" }));
    await waitFor(() => expect(draftPayloads.length).toBe(1));
    expect(draftPayloads[0]?.projectBindingId).toBe("bind-1");
    expect(draftPayloads[0]?.sourceRecordIds).toEqual(["rec-1", "rec-2"]);
    expect(draftPayloads[0]?.sourceMissionIds).toEqual(["mis-1"]);
  });

  it("a mission's work order: what was verified, its pull request where its own part says it stands, and nothing for a mission of another kind", async () => {
    const delivered: FactoryOrderView = {
      ...SAMPLE_ORDER,
      deliveryTarget: "PR_VERIFIED",
      stage: "PR_AND_CI",
      deliveryReview: deliveryReview({ orderId: "ord-1", pullRequest: pullRequest({ status: "opened", state: "open", number: 99, url: "https://github.com/acme/tools/pull/99", branchOut: true, may: [] }) }),
    };
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/orders?mission=msn-1")) return jsonResponse([delivered]);
      return jsonResponse([]);
    });
    const { unmount } = wrap(<OfMission missionId="msn-1" />);
    expect(await screen.findByText(/Software Factory Delivery & Review Evidence/i)).toBeTruthy();
    expect(screen.getByText(/435 passed · 0 failed · 0 skipped/i)).toBeTruthy();
    for (const id of ["AC-1", "AC-2"]) expect(screen.getByText(id)).toBeTruthy();
    expect(screen.getByText(/\$ npm run build \(apps\/api\)/)).toBeTruthy();
    expect(screen.getByText(/\$ npm test \(apps\/api\)/)).toBeTruthy();
    const pull = screen.getByRole("region", { name: "Pull request" });
    expect(within(pull).getByRole("link", { name: "Open #99 in GitHub" }).getAttribute("href")).toBe("https://github.com/acme/tools/pull/99");
    expect(within(pull).getByText("acme/tools · orbit/totals onto main")).toBeTruthy();
    unmount();

    const ordinary = wrap(<OfMission missionId="msn-ordinary" />);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("/api/factory/orders?mission=msn-ordinary"), expect.anything()));
    await waitFor(() => expect(ordinary.container.textContent).toBe(""));
  });

  it("a work order that could not be read is said to be that -- never shown as a mission without one", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async () => jsonResponse({ error: { code: "unavailable", message: "The database is restarting." } }, 503));
    wrap(<OfMission missionId="msn-1" />);
    expect(await screen.findByText(/The database is restarting/)).toBeTruthy();
  });

  it("what the owner is told of approvals before a transfer is what the project and this installation let", async () => {
    let installationLets = true;
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse(READY_FACTORY);
      if (url.endsWith("/api/factory/bindings")) return jsonResponse([projectBinding({ automaticPullRequests: true })]);
      if (url.endsWith("/api/factory/engine")) return jsonResponse({ defaults: { automaticPullRequests: installationLets } });
      if (url.endsWith("/api/factory/requirements")) return jsonResponse({ ...ACCEPTED, state: "draft", version: 1 }, 201);
      if (url.endsWith(`/api/factory/requirements/${ACCEPTED.id}/accept`)) return jsonResponse(ACCEPTED);
      return jsonResponse({});
    });
    // Accepted, and the target chosen: what waits for the owner is read before anything is transferred.
    const preview = async (): Promise<ReturnType<typeof wrap>> => {
      const shown = wrap(<FactoryTransferDialog open={true} onClose={vi.fn()} initialObjective="Sum totals once" />);
      await waitFor(() => expect((screen.getByRole("combobox") as HTMLSelectElement).value).toBe(projectBinding().id));
      fireEvent.click(screen.getByRole("button", { name: "Accept Requirement" }));
      await screen.findByText(ACCEPTED.digest);
      fireEvent.click(screen.getByRole("radio", { name: /PR_VERIFIED/ }));
      return shown;
    };
    const first = await preview();
    expect(await screen.findByText(/goes without asking you once the change is verified, where the policy lets it and it touches nothing Tools holds apart/)).toBeTruthy();
    first.unmount();
    installationLets = false;
    await preview();
    expect(await screen.findByText("Its pull request waits for your approval.")).toBeTruthy();
  });

  it("the projects could not be read before a transfer: that is said, and none is claimed not to exist", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
      const url = String(input);
      if (url.endsWith("/api/factory/readiness")) return jsonResponse(READY_FACTORY);
      if (url.endsWith("/api/factory/bindings")) return jsonResponse({ error: { code: "unavailable", message: "The database is restarting." } }, 503);
      return jsonResponse({});
    });
    wrap(<FactoryTransferDialog open={true} onClose={vi.fn()} initialObjective="Sum totals once" />);
    expect(await screen.findByText(/The database is restarting/)).toBeTruthy();
  });
});
