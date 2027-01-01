// What every application command of the office does around its domain work: it acts for the account of the session that
// asked (never an account a request names), is decided under that account's policy before anything changes, and leaves
// an audit record -- a refusal too, in a transaction of its own so it outlives the rollback of the refused change.
import { Inject, Injectable } from "@nestjs/common";
import { RUN_SCOPES, type EnforcementScope } from "@orbit-web/governance-core";
import { currentCorrelation, viewer } from "../../../common/request-scope.js";
import { Db } from "../../../infra/db/db.js";
import { contextOf, labelOf, type GovernanceContext, type Owner, type Principal } from "../../../modules/auth/principal.js";
import { AuditService } from "../../../modules/governance/audit.service.js";
import { PolicyService, type Decision, type PolicyAsk } from "../../../modules/governance/policy.service.js";
import { DomainError, refused } from "../domain.js";
import { companyDeleting, entered } from "../infrastructure/company-gate.js";
import type { CommandContext } from "../infrastructure/outbox.js";

export interface Actor {
  owner: Owner | null;
  principal: Principal;
  command: CommandContext;
  governance: GovernanceContext;
  // (0.8.2) The department a grant the server resolved scopes this actor to -- a service account's: what it asks is
  // decided with that department's policy too. Never what a request says.
  grantDepartmentId?: string | null;
  // (0.9.1) The employee whose own work this is: what was narrowed for that employee decides it too, as it does for its
  // attempts.
  grantEmployeeId?: string | null;
}

// The person whose browser asked.
export function ownerActor(): Actor {
  const owner = viewer();
  const correlationId = currentCorrelation();
  return { owner, principal: owner, command: { orbitId: owner.accountId, actor: labelOf(owner), correlationId }, governance: contextOf(owner, correlationId) };
}

// THE OWNER'S OWN REQUEST, carried out later (a hiring request, once the CEO's plan is in): that person, as they are now
// (AccountsService.ownerNow), acting -- each action decided under the account's policy as their own click is, and recorded
// as theirs. The request is the correlation. Never a service standing in for a person.
export function deferredOwnerActor(owner: Owner, correlationId: string): Actor {
  return { owner, principal: owner, command: { orbitId: owner.accountId, actor: labelOf(owner), correlationId }, governance: contextOf(owner, correlationId) };
}

// Orbit Web itself, for an account (a worker, a scheduler, a consumer).
export function systemActor(orbitId: string, id: string, correlationId: string, causationId: string | null = null): Actor {
  const principal: Principal = { kind: "system", id, accountId: orbitId };
  return { owner: null, principal, command: { orbitId, actor: labelOf(principal), correlationId, causationId }, governance: contextOf(principal, correlationId) };
}

// (0.8.2) AN EXTERNAL SYSTEM, by a live key of one of the account's service accounts: its own principal (never the
// owner's, never Orbit Web's), decided under its grant's department. The request is its correlation.
export function externalActor(p: { accountId: string; serviceAccountId: string; credentialId: string; name: string; departmentId: string }, correlationId: string): Actor {
  const principal: Principal = { kind: "external", accountId: p.accountId, serviceAccountId: p.serviceAccountId, credentialId: p.credentialId, name: p.name };
  return { owner: null, principal, command: { orbitId: p.accountId, actor: labelOf(principal), correlationId }, governance: contextOf(principal, correlationId), grantDepartmentId: p.departmentId };
}

// (0.8.2) AUTOMATION, under one of the account's automation grants: Orbit Web's own task -- never the owner, never an
// external system -- named by the grant it acts under, and decided with the department that grant let it start work in.
// An event is its correlation, the execution its cause.
export function automationActor(orbitId: string, grantId: string, departmentId: string, correlationId: string, causationId: string | null = null): Actor {
  return { ...systemActor(orbitId, `automation:${grantId}`, correlationId, causationId), grantDepartmentId: departmentId };
}

