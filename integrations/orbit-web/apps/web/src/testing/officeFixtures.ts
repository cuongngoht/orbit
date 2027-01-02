// What the API answers about the virtual office, AI connections and resources, for the web app's tests. Ids are UUIDs,
// as the contract's validators require them.
import {
  DEFAULT_PRESETS,
  NOTICE_KINDS,
  isWaitingWorkLabel,
  needsOwnerAttention,
  type AiConnectionsView,
  type AppointmentSummary,
  type AppointmentView,
  type AssignmentView,
  type ClarificationView,
  type DataShareView,
  type DelegationGrantView,
  type Department,
  type EmployeeCard,
  type EmployeeDetail,
  type EmployeeRepositories,
  type ExecutionProfile,
  type HandoffView,
  type HeldNewWork,
  type Inbox,
  type InboxItem,
  type ManagedRepository,
  type MissionDetail,
  type MissionList,
  type MissionSummary,
  type MissionTargetPreview,
  type OccurrenceView,
  type Office,
  type OfficeOperations,
  type OperationalStatus,
  type OperationsCounts,
  type WorkLabel,
  type PendingReview,
  type PendingReviews,
  type ResourcePreset,
  type ResourceProfile,
  type ResourceSummary,
  type Roster,
  type RunView,
  type RuntimeCapabilities,
  type RuntimeConnection,
  type ScheduleView,
} from "@orbit-web/contracts";

export const AS_OF = "2026-11-21T09:00:00.000Z";
export const DEPT_ACCOUNTING = "d1000000-0000-4000-8000-000000000001";
export const DEPT_LEGAL = "d1000000-0000-4000-8000-000000000002";
export const EMP_ANA = "e1000000-0000-4000-8000-000000000001";
export const EMP_BAO = "e1000000-0000-4000-8000-000000000002";
export const CONN_CLAUDE = "c1000000-0000-4000-8000-000000000001";
export const CONN_CLAUDE_KEY = "c1000000-0000-4000-8000-000000000003";
export const CONN_CODEX = "c1000000-0000-4000-8000-000000000002";
export const MISSION_ID = "a1000000-0000-4000-8000-000000000001";
export const HELD_MISSION_ID = "a1000000-0000-4000-8000-000000000002";
export const ASSIGNMENT_ID = "b1000000-0000-4000-8000-000000000001";
export const SCHEDULE_ID = "f1000000-0000-4000-8000-000000000001";
export const PLUGIN_DIGEST = "9".repeat(64);
export const HANDOFF_DIGEST = "ab".repeat(32);
export const HANDOFF_DIGEST_1 = "cd".repeat(32);

export const department = (over: Partial<Department> = {}): Department => ({ id: DEPT_ACCOUNTING, name: "Accounting", position: 0, archived: false, version: 1, systemKind: null, members: 1, manager: null, defaults: {}, responsibilities: "", ...over });

export const execution = (over: Partial<ExecutionProfile> = {}): ExecutionProfile => ({ runtime: "claude", connectionId: CONN_CLAUDE, model: "sonnet", effort: "medium", webSearch: false, orbitPlugin: false, ...over });

export const RUN_ID = "c2000000-0000-4000-8000-000000000001";

// The operational status a 0.8.1-style work label stands for, as the API derives the label from it (a fixture that names
// only a label gets the status the label is the short word of; one that names `operational` keeps it).
export function operationalFor(label: WorkLabel, since: string = AS_OF): OperationalStatus {
  const base = { part: false, queue: { claimable: 0, gated: 0 } };
  const wait = (reason: NonNullable<OperationalStatus["waiting"]>["reason"], responsible: NonNullable<OperationalStatus["waiting"]>["responsible"]): OperationalStatus => ({ ...base, state: "waiting", activity: null, waiting: { reason, responsible, since, detail: null } });
  switch (label) {
    case "working":
      return { ...base, state: "executing", activity: { kind: "work", runId: RUN_ID, since }, waiting: null };
    case "ready":
      return { ...base, state: "available", activity: null, waiting: null };
    case "not_ready":
      return { ...base, state: "not_ready", activity: null, waiting: null };
    case "waiting_review":
      return wait("owner_acceptance", { kind: "owner", decisionId: null });
    case "waiting_info":
      return wait("information_owner", { kind: "owner", decisionId: null });
    case "waiting_resources":
      return wait("queued_admission", { kind: "capacity", code: null });
    case "waiting_team":
      return wait("subordinates", { kind: "team", employees: [] });
    case "paused":
      return wait("paused", { kind: "owner", decisionId: null });
    case "cancelling":
      return wait("cancelling", { kind: "orbit" });
    case "reconciling":
      return wait("recovering", { kind: "orbit" });
  }
}

export function employeeCard(over: Partial<EmployeeCard> = {}): EmployeeCard {
  const label = over.workLabel ?? "ready";
  return {
    operational: over.operational ?? { ...operationalFor(label, over.holding?.since ?? AS_OF), queue: { claimable: over.queued ?? 0, gated: 0 } },
    id: EMP_ANA,
    name: "Ana",
    title: "Accountant",
    kind: "permanent",
    departmentId: DEPT_ACCOUNTING,
    managerId: null,
    employment: "active",
    availability: "available",
    workLabel: "ready",
    notReadyReason: null,
    holding: null,
    queued: 0,
    execution: execution(),
    connectionWarning: null,
    expiresAt: null,
    role: null,
    version: 4,
    updatedAt: "2026-11-21T08:30:00.000Z",
    ...over,
  };
}

