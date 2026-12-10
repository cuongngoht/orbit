// COMPANY & DEPARTMENT OBJECTIVES / OKRs (Orbit Web 0.8.2, P8): measurable goals with key results (manual or bound to
// live performance metrics), periodic or on-demand evaluations, and governed work proposals that turn into missions
// with origin.kind = "objective" when accepted by a person.
import { isPerformanceWindow, type PerformanceWindow } from "./performance.js";
import type { Checked } from "./validate.js";
import { isWorkforceId, WORKFORCE_LIMITS, type Deliverable, type MissionTarget } from "./workforce.js";

export const OBJECTIVE_SCOPES = ["company", "department"] as const;
export type ObjectiveScope = (typeof OBJECTIVE_SCOPES)[number];

export const OBJECTIVE_STATES = ["draft", "active", "achieved", "missed", "cancelled"] as const;
export type ObjectiveState = (typeof OBJECTIVE_STATES)[number];

export const OBJECTIVE_CADENCES = ["manual", "daily", "weekly"] as const;
export type ObjectiveCadence = (typeof OBJECTIVE_CADENCES)[number];

export const OBJECTIVE_STATUSES = ["on_track", "at_risk", "off_track", "achieved", "not_measured"] as const;
export type ObjectiveStatus = (typeof OBJECTIVE_STATUSES)[number];

export const KEY_RESULT_METRIC_KINDS = [
  "manual",
  "missions_completed",
  "completion_rate",
  "first_pass_rate",
  "on_time_rate",
  "active_experiences",
] as const;
export type KeyResultMetricKind = (typeof KEY_RESULT_METRIC_KINDS)[number];

export const KEY_RESULT_DIRECTIONS = ["increase", "decrease"] as const;
export type KeyResultDirection = (typeof KEY_RESULT_DIRECTIONS)[number];

export const OBJECTIVE_PROPOSAL_STATES = ["pending", "accepted", "rejected", "withdrawn"] as const;
export type ObjectiveProposalState = (typeof OBJECTIVE_PROPOSAL_STATES)[number];

export const OBJECTIVE_PROPOSAL_DECISIONS = ["accept", "reject", "withdraw"] as const;
export type ObjectiveProposalDecision = (typeof OBJECTIVE_PROPOSAL_DECISIONS)[number];

export const OBJECTIVE_LIMITS = {
  title: 160,
  description: 4000,
  unit: 40,
  rationale: 2000,
  reason: 1000,
  goal: 8000,
  deliverables: 20,
  criteria: 20,
  criterionLength: 500,
  keyResultsPerObjective: 20,
} as const;

export const OBJECTIVE_STATE_TEXT: Record<ObjectiveState, string> = {
  draft: "Draft",
  active: "Active",
  achieved: "Achieved",
  missed: "Missed",
  cancelled: "Cancelled",
};

export const OBJECTIVE_STATUS_TEXT: Record<ObjectiveStatus, string> = {
  on_track: "On track",
  at_risk: "At risk",
  off_track: "Off track",
  achieved: "Achieved",
  not_measured: "Not measured",
};

export const OBJECTIVE_CADENCE_TEXT: Record<ObjectiveCadence, string> = {
  manual: "Manual",
  daily: "Daily",
  weekly: "Weekly",
};

export const KEY_RESULT_METRIC_TEXT: Record<KeyResultMetricKind, string> = {
  manual: "Manual measurement",
  missions_completed: "Completed assignments",
  completion_rate: "Completion rate (%)",
  first_pass_rate: "First-pass acceptance (%)",
  on_time_rate: "On-time delivery (%)",
  active_experiences: "Active experience notes",
};

export const OBJECTIVE_PROPOSAL_STATE_TEXT: Record<ObjectiveProposalState, string> = {
  pending: "Pending review",
  accepted: "Accepted",
  rejected: "Rejected",
  withdrawn: "Withdrawn",
};

