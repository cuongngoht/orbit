// THE ENTERPRISE API'S INTAKE (0.8.2): an external system, by a live key of one of the account's service accounts, asks
// ITS department for a mission made from a template its grant names (POST /api/v1/departments/:id/missions).
//
// ONE request per Idempotency-Key of a service account, for ever: the same key and request again is answered with the
// same request as it stands now; another request under it is refused (409 idempotency_key_reused). What a request is
// held to, in this order, its service account's row held so two of its requests are counted one after the other:
//
//   1. its key still live, its service account still active                               401 api_key_invalid
//   2. its grant: the scope to ask, its department, the template                           403 scope_missing · 404
//   3. the template current, sending its missions to that department                      409 template_retired · …
//   4. its input held to the template revision's schema; nothing shaped like a key in it   422 input_invalid · input_holds_key
//   5. its reference not held by another request of this service account                  409 external_ref_taken
//   6. its limits: an hour's and a day's requests, its missions open                       429 quota_exceeded (Retry-After)
//
// None of these keeps the request: the key is not spent. A request that passed them is DECIDED under the account's
// policy (`enterprise.mission.create`, as the service account, under its grant's department) and kept, whatever came of
// it: allowed, its mission is made at once through the one command every template's mission is made by -- with its
// input as data, never as words of the mission -- and queued behind whatever its employee holds; waiting for the
// owner's approval (every request its own: its id is part of what is approved); or refused, naming the decision. A
// mission the engine refuses to make (no manager in office, an employee a security incident holds ...) is a refused
// request too, said in words of the API's own: nothing of the office's inside reaches the caller.
//
// An approved request is made when the owner grants it, in the very transaction that spends the approval, as the
// service account -- once its service account, its key, its grant and the policy in effect still let it (else the
// approval stays granted and unspent: 409 action_not_current). A request whose approval is rejected, expires, or whose
// making failed ends so.
import { Inject, Injectable, type OnModuleInit } from "@nestjs/common";
import { checkEnterpriseMissionRequest, checkTemplateInput, isIdempotencyKey, isWorkforceId, type EnterpriseRequestView, type MissionTemplateView, type ServiceAccountView, type TemplateInput } from "@orbit-web/contracts";
import { fingerprintOf } from "@orbit-web/governance-core";
import { randomUUID } from "node:crypto";
import { accepted, ApiError } from "../../../common/errors.js";
import { holdsApiKey, type PresentedKey } from "../../../infra/enterprise/api-keys.js";
import { sha256, type ApprovalRecord } from "../../../infra/governance/stores.js";
import { contextOf, type External } from "../../../modules/auth/principal.js";
import { ApprovalService, type ExecutionResult, type Executor } from "../../../modules/governance/approvals.service.js";
import { PolicyService } from "../../../modules/governance/policy.service.js";
import { externalActor, OfficeGovernance, type Actor } from "../../shared/application/commands.js";
import { conflictWith, DomainError, invalid, limited, missing, refused, unprocessable } from "../../shared/domain.js";
import { EventDispatcher } from "../../shared/infrastructure/consumers.js";
import { requestDigest } from "../../shared/infrastructure/idempotency.js";
import { Outbox } from "../../shared/infrastructure/outbox.js";
import { MissionTemplatesService } from "../../work/application/mission-templates.service.js";
import type { TemplatePin } from "../../work/domain/origin.js";
import { EnterpriseRequestRepository, type RequestRow, type Settlement } from "../infrastructure/requests.repository.js";
import { ServiceAccountRepository } from "../infrastructure/service-accounts.repository.js";
import { EnterpriseReadsService } from "./external-reads.service.js";

const ACTION = "enterprise.mission.create";
const ENVIRONMENT = "local";

// What a caller is told of a request the account did not take, in the API's own words -- never the office's (who, which
// incident, which rule). A code nobody wrote words for is said plainly.
const REASONS: Readonly<Record<string, string>> = {
  policy_denied: "The account's policy does not let this service account ask for this mission.",
  security_review_required: "The department takes no work from outside until a person has reviewed a security matter. Ask again later, with a new Idempotency-Key.",
  no_manager: "The department has no manager in office to take the work.",
  appointment_suspended: "The department's manager is suspended: the department takes no work now.",
  template_retired: "The template is retired: it makes no mission.",
  approval_rejected: "The account's owner did not approve this request.",
  approval_expired: "Nobody approved this request in time.",
  approval_failed: "The request was approved, but its mission could not be made.",
  not_current: "The request was approved, but its service account, key or grant no longer lets it be made.",
};
const reasonOf = (code: string): string => REASONS[code] ?? "The account could not take this work now.";