// Bao works on a quarterly report, with one more piece of work queued behind it.
export const busyBao = (over: Partial<EmployeeCard> = {}): EmployeeCard =>
  employeeCard({
    id: EMP_BAO,
    name: "Bao",
    title: "Legal analyst",
    departmentId: DEPT_LEGAL,
    availability: "busy",
    workLabel: "working",
    holding: { assignmentId: "b1000000-0000-4000-8000-000000000009", missionId: HELD_MISSION_ID, title: "Quarterly contracts review", state: "RUNNING", since: "2026-11-21T07:00:00.000Z" },
    queued: 1,
    ...over,
  });

export function roster(over: Partial<Roster> = {}): Roster {
  const employees = over.employees ?? [employeeCard(), busyBao()];
  const working = employees.filter((e) => e.workLabel === "working").length;
  const waiting = employees.filter((e) => isWaitingWorkLabel(e.workLabel)).length;
  const ready = employees.filter((e) => e.workLabel === "ready").length;
  const notReady = employees.filter((e) => e.workLabel === "not_ready").length;
  const queued = employees.reduce((n, e) => n + e.queued, 0);
  const defaultCounts = {
    employees: employees.length,
    ready,
    busy: working + waiting,
    working,
    waiting,
    notReady,
    queued,
    inbox: 2,
    reviews: 1,
    clarifications: 1,
    otherInbox: 0,
  };
  return {
    office: { id: "0ff1ce00-0000-4000-8000-000000000001", name: "Octo office", version: 7, createdAt: "2026-11-20T00:00:00.000Z", defaults: {}, deletion: null },
    ceo: null,
    departments: [department(), department({ id: DEPT_LEGAL, name: "Legal", position: 1 })],
    employees,
    nextCursor: null,
    version: 7,
    asOf: AS_OF,
    counts: over.counts ?? defaultCounts,
    ...over,
  };
}

// Counts of one scope, as the API counts them from the cards' operational status (each employee in exactly one state).
export function operationsCountsOf(cards: EmployeeCard[]): OperationsCounts {
  const by = (state: OperationalStatus["state"]): number => cards.filter((e) => e.operational.state === state).length;
  const waitingFor = { owner: 0, employee: 0, team: 0, capacity: 0, orbit: 0 };
  for (const e of cards) if (e.operational.waiting !== null) waitingFor[e.operational.waiting.responsible.kind] += 1;
  return {
    employees: cards.length,
    executing: by("executing"),
    waiting: by("waiting"),
    available: by("available"),
    notReady: by("not_ready"),
    waitingFor,
    attention: cards.filter(needsOwnerAttention).length,
    heldAssignments: cards.filter((e) => e.holding !== null).length,
    queuedAssignments: cards.reduce((n, e) => n + e.queued, 0),
    openMissions: new Set(cards.flatMap((e) => (e.holding !== null && !e.operational.part ? [e.holding.missionId] : []))).size,
  };
}

// The Overview's one read (GET /api/office/operations): every employee with the company's and each department's counts.
export function officeOperations(over: Partial<OfficeOperations> = {}): OfficeOperations {
  const employees = over.employees ?? [employeeCard(), busyBao()];
  const departments = over.departments ?? [department(), department({ id: DEPT_LEGAL, name: "Legal", position: 1 })].map((d) => ({ ...d, counts: operationsCountsOf(employees.filter((e) => e.departmentId === d.id)) }));
  return {
    office: { id: "0ff1ce00-0000-4000-8000-000000000001", name: "Octo office", version: 7, createdAt: "2026-11-20T00:00:00.000Z", defaults: {}, deletion: null },
    ceo: null,
    departments,
    employees,
    nextCursor: null,
    counts: { ...operationsCountsOf(employees), decisions: 2, reviews: 1, clarifications: 1, otherDecisions: 0, notices: 0, unassigned: operationsCountsOf(employees.filter((e) => e.departmentId === null)) },
    version: 7,
    asOf: AS_OF,
    ...over,
  };
}

// An account with no office yet.
export const notSetUp = (): Roster => roster({ office: null, departments: [], employees: [], counts: { employees: 0, ready: 0, busy: 0, working: 0, waiting: 0, notReady: 0, queued: 0, inbox: 0, reviews: 0, clarifications: 0, otherInbox: 0 } });

export const capabilities = (over: Partial<RuntimeCapabilities> = {}): RuntimeCapabilities => ({ start: "yes", stream: "yes", cancel: "yes", resume: "yes", usage: "yes", webSearch: "yes", toolPlaneSplit: "yes", pluginObservation: "yes", ...over });

type Made = Omit<RuntimeConnection, "employeeReady" | "uses">;

// What the server says of a connection's readiness for employees (employee-runtimes.ts employeeReadiness), for a fixture
// that does not say it itself: connected, read from the account, with a model, its model plane held to Orbit's tools.
function readinessOf(c: Made): RuntimeConnection["employeeReady"] {
  if (c.auth !== "connected") return { ready: false, reason: `not connected (${c.reason ?? "its CLI says it is not signed in"})`, reasonCode: "not_connected" };
  if (c.catalog.source !== "account") return { ready: false, reason: "its models were not read from the account", reasonCode: "catalog_not_from_account" };
  if (c.catalog.models.length === 0) return { ready: false, reason: "its account offers no model", reasonCode: "no_models" };
  if (c.capabilities.toolPlaneSplit !== "yes") return { ready: false, reason: `its model plane is not held to Orbit's tools (Run without local tools: ${c.capabilities.toolPlaneSplit})`, reasonCode: "not_held" };
  return { ready: true, reason: null, reasonCode: null };
}