export interface KeyResultView {
  id: string;
  objectiveId: string;
  title: string;
  metricKind: KeyResultMetricKind;
  metricWindow: PerformanceWindow;
  departmentId: string | null;
  employeeId: string | null;
  unit: string;
  direction: KeyResultDirection;
  startValue: number;
  targetValue: number;
  currentValue: number | null;
  progressPct: number | null;
  weight: number;
  lastMeasuredAt: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface EvaluationMeasurement {
  keyResultId: string;
  title: string;
  metricKind: KeyResultMetricKind;
  previousValue: number | null;
  value: number | null;
  progressPct: number | null;
}

export interface ObjectiveEvaluationView {
  id: string;
  objectiveId: string;
  trigger: "scheduled" | "manual";
  status: ObjectiveStatus;
  progressPct: number | null;
  summary: string;
  measurements: EvaluationMeasurement[];
  decisionId: string | null;
  actor: string;
  evaluatedAt: string;
}

export interface WorkProposalView {
  id: string;
  objectiveId: string;
  title: string;
  goal: string;
  deliverables: Deliverable[];
  acceptanceCriteria: string[];
  target: MissionTarget;
  rationale: string;
  priority: number;
  deadline: string | null;
  state: ObjectiveProposalState;
  proposedBy: string;
  decisionId: string | null;
  decidedBy: string | null;
  decidedAt: string | null;
  decisionReason: string | null;
  missionId: string | null;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface LinkedObjectiveMission {
  id: string;
  title: string;
  state: string;
  proposalId: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface ObjectiveSummary {
  id: string;
  title: string;
  description: string;
  scope: ObjectiveScope;
  departmentId: string | null;
  departmentName: string | null;
  ownerEmployeeId: string | null;
  ownerEmployeeName: string | null;
  state: ObjectiveState;
  cadence: ObjectiveCadence;
  targetAt: string | null;
  nextEvalAt: string | null;
  lastEvalAt: string | null;
  lastStatus: ObjectiveStatus | null;
  progressPct: number | null;
  keyResultCount: number;
  pendingProposalCount: number;
  linkedMissionCount: number;
  createdBy: string;
  createdAt: string;
  updatedAt: string;
  version: number;
}

export interface ObjectiveCounts {
  total: number;
  draft: number;
  active: number;
  achieved: number;
  missed: number;
  cancelled: number;
}

export interface ObjectiveListResponse {
  items: ObjectiveSummary[];
  counts: ObjectiveCounts;
  asOf: string;
}

export interface ObjectiveDetail {
  objective: ObjectiveSummary;
  keyResults: KeyResultView[];
  evaluations: ObjectiveEvaluationView[];
  proposals: WorkProposalView[];
  missions: LinkedObjectiveMission[];
  asOf: string;
}

export interface CreateObjectiveRequest {
  title: string;
  description?: string;
  scope: ObjectiveScope;
  departmentId?: string | null;
  ownerEmployeeId?: string | null;
  state?: "draft" | "active";
  cadence?: ObjectiveCadence;
  targetAt?: string | null;
}

export interface UpdateObjectiveRequest {
  title?: string;
  description?: string;
  ownerEmployeeId?: string | null;
  state?: ObjectiveState;
  cadence?: ObjectiveCadence;
  targetAt?: string | null;
}

export interface CreateKeyResultRequest {
  title: string;
  metricKind: KeyResultMetricKind;
  metricWindow?: PerformanceWindow;
  departmentId?: string | null;
  employeeId?: string | null;
  unit?: string;
  direction?: KeyResultDirection;
  startValue?: number;
  targetValue: number;
  currentValue?: number | null;
  weight?: number;
}

export interface UpdateKeyResultRequest {
  title?: string;
  metricWindow?: PerformanceWindow;
  unit?: string;
  direction?: KeyResultDirection;
  startValue?: number;
  targetValue?: number;
  weight?: number;
}

export interface MeasureKeyResultRequest {
  value: number;
}

export interface CreateProposalRequest {
  title: string;
  goal: string;
  deliverables?: Deliverable[];
  acceptanceCriteria?: string[];
  target: MissionTarget;
  rationale: string;
  priority?: number;
  deadline?: string | null;
}

export interface DecideProposalRequest {
  decision: ObjectiveProposalDecision;
  reason?: string;
}

// ---- validation helpers ----

// eslint-disable-next-line no-control-regex -- rejecting control characters in single-line text is the point
const CTRL = /[\u0000-\u001f\u007f]/;
// eslint-disable-next-line no-control-regex -- rejecting non-newline control characters in multi-line text
const MULTI_CTRL = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/;
const DELIVERABLE_NAME = /^[A-Za-z0-9._-]{1,120}$/;

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);
const NOT_OBJECT: Checked<never> = { ok: false, errors: ["request body must be a JSON object"] };
const unknownFields = (obj: Record<string, unknown>, allowed: readonly string[]): string[] =>
  Object.keys(obj)
    .filter((k) => !allowed.includes(k))
    .map((k) => `unknown field ${k}`);
const checked = <T>(errors: string[], build: () => T): Checked<T> => (errors.length === 0 ? { ok: true, value: build() } : { ok: false, errors });

const oneLine = (v: unknown, max: number, min = 1): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s.length < min || s.length > max || CTRL.test(s)) return null;
  return s;
};