// The answer to a request: as it stands, whether it is the same request again, and -- when it was not taken -- the
// refusal it is answered with (its view in the details).
export interface IntakeAnswer {
  view: EnterpriseRequestView;
  replayed: boolean;
  refusal: DomainError | null;
}

type Outcome = { row: RequestRow; replayed: boolean };

// What a request settled to, as the refusal a caller is answered with (null: taken, or waiting).
function refusalOf(r: RequestRow, view: EnterpriseRequestView): DomainError | null {
  if (r.state === "accepted" || r.state === "awaiting_approval") return null;
  const details = { request: view, ...(r.decisionId !== null ? { decisionId: r.decisionId } : {}) };
  if (r.state !== "refused") return conflictWith(`request_${r.state}`, r.reason ?? reasonOf(`approval_${r.state}`), details);
  const code = r.reasonCode ?? "refused";
  return code === "policy_denied" ? refused(code, r.reason ?? reasonOf(code), details) : conflictWith(code, r.reason ?? reasonOf(code), details);
}

// What the approval binds: the request (its id, so two requests are two approvals), whose service account asks which
// department for which template revision, and the input's digest.
const paramsOf = (r: Pick<RequestRow, "id" | "serviceAccountId" | "departmentId" | "templateId" | "templateRevision" | "inputDigest">): ApprovalRecord["params"] => ({
  requestId: r.id,
  serviceAccount: r.serviceAccountId,
  department: r.departmentId,
  template: r.templateId,
  templateRevision: r.templateRevision,
  inputDigest: r.inputDigest,
});

@Injectable()
export class EnterpriseIntakeService implements OnModuleInit, Executor {
  constructor(
    @Inject(OfficeGovernance) private readonly governance: OfficeGovernance,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(ApprovalService) private readonly approvals: ApprovalService,
    @Inject(EventDispatcher) private readonly dispatcher: EventDispatcher,
    @Inject(Outbox) private readonly outbox: Outbox,
    @Inject(ServiceAccountRepository) private readonly accounts: ServiceAccountRepository,
    @Inject(EnterpriseRequestRepository) private readonly requests: EnterpriseRequestRepository,
    @Inject(MissionTemplatesService) private readonly templates: MissionTemplatesService,
    @Inject(EnterpriseReadsService) private readonly reads: EnterpriseReadsService,
  ) {}

  onModuleInit(): void {
    this.approvals.registerExecutor(ACTION, this);
    // A request waiting for an approval that was rejected, expired, or whose making failed: it ends so.
    this.dispatcher.register({
      id: "enterprise.requests",
      types: ["ApprovalSettled"],
      handle: async (e) => {
        if (e.payload.action !== ACTION) return;
        const state = String(e.payload.state);
        if (state !== "rejected" && state !== "expired" && state !== "failed") return;
        await this.endWaiting(e.accountId, String(e.payload.approvalId), { state, reasonCode: `approval_${state}`, reason: reasonOf(`approval_${state}`) });
      },
    });
  }

  // ---- a request -----------------------------------------------------------------------------------------------------