// What the server says a connection can be used for (modules/connections/uses.ts), for a fixture that does not say it.
function usesOf(c: Made, employee: RuntimeConnection["employeeReady"]): RuntimeConnection["uses"] {
  const ready = { ready: true, reason: null, reasonCode: null };
  const notConnected = { ready: false, reason: `not connected (${c.reason ?? "its CLI says it is not signed in"})`, reasonCode: "not_connected" as const };
  const chat = c.auth !== "connected" ? notConnected : c.catalog.models.length === 0 ? { ready: false, reason: "its CLI listed no model", reasonCode: "no_models" as const } : ready;
  const research = c.runtime === "codex" ? { ready: false, reason: "Research runs on Claude Code or Google Antigravity.", reasonCode: "runtime_not_supported" as const } : c.runtime === "claude" && !c.isDefault ? { ready: false, reason: "Research runs on the account's default Claude Code connection.", reasonCode: "not_default" as const } : c.auth !== "connected" ? notConnected : ready;
  return { chat, research, employee };
}

// A Claude Code subscription connection, connected, with its account's catalog and the Orbit plugin approved for employees.
export function connection(over: Partial<RuntimeConnection> = {}): RuntimeConnection {
  const made: Made = {
    id: CONN_CLAUDE,
    runtime: "claude",
    label: "Claude subscription",
    isDefault: true,
    reasonCode: null,
    method: "subscription",
    auth: "connected",
    reason: null,
    identity: "ann@example.com",
    checkedAt: "2026-11-21T08:59:00.000Z",
    catalog: {
      source: "account",
      models: [
        { id: "sonnet", label: "Sonnet 5.5", description: null, efforts: ["low", "medium", "high"], autoMode: true },
        { id: "opus", label: "Opus 5.5", description: null, efforts: ["low", "medium", "high", "max"], autoMode: true },
        { id: "haiku", label: "Haiku 5.5", description: null, efforts: [], autoMode: true },
      ],
      recommended: "sonnet",
      checkedAt: "2026-11-21T08:59:00.000Z",
    },
    capabilities: capabilities(),
    terminalCommand: `docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/connect.js ${CONN_CLAUDE}`,
    signInHere: true,
    plugins: { plugin: "orbit", installed: true, version: "0.6.0", digest: PLUGIN_DIGEST, useCases: { chat: { approved: false, needsConfirmation: false, decidedAt: null }, employee: { approved: true, needsConfirmation: false, decidedAt: "2026-11-21T08:00:00.000Z" } }, revision: 2 },
    employees: 2,
    version: 5,
    createdAt: "2026-11-20T00:00:00.000Z",
    ...over,
  };
  const employeeReady = over.employeeReady ?? readinessOf(made);
  return { ...made, uses: over.uses ?? usesOf(made, employeeReady), employeeReady };
}

// Whether a company can be activated with these connections (uses.ts activationOf).
export function activationOf(connections: readonly RuntimeConnection[]): AiConnectionsView["activation"] {
  const any = (k: "chat" | "research" | "employee") => connections.some((c) => c.uses[k].ready);
  const ready = any("chat") || any("research") || any("employee");
  return {
    ready,
    reason: ready ? null : "Connect an AI CLI first: activating the company needs one AI connection of this account that Orbit Web can use for chat, research or an employee (Settings → AI Connections).",
    uses: { chat: any("chat"), research: any("research"), employee: any("employee") },
    where: "#/?settings=ai-connections",
  };
}

export function connectionsView(over: Partial<AiConnectionsView> = {}): AiConnectionsView {
  return {
    installations: [
      { runtime: "claude", state: "installed", version: "2.1.330", detail: null, checkedAt: "2026-11-21T08:58:00.000Z" },
      { runtime: "codex", state: "not_installed", version: null, detail: "codex was not found on this server's PATH.", checkedAt: "2026-11-21T08:58:00.000Z" },
      { runtime: "agy", state: "installed", version: "1.4.0", detail: null, checkedAt: "2026-11-21T08:58:00.000Z" },
    ],
    connections: [connection()],
    methods: [
      { runtime: "claude", method: "subscription", state: "supported", note: "Signed in by the unmodified Claude Code binary, in a terminal of the server.", source: "https://code.claude.com/docs/en/legal-and-compliance" },
      { runtime: "claude", method: "api_key", state: "supported", note: "Your own Claude Console API key.", source: "https://code.claude.com/docs/en/authentication" },
      { runtime: "claude", method: "cloud", state: "blocked", note: "Bedrock, Vertex and Foundry are not verified here.", source: null },
      { runtime: "codex", method: "subscription", state: "not_verified", note: "Codex's official page could not be read: not verified.", source: null },
      { runtime: "codex", method: "api_key", state: "not_verified", note: "Codex's official page could not be read: not verified.", source: null },
      { runtime: "agy", method: "subscription", state: "supported", note: "Your own Google account, signed in with the unmodified Antigravity CLI's own sign-in from its card. Google's FAQ permits the unmodified agy CLI headless from another harness.", source: "https://antigravity.google/docs/faq" },
      { runtime: "agy", method: "api_key", state: "not_verified", note: "A Gemini API key used through Antigravity from another product: not offered until verified.", source: "https://antigravity.google/terms" },
    ],
    canHire: true,
    asOf: AS_OF,
    ...over,
    activation: over.activation ?? activationOf(over.connections ?? [connection()]),
  };
}