const multiLine = (v: unknown, max: number, min = 0): string | null => {
  if (typeof v !== "string") return null;
  const s = v.trim();
  if (s.length < min || s.length > max || MULTI_CTRL.test(s)) return null;
  return s;
};

const isoTimestamp = (v: unknown): string | null => {
  if (typeof v !== "string") return null;
  const d = new Date(v);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString();
};

const finiteNumber = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);

export const isObjectiveScope = (v: unknown): v is ObjectiveScope => typeof v === "string" && (OBJECTIVE_SCOPES as readonly string[]).includes(v);
export const isObjectiveState = (v: unknown): v is ObjectiveState => typeof v === "string" && (OBJECTIVE_STATES as readonly string[]).includes(v);
export const isObjectiveCadence = (v: unknown): v is ObjectiveCadence => typeof v === "string" && (OBJECTIVE_CADENCES as readonly string[]).includes(v);
export const isKeyResultMetricKind = (v: unknown): v is KeyResultMetricKind => typeof v === "string" && (KEY_RESULT_METRIC_KINDS as readonly string[]).includes(v);
export const isKeyResultDirection = (v: unknown): v is KeyResultDirection => typeof v === "string" && (KEY_RESULT_DIRECTIONS as readonly string[]).includes(v);

export function checkCreateObjective(body: unknown): Checked<Required<CreateObjectiveRequest>> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["title", "description", "scope", "departmentId", "ownerEmployeeId", "state", "cadence", "targetAt"]);
  const title = oneLine(body.title, OBJECTIVE_LIMITS.title);
  if (title === null) errors.push(`title must be a single line of 1..${OBJECTIVE_LIMITS.title} characters`);
  const description = body.description === undefined ? "" : multiLine(body.description, OBJECTIVE_LIMITS.description, 0);
  if (description === null) errors.push(`description must be at most ${OBJECTIVE_LIMITS.description} characters`);
  const scope = isObjectiveScope(body.scope) ? body.scope : null;
  if (scope === null) errors.push(`scope must be one of ${OBJECTIVE_SCOPES.join(", ")}`);
  let departmentId: string | null = null;
  if (body.departmentId !== undefined && body.departmentId !== null) {
    if (!isWorkforceId(body.departmentId)) errors.push("departmentId must be a valid id");
    else departmentId = body.departmentId;
  }
  if (scope === "department" && departmentId === null) errors.push("departmentId is required when scope is department");
  if (scope === "company" && departmentId !== null) errors.push("departmentId must be omitted when scope is company");
  let ownerEmployeeId: string | null = null;
  if (body.ownerEmployeeId !== undefined && body.ownerEmployeeId !== null) {
    if (!isWorkforceId(body.ownerEmployeeId)) errors.push("ownerEmployeeId must be a valid id");
    else ownerEmployeeId = body.ownerEmployeeId;
  }
  const state = body.state === undefined ? "active" : body.state === "draft" || body.state === "active" ? body.state : null;
  if (state === null) errors.push("state must be draft or active when creating an objective");
  const cadence = body.cadence === undefined ? "manual" : isObjectiveCadence(body.cadence) ? body.cadence : null;
  if (cadence === null) errors.push(`cadence must be one of ${OBJECTIVE_CADENCES.join(", ")}`);
  let targetAt: string | null = null;
  if (body.targetAt !== undefined && body.targetAt !== null && body.targetAt !== "") {
    targetAt = isoTimestamp(body.targetAt);
    if (targetAt === null) errors.push("targetAt must be an ISO timestamp");
  }
  return checked(errors, () => ({
    title: title as string,
    description: description as string,
    scope: scope as ObjectiveScope,
    departmentId,
    ownerEmployeeId,
    state: state as "draft" | "active",
    cadence: cadence as ObjectiveCadence,
    targetAt,
  }));
}

