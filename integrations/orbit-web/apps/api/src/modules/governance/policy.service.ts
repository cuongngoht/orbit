// THE POLICY DECISION POINT: the ACCOUNT's policy in effect (its last published revision) and the overrides that narrow it
// for one of its chats, research workspaces or employees, asked through governance-core's one deterministic function.
// Whose policy decides is the requester's own account -- an owner's, a run's -- never one a request names. A request
// names an action, a resource and an environment, never a role; a run's request is also said to be a chat's, a research
// session's or an employee's assignment's -- by its binding, never by the run. Every decision is an audit record on the
// account's chain, written BEFORE the caller acts on it, so an action whose decision could not be recorded does not happen.
//
// (0.9.1) A run of work an employee began by itself is bound to the yes that was given to it: what that says of exactly this,
// now, is a fact of the decision (own-work.port.ts), asked here and nowhere else, so nothing such a run asks for goes past it.
import { Inject, Injectable, Optional } from "@nestjs/common";
import {
  ACTIONS,
  checkConstitution,
  checkDepartmentPolicy,
  checkOverlay,
  composeEmployeeModels,
  composeEmployeeNetwork,
  evaluate,
  type DepartmentPolicy,
  fingerprintOf,
  isActionKind,
  type Constitution,
  type EmployeeNetwork,
  type EnforcementScope,
  type Environment,
  type Evaluation,
  type EvaluationFacts,
  type GovernanceRequest,
  type Policy,
  type PolicyOverlay,
} from "@orbit-web/governance-core";
import { randomUUID } from "node:crypto";
import { DepartmentRevisionStore, OverrideStore, RevisionStore, sha256, type DepartmentRevisionRecord, type RevisionRecord, type RunBinding } from "../../infra/governance/stores.js";
import { accountOf, type GovernanceContext, type Principal } from "../auth/principal.js";
import { AuditService, type AuditInput } from "./audit.service.js";
import { OwnWorkSlot, type OwnWorkAnswer } from "./own-work.port.js";

// The record each decision was written as, kept BESIDE the decision (never on it: a decision is handed to callers that
// show it), so a refusal whose transaction rolled back can write the very same record again in its own.
const RECORDS = new WeakMap<Decision, { ctx: GovernanceContext; input: AuditInput }>();

export interface PolicyAsk {
  action: string;
  resource: string;
  environment?: Environment;
  // The chat, or the research workspace, the request is about (what an override targets). A run's own when absent.
  workspaceId?: string | null;
  researchWorkspaceId?: string | null;
  // The action's parameters, for its fingerprint (only those its row declares are bound).
  params?: Record<string, unknown>;
  scope: EnforcementScope;
  // Whether the principal holds the grant this action needs (a connector granted to this employee): established by the
  // caller outside the policy; "not_held" is a deny (NO_GRANT). Absent: no grant is part of this decision.
  grant?: "held" | "not_held";
  // (0.8.2) The department a grant the SERVER resolved scopes this request to -- a service account's, an automation
  // grant's -- for a principal that is no run: that department's CURRENT policy decides with the company's, as it does
  // for an employee of it (departmentContext "grant"). Never taken from what a request says.
  grantDepartmentId?: string | null;
  // (0.9.1) The employee whose own work Orbit Web asks for, as the server resolved it: an override that narrows that
  // employee narrows this too. Read for Orbit Web's own tasks only; never taken from what a request says.
  grantEmployeeId?: string | null;
}

export interface Decision extends Evaluation {
  decisionId: string;
  eventId: string | null;
  policyRevision: string | null;
  revision: number | null;
  fingerprint: string | null;
  // The employee network access of the revision that decided -- an employee's composed with its department's (its
  // limits are what its connection is held to); null when no policy is in effect.
  employeeNetwork: EmployeeNetwork | null;
  // The department policy revision that decided with the company's (an employee's request), or null.
  departmentRevision: string | null;
}

export interface Effective {
  record: RevisionRecord;
  constitution: Constitution;
}

export interface DepartmentEffective {
  record: DepartmentRevisionRecord;
  policy: DepartmentPolicy;
}

function requester(p: Principal): Pick<GovernanceRequest, "principalId" | "principalType"> {
  if (p.kind === "owner") return { principalId: `owner:${p.accountId}`, principalType: "human" };
  if (p.kind === "agent") return { principalId: p.binding.agentId, principalType: "agent" };
  if (p.kind === "system") return { principalId: p.id, principalType: "service" };
  // An external system is decided as one, whatever its service account may do: its grant narrows, never widens.
  if (p.kind === "external") return { principalId: `external:${p.serviceAccountId}`, principalType: "external" };
  // Nobody verified: never granted anything (evaluate denies NO_VERIFIED_IDENTITY). An agent's network is an agent's.
  return { principalId: null, principalType: p.agentNetwork ? "agent" : "human" };
}

const parsed = (text: string): unknown => {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
};