  async ask(p: PresentedKey, departmentId: string, body: unknown, key: unknown, correlationId: string): Promise<IntakeAnswer> {
    if (!isIdempotencyKey(key)) throw invalid("idempotency_key_required", "Send an Idempotency-Key header (8-128 letters, digits, dots, dashes, colons or underscores) with every request: the same key is the same request, for ever.");
    const req = accepted(checkEnterpriseMissionRequest(body));
    if (!isWorkforceId(departmentId)) throw missing("The department");
    // What the key names: the request as it was sent (before any template is applied to it).
    const digest = requestDigest({ departmentId, templateId: req.templateId, input: req.input, externalRef: req.externalRef });
    const actor = externalActor(p, correlationId);
    const requestId = randomUUID();
    const outcome = await this.governance.command(actor, "enterprise.request", requestId, async (): Promise<Outcome> => {
      const sa = await this.liveAccount(p, new Date().toISOString());
      // Its time is read once its service account's row is held: every request it is counted after was made before it,
      // so none it is told to wait for leaves the window later than the window's own length.
      const at = new Date().toISOString();
      const prior = await this.requests.byKey(p.accountId, sa.id, key);
      if (prior !== null) {
        if (prior.requestDigest !== digest) throw conflictWith("idempotency_key_reused", "This Idempotency-Key was already used for a different request: a new request takes a new key.", { requestId: prior.id });
        return { row: prior, replayed: true };
      }
      if (!sa.grant.scopes.includes("missions:create")) throw refused("scope_missing", "This key's grant does not hold missions:create.");
      if (sa.grant.departmentId !== departmentId) throw missing("The department");
      if (!sa.grant.templateIds.includes(req.templateId)) throw missing("The mission template");
      const t = await this.currentTemplate(p.accountId, req.templateId, departmentId);
      const input = this.inputOf(t, req.input, req.externalRef);
      if (req.externalRef !== null) {
        const holder = await this.requests.holdingRef(p.accountId, sa.id, req.externalRef);
        if (holder !== null) throw conflictWith("external_ref_taken", "Another request of this service account holds this externalRef: one reference, one mission.", { requestId: holder.id });
      }
      await this.withinLimits(p.accountId, sa, at);
      const row = await this.decideAndKeep(actor, sa, { id: requestId, key, digest, at, template: t, input, externalRef: req.externalRef, credentialId: p.credentialId });
      // Recorded on the chain its decision already holds, then the office's version: the order every transaction takes them in.
      await this.governance.recorded(actor, "enterprise.request", "enterprise_request", requestId, 1, `${row.state}${row.reasonCode !== null ? `: ${row.reasonCode}` : ""}, template ${t.id} revision ${t.revision}`);
      await this.outbox.touched(p.accountId, ["enterprise"]);
      return { row, replayed: false };
    });
    const view = await this.reads.requestView(p.accountId, outcome.row);
    return { view, replayed: outcome.replayed, refusal: refusalOf(outcome.row, view) };
  }

  // The key's service account, its row held: still active, the key still live (it is one answer for all, as at the door).
  private async liveAccount(p: PresentedKey, at: string): Promise<ServiceAccountView> {
    const sa = await this.accounts.get(p.accountId, p.serviceAccountId, at, "update");
    const live = sa !== null && sa.state === "active" && sa.keys.some((k) => k.id === p.credentialId && k.state === "live");
    if (!live || sa === null) throw new ApiError(401, "api_key_invalid", "That is not a live key of an active service account.");
    return sa;
  }

  // The template's current revision, of an active template whose missions go to this department.
  private async currentTemplate(orbitId: string, templateId: string, departmentId: string): Promise<MissionTemplateView> {
    const t = await this.templates.get(orbitId, templateId);
    if (t.state !== "active") throw conflictWith("template_retired", reasonOf("template_retired"));
    if (t.document.target.kind !== "department" || t.document.target.departmentId !== departmentId) throw conflictWith("template_not_for_department", "This template's missions no longer go to this department: the account's owner changed it.");
    return t;
  }

  // The input, held to the template revision's schema (naming fields, never a value that was sent) -- and nothing shaped
  // like a key in it or in the reference: the mission's employee reads its input.
  private inputOf(t: MissionTemplateView, given: Record<string, unknown>, externalRef: string | null): TemplateInput {
    const checked = checkTemplateInput(t.document.inputSchema, given);
    if (!checked.ok) throw unprocessable("input_invalid", `The input does not fit the template's schema: ${checked.errors.join("; ")}`, { errors: checked.errors });
    const texts = [...Object.values(checked.value).filter((v): v is string => typeof v === "string"), ...(externalRef === null ? [] : [externalRef])];
    if (texts.some(holdsApiKey)) throw unprocessable("input_holds_key", "The request holds something shaped like an API key: a key is never part of a mission's input. Revoke that key if it was not meant to be sent.");
    return checked.value;
  }