export function resourceSummary(over: Partial<ResourceSummary> = {}): ResourceSummary {
  const ceiling = { cpuMillis: 4000, memoryMiB: 8192, deskStorageMiB: 30720, scratchStorageMiB: 20480, cacheStorageMiB: 10240 };
  return {
    capacity: {
      source: "detected",
      total: { cpuMillis: 8000, memoryMiB: 16384, storageMiB: 204800 },
      headroom: { cpuMillis: 2000, memoryMiB: 4096, storageMiB: 20480 },
      usable: { cpuMillis: 6000, memoryMiB: 12288, storageMiB: 184320 },
      storage: { mechanism: "xfs-loop-pool", perArea: "HARD_ENFORCED", hostProtection: "HARD_ENFORCED", evidence: "An over-quota write was refused by the kernel.", probedAt: AS_OF },
      checkedAt: AS_OF,
    },
    budget: { cpuMillis: 6000, memoryMiB: 12288, storageMiB: 102400, maxConcurrent: 3, perEmployee: ceiling, authorized: { cpuMillis: 6000, memoryMiB: 12288, storageMiB: 184320, maxConcurrent: 4, perEmployee: ceiling }, version: 2, updatedAt: AS_OF },
    reserved: { cpuMillis: 2500, memoryMiB: 5120, scratchMiB: 5120 },
    available: { cpuMillis: 3500, memoryMiB: 7168 },
    storage: {
      budgetMiB: 102400,
      committedMiB: 30720,
      usedMiB: 4096,
      byCategory: {
        desk: { committedMiB: 25600, usedMiB: 2048 },
        cache: { committedMiB: 5120, usedMiB: 1024 },
        team: { committedMiB: 0, usedMiB: 0 },
        scratch: { committedMiB: 5120, usedMiB: 512 },
        artifacts: { committedMiB: 0, usedMiB: 256 },
        research: { committedMiB: 0, usedMiB: 200 },
        logs: { committedMiB: 0, usedMiB: 56 },
        repositories: { committedMiB: 0, usedMiB: 0 },
      },
      measuredAt: AS_OF,
    },
    running: 1,
    waiting: 1,
    unschedulable: 0,
    modelPlane: [{ runtime: "claude", cpuMillis: 500, memoryMiB: 1024 }],
    observed: { runs: 2, memoryCurrentMiB: 1800, memoryPeakMiB: 2600, cpuSeconds: 340, sampledAt: AS_OF },
    asOf: AS_OF,
    ...over,
  };
}

export const presets = (): ResourcePreset[] => DEFAULT_PRESETS.map((p) => ({ ...p, profile: { ...p.profile } }));

export const profile = (over: Partial<ResourceProfile> = {}): ResourceProfile => ({ ...(DEFAULT_PRESETS[0] as ResourcePreset).profile, ...over });

export function runView(over: Partial<RunView> = {}): RunView {
  return {
    id: "71000000-0000-4000-8000-000000000001",
    attemptNo: 1,
    state: "running",
    requested: { model: "opus", effort: "high" },
    resolved: execution({ model: "opus", effort: "high" }),
    observed: { model: "claude-opus-5-5", effort: "unknown", plugins: "unknown", runtimeVersion: "2.1.330", nativeSession: null },
    modelUsage: { costUsd: null, turns: null, durationMs: null },
    sandbox: { provider: "container", state: "attested", shell: true, detail: "Filesystem, process, network and credential scope checked from outside the shell.", checks: [{ name: "sibling attempt canary absent", ok: true, detail: null }], checkedAt: AS_OF },
    resources: {
      requested: { ...profile(), modelPlane: { cpuMillis: 500, memoryMiB: 1024 } },
      applied: { cpuMillis: 1000, memoryMiB: 2048, pidsLimit: 256, readBackAt: AS_OF },
      observed: { cpuQuota: "100000 100000", memoryLimit: null, pidsMax: "256", storage: [{ area: "scratch", level: "HARD_ENFORCED", evidence: "over-quota write refused" }], at: AS_OF },
    },
    usage: { modelPlane: null, toolPlane: { cpuSeconds: 42, memoryCurrentMiB: 900, memoryPeakMiB: 1900, oomKilled: false, pidsPeak: 30, diskUsedMiB: 300, networkBytesIn: null, networkBytesOut: null, sampledAt: AS_OF } },
    waitingReason: null,
    startedAt: "2026-11-21T08:40:00.000Z",
    endedAt: null,
    detail: null,
    wakeReason: "given the work",
    purpose: "work",
    schedulingClass: "NEW_WORK",
    waitingCode: null,
    ...over,
  };
}

