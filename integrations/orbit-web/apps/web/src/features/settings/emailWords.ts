// THE WORDS A MAILBOX'S STATES ARE SHOWN IN (0.8.2), wherever a page shows one: a connection's, and a proposed mail's --
// which never says "delivered", because the furthest Orbit Web can know is that the provider took it.
import type { BadgeProps } from "@fluentui/react-components";
import type { EmailConnectionState, EmailOutboundState, EmailProviderKind } from "@orbit-web/contracts";
import type { MessageKey } from "../../i18n";

export interface StateWord {
  key: MessageKey;
  color: BadgeProps["color"];
}

export const PROVIDER_NAME: Readonly<Record<EmailProviderKind, MessageKey>> = {
  microsoft: "settings.email.provider.microsoft",
  google: "settings.email.provider.google",
};

export const CONNECTION_STATE: Readonly<Record<EmailConnectionState, StateWord>> = {
  connected: { key: "settings.email.state.connected", color: "success" },
  reauth_required: { key: "settings.email.state.reauthRequired", color: "warning" },
  disconnected: { key: "settings.email.state.disconnected", color: "subtle" },
};

export const OUTBOUND_STATE: Readonly<Record<EmailOutboundState, StateWord>> = {
  draft: { key: "settings.email.outbound.state.draft", color: "subtle" },
  awaiting_approval: { key: "settings.email.outbound.state.awaitingApproval", color: "warning" },
  ready: { key: "settings.email.outbound.state.ready", color: "informative" },
  sending: { key: "settings.email.outbound.state.sending", color: "informative" },
  accepted_by_provider: { key: "settings.email.outbound.state.acceptedByProvider", color: "success" },
  unknown: { key: "settings.email.outbound.state.unknown", color: "warning" },
  needs_reconciliation: { key: "settings.email.outbound.state.needsReconciliation", color: "warning" },
  failed: { key: "settings.email.outbound.state.failed", color: "danger" },
  refused: { key: "settings.email.outbound.state.refused", color: "danger" },
  rejected: { key: "settings.email.outbound.state.rejected", color: "danger" },
  expired: { key: "settings.email.outbound.state.expired", color: "subtle" },
  cancelled: { key: "settings.email.outbound.state.cancelled", color: "subtle" },
};