export function checkUpdateObjective(body: unknown): Checked<UpdateObjectiveRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["title", "description", "ownerEmployeeId", "state", "cadence", "targetAt"]);
  const out: UpdateObjectiveRequest = {};
  if (body.title !== undefined) {
    const title = oneLine(body.title, OBJECTIVE_LIMITS.title);
    if (title === null) errors.push(`title must be a single line of 1..${OBJECTIVE_LIMITS.title} characters`);
    else out.title = title;
  }
  if (body.description !== undefined) {
    const description = multiLine(body.description, OBJECTIVE_LIMITS.description, 0);
    if (description === null) errors.push(`description must be at most ${OBJECTIVE_LIMITS.description} characters`);
    else out.description = description;
  }
  if (body.ownerEmployeeId !== undefined) {
    if (body.ownerEmployeeId === null) out.ownerEmployeeId = null;
    else if (isWorkforceId(body.ownerEmployeeId)) out.ownerEmployeeId = body.ownerEmployeeId;
    else errors.push("ownerEmployeeId must be a valid id or null");
  }
  if (body.state !== undefined) {
    if (isObjectiveState(body.state)) out.state = body.state;
    else errors.push(`state must be one of ${OBJECTIVE_STATES.join(", ")}`);
  }
  if (body.cadence !== undefined) {
    if (isObjectiveCadence(body.cadence)) out.cadence = body.cadence;
    else errors.push(`cadence must be one of ${OBJECTIVE_CADENCES.join(", ")}`);
  }
  if (body.targetAt !== undefined) {
    if (body.targetAt === null || body.targetAt === "") out.targetAt = null;
    else {
      const t = isoTimestamp(body.targetAt);
      if (t === null) errors.push("targetAt must be an ISO timestamp or null");
      else out.targetAt = t;
    }
  }
  if (Object.keys(out).length === 0 && errors.length === 0) errors.push("at least one field must be changed");
  return checked(errors, () => out);
}

export function checkCreateKeyResult(body: unknown): Checked<Required<CreateKeyResultRequest>> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["title", "metricKind", "metricWindow", "departmentId", "employeeId", "unit", "direction", "startValue", "targetValue", "currentValue", "weight"]);
  const title = oneLine(body.title, OBJECTIVE_LIMITS.title);
  if (title === null) errors.push(`title must be a single line of 1..${OBJECTIVE_LIMITS.title} characters`);
  const metricKind = isKeyResultMetricKind(body.metricKind) ? body.metricKind : null;
  if (metricKind === null) errors.push(`metricKind must be one of ${KEY_RESULT_METRIC_KINDS.join(", ")}`);
  const metricWindow = body.metricWindow === undefined ? "30d" : isPerformanceWindow(body.metricWindow) ? body.metricWindow : null;
  if (metricWindow === null) errors.push("metricWindow must be one of 7d, 30d, 90d, all");
  let departmentId: string | null = null;
  if (body.departmentId !== undefined && body.departmentId !== null) {
    if (!isWorkforceId(body.departmentId)) errors.push("departmentId must be a valid id");
    else departmentId = body.departmentId;
  }
  let employeeId: string | null = null;
  if (body.employeeId !== undefined && body.employeeId !== null) {
    if (!isWorkforceId(body.employeeId)) errors.push("employeeId must be a valid id");
    else employeeId = body.employeeId;
  }
  const unit = body.unit === undefined ? "" : oneLine(body.unit, OBJECTIVE_LIMITS.unit, 0);
  if (unit === null) errors.push(`unit must be a single line of at most ${OBJECTIVE_LIMITS.unit} characters`);
  const direction = body.direction === undefined ? "increase" : isKeyResultDirection(body.direction) ? body.direction : null;
  if (direction === null) errors.push("direction must be increase or decrease");
  const startValue = body.startValue === undefined ? 0 : finiteNumber(body.startValue);
  if (startValue === null) errors.push("startValue must be a finite number");
  const targetValue = finiteNumber(body.targetValue);
  if (targetValue === null) errors.push("targetValue must be a finite number");
  if (startValue !== null && targetValue !== null) {
    if (startValue === targetValue) errors.push("targetValue must differ from startValue");
    else if (direction === "increase" && targetValue < startValue) errors.push("targetValue must be greater than startValue when direction is increase");
    else if (direction === "decrease" && targetValue > startValue) errors.push("targetValue must be less than startValue when direction is decrease");
  }
  let currentValue: number | null = null;
  if (body.currentValue !== undefined && body.currentValue !== null) {
    currentValue = finiteNumber(body.currentValue);
    if (currentValue === null) errors.push("currentValue must be a finite number or null");
  }
  const weight = body.weight === undefined ? 1 : finiteNumber(body.weight);
  if (weight === null || !Number.isInteger(weight) || weight < 1 || weight > 100) errors.push("weight must be an integer between 1 and 100");
  return checked(errors, () => ({
    title: title as string,
    metricKind: metricKind as KeyResultMetricKind,
    metricWindow: metricWindow as PerformanceWindow,
    departmentId,
    employeeId,
    unit: unit as string,
    direction: direction as KeyResultDirection,
    startValue: startValue as number,
    targetValue: targetValue as number,
    currentValue,
    weight: weight as number,
  }));
}