export function employeeDetail(over: Partial<EmployeeDetail> = {}): EmployeeDetail {
  const card = employeeCard();
  return {
    ...card,
    profile: { title: card.title, duties: "Books and reconciles.", instructions: "Cite every figure.", skills: ["bookkeeping"], languages: ["English"], knowledge: [], execution: card.execution, handoffStandard: "", reportingRule: "", canDelegate: false, maxAssistants: 0, canHirePermanent: false },
    profileRevision: 2,
    revisions: [
      { revision: 2, note: "Clearer duties", basedOn: 1, createdBy: "Ann Owner", createdAt: "2026-11-21T07:00:00.000Z" },
      { revision: 1, note: "Hired", basedOn: null, createdBy: "Ann Owner", createdAt: "2026-11-20T07:00:00.000Z" },
    ],
    desk: { id: "de5c0000-0000-4000-8000-000000000001", version: 3, files: 12 },
    queue: [],
    history: [],
    sandbox: {
      id: "5b000000-0000-4000-8000-000000000001",
      state: "READY",
      reason: null,
      provider: "container",
      areas: [
        { area: "desk", quotaMiB: 5120, usedMiB: 300, level: "HARD_ENFORCED", evidence: "over-quota write refused" },
        { area: "scratch", quotaMiB: 5120, usedMiB: null, level: "SOFT_MONITORED", evidence: "measured every 30 s" },
      ],
      resourceRevision: 1,
      resources: profile(),
      version: 1,
    },
    resourceRevisions: [{ revision: 1, profile: profile(), note: "At hire", createdBy: "Ann Owner", createdAt: "2026-11-20T07:00:00.000Z" }],
    activeRun: null,
    appointment: null,
    appointments: [],
    delegationGrants: [],
    ...over,
  };
}

export function handoff(over: Partial<HandoffView> = {}): HandoffView {
  return {
    id: "4a000000-0000-4000-8000-000000000002",
    assignmentId: ASSIGNMENT_ID,
    revision: 2,
    digest: HANDOFF_DIGEST,
    summary: "The Q3 report, corrected.",
    status: "submitted",
    artifacts: [{ id: "a7000000-0000-4000-8000-000000000001", name: "q3-report.pdf", kind: "deliverable", mediaType: "application/pdf", size: 2 * 1048576, sha256: "e".repeat(64) }],
    claims: [
      { text: "Revenue was 2,000,000 VND.", sources: [{ label: "S1", sourceId: "s", revisionId: "r", locator: "page 3", excerpt: "Total: 2,000,000" }], supported: true },
      { text: "Costs fell by a tenth.", sources: [], supported: false },
    ],
    answers: null,
    missing: ["summary.xlsx"],
    submittedAt: "2026-11-21T08:50:00.000Z",
    submittedBy: "Ana",
    review: null,
    ...over,
  };
}

export function assignmentView(over: Partial<AssignmentView> = {}): AssignmentView {
  return {
    id: ASSIGNMENT_ID,
    missionId: MISSION_ID,
    title: "Q3 report",
    employeeId: EMP_ANA,
    employeeName: "Ana",
    state: "AWAITING_ACCEPTANCE",
    reason: null,
    waitingOn: null,
    deadline: null,
    version: 9,
    updatedAt: "2026-11-21T08:50:00.000Z",
    parentId: null,
    unitKey: null,
    target: { kind: "employee", departmentId: null, departmentName: null, appointmentId: null, appointmentRevision: null },
    reviewedBy: "owner",
    leadName: null,
    priority: 5,
    planCount: 0,
    questionCount: 0,
    brief: { goal: "Write the Q3 report.", deliverables: [{ name: "q3-report.pdf", required: true }], acceptanceCriteria: ["Totals match the ledger"], dependsOn: [] },
    handoffRevision: 2,
    reworkCount: 1,
    pinned: { profileRevision: 2, departmentId: DEPT_ACCOUNTING, departmentName: "Accounting", execution: execution() },
    lastRun: runView({ state: "succeeded", endedAt: "2026-11-21T08:49:00.000Z" }),
    attempts: 2,
    claimedAt: "2026-11-21T08:00:00.000Z",
    finishedAt: null,
    createdAt: "2026-11-21T08:00:00.000Z",
    actions: ["accept", "request_revision", "cancel"],
    ...over,
  };
}

export function missionDetail(over: Partial<MissionDetail> = {}): MissionDetail {
  const a = assignmentView();
  return {
    id: MISSION_ID,
    title: "Q3 report",
    goal: "Write the Q3 report.",
    state: "open",
    assignment: { id: a.id, missionId: a.missionId, title: a.title, employeeId: a.employeeId, employeeName: a.employeeName, state: a.state, reason: a.reason, waitingOn: a.waitingOn, deadline: a.deadline, version: a.version, updatedAt: a.updatedAt },
    deadline: null,
    nextAction: "Review revision 2",
    scheduleId: null,
    createdAt: "2026-11-21T08:00:00.000Z",
    updatedAt: "2026-11-21T08:50:00.000Z",
    createdBy: "Ann Owner",
    origin: { kind: "person", ref: null, externalRef: null, template: null, causalDepth: 0 },
    target: { kind: "employee", departmentId: null, departmentName: null, appointmentId: null, appointmentRevision: null },
    responsibleNow: [{ assignmentId: a.id, employeeId: null, name: "You", what: "review revision 2", why: "the mission's result was handed in to you" }],
    clarifications: [],
    dataShares: [],
    acceptanceMode: "owner_review",
    acceptanceCriteria: ["Totals match the ledger"],
    deliverables: [{ name: "q3-report.pdf", required: true }],
    workspaceId: null,
    sourceRevisionIds: [],
    repositories: [],
    confined: null,
    planRevision: 1,
    assignments: [a],
    handoffs: [handoff({ id: "4a000000-0000-4000-8000-000000000001", revision: 1, digest: HANDOFF_DIGEST_1, status: "revision_requested", summary: "The Q3 report.", review: { by: "Ann Owner", at: "2026-11-21T08:20:00.000Z", note: "Totals are off" } }), handoff()],
    timeline: [{ seq: 1, at: "2026-11-21T08:00:00.000Z", type: "MissionCreated", actor: "Ann Owner", summary: "Ann Owner assigned it to Ana.", assignmentId: ASSIGNMENT_ID }],
    deliveries: [],
    resourceVersion: 12,
    ...over,
  };
}

