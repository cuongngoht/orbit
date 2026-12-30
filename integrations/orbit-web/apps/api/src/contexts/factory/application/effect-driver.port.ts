// WHO CARRIES A PROPOSAL OUT, out there (Factory context, a port; ADR 0065 §15, ADR 0067 F8): the one place where the Factory
// writes to a provider. Everything around it -- who may, once only, what became of it -- is Orbit Web's own
// (pull-request-worker.ts, external-effects.service.ts); a driver reads what is out there, makes one write when it is told
// to, and says what it saw.
//
// A driver that carries an operation out by itself says so (`serves`): its steps are then the worker's. What a driver cannot
// carry out at all it says too (`carries`), so that no work is given that asks for it; and it is refused, by name, and never
// made up.
import type { DispatchIntentRecord, EffectStep, ExternalAttemptRecord, ExternalOperationKind, ExternalProposalRecord } from "../domain/external-effects.js";
import type { SeenPullRequest } from "../domain/pull-request.js";

export const EXTERNAL_EFFECT_DRIVER = Symbol("FACTORY_EXTERNAL_EFFECT_DRIVER");
export const EXTERNAL_EFFECT_FAULT = Symbol("FACTORY_EXTERNAL_EFFECT_FAULT");

// Where a test stops the process.
export type ExternalCrashPoint =
  | "before_consume"
  | "after_consume_before_dispatch"
  | "after_attempt_before_send"
  | "after_provider_before_persist"
  | "after_result_before_wake";

export type ExternalEffectFaultHook = (point: ExternalCrashPoint, ctx: Record<string, unknown>) => void | Promise<void>;

interface Seen {
  readonly remoteRef: string;
  readonly remoteSha?: string | null;
  readonly remoteTree?: string | null;
  readonly baseCommit?: string | null;
  readonly providerPayload?: Record<string, unknown>;
  // Of a pull request: itself, as its provider has it.
  readonly pull?: SeenPullRequest;
}

// What one write came to. Each was read back at its provider before it is said, but for `unknown`.
export type DriverExecuteOutcome =
  | (Seen & { readonly status: "confirmed"; readonly queued?: boolean })
  // The first of two steps: the branch stands out there, at the commit that was decided on.
  | (Seen & { readonly status: "branch_pushed"; readonly remoteSha: string })
  | { readonly status: "unknown"; readonly reason: string; readonly providerPayload?: Record<string, unknown> }
  // Something stands out there that is not what was decided on: a person has to look.
  | { readonly status: "mixed"; readonly reason: string; readonly providerPayload?: Record<string, unknown> }
  // Certainly not done. `retryAfterMs`: it was not taken now, and may be tried again after that long.
  | { readonly status: "failed"; readonly reason: string; readonly retryAfterMs?: number; readonly providerPayload?: Record<string, unknown> };

export type DriverReadbackOutcome =
  | (Seen & { readonly outcome: "confirmed" })
  | (Seen & { readonly outcome: "branch_only"; readonly remoteSha: string })
  | { readonly outcome: "not_found" }
  | { readonly outcome: "ambiguous"; readonly matches: number; readonly reason: string };

// Whether what is out there still fits what was decided on.
export type Preconditions =
  // `done`: it stands out there already, as this proposal asks, so there is nothing to write.
  | { readonly ok: true; readonly done?: DriverExecuteOutcome }
  // `moved`: what it was made on is not there any more, so what was decided counts for nothing. `mixed`: something else
  // stands where it should, and a person has to look.
  | { readonly ok: false; readonly reason?: string; readonly moved?: boolean; readonly mixed?: boolean };

// What a step needs that takes a while, made before its attempt is written down.
export interface Prepared {
  release(): Promise<void>;
}

export interface ExternalEffectDriver {
  serves?(operation: ExternalOperationKind): boolean;
  // (One that does not say carries everything out.)
  carries?(operation: ExternalOperationKind): boolean;
  // Reads only. One that throws could not be asked now.
  checkPreconditions(proposal: ExternalProposalRecord, step?: EffectStep): Promise<Preconditions>;
  // Everything heavy of a step, before anything of it is sent: or why it cannot be done.
  prepare?(proposal: ExternalProposalRecord, step: EffectStep): Promise<Prepared | { readonly refused: string; readonly moved?: boolean }>;
  // ONE write. One that throws may have been made.
  executeEffect(input: {
    proposal: ExternalProposalRecord;
    intent: DispatchIntentRecord;
    attemptNo: number;
    idempotencyToken: string;
    prepared?: Prepared | null;
  }): Promise<DriverExecuteOutcome>;
  // Reads only.
  readback(input: {
    proposal: ExternalProposalRecord;
    intent: DispatchIntentRecord;
    latestAttempt: ExternalAttemptRecord | null;
  }): Promise<DriverReadbackOutcome>;
}

const notConfigured = (p: ExternalProposalRecord): string => `External provider driver is not configured for ${p.operationKind} on ${p.providerTarget}.`;

// Nothing carries it out: refused, and said so.
export class DefaultExternalEffectDriver implements ExternalEffectDriver {
  carries(): boolean {
    return false;
  }

  async checkPreconditions(): Promise<Preconditions> {
    return { ok: true };
  }

  async executeEffect({ proposal }: { proposal: ExternalProposalRecord }): Promise<DriverExecuteOutcome> {
    return { status: "failed", reason: notConfigured(proposal) };
  }

  async readback(): Promise<DriverReadbackOutcome> {
    return { outcome: "not_found" };
  }
}