  // The service account's limits, counted under its row's lock (two requests at once are counted one after the other).
  private async withinLimits(orbitId: string, sa: ServiceAccountView, at: string): Promise<void> {
    const l = sa.grant.limits;
    if (l.missionsPerHour === null && l.missionsPerDay === null && l.openMissions === null) return;
    const now = await this.requests.standing(orbitId, sa.id, at);
    if (l.missionsPerHour !== null && now.lastHour >= l.missionsPerHour) throw limited("quota_exceeded", `This service account asks for at most ${l.missionsPerHour} missions an hour.`, await this.requests.freesIn(orbitId, sa.id, at, "hour", l.missionsPerHour), { limit: "missionsPerHour" });
    if (l.missionsPerDay !== null && now.lastDay >= l.missionsPerDay) throw limited("quota_exceeded", `This service account asks for at most ${l.missionsPerDay} missions a day.`, await this.requests.freesIn(orbitId, sa.id, at, "day", l.missionsPerDay), { limit: "missionsPerDay" });
    if (l.openMissions !== null && now.open >= l.openMissions) throw limited("quota_exceeded", `This service account has at most ${l.openMissions} missions open at once: wait for one to end.`, null, { limit: "openMissions" });
  }

  // Decided under the account's policy, as the service account under its grant's department -- and kept, whatever the
  // decision: made now, waiting for the owner, or refused naming the decision.
  private async decideAndKeep(actor: Actor, sa: ServiceAccountView, r: { id: string; key: string; digest: string; at: string; template: MissionTemplateView; input: TemplateInput; externalRef: string | null; credentialId: string }): Promise<RequestRow> {
    const orbitId = actor.command.orbitId;
    const base = { id: r.id, serviceAccountId: sa.id, credentialId: r.credentialId, idempotencyKey: r.key, requestDigest: r.digest, departmentId: sa.grant.departmentId, templateId: r.template.id, templateRevision: r.template.revision, inputDigest: requestDigest(r.input), externalRef: r.externalRef, createdAt: r.at };
    const decision = await this.policy.decide(actor.governance, { action: ACTION, resource: r.id, environment: ENVIRONMENT, scope: "ACCOUNT", params: paramsOf(base), grantDepartmentId: sa.grant.departmentId });
    const none = { input: null, missionId: null, approvalId: null, decisionId: decision.decisionId, reasonCode: null, reason: null };
    if (decision.verdict === "deny") return this.requests.insert(orbitId, { ...base, ...none, state: "refused", reasonCode: "policy_denied", reason: reasonOf("policy_denied") });
    if (decision.verdict === "require_approval") {
      const summary = `${sa.name} asks for a mission from the template "${r.template.name}" (revision ${r.template.revision})${r.externalRef !== null ? `, reference ${r.externalRef}` : ""}.`;
      const approval = await this.approvals.request(actor.governance, { action: ACTION, environment: ENVIRONMENT, fingerprint: decision.fingerprint as string, params: paramsOf(base), summary, decisionId: decision.decisionId, workspaceId: null, agentId: null, runId: null, change: null });
      return this.requests.insert(orbitId, { ...base, ...none, state: "awaiting_approval", input: r.input, approvalId: approval.id });
    }
    const made = await this.make(actor, { id: r.id, externalRef: r.externalRef, serviceAccountId: sa.id }, { id: r.template.id, revision: r.template.revision }, r.input);
    if ("missionId" in made) return this.requests.insert(orbitId, { ...base, ...none, state: "accepted", missionId: made.missionId });
    return this.requests.insert(orbitId, { ...base, ...none, state: "refused", reasonCode: made.code, reason: reasonOf(made.code), decisionId: made.decisionId ?? decision.decisionId });
  }

  // The mission, made through the one command every template's mission is made by -- as the service account, from the
  // revision the request was held to, its input as data. What the engine refuses is said by its code (its own records of
  // the refusal stay in this transaction: the command keeps them in a savepoint of its own).
  private async make(actor: Actor, r: { id: string; externalRef: string | null; serviceAccountId: string }, pin: TemplatePin, input: TemplateInput): Promise<{ missionId: string } | { code: string; decisionId: string | null }> {
    try {
      const answer = await this.templates.createMission(actor, pin, input, `enterprise:${r.id}`, { kind: "enterprise", serviceAccountId: r.serviceAccountId, requestId: r.id, externalRef: r.externalRef });
      const body = answer.body as { missionId?: unknown; error?: { code?: unknown } };
      if (typeof body.missionId === "string") return { missionId: body.missionId };
      return { code: typeof body.error?.code === "string" ? body.error.code : "not_made", decisionId: null };
    } catch (err) {
      if (!(err instanceof DomainError)) throw err;
      const decisionId = (err.details as { decisionId?: unknown } | undefined)?.decisionId;
      return { code: err.code, decisionId: typeof decisionId === "string" ? decisionId : null };
    }
  }

