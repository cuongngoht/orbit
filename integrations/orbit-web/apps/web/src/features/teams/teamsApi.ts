// THE COMPANY AND A PERSON'S TEAMS CONVERSATIONS, AS THE OWNER'S PAGES ASK FOR THEM (0.9.0, ADR 0067 F9): what of an account
// can be chosen -- for a grant, for an event source -- and the messages employees proposed. A change names the version of the
// message it was made against (`If-Match`). What a grant says is saved with the rest of a holder's access (office/api.ts).
import type { TeamsChoicesPage, TeamsOutboundPage, TeamsOutboundState, TeamsOutboundView, TeamsReconcileOutcome } from "@orbit-web/contracts";
import { get, ifMatch, send } from "../../services/api";

const BASE = "/api/teams";
const message = (id: string): string => `${BASE}/outbound/${encodeURIComponent(id)}`;

const query = (fields: Record<string, string | null | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v) p.set(k, v);
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
};

export interface MessageQuery {
  state?: TeamsOutboundState | null;
  connectionId?: string | null;
  cursor?: string | null;
}

export const teams = {
  // The channels come with the first page; the chats a page at a time, the last one written in first.
  conversations: (connectionId: string, cursor: string | null, signal?: AbortSignal) => get<TeamsChoicesPage>(`${BASE}/connections/${encodeURIComponent(connectionId)}/conversations${query({ cursor })}`, signal),
  messages: (q: MessageQuery, signal?: AbortSignal) => get<TeamsOutboundPage>(`${BASE}/outbound${query({ ...q })}`, signal),
  message: (id: string, signal?: AbortSignal) => get<TeamsOutboundView>(message(id), signal),
  // The person's own words in the place of the employee's: what was asked for is turned down, and asked for anew.
  write: (m: TeamsOutboundView, text: string) => send<TeamsOutboundView>("PUT", `${message(m.id)}/text`, { text }, ifMatch(m.version)),
  callOff: (m: TeamsOutboundView) => send<TeamsOutboundView>("POST", `${message(m.id)}/cancel`, undefined, ifMatch(m.version)),
  // What the person saw in the chat, of a message nobody knows the fate of.
  settle: (m: TeamsOutboundView, outcome: TeamsReconcileOutcome) => send<TeamsOutboundView>("POST", `${message(m.id)}/reconcile`, { outcome }, ifMatch(m.version)),
};
