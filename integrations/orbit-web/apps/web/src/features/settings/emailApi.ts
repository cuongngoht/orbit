// THE ACCOUNT'S MAILBOXES, AS THE OWNER'S PAGES ASK FOR THEM (0.8.2): the mailbox connections (Settings › Connectors) --
// each made by a person's own sign-in at Microsoft or Google, started here and finished here once the provider sends the
// person back through Orbit Web's own page -- a mailbox's folders (what a grant or a source chooses from), and the mail
// employees proposed. A change names the version it was made against (`If-Match`).
import {
  EMAIL_SIGN_IN_ANSWER_KEY,
  type EmailConnectionView,
  type EmailOutboundPage,
  type EmailOutboundState,
  type EmailOutboundView,
  type EmailProviderKind,
  type EmailReconcileOutcome,
  type EmailSetupView,
  type FinishEmailSignInRequest,
  type MailboxFoldersView,
  type StartedEmailSignIn,
} from "@orbit-web/contracts";
import { get, ifMatch, send } from "../../services/api";

const BASE = "/api/email";
const connection = (id: string): string => `${BASE}/connections/${encodeURIComponent(id)}`;
const outbound = (id: string): string => `${BASE}/outbound/${encodeURIComponent(id)}`;

export interface OutboundQuery {
  state?: EmailOutboundState | null;
  connectionId?: string | null;
  cursor?: string | null;
}

function outboundQuery(q: OutboundQuery): string {
  const p = new URLSearchParams();
  if (q.state) p.set("state", q.state);
  if (q.connectionId) p.set("connectionId", q.connectionId);
  if (q.cursor) p.set("cursor", q.cursor);
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
}

export const email = {
  setup: (signal?: AbortSignal) => get<EmailSetupView>(`${BASE}/setup`, signal),
  connections: (signal?: AbortSignal) => get<EmailConnectionView[]>(`${BASE}/connections`, signal),
  folders: (connectionId: string, signal?: AbortSignal) => get<MailboxFoldersView>(`${connection(connectionId)}/folders`, signal),
  // Where the person's browser goes to sign in: to connect a mailbox (`connectionId` null) or to sign in to one again.
  startSignIn: (provider: EmailProviderKind, alsoSend: boolean, connectionId: string | null) => send<StartedEmailSignIn>("POST", `${BASE}/sign-ins`, { provider, send: alsoSend, connectionId }),
  finishSignIn: (answer: FinishEmailSignInRequest) => send<EmailConnectionView>("POST", `${BASE}/sign-ins/finish`, answer),
  check: (c: EmailConnectionView) => send<EmailConnectionView>("POST", `${connection(c.id)}/check`),
  disconnect: (c: EmailConnectionView) => send<EmailConnectionView>("POST", `${connection(c.id)}/disconnect`, undefined, ifMatch(c.version)),
  outbound: (q: OutboundQuery, signal?: AbortSignal) => get<EmailOutboundPage>(`${BASE}/outbound${outboundQuery(q)}`, signal),
  outboundOne: (id: string, signal?: AbortSignal) => get<EmailOutboundView>(outbound(id), signal),
  cancel: (o: EmailOutboundView) => send<EmailOutboundView>("POST", `${outbound(o.id)}/cancel`, undefined, ifMatch(o.version)),
  reconcile: (o: EmailOutboundView, outcome: EmailReconcileOutcome) => send<EmailOutboundView>("POST", `${outbound(o.id)}/reconcile`, { outcome }, ifMatch(o.version)),
};

// What the provider sent back, as Orbit Web's callback page kept it for this tab: an answer to finish, one that cannot be
// finished (it names no sign-in, or says neither a code nor why there is none), or nothing.
export type SignInAnswer = { kind: "answer"; request: FinishEmailSignInRequest } | { kind: "unusable" } | null;

const isText = (v: unknown): v is string => typeof v === "string" && v.length > 0;

function answerOf(raw: string): SignInAnswer {
  let kept: unknown;
  try {
    kept = JSON.parse(raw);
  } catch {
    return { kind: "unusable" };
  }
  if (typeof kept !== "object" || kept === null) return { kind: "unusable" };
  const { state, code, error } = kept as Record<string, unknown>;
  if (!isText(state)) return { kind: "unusable" };
  if (isText(code)) return { kind: "answer", request: { state, code, error: null } };
  if (isText(error)) return { kind: "answer", request: { state, code: null, error } };
  return { kind: "unusable" };
}

// The answer waiting for this tab, taken out of its storage as it is read -- so it is finished once, however often the
// page that reads it is drawn. A tab whose storage cannot be read has none.
export function takeSignInAnswer(): SignInAnswer {
  try {
    const raw = window.sessionStorage.getItem(EMAIL_SIGN_IN_ANSWER_KEY);
    if (raw === null) return null;
    window.sessionStorage.removeItem(EMAIL_SIGN_IN_ANSWER_KEY);
    return answerOf(raw);
  } catch {
    return null;
  }
}