export function missionSummary(over: Partial<MissionSummary> = {}): MissionSummary {
  const m = missionDetail();
  return { id: m.id, title: m.title, goal: m.goal, state: m.state, assignment: m.assignment, deadline: m.deadline, nextAction: m.nextAction, scheduleId: null, createdAt: m.createdAt, updatedAt: m.updatedAt, ...over };
}

export const missionList = (missions: MissionSummary[], over: Partial<MissionList> = {}): MissionList => ({ missions, nextCursor: null, version: 7, asOf: AS_OF, ...over });

export function inboxItem(over: Partial<InboxItem> = {}): InboxItem {
  return {
    id: "1b000000-0000-4000-8000-000000000001",
    kind: "unschedulable",
    state: "open",
    missionId: MISSION_ID,
    assignmentId: ASSIGNMENT_ID,
    title: "Q3 report cannot start",
    reason: "It needs 8 GiB of memory; the account's budget is 6 GiB.",
    waiting: "Ana",
    deadline: null,
    pin: { assignmentVersion: 9, handoffDigest: null, deliveryId: null },
    createdAt: "2026-11-21T08:55:00.000Z",
    resolvedAt: null,
    resolution: null,
    ...over,
  };
}

export const inbox = (items: InboxItem[], over: Partial<Inbox> = {}): Inbox => {
  const openItems = items.filter((i) => i.state === "open");
  // A notice (a report delivered to Needs me) is read and acknowledged, never decided: counted apart (0.8.2).
  const notices = openItems.filter((i) => NOTICE_KINDS.includes(i.kind)).length;
  const decisions = openItems.length - notices;
  const reviews = openItems.filter((i) => i.kind === "acceptance").length;
  const clarifications = openItems.filter((i) => i.kind === "information").length;
  const other = decisions - reviews - clarifications;
  return {
    items,
    open: decisions,
    counts: { total: decisions, reviews, clarifications, other, notices },
    nextCursor: null,
    version: 7,
    asOf: AS_OF,
    ...over,
  };
};

export function occurrence(over: Partial<OccurrenceView> = {}): OccurrenceView {
  return { id: "0c000000-0000-4000-8000-000000000001", scheduleId: SCHEDULE_ID, periodKey: "2026-Q3", dueAt: "2026-10-01T01:00:00.000Z", scheduleRevision: 1, state: "created", missionId: MISSION_ID, assignmentState: "COMPLETED", delivery: "SENDING", createdAt: "2026-10-01T01:00:00.000Z", ...over };
}

export function scheduleView(over: Partial<ScheduleView> = {}): ScheduleView {
  return {
    id: SCHEDULE_ID,
    name: "Quarterly report",
    rule: { kind: "quarterly", timezone: "Asia/Ho_Chi_Minh", localTime: "08:00", dayOfMonth: 1, period: "previous" },
    employeeId: EMP_ANA,
    employeeName: "Ana",
    recipients: [{ address: "ann@example.com", channel: "inbox" }],
    missedPolicy: "catch_up_each",
    catchUpLimit: 4,
    state: "active",
    revision: 1,
    version: 3,
    next: [{ dueAt: "2027-01-01T01:00:00.000Z", local: "2027-01-01 08:00", periodKey: "2026-Q4", periodStart: "2026-10-01", periodEnd: "2026-12-31" }],
    lastOccurrence: occurrence(),
    failures: 0,
    lastError: null,
    retryAt: null,
    ...over,
  };
}

// ---- the organization: appointments and delegation grants -------------------------------------------------------------

export const APPOINTMENT_ID = "ab000000-0000-4000-8000-000000000001";
export const GRANT_ID = "6a000000-0000-4000-8000-000000000001";

// An incumbent as the roster shows it: Ana, appointed, active.
export const appointmentSummary = (over: Partial<AppointmentSummary> = {}): AppointmentSummary => ({ appointmentId: APPOINTMENT_ID, employeeId: EMP_ANA, name: "Ana", state: "active", slotRevision: 1, version: 1, ...over });

// Ana, the manager of Accounting since the morning of the 21st.
export function appointmentView(over: Partial<AppointmentView> = {}): AppointmentView {
  return {
    id: APPOINTMENT_ID,
    role: "manager",
    departmentId: DEPT_ACCOUNTING,
    departmentName: "Accounting",
    employeeId: EMP_ANA,
    employeeName: "Ana",
    state: "active",
    slotRevision: 1,
    replaces: null,
    reason: "",
    appointedBy: "Ann Owner",
    appointedAt: "2026-11-21T07:30:00.000Z",
    endedBy: null,
    endedAt: null,
    endReason: null,
    version: 1,
    ...over,
  };
}

