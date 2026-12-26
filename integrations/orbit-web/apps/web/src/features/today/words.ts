// THE WORDS ORBIT TODAY'S STATES ARE SHOWN IN (0.9.0), wherever a page shows one.
import type { BadgeProps } from "@fluentui/react-components";
import type { RepositorySource, TodayConnectionState, TodayProvider, TodayReason, TodaySourceKind, TodaySourceState } from "@orbit-web/contracts";
import type { MessageKey } from "../../i18n";

export interface StateWord {
  key: MessageKey;
  color: BadgeProps["color"];
}

export const PROVIDER_NAME: Readonly<Record<TodayProvider, MessageKey>> = {
  github: "today.provider.github",
  azure_devops: "today.provider.azureDevOps",
};

// The mark a provider is shown with (components/SourceMark.tsx).
export const PROVIDER_MARK: Readonly<Record<TodayProvider, RepositorySource>> = { github: "github", azure_devops: "azure" };

export const CONNECTION_STATE: Readonly<Record<TodayConnectionState, StateWord>> = {
  connected: { key: "today.connections.state.connected", color: "success" },
  reauth_required: { key: "today.connections.state.reauthRequired", color: "warning" },
  ended: { key: "today.connections.state.ended", color: "subtle" },
};

export const SOURCE_STATE: Readonly<Record<TodaySourceState, StateWord>> = {
  active: { key: "today.sources.state.active", color: "success" },
  paused: { key: "today.sources.state.paused", color: "subtle" },
  unconfirmed: { key: "today.sources.state.unconfirmed", color: "warning" },
  access_lost: { key: "today.sources.state.accessLost", color: "danger" },
  removed: { key: "today.sources.state.removed", color: "subtle" },
};

// Why something is the person's.
export const REASON: Readonly<Record<TodayReason, MessageKey>> = {
  assigned: "today.item.assigned",
  review_requested: "today.item.reviewRequested",
};

// A day, as a person writes it: what a due date is.
export const day = (iso: string): string => new Date(iso).toLocaleDateString(undefined, { dateStyle: "medium" });

// What of a source is the person's work.
export const SOURCE_KIND: Readonly<Record<TodaySourceKind, MessageKey>> = {
  github_repository: "today.sources.kind.githubRepository",
  azure_project: "today.sources.kind.azureProject",
  azure_repository: "today.sources.kind.azureRepository",
};
