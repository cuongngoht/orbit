// WHETHER A PULL REQUEST OF THE FACTORY'S MAY BE, asked of whoever says so -- when it is proposed, when a person approves it,
// and again just before each thing that is written out there (ADR 0067 F8). What counts is what they say THEN: a right is
// used at a moment, and one that stood when the change was proposed proves nothing later.
//
//   the work       its order goes on, and the change is still its verified candidate
//   the Factory    it is not suspended
//   the engineer   they are at work, and may write to that repository and to that branch of it
//   the project    its binding names that repository and those branches, and lets those files be touched
//   the policy     it lets the engineer use the repository, and does not deny the pull request
//
// It may go WITHOUT a person's approval only when all four of these say so in as many words: the installation, the project's
// binding, the account's policy, and the change itself, which touches no file held apart. A setting nobody made is no yes.
import { Inject, Injectable } from "@nestjs/common";
import type { AppConfig } from "../../../config/config.js";
import { APP_CONFIG } from "../../../core/tokens.js";
import { RunBindingStore, type RunBinding } from "../../../infra/governance/stores.js";
import { contextOf, type GovernanceContext } from "../../../modules/auth/principal.js";
import { writeRefusal, type WriteAsk } from "../../../modules/employee-access/connector-access.js";
import { EffectiveAccessService } from "../../../modules/employee-access/effective-access.service.js";
import { PolicyService, type Decision, type PolicyAsk } from "../../../modules/governance/policy.service.js";
import { conflictWith } from "../../shared/domain.js";
import { fingerprintParamsFor, type ExternalProposalRecord } from "../domain/external-effects.js";
import { judge, type ProjectRules } from "../domain/project-rules.js";
import { pinsOf, resourceOf, type PullRequestPins } from "../domain/pull-request.js";
import { pathWords } from "../domain/touched.js";
import { FactoryRepository, type FactoryOrderStanding } from "../infrastructure/factory.repository.js";
import { FactoryVerifierService } from "./factory-verifier.service.js";

// Where a pull request is, as a policy's rule names it: it changes no running system.
export const PULL_REQUEST_ENVIRONMENT = "development";

// What of a proposal is asked about: as it is kept, or is about to be.
export type AskedFor = Pick<ExternalProposalRecord, "id" | "orderId" | "actionKind" | "environment" | "providerTarget" | "operationDigest" | "payload"> & {
  readonly runId?: string | null;
  readonly repositoryId?: string | null;
};

export type Standing =
  | {
      readonly ok: true;
      readonly order: FactoryOrderStanding;
      readonly binding: RunBinding;
      // The policy's decision, where it was recorded.
      readonly decisionId: string | null;
      // Why it waits for a person's approval (null: it may go without one).
      readonly asks: string | null;
      // How often the Factory was suspended so far: what was let go before the last time does not go on by itself.
      readonly suspendedCount: number;
      // The last word of its project by which none went without a person's approval, whatever it says now (null: there is none).
      readonly lastAsked: { readonly project: string; readonly revision: number } | null;
    }
  // What becomes of it: its work is over; it is of an earlier candidate; it may not be; or nothing is begun just now. And the
  // policy's decision that refused it, where one did and it was recorded.
  | { readonly ok: false; readonly why: string; readonly then: "cancelled" | "superseded" | "failed" | "waits"; readonly decision?: Decision };

const no = (then: Extract<Standing, { ok: false }>["then"], why: string, decision: Decision | null = null): Standing => ({ ok: false, then, why, ...(decision === null ? {} : { decision }) });

// The write as the employee's access is asked of it.
export const writeOf = (p: Pick<PullRequestPins, "connector" | "owner" | "project" | "repository" | "baseBranch" | "headBranch">): WriteAsk => ({
  connector: p.connector,
  operation: "pull_request",
  owner: p.owner,
  container: p.connector === "azure" ? (p.project ?? "") : p.repository,
  repository: p.repository,
  baseBranch: p.baseBranch,
  headBranch: p.headBranch,
});

// The repository as the policy's rules on connectors name it.
const connectorOf = (p: PullRequestPins): string => (p.connector === "azure" ? `azure-devops:${p.owner}/${p.project ?? ""}` : `github:${p.owner}/${p.repository}`);

const isTheirs = (b: RunBinding, orbitId: string, employeeId: string): boolean => b.kind === "assignment" && b.resourceKind === "employee" && b.resourceId === employeeId && b.accountId === orbitId;

@Injectable()
export class PullRequestRights {
  constructor(
    @Inject(APP_CONFIG) private readonly config: AppConfig,
    @Inject(FactoryRepository) private readonly factory: FactoryRepository,
    @Inject(FactoryVerifierService) private readonly verifier: FactoryVerifierService,
    @Inject(EffectiveAccessService) private readonly access: EffectiveAccessService,
    @Inject(PolicyService) private readonly policy: PolicyService,
    @Inject(RunBindingStore) private readonly bindings: RunBindingStore,
  ) {}