export function checkUpdateKeyResult(body: unknown): Checked<UpdateKeyResultRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["title", "metricWindow", "unit", "direction", "startValue", "targetValue", "weight"]);
  const out: UpdateKeyResultRequest = {};
  if (body.title !== undefined) {
    const title = oneLine(body.title, OBJECTIVE_LIMITS.title);
    if (title === null) errors.push(`title must be a single line of 1..${OBJECTIVE_LIMITS.title} characters`);
    else out.title = title;
  }
  if (body.metricWindow !== undefined) {
    if (isPerformanceWindow(body.metricWindow)) out.metricWindow = body.metricWindow;
    else errors.push("metricWindow must be one of 7d, 30d, 90d, all");
  }
  if (body.unit !== undefined) {
    const unit = oneLine(body.unit, OBJECTIVE_LIMITS.unit, 0);
    if (unit === null) errors.push(`unit must be a single line of at most ${OBJECTIVE_LIMITS.unit} characters`);
    else out.unit = unit;
  }
  if (body.direction !== undefined) {
    if (isKeyResultDirection(body.direction)) out.direction = body.direction;
    else errors.push("direction must be increase or decrease");
  }
  if (body.startValue !== undefined) {
    const startValue = finiteNumber(body.startValue);
    if (startValue === null) errors.push("startValue must be a finite number");
    else out.startValue = startValue;
  }
  if (body.targetValue !== undefined) {
    const targetValue = finiteNumber(body.targetValue);
    if (targetValue === null) errors.push("targetValue must be a finite number");
    else out.targetValue = targetValue;
  }
  if (body.weight !== undefined) {
    const weight = finiteNumber(body.weight);
    if (weight === null || !Number.isInteger(weight) || weight < 1 || weight > 100) errors.push("weight must be an integer between 1 and 100");
    else out.weight = weight;
  }
  if (Object.keys(out).length === 0 && errors.length === 0) errors.push("at least one field must be changed");
  return checked(errors, () => out);
}

export function checkMeasureKeyResult(body: unknown): Checked<MeasureKeyResultRequest> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["value"]);
  const value = finiteNumber(body.value);
  if (value === null) errors.push("value must be a finite number");
  return checked(errors, () => ({ value: value as number }));
}

function checkProposalTarget(v: unknown, errors: string[]): MissionTarget | null {
  if (!isRecord(v)) {
    errors.push("target must be an object naming an employee, a department, or the CEO");
    return null;
  }
  if (v.kind === "ceo") {
    for (const e of unknownFields(v, ["kind"])) errors.push(`target.${e}`);
    return { kind: "ceo" };
  }
  if (v.kind === "employee") {
    for (const e of unknownFields(v, ["kind", "employeeId"])) errors.push(`target.${e}`);
    if (!isWorkforceId(v.employeeId)) {
      errors.push("target.employeeId must be a valid id");
      return null;
    }
    return { kind: "employee", employeeId: v.employeeId };
  }
  if (v.kind === "department") {
    for (const e of unknownFields(v, ["kind", "departmentId"])) errors.push(`target.${e}`);
    if (!isWorkforceId(v.departmentId)) {
      errors.push("target.departmentId must be a valid id");
      return null;
    }
    return { kind: "department", departmentId: v.departmentId };
  }
  errors.push("target.kind must be employee, department, or ceo");
  return null;
}

