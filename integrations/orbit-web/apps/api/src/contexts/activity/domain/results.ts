// WHAT CAME OF IT (Activity domain, pure; ADR 0067): the states each kind of work has at its owner, and the one of the log's
// few words that each of them comes to. Every list here is its owner's own, so a state that is added there has to be given a
// word here before anything compiles.
import type { ActivityEntryKind, ActivityResult, DeliveryState, EmailOutboundState, PullReviewState, TeamsOutboundState, TodaySyncState, TriggerExecutionState } from "@orbit-web/contracts";
import type { AttemptState } from "../../factory/domain/external-effects.js";

const READING: Record<TodaySyncState, ActivityResult> = { queued: "waiting", running: "running", completed: "done", partial: "partly", failed: "failed", cancelled: "skipped" };

const REMINDER: Record<"scheduled" | "told" | "cancelled", ActivityResult> = { scheduled: "waiting", told: "done", cancelled: "skipped" };

// A try at the day's plan: asked for, begun, and how it ended.
const PLAN: Record<"asked" | "begun" | "made" | "failed" | "interrupted" | "cancelled", ActivityResult> = {
  asked: "waiting",
  begun: "running",
  made: "done",
  failed: "failed",
  interrupted: "failed",
  cancelled: "skipped",
};

// What a rule made of an event: that nothing was allowed to start is a failure to whoever switched the rule on; that it was
// not to start -- too soon after the last, or its owner said no -- is none.
const EVENT: Record<TriggerExecutionState, ActivityResult> = {
  pending: "waiting",
  awaiting_approval: "waiting",
  started: "done",
  skipped: "skipped",
  rejected: "skipped",
  expired: "skipped",
  refused: "failed",
  failed: "failed",
};

const REVIEW: Record<PullReviewState, ActivityResult> = {
  preparing: "running",
  asked: "waiting",
  working: "running",
  checking: "running",
  ready: "done",
  outdated: "skipped",
  stopped: "skipped",
  let_go: "skipped",
};

const STEP: Record<AttemptState, ActivityResult> = { in_flight: "running", confirmed: "done", failed: "failed", unknown: "unknown", ambiguous: "unknown" };

const MAIL: Record<EmailOutboundState, ActivityResult> = {
  draft: "waiting",
  awaiting_approval: "waiting",
  ready: "waiting",
  sending: "running",
  accepted_by_provider: "done",
  unknown: "unknown",
  needs_reconciliation: "unknown",
  failed: "failed",
  refused: "failed",
  rejected: "skipped",
  expired: "skipped",
  cancelled: "skipped",
};

const MESSAGE: Record<TeamsOutboundState, ActivityResult> = {
  awaiting_approval: "waiting",
  ready: "waiting",
  sending: "running",
  sent: "done",
  unknown: "unknown",
  failed: "failed",
  refused: "failed",
  rejected: "skipped",
  expired: "skipped",
  cancelled: "skipped",
};

const RESULT: Record<DeliveryState, ActivityResult> = {
  PENDING: "waiting",
  PENDING_CHANNEL: "waiting",
  AWAITING_APPROVAL: "waiting",
  READY: "waiting",
  RETRY_WAIT: "waiting",
  SENDING: "running",
  SENT: "done",
  ACCEPTED_BY_PROVIDER: "done",
  NEEDS_RECONCILIATION: "unknown",
  FAILED: "failed",
  CANCELLED: "skipped",
};

export const COMES_TO: Record<ActivityEntryKind, Readonly<Record<string, ActivityResult>>> = {
  reading: READING,
  briefing: { made: "done" },
  reminder: REMINDER,
  plan: PLAN,
  event: EVENT,
  review: REVIEW,
  step: STEP,
  mail: MAIL,
  message: MESSAGE,
  result: RESULT,
};

// The states of a kind of work that come to one of these (all of them, when none is asked for).
export const statesOf = (kind: ActivityEntryKind, result: ActivityResult | null): string[] =>
  Object.entries(COMES_TO[kind]).flatMap(([state, comesTo]) => (result === null || comesTo === result ? [state] : []));