  // `decide`: the policy's word is a decision, recorded in the caller's transaction (which holds the account's audit chain).
  // Without it, it is only asked: the look before anybody out there is, or before a transaction is begun.
  async standing(orbitId: string, p: AskedFor, decide = false): Promise<Standing> {
    const pins = pinsOf(p.payload);
    const order = await this.factory.orderById(orbitId, p.orderId);
    if (order === null) return no("failed", "its work order is not there any more");
    if (order.over !== null) return no("cancelled", order.over);
    const position = await this.factory.position(orbitId);
    if (position === null || position.suspendedAt !== null) return no("waits", "the Software Factory is suspended, and nothing new is begun");
    const candidate = await this.candidate(orbitId, order.id, pins);
    if (candidate !== null) return candidate;
    const held = await this.access.ofEmployee(orbitId, order.employeeId);
    if (held === null || !held.holder.active) return no("failed", "the Software Factory's engineer is not at work now");
    const refusal = writeRefusal(held.map, writeOf(pins));
    if (refusal !== null || !held.map.repositories.some((r) => r.entry.id === p.repositoryId)) return no("failed", `the engineer's access does not let it: ${refusal ?? "that repository is registered anew since"}`);
    const rules = await this.rulesOf(orbitId, order);
    const judged = judge(rules, { ...pins, repositoryId: p.repositoryId ?? "", protectedBranches: [] });
    if (judged.refusal !== null) return no("failed", judged.refusal.message);
    const unsaid = judged.guarded.filter((path) => !pins.guarded.includes(path));
    if (unsaid.length > 0) return no("failed", `it touches ${pathWords(unsaid)}, which is held apart since it was proposed: it is proposed again, so that whoever decides on it is told`);
    return this.decided(orbitId, p, pins, { order, rules, guarded: judged.guarded, suspendedCount: position.suspendedCount }, decide);
  }

  // Why the change is not the work's verified candidate any more (null: it is).
  private async candidate(orbitId: string, orderId: string, pins: PullRequestPins): Promise<Standing | null> {
    const now = (await this.factory.latestCheckpoint(orbitId, orderId))?.candidateTree ?? null;
    if (now !== pins.candidateTree) return no("superseded", `the work order has another candidate now (${(now ?? "none").slice(0, 12)}, and this one is ${pins.candidateTree.slice(0, 12)})`);
    // (How fresh what was read of a database is was asked when it was proposed: a decision takes a person longer.)
    const gate = await this.verifier.checkOrderGate(orbitId, orderId, { candidateTree: pins.candidateTree, requireFreshEvidence: false });
    return gate.ok ? null : no("superseded", `its change does not count as verified any more: ${gate.problems.join(" ")}`);
  }

  // The project's word on it now. (Work that is to come to a pull request was given to the Factory for one.)
  async rulesOf(orbitId: string, order: Pick<FactoryOrderStanding, "projectBindingId">): Promise<ProjectRules> {
    const project = order.projectBindingId === null ? null : await this.factory.getBinding(orbitId, order.projectBindingId);
    if (project === null) throw conflictWith("project_binding_required", "This work names no project, and nothing says what a pull request of it may be.");
    return project;
  }

  private async decided(orbitId: string, p: AskedFor, pins: PullRequestPins, of: { order: FactoryOrderStanding; rules: ProjectRules; guarded: readonly string[]; suspendedCount: number }, decide: boolean): Promise<Standing> {
    const runId = p.runId ?? null;
    const binding = runId === null ? null : await this.bindings.get(orbitId, runId);
    if (binding === null || !isTheirs(binding, orbitId, of.order.employeeId)) return no("failed", "the attempt that proposed it is not known any more");
    // Decided as the engineer that proposed it, never as whoever approves it or as Orbit Web.
    const ctx = contextOf({ kind: "agent", binding });
    const use = await this.asked(ctx, { action: "tool.connector", resource: connectorOf(pins), scope: "ACCOUNT_EMPLOYEE", params: { connector: connectorOf(pins) }, grant: "held" }, decide);
    if (use.verdict !== "allow") return no("failed", `the account's policy does not let the engineer use ${connectorOf(pins)}${use.said}`, use.decision);
    const d = await this.asked(ctx, { action: "repository.pull_request", resource: resourceOf(pins), environment: PULL_REQUEST_ENVIRONMENT, scope: "ACCOUNT_EMPLOYEE", params: fingerprintParamsFor(p), grant: "held" }, decide);
    if (d.verdict === "deny") return no("failed", `the account's policy does not let a pull request be opened on ${resourceOf(pins)}${d.said}`, d.decision);
    const revision = of.order.projectBindingId === null ? null : await this.factory.lastThatAsked(orbitId, of.order.projectBindingId);
    const lastAsked = revision === null ? null : { project: of.rules.name, revision };
    return { ok: true, order: of.order, binding, decisionId: d.decision?.decisionId ?? null, asks: this.asksWhy(of.rules, of.guarded, d.verdict), suspendedCount: of.suspendedCount, lastAsked };
  }

  // (A decision is named only where it is one: what is asked without deciding leaves no record.)
  private async asked(ctx: GovernanceContext, ask: PolicyAsk, decide: boolean): Promise<{ verdict: string; decision: Decision | null; said: string }> {
    if (!decide) {
      const { verdict, reasonCodes } = await this.policy.preview(ctx, ask);
      return { verdict, decision: null, said: ` (${reasonCodes.join(", ") || verdict})` };
    }
    const d = await this.policy.decide(ctx, ask);
    return { verdict: d.verdict, decision: d, said: ` (${d.reasonCodes.join(", ") || d.verdict}; decision ${d.decisionId})` };
  }

  private asksWhy(rules: ProjectRules, guarded: readonly string[], verdict: string): string | null {
    if (verdict !== "allow") return "the account's policy asks a person to approve it";
    if (!this.config.factory.automaticPullRequests) return "this installation opens none without a person's approval";
    if (!rules.config.automaticPullRequests) return `the project ${rules.name} does not let one go without a person's approval`;
    return guarded.length > 0 ? `it touches ${pathWords(guarded)}` : null;
  }
}
