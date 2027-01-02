// How the CEO Desk says a record's facts in words (0.8.2, P10): where its mission came from, its publication, who
// accepted it, who produced it, and where it is kept.
import type { MissionOriginKind, RecordPublicationState, RecordSummary } from "@orbit-web/contracts";
import type { MessageKey } from "../../i18n";

export type Tr = (key: MessageKey, vars?: Record<string, string | number>) => string;

const ORIGIN_KEYS: Record<MissionOriginKind, MessageKey> = {
  person: "records.origin.person",
  schedule: "records.origin.schedule",
  ceo_chat: "records.origin.ceo_chat",
  enterprise: "records.origin.enterprise",
  trigger: "records.origin.trigger",
  objective: "records.origin.objective",
  responsibility: "records.origin.responsibility",
  check: "records.origin.check",
};

const PUBLICATION_KEYS: Record<RecordPublicationState, MessageKey> = {
  pending: "records.publication.pending",
  published: "records.publication.published",
  failed: "records.publication.failed",
};

export const originText = (tr: Tr, kind: MissionOriginKind): string => tr(ORIGIN_KEYS[kind]);
export const publicationText = (tr: Tr, state: RecordPublicationState): string => tr(PUBLICATION_KEYS[state]);
export const publicationColor = (state: RecordPublicationState): "success" | "warning" | "danger" => (state === "published" ? "success" : state === "failed" ? "danger" : "warning");

// Who accepted a record, as a person reads it: the owner, or the CEO or a manager by name (the appointment it was made in).
export function acceptorText(tr: Tr, r: Pick<RecordSummary, "acceptedBy">): string {
  if (r.acceptedBy.kind === "owner") return tr("records.acceptor.owner");
  const kind = r.acceptedBy.kind === "ceo" ? tr("records.acceptor.ceo") : tr("records.acceptor.manager");
  return tr("records.detail.acceptedByLine", { name: r.acceptedBy.name ?? tr("records.unknownPerson"), kind });
}

export const producerText = (tr: Tr, r: Pick<RecordSummary, "producedBy">): string => r.producedBy.name ?? tr("records.unknownPerson");

// The scope a record is kept in, as a badge's words: the company, or its department by name.
export const keptInText = (tr: Tr, r: Pick<RecordSummary, "scope" | "departmentName">): string => (r.scope === "company" ? tr("records.scope.company") : (r.departmentName ?? tr("records.scope.department")));