// Ana may give work to the Legal department's members without an appointment.
export function delegationGrant(over: Partial<DelegationGrantView> = {}): DelegationGrantView {
  return {
    id: GRANT_ID,
    employeeId: EMP_ANA,
    target: { kind: "department", departmentId: DEPT_LEGAL, name: "Legal" },
    state: "active",
    note: "",
    grantedBy: "Ann Owner",
    grantedAt: "2026-11-21T07:45:00.000Z",
    revokedBy: null,
    revokedAt: null,
    version: 2,
    ...over,
  };
}

// The company itself, as the roster's `office` says it -- here with execution defaults of its own, when a test gives some.
export const officeRecord = (over: Partial<Office> = {}): Office => ({ id: "0ff1ce00-0000-4000-8000-000000000001", name: "Octo office", version: 7, createdAt: "2026-11-20T00:00:00.000Z", defaults: {}, deletion: null, ...over });

// ---- who work is given to, a team's parts, their questions and what a lead shared --------------------------------------

export const PART_ID = "b1000000-0000-4000-8000-000000000002";
export const CLARIFICATION_ID = "c2000000-0000-4000-8000-000000000001";
export const SHARE_ID = "5a000000-0000-4000-8000-000000000001";
export const SOURCE_REVISION_ID = "5e000000-0000-4000-8000-000000000001";

// Who a target goes to now, as GET /api/missions/target says it: Accounting's manager, Ana, by its slot revision 3.
export function targetPreview(over: Partial<MissionTargetPreview> = {}): MissionTargetPreview {
  return {
    target: { kind: "department", departmentId: DEPT_ACCOUNTING },
    responsible: { employeeId: EMP_ANA, appointmentId: APPOINTMENT_ID, appointmentRevision: 3, employeeName: "Ana", role: "manager", departmentName: "Accounting" },
    code: null,
    reason: null,
    repositories: [],
    ...over,
  };
}

// A part of the mission's team: Bao researches what its lead Ana gave it, reviewed by Ana -- never by the person.
export function partView(over: Partial<AssignmentView> = {}): AssignmentView {
  return assignmentView({
    id: PART_ID,
    title: "Research the contracts",
    employeeId: EMP_BAO,
    employeeName: "Bao",
    state: "RUNNING",
    version: 4,
    parentId: ASSIGNMENT_ID,
    unitKey: "research",
    target: null,
    reviewedBy: "lead",
    leadName: "Ana",
    handoffRevision: 0,
    reworkCount: 0,
    pinned: { profileRevision: 1, departmentId: DEPT_LEGAL, departmentName: "Legal", execution: execution() },
    lastRun: runView({ id: "71000000-0000-4000-8000-000000000002", wakeReason: "a part its lead gave it came up" }),
    attempts: 1,
    actions: ["pause", "cancel"],
    ...over,
  });
}

// The question Bao asked of its lead Ana, which Ana moved up to the person: a decision that is theirs.
export function clarificationView(over: Partial<ClarificationView> = {}): ClarificationView {
  return {
    id: CLARIFICATION_ID,
    askerAssignmentId: PART_ID,
    askerName: "Bao",
    question: "Which contracts count as renewed?",
    addressee: "owner",
    addresseeAssignmentId: null,
    addresseeName: null,
    kind: "human_decision",
    state: "open",
    answer: null,
    answeredBy: null,
    answeredAt: null,
    askedAt: "2026-11-21T08:30:00.000Z",
    route: [
      { addressee: "lead", addresseeName: "Ana", why: "asked of its lead", at: "2026-11-21T08:30:00.000Z" },
      { addressee: "owner", addresseeName: null, why: "the budget is the owner's to decide", at: "2026-11-21T08:40:00.000Z" },
    ],
    ...over,
  };
}

// What Ana, the lead, shared with Bao's part on purpose: the accepted hand-in of part "intake", its summary.
export function dataShareView(over: Partial<DataShareView> = {}): DataShareView {
  return {
    id: SHARE_ID,
    kind: "handoff",
    sourceRevisionId: null,
    fromUnit: "intake",
    mode: "summary",
    recipientAssignmentId: PART_ID,
    recipientUnit: "research",
    recipientName: "Bao",
    leadAssignmentId: ASSIGNMENT_ID,
    sharedBy: "Ana",
    sharedAt: "2026-11-21T08:20:00.000Z",
    revokedBy: null,
    revokedAt: null,
    ...over,
  };
}

// (0.8.2) Pending reviews across the office: a part its lead reviews (held for resources), and new work held back for it.
export const PART_MISSION_ID = "a1000000-0000-4000-8000-000000000061";
export const LEAD_ASSIGNMENT_ID = "b1000000-0000-4000-8000-000000000061";
export const EMP_MAI = "e1000000-0000-4000-8000-000000000061";
export const EMP_LAN = "e1000000-0000-4000-8000-000000000062";