@Injectable()
export class PolicyService {
  constructor(
    @Inject(RevisionStore) private readonly revisions: RevisionStore,
    @Inject(DepartmentRevisionStore) private readonly departments: DepartmentRevisionStore,
    @Inject(OverrideStore) private readonly overrides: OverrideStore,
    @Inject(AuditService) private readonly audit: AuditService,
    @Optional() @Inject(OwnWorkSlot) private readonly ownWork: OwnWorkSlot = new OwnWorkSlot(),
  ) {}

  // The account's revision in effect. It was valid when it was published; one that no longer reads as valid governs
  // nothing (and every decision is then denied: NO_PUBLISHED_POLICY).
  async effective(accountId: string): Promise<Effective | null> {
    const record = await this.revisions.effective(accountId);
    if (record === null) return null;
    const checked = checkConstitution(parsed(record.document));
    return checked.ok ? { record, constitution: checked.value } : null;
  }

  // A department's policy in effect, as published (null: none -- its employees are held to the company's alone; one that
  // no longer reads as valid decides nothing either, and is shown as such where it is managed).
  async departmentEffective(accountId: string, departmentId: string): Promise<DepartmentEffective | null> {
    const record = await this.departments.effective(accountId, departmentId);
    if (record === null) return null;
    const checked = checkDepartmentPolicy(parsed(record.document));
    return checked.ok && checked.value.metadata.departmentId === departmentId ? { record, policy: checked.value } : null;
  }

  // Which models an employee of a department may run on now (null: any its connection's catalog offers).
  async employeeModels(accountId: string, departmentId: string | null): Promise<string[] | null> {
    const effective = await this.effective(accountId);
    if (effective === null) return null;
    const dept = departmentId === null ? null : await this.departmentEffective(accountId, departmentId);
    return composeEmployeeModels(effective.constitution, dept?.policy ?? null).allow;
  }

  // The account's overrides that still read as valid.
  async overrideList(accountId: string): Promise<PolicyOverlay[]> {
    return (await this.overrides.list(accountId)).flatMap((o) => {
      const checked = checkOverlay(parsed(o.document));
      return checked.ok ? [checked.value] : [];
    });
  }

  async policy(accountId: string, constitution?: Constitution | null): Promise<Policy> {
    const c = constitution !== undefined ? constitution : ((await this.effective(accountId))?.constitution ?? null);
    return { constitution: c, overlays: await this.overrideList(accountId) };
  }

  // A decision of the account's policy in effect, recorded on its chain. `principal` defaults to the context's; the
  // account is the principal's own (an anonymous caller's request is decided under no policy: denied).
  async decide(ctx: GovernanceContext, ask: PolicyAsk, principal: Principal = ctx.principal): Promise<Decision> {
    const { accountId, effective, binding, request, dept, own, evaluation } = await this.evaluated(ctx, ask, principal);
    const fingerprint = isActionKind(ask.action) ? fingerprintOf(ask.action, request.environment, ask.params ?? { [ACTIONS[ask.action].fingerprint[0] as string]: ask.resource }, sha256) : null;
    const decisionId = `dec-${randomUUID()}`;
    const policyRevision = effective?.record.id ?? null;
    const recordCtx: GovernanceContext = { ...ctx, principal, accountId };
    const input: AuditInput = {
      eventId: `evt-${randomUUID()}`,
      type: "policy.decision",
      outcome: evaluation.verdict,
      reasonCodes: evaluation.reasonCodes,
      decisionId,
      policyRevision,
      workspaceId: request.workspaceId ?? request.researchWorkspaceId,
      agentId: binding?.agentId ?? null,
      accountId,
      data: {
        action: ask.action,
        resource: ask.resource,
        environment: request.environment,
        enforcement: evaluation.enforcement,
        fingerprint,
        scope: ask.scope,
        matchedRules: evaluation.matchedRules.join(","),
        ...(binding?.kind === "assignment" ? { employeeId: request.employeeId ?? null, assignmentId: request.assignmentId ?? null, missionId: request.missionId ?? null } : {}),
        ...(binding?.kind === "executive" ? { employeeId: request.employeeId ?? null } : {}),
        // Whichever department decided with the company's -- an attempt's, an answer's, a grant's -- is named.
        ...(request.departmentId !== undefined ? { departmentId: request.departmentId ?? null, departmentRevision: dept?.record.id ?? null } : {}),
        ...(binding === null && typeof request.employeeId === "string" ? { employeeId: request.employeeId } : {}),
        ...(ask.grant !== undefined ? { grant: ask.grant } : {}),
        ...(own !== null ? { responsibilityId: own.responsibilityId, responsibilityRevision: own.responsibilityRevision, authorizationId: own.authorizationId } : {}),
      },
    };
    const event = own !== null || this.mustRecord(effective, evaluation, ask.action, principal) ? await this.audit.record(recordCtx, input) : null;
    const employeeNetwork = effective === null ? null : composeEmployeeNetwork(effective.constitution, dept?.policy ?? null);
    const decision: Decision = { ...evaluation, decisionId, eventId: event?.eventId ?? null, policyRevision, revision: effective?.record.revision ?? null, fingerprint, employeeNetwork, departmentRevision: dept?.record.id ?? null };
    if (event !== null) RECORDS.set(decision, { ctx: recordCtx, input });
    return decision;
  }

