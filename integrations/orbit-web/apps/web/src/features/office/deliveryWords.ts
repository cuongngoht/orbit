// HOW A DELIVERY AND ITS DESTINATION ARE SAID (0.8.2), the same on every page that shows one -- a mission's deliveries,
// a destination's, the approval a delivery waits on. A result the owner accepted is never said delivered on a guess:
// SENT is the receiver's own receipt (a Needs-me item, a webhook's 2xx, a person's word), and a mail its mailbox's
// provider took is said taken (ACCEPTED_BY_PROVIDER), which says nothing of whether it reached anyone.
import type { DeliveryAttemptState, DeliveryRoute, DeliveryState, DestinationKind, DestinationState } from "@orbit-web/contracts";
import type { MessageKey } from "../../i18n";
import type { Tone } from "./AutomationParts";

export const DELIVERY_STATE_KEYS: Record<DeliveryState, MessageKey> = {
  PENDING: "office.delivery.state.PENDING",
  PENDING_CHANNEL: "office.delivery.state.PENDING_CHANNEL",
  AWAITING_APPROVAL: "office.delivery.state.AWAITING_APPROVAL",
  READY: "office.delivery.state.READY",
  SENDING: "office.delivery.state.SENDING",
  RETRY_WAIT: "office.delivery.state.RETRY_WAIT",
  SENT: "office.delivery.state.SENT",
  ACCEPTED_BY_PROVIDER: "office.delivery.state.ACCEPTED_BY_PROVIDER",
  NEEDS_RECONCILIATION: "office.delivery.state.NEEDS_RECONCILIATION",
  FAILED: "office.delivery.state.FAILED",
  CANCELLED: "office.delivery.state.CANCELLED",
};

// Only the receiver's receipt is a success; a person is asked in the states that wait for one.
export const DELIVERY_STATE_TONES: Record<DeliveryState, Tone> = {
  PENDING: "subtle",
  PENDING_CHANNEL: "warning",
  AWAITING_APPROVAL: "warning",
  READY: "informative",
  SENDING: "informative",
  RETRY_WAIT: "warning",
  SENT: "success",
  ACCEPTED_BY_PROVIDER: "informative",
  NEEDS_RECONCILIATION: "danger",
  FAILED: "danger",
  CANCELLED: "subtle",
};

// What a state means for whoever reads it, in a sentence (null: the state says it all) -- by its state, but for a
// schedule's outside recipient, which nothing of Orbit Web sends to: it is delivered by a person, or called off.
export const noteOf = (d: { state: DeliveryState; route: DeliveryRoute }): MessageKey | null =>
  d.route === "external" && d.state === "PENDING_CHANNEL" ? "office.delivery.note.PENDING_CHANNEL_external" : DELIVERY_STATE_NOTES[d.state];

const DELIVERY_STATE_NOTES: Record<DeliveryState, MessageKey | null> = {
  PENDING: null,
  PENDING_CHANNEL: "office.delivery.note.PENDING_CHANNEL",
  AWAITING_APPROVAL: "office.delivery.note.AWAITING_APPROVAL",
  READY: null,
  SENDING: "office.delivery.note.SENDING",
  RETRY_WAIT: null,
  SENT: null,
  ACCEPTED_BY_PROVIDER: "office.delivery.note.ACCEPTED_BY_PROVIDER",
  NEEDS_RECONCILIATION: "office.delivery.note.NEEDS_RECONCILIATION",
  FAILED: null,
  CANCELLED: null,
};

// How it goes: into a person's Needs me, by a person (a schedule's outside recipient), to a webhook, by mail.
export const DELIVERY_ROUTE_KEYS: Record<DeliveryRoute, MessageKey> = {
  inbox: "office.delivery.route.inbox",
  external: "office.delivery.route.external",
  webhook: "office.delivery.route.webhook",
  email: "office.delivery.route.email",
};

export const ATTEMPT_STATE_KEYS: Record<DeliveryAttemptState, MessageKey> = {
  sending: "office.delivery.try.sending",
  succeeded: "office.delivery.try.succeeded",
  failed: "office.delivery.try.failed",
  unknown: "office.delivery.try.unknown",
};

export const DESTINATION_KIND_KEYS: Record<DestinationKind, MessageKey> = {
  inbox: "office.destination.kind.inbox",
  webhook: "office.destination.kind.webhook",
  email: "office.destination.kind.email",
};

export const DESTINATION_STATE_KEYS: Record<DestinationState, MessageKey> = {
  enabled: "office.destination.state.enabled",
  disabled: "office.destination.state.disabled",
  retired: "office.destination.state.retired",
};

export const DESTINATION_STATE_TONES: Record<DestinationState, Tone> = { enabled: "success", disabled: "warning", retired: "informative" };