export function checkCreateProposal(body: unknown): Checked<Required<CreateProposalRequest>> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["title", "goal", "deliverables", "acceptanceCriteria", "target", "rationale", "priority", "deadline"]);
  const title = oneLine(body.title, OBJECTIVE_LIMITS.title);
  if (title === null) errors.push(`title must be a single line of 1..${OBJECTIVE_LIMITS.title} characters`);
  const goal = multiLine(body.goal, OBJECTIVE_LIMITS.goal, 1);
  if (goal === null) errors.push(`goal must be 1..${OBJECTIVE_LIMITS.goal} characters`);
  const rationale = multiLine(body.rationale, OBJECTIVE_LIMITS.rationale, 1);
  if (rationale === null) errors.push(`rationale must be 1..${OBJECTIVE_LIMITS.rationale} characters`);
  const target = checkProposalTarget(body.target, errors);
  const deliverables: Deliverable[] = [];
  if (body.deliverables !== undefined) {
    if (!Array.isArray(body.deliverables) || body.deliverables.length > OBJECTIVE_LIMITS.deliverables) {
      errors.push(`deliverables must be an array of at most ${OBJECTIVE_LIMITS.deliverables} items`);
    } else {
      const seen = new Set<string>();
      for (const item of body.deliverables) {
        if (!isRecord(item) || typeof item.name !== "string" || !DELIVERABLE_NAME.test(item.name) || item.name === "." || item.name === "..") {
          errors.push("each deliverable must have a plain file name");
          break;
        }
        if (seen.has(item.name)) {
          errors.push(`duplicate deliverable ${item.name}`);
          break;
        }
        seen.add(item.name);
        deliverables.push({ name: item.name, required: item.required !== false });
      }
    }
  }
  const acceptanceCriteria: string[] = [];
  if (body.acceptanceCriteria !== undefined) {
    if (!Array.isArray(body.acceptanceCriteria) || body.acceptanceCriteria.length > OBJECTIVE_LIMITS.criteria) {
      errors.push(`acceptanceCriteria must be an array of at most ${OBJECTIVE_LIMITS.criteria} items`);
    } else {
      for (const c of body.acceptanceCriteria) {
        const s = oneLine(c, Math.min(OBJECTIVE_LIMITS.criterionLength, WORKFORCE_LIMITS.textLength));
        if (s === null) {
          errors.push("each acceptance criterion must be a non-empty single line");
          break;
        }
        acceptanceCriteria.push(s);
      }
    }
  }
  const priority = body.priority === undefined ? 5 : finiteNumber(body.priority);
  if (priority === null || !Number.isInteger(priority) || priority < 1 || priority > 10) errors.push("priority must be an integer between 1 and 10");
  let deadline: string | null = null;
  if (body.deadline !== undefined && body.deadline !== null && body.deadline !== "") {
    deadline = isoTimestamp(body.deadline);
    if (deadline === null) errors.push("deadline must be an ISO timestamp");
  }
  return checked(errors, () => ({
    title: title as string,
    goal: goal as string,
    deliverables,
    acceptanceCriteria,
    target: target as MissionTarget,
    rationale: rationale as string,
    priority: priority as number,
    deadline,
  }));
}

export function checkDecideProposal(body: unknown): Checked<{ decision: ObjectiveProposalDecision; reason: string | null }> {
  if (!isRecord(body)) return NOT_OBJECT;
  const errors = unknownFields(body, ["decision", "reason"]);
  const decision = typeof body.decision === "string" && (OBJECTIVE_PROPOSAL_DECISIONS as readonly string[]).includes(body.decision) ? (body.decision as ObjectiveProposalDecision) : null;
  if (decision === null) errors.push(`decision must be one of ${OBJECTIVE_PROPOSAL_DECISIONS.join(", ")}`);
  let reason: string | null = null;
  if (body.reason !== undefined && body.reason !== null && body.reason !== "") {
    reason = oneLine(body.reason, OBJECTIVE_LIMITS.reason);
    if (reason === null) errors.push(`reason must be a single line of at most ${OBJECTIVE_LIMITS.reason} characters`);
  }
  if ((decision === "reject" || decision === "withdraw") && reason === null) {
    errors.push("reason is required when rejecting or withdrawing a proposal");
  }
  return checked(errors, () => ({ decision: decision as ObjectiveProposalDecision, reason }));
}
