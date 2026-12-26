// ORBIT TODAY, AS THE OWNER'S PAGES ASK FOR IT (0.9.0): who the person is at each provider and what of theirs is watched.
// Every route is the signed-in person's own; a change names the version it was made against (`If-Match`).
import type { ChosenTodaySources, StartTodaySignIn, TodayConnectionsView, TodayConnectionView, TodayPreferencesView, TodayProvider, TodayScopePage, TodayScopeRef, TodaySignInView, TodaySourceView } from "@orbit-web/contracts";
import { get, ifMatch, send } from "../../services/api";

const BASE = "/api/today";
const connection = (id: string): string => `${BASE}/connections/${encodeURIComponent(id)}`;
const source = (id: string): string => `${BASE}/sources/${encodeURIComponent(id)}`;
const signInAt = (provider: TodayProvider): string => `${BASE}/connections/${provider}/sign-in`;

const query = (fields: Record<string, string | null | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v) p.set(k, v);
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
};

export type SourceMove = "pause" | "resume" | "confirm" | "remove";

export const today = {
  preferences: (signal?: AbortSignal) => get<TodayPreferencesView>(`${BASE}/preferences`, signal),
  connections: (signal?: AbortSignal) => get<TodayConnectionsView>(`${BASE}/connections`, signal),
  signIn: (provider: TodayProvider, signal?: AbortSignal) => get<TodaySignInView>(signInAt(provider), signal),
  startSignIn: (provider: TodayProvider, asked: StartTodaySignIn) => send<TodaySignInView>("POST", signInAt(provider), asked),
  cancelSignIn: (provider: TodayProvider) => send<TodaySignInView>("POST", `${signInAt(provider)}/cancel`),
  check: (c: TodayConnectionView) => send<TodayConnectionView>("POST", `${connection(c.id)}/check`),
  disconnect: (c: TodayConnectionView) => send<TodayConnectionView>("POST", `${connection(c.id)}/disconnect`, undefined, ifMatch(c.version)),
  scopes: (connectionId: string, at: { organization?: string | null; cursor?: string | null }, signal?: AbortSignal) => get<TodayScopePage>(`${connection(connectionId)}/scopes${query(at)}`, signal),
  sources: (signal?: AbortSignal) => get<TodaySourceView[]>(`${BASE}/sources`, signal),
  choose: (connectionId: string, scopes: TodayScopeRef[]) => send<ChosenTodaySources>("POST", `${BASE}/sources`, { connectionId, scopes }),
  pace: (s: TodaySourceView, syncMinutes: number | null) => send<TodaySourceView>("PATCH", source(s.id), { syncMinutes }, ifMatch(s.version)),
  move: (s: TodaySourceView, what: SourceMove) => send<TodaySourceView>("POST", `${source(s.id)}/${what}`, undefined, ifMatch(s.version)),
};