// (0.9.1, ADR 0069) AN EMPLOYEE'S OWN WORK, begun by Orbit Web for a responsibility a person said yes to: Orbit Web's task,
// named by the employee it is for -- never the owner, and never the employee's run, which begins nothing. Its department's
// policy decides with the company's (`departmentId` null: the CEO has none), and so does what was narrowed for it alone.
export function autonomyActor(orbitId: string, e: { id: string; departmentId: string | null }, correlationId: string, causationId: string | null = null): Actor {
  return { ...systemActor(orbitId, `autonomy:${e.id}`, correlationId, causationId), grantDepartmentId: e.departmentId, grantEmployeeId: e.id };
}

// AN EMPLOYEE'S ATTEMPT as the actor of what it asks through its tools -- a plan, a review of a part, a question, a
// hand-in: its OWN principal (the run's binding names the employee, its assignment and its department), never a service
// standing in for it, and decided at the employee's scope. The run is its correlation, so every record says which attempt.
export function employeeActor(governance: GovernanceContext, runId: string): Actor {
  const correlationId = `run:${runId}`;
  const principal = governance.principal;
  return { owner: null, principal, command: { orbitId: governance.accountId ?? "", actor: labelOf(principal), correlationId }, governance: { ...governance, correlationId } };
}

// A COMMAND ONLY A PERSON GIVES (0.8.2): deciding on a result (accept it, ask for a revision), stopping or restarting
// work, answering for the owner, re-pinning or handing work over, attesting a delivery. The policy decides these as
// work.assign or notification.send, and a key or an automation that may GIVE work must never decide on its result,
// whatever a rule allows -- so anyone but the account's owner, in their own browser, is refused before the policy is
// asked (as an approval is decided by a person only).
export function assertPerson(actor: Actor, what: string): void {
  if (actor.owner === null || actor.principal.kind !== "owner") throw refused("person_only", `Only the account's owner ${what}: never an external system, an automation or an employee.`);
}

// (0.9.1) What a person's command changes of the ACCOUNT, never of its company: what Orbit Today reads for them, the mailboxes
// and the Microsoft app they signed in with. These stay when the company goes, so they go on while it does.
const ACCOUNTS_OWN = ["today.connection.", "today.conversation.", "today.plan.", "today.preferences.", "today.sign_in.", "today.source.", "today.sync.", "email.connection.", "email.sign_in.", "microsoft.app."];

// Orbit Web itself, never a grant somebody gave an automation: what it has under way for a company being deleted, it ends.
const isOrbitWeb = (actor: Actor): boolean => actor.principal.kind === "system" && actor.grantDepartmentId === undefined;

// The decision a refusal was made on, kept beside the error it threw (a refusal's own transaction records it again).
const REFUSED_ON = new WeakMap<DomainError, Decision>();

// The scope a principal's decisions are at: a run's (an employee's assignment, a chat, research), else the account.
const scopeOf = (p: Principal): EnforcementScope => (p.kind === "agent" ? RUN_SCOPES[p.binding.kind] : "ACCOUNT");

// Whom a grant the server resolved has an actor's requests decided as: a department's, one employee's.
export const grantOf = (actor: Actor): Pick<PolicyAsk, "grantDepartmentId" | "grantEmployeeId"> => ({ grantDepartmentId: actor.grantDepartmentId ?? null, grantEmployeeId: actor.grantEmployeeId ?? null });