  // (0.8.2) What the policy in effect WOULD decide of `ask` -- the same request, the same evaluation -- asked without
  // deciding: no decision id, nothing recorded, nothing to act on. What a simulation shows the owner; whatever then acts
  // asks `decide`, which may answer otherwise (the policy, a grant, an override may have changed meanwhile).
  async preview(ctx: GovernanceContext, ask: PolicyAsk, principal: Principal = ctx.principal): Promise<Pick<Evaluation, "verdict" | "reasonCodes">> {
    const { evaluation } = await this.evaluated(ctx, ask, principal);
    return { verdict: evaluation.verdict, reasonCodes: evaluation.reasonCodes };
  }

  // The request `ask` is decided as -- for the principal's own account, at its binding's run, or under the department a
  // grant the server resolved -- and what governance-core's one function says of it.
  private async evaluated(ctx: GovernanceContext, ask: PolicyAsk, principal: Principal) {
    const accountId = accountOf(principal) ?? ctx.accountId;
    const effective = accountId === null ? null : await this.effective(accountId);
    const binding = principal.kind === "agent" ? principal.binding : null;
    const request: GovernanceRequest = {
      ...requester(principal),
      accountId: accountId ?? "none",
      workspaceId: ask.workspaceId !== undefined ? ask.workspaceId : binding?.resourceKind === "workspace" ? binding.resourceId : null,
      researchWorkspaceId: ask.researchWorkspaceId !== undefined ? ask.researchWorkspaceId : binding?.resourceKind === "research_workspace" ? binding.resourceId : null,
      action: ask.action,
      resource: ask.resource,
      environment: ask.environment ?? "local",
      ...(binding !== null ? { runKind: binding.kind, employeeId: binding.resourceKind === "employee" ? binding.resourceId : null } : {}),
      // An employee's attempt: its work, and the department whose CURRENT policy decides with the company's.
      ...(binding?.kind === "assignment" ? { assignmentId: binding.assignmentId ?? null, missionId: binding.missionId ?? null, departmentId: binding.departmentId ?? null } : {}),
      // An employee's answer in CEO Chat: the department it answers in decides with the company's, as for its attempts.
      ...(binding?.kind === "executive" ? { departmentId: binding.departmentId ?? null } : {}),
      // An external system or one of Orbit Web's own tasks, under a grant the server resolved: that grant's department. A
      // person never acts under a department's policy.
      ...((principal.kind === "external" || principal.kind === "system") && typeof ask.grantDepartmentId === "string" ? { departmentId: ask.grantDepartmentId, departmentContext: "grant" as const } : {}),
      ...(principal.kind === "system" && typeof ask.grantEmployeeId === "string" ? { employeeId: ask.grantEmployeeId } : {}),
    };
    const overlays = accountId === null ? [] : await this.overrideList(accountId);
    const dept = accountId !== null && request.departmentId !== undefined && request.departmentId !== null ? await this.departmentEffective(accountId, request.departmentId) : null;
    const own = await this.ownWorkSays(binding, ask);
    const facts: EvaluationFacts = { ...(ask.grant !== undefined ? { grant: ask.grant } : {}), ...(own !== null ? { yes: own.yes } : {}) };
    const evaluation = evaluate({ constitution: effective?.constitution ?? null, overlays, departments: dept === null ? [] : [dept.policy] }, request, facts);
    return { accountId, effective, binding, request, dept, own, evaluation };
  }

  // What the yes a run is bound to says of this (null: it is bound to none). Whose yes it is is the binding's to say.
  private async ownWorkSays(binding: RunBinding | null, ask: PolicyAsk): Promise<OwnWorkAnswer | null> {
    const id = binding?.authorizationId ?? null;
    return binding === null || id === null ? null : this.ownWork.says(binding.accountId, id, { action: ask.action, resource: ask.resource, params: ask.params ?? {}, runKind: binding.kind, missionId: binding.missionId ?? null });
  }

  // A decision whose record went with a transaction that rolled back -- a refused office command's -- written again as
  // it was (the same decision and event ids), in the transaction this is called in: a refusal never cites a decision
  // the account's chain does not hold. A decision that was never recorded is not invented.
  async recordAgain(decision: Decision): Promise<void> {
    const r = RECORDS.get(decision);
    if (r !== undefined) await this.audit.record(r.ctx, r.input);
  }

  // A policy may let decisions that simply allow an ordinary action go unrecorded (obligations.auditDecisions
  // "non_allow"); a refusal, an approval asked for, and anything sensitive are always recorded.
  // (0.8.2) Whatever an external system is decided is recorded: what it did is told from those records alone. (So is
  // whatever an employee's own work asks for: nobody was there when it was done.)
  private mustRecord(effective: Effective | null, evaluation: Evaluation, action: string, principal: Principal): boolean {
    if (effective === null || principal.kind === "external" || effective.constitution.obligations.auditDecisions === "all") return true;
    return evaluation.verdict !== "allow" || !isActionKind(action) || ACTIONS[action].sensitive;
  }
}