export function pendingReview(over: Partial<PendingReview> = {}): PendingReview {
  return {
    assignmentId: PART_ID,
    missionId: PART_MISSION_ID,
    missionTitle: "Quarterly close",
    title: "Reconcile the ledgers",
    producer: { employeeId: EMP_LAN, name: "Lan" },
    handoff: { id: "4a000000-0000-4000-8000-000000000061", revision: 2, submittedAt: "2026-11-21T08:48:00.000Z" },
    reviewer: { kind: "employee", employeeId: EMP_MAI, name: "Mai", assignmentId: LEAD_ASSIGNMENT_ID },
    waitingSince: "2026-11-21T08:48:00.000Z",
    status: { code: "waiting_for_resources", text: "Its review waits for resources: The account's attempts hold 3 of 3.5 vCPU; this needs 2.5 vCPU." },
    run: { id: RUN_ID, state: "waiting_for_resources", purpose: "review", waitingCode: "budget_cpu", waitingReason: "The account's attempts hold 3 of 3.5 vCPU; this needs 2.5 vCPU.", waitingSince: "2026-11-21T08:50:00.000Z", stopping: false },
    needsPerson: [],
    ...over,
  };
}

export function heldNewWork(over: Partial<HeldNewWork> = {}): HeldNewWork {
  return {
    runId: "c2000000-0000-4000-8000-000000000062",
    assignmentId: "b1000000-0000-4000-8000-000000000062",
    missionId: HELD_MISSION_ID,
    missionTitle: "Vendor onboarding",
    title: "Vendor onboarding",
    employeeId: EMP_BAO,
    employeeName: "Bao",
    reason: "Capacity is held for 1 review of handed-in work that can start (Mai): new work starts once it has.",
    since: "2026-11-21T08:55:00.000Z",
    ...over,
  };
}

export function pendingReviews(over: Partial<PendingReviews> = {}): PendingReviews {
  const reviews = over.reviews ?? [pendingReview()];
  const heldNew = over.heldNewWork ?? [heldNewWork()];
  return { reviews, total: reviews.length, heldNewWork: heldNew, heldTotal: heldNew.length, version: 7, asOf: AS_OF, ...over };
}

// AN EMPLOYEE'S MANAGED REPOSITORIES (0.8.2): Ana's copy of octo/app with two lines -- main holding accepted work, one
// version promoted and one kept aside -- and her copy of octo/docs, revoked since its last sync failed.
export const REPO_APP = "c1000000-0000-4000-8000-000000000071";
export const REPO_DOCS = "c1000000-0000-4000-8000-000000000072";
const SHA = (c: string): string => c.repeat(40);

export function managedRepository(over: Partial<ManagedRepository> = {}): ManagedRepository {
  return {
    id: "d1000000-0000-4000-8000-000000000071",
    employeeId: EMP_ANA,
    repositoryId: REPO_APP,
    source: "github",
    fullName: "octo/app",
    branch: "main",
    state: "LOCAL_CHANGES",
    upstreamRevision: SHA("a"),
    localRevision: SHA("b"),
    ahead: 2,
    behind: 1,
    shallow: true,
    storageBytes: 3 * 1048576,
    authorization: { mode: "READ_WRITE", branches: ["main,release/*"], at: "2026-11-21T08:30:00.000Z" },
    lastSyncedAt: "2026-11-21T08:30:00.000Z",
    lastError: null,
    provenance: { createdBy: "run:r1000000-0000-4000-8000-000000000071", firstAssignmentId: ASSIGNMENT_ID, createdAt: "2026-11-20T09:00:00.000Z" },
    versions: [
      { version: 2, assignmentId: ASSIGNMENT_ID, missionId: MISSION_ID, handoffId: null, commit: SHA("c"), previous: SHA("b"), local: SHA("b"), upstream: SHA("a"), how: "conflicted", settled: false, at: "2026-11-21T08:40:00.000Z" },
      { version: 1, assignmentId: ASSIGNMENT_ID, missionId: MISSION_ID, handoffId: null, commit: SHA("d"), previous: SHA("a"), local: SHA("b"), upstream: SHA("a"), how: "fast-forward", settled: true, at: "2026-11-20T10:00:00.000Z" },
    ],
    version: 4,
    ...over,
  };
}

export function employeeRepositories(over: Partial<EmployeeRepositories> = {}): EmployeeRepositories {
  return {
    employeeId: EMP_ANA,
    quotaMiB: 4096,
    usedBytes: 4 * 1048576,
    repositories: [
      managedRepository(),
      managedRepository({ id: "d1000000-0000-4000-8000-000000000073", branch: "release/1", state: "READY", localRevision: SHA("a"), ahead: 0, behind: 0, versions: [], storageBytes: 3 * 1048576 }),
      managedRepository({
        id: "d1000000-0000-4000-8000-000000000072",
        repositoryId: REPO_DOCS,
        fullName: "octo/docs",
        source: "azure",
        state: "ACCESS_REVOKED",
        upstreamRevision: SHA("e"),
        localRevision: SHA("e"),
        ahead: 0,
        behind: 0,
        shallow: false,
        storageBytes: 1048576,
        authorization: { mode: "READ_ONLY", branches: [], at: "2026-11-20T11:00:00.000Z" },
        lastError: "the upstream could not be fetched: authentication failed",
        provenance: { createdBy: "run:r1000000-0000-4000-8000-000000000072", firstAssignmentId: null, createdAt: "2026-11-19T09:00:00.000Z" },
        versions: [],
      }),
    ],
    ...over,
  };
}