@Injectable()
export class OfficeGovernance {
  constructor(
    @Inject(Db) private readonly db: Db,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // The account's policy decides the action (and records the decision); anything but allow refuses the command. `grant`:
  // whether the actor holds what the action needs beyond the rules (a lead's room in its quota of assistants), established
  // by the caller -- one not held is a deny the decision records as NO_GRANT, whatever the rules say.
  async authorize(actor: Actor, action: string, resource: string, params: Record<string, unknown> = {}, scope: EnforcementScope = scopeOf(actor.principal), grant?: "held" | "not_held"): Promise<Decision> {
    const decision = await this.policy.decide(actor.governance, { action, resource, scope, params, ...(grant !== undefined ? { grant } : {}), ...grantOf(actor) });
    if (decision.verdict === "allow") return decision;
    const why = decision.verdict === "require_approval" ? "needs an approval the office does not ask for yet" : `is not allowed (${decision.reasonCodes.join(", ")})`;
    throw this.refusedOn(decision, refused("policy_denied", `The account's policy ${why}: ${action}. Decision ${decision.decisionId}.`, { decisionId: decision.decisionId, action, reasonCodes: decision.reasonCodes }));
  }

  // A refusal, and the decision it was made on: what `command` records of it cites that decision, and keeps it.
  refusedOn(decision: Decision, err: DomainError): DomainError {
    REFUSED_ON.set(err, decision);
    return err;
  }

  // A READ A PAGE REPEATS (0.9.0, Orbit Today): the policy in effect is asked every time, by the same evaluation, but a
  // read it allows leaves no record -- a page that follows the account reads itself again at every change, and a record
  // each time would bury the chain and make reads wait for one another on its lock. One it does not allow is decided as
  // any other request is: recorded, and refused.
  async authorizeRead(actor: Actor, action: string, resource: string): Promise<void> {
    if (!(await this.mayRead(actor, action, resource))) await this.authorize(actor, action, resource);
  }

  // Whether the policy in effect lets it be read, for a page that leaves out what it does not: nothing is refused, so
  // nothing is recorded.
  async mayRead(actor: Actor, action: string, resource: string): Promise<boolean> {
    const asked = await this.policy.preview(actor.governance, { action, resource, scope: scopeOf(actor.principal), ...grantOf(actor) });
    return asked.verdict === "allow";
  }

  // Holds the account's audit chain to the end of the command's transaction (AuditService.holdChain). A command that locks
  // a row before its decision is recorded -- to compare the version a person read, say -- holds the chain first: whoever
  // holds the chain and then locks that row (a delivery decided, a mission made from a template) and this command then
  // wait for one another in turn, never each for a lock the other holds.
  async holdChain(actor: Actor): Promise<void> {
    await this.audit.holdChain(actor.command.orbitId);
  }

  async recorded(actor: Actor, command: string, aggregate: string, aggregateId: string, version: number, detail = ""): Promise<void> {
    await this.audit.record(actor.governance, { type: "office.command", outcome: "done", data: { command, aggregate, aggregateId, version, detail: detail.slice(0, 300) } });
  }

  // A person's look into what an employee keeps (Governance → Employee desks): what was looked at -- the folder or the
  // file, its size, the desk's version -- never what it holds.
  async looked(actor: Actor, look: { employeeId: string; path: string; kind: "dir" | "file"; bytes: number; deskVersion: number }): Promise<void> {
    await this.audit.record(actor.governance, { type: "office.desk.read", outcome: "done", data: { ...look } });
  }

  // A lead shared data with a part of its team on purpose: what (a source revision, a predecessor's hand-in), to whom,
  // from where -- never the data itself.
  async shared(actor: Actor, share: { missionId: string; recipient: string; kind: "source" | "handoff"; ref: string; mode: "summary" | "full"; origin: string }): Promise<void> {
    await this.audit.record(actor.governance, { type: "office.data.shared", outcome: "done", data: { ...share } });
  }

  // Runs `work` in one transaction; when it is refused, the refusal is recorded in a transaction of its own -- with the
  // policy decision it was refused on, whose own record went with the rollback (the refusal cites it by id). Of a company
  // being deleted nothing is changed any more (0.9.1), whoever asks.
  async command<T>(actor: Actor, name: string, aggregateId: string, work: () => Promise<T>): Promise<T> {
    try {
      return await this.db.tx(async () => {
        const open = await entered(this.db, actor.command.orbitId);
        if (!open && !isOrbitWeb(actor) && !ACCOUNTS_OWN.some((own) => name.startsWith(own))) throw companyDeleting();
        return work();
      });
    } catch (err) {
      if (err instanceof DomainError && err.code !== "not_found") {
        const decision = REFUSED_ON.get(err);
        await this.db
          .tx(async () => {
            if (decision !== undefined) await this.policy.recordAgain(decision);
            await this.audit.record(actor.governance, { type: "office.refused", outcome: "refused", decisionId: decision?.decisionId ?? null, data: { command: name, aggregateId, cause: err.code } });
          })
          .catch(() => undefined);
      }
      throw err;
    }
  }
}