  // ---- an approved request (the approval's executor) -----------------------------------------------------------------

  async fingerprintNow(approval: ApprovalRecord): Promise<string> {
    const r = await this.requests.byApproval(approval.accountId, approval.id);
    if (r === null || r.input === null) throw new Error("the request this approval was asked for no longer waits for it");
    return fingerprintOf(ACTION, ENVIRONMENT, paramsOf({ ...r, inputDigest: requestDigest(r.input) }), sha256);
  }

  // Whether the request may still be made: its service account active, the key it came with live, its grant still
  // holding the scope, the department and the template -- and the policy in effect, asked again AS the service account
  // (never as the person who approved), not denying it.
  async revalidate(approval: ApprovalRecord): Promise<string | null> {
    const r = await this.requests.byApproval(approval.accountId, approval.id);
    if (r === null || r.state !== "awaiting_approval") return "the request no longer waits for this approval";
    const sa = await this.accounts.get(approval.accountId, r.serviceAccountId, new Date().toISOString(), "update");
    if (sa === null || sa.state !== "active") return "its service account is disabled";
    if (!sa.keys.some((k) => k.id === r.credentialId && k.state === "live")) return "the key it was asked with is no longer live";
    if (!sa.grant.scopes.includes("missions:create") || sa.grant.departmentId !== r.departmentId || !sa.grant.templateIds.includes(r.templateId)) return "its service account's grant no longer lets it ask for this mission";
    const principal: External = { kind: "external", accountId: approval.accountId, serviceAccountId: sa.id, credentialId: r.credentialId, name: sa.name };
    const d = await this.policy.decide(contextOf(principal, `approval:${approval.id}`), { action: ACTION, resource: r.id, environment: ENVIRONMENT, scope: "ACCOUNT", params: paramsOf(r), grantDepartmentId: sa.grant.departmentId }, principal);
    return d.verdict === "deny" ? `the account's policy in effect denies it now (decision ${d.decisionId})` : null;
  }

  // Inside the transaction that spends the approval: the mission made, as the service account -- or the request ends
  // failed, saying why.
  async commitInConsume(approval: ApprovalRecord): Promise<ExecutionResult> {
    const orbitId = approval.accountId;
    const r = await this.requests.byApproval(orbitId, approval.id);
    if (r === null || r.state !== "awaiting_approval" || r.input === null) return { ok: false, outcome: "the request no longer waits for this approval" };
    const sa = await this.accounts.get(orbitId, r.serviceAccountId, new Date().toISOString());
    if (sa === null) return { ok: false, outcome: "its service account is gone" };
    const actor = externalActor({ accountId: orbitId, serviceAccountId: sa.id, credentialId: r.credentialId, name: sa.name, departmentId: sa.grant.departmentId }, `approval:${approval.id}`);
    const made = await this.make(actor, r, { id: r.templateId, revision: r.templateRevision }, r.input);
    const at = new Date().toISOString();
    if (!("missionId" in made)) {
      await this.requests.settle(orbitId, r.id, { state: "failed", reasonCode: made.code, reason: reasonOf(made.code), decisionId: made.decisionId }, at);
      await this.outbox.touched(orbitId, ["enterprise"]);
      return { ok: false, outcome: `its mission was not made: ${made.code}` };
    }
    await this.requests.settle(orbitId, r.id, { state: "accepted", missionId: made.missionId }, at);
    await this.outbox.touched(orbitId, ["enterprise"]);
    return { ok: true, outcome: `mission ${made.missionId} made` };
  }

  // A request waiting for an approval that ended without its action: it ends so (once; a later word changes nothing).
  private async endWaiting(orbitId: string, approvalId: string, to: Settlement): Promise<void> {
    const r = await this.requests.byApproval(orbitId, approvalId);
    if (r === null || r.state !== "awaiting_approval") return;
    await this.requests.settle(orbitId, r.id, to, new Date().toISOString());
    await this.outbox.touched(orbitId, ["enterprise"]);
  }
}
