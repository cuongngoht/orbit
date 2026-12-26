// ORBIT TODAY, AS THE OWNER'S PAGES ASK FOR IT (0.9.0): what waits for the person, who they are at each provider, what of
// theirs is watched, and how its readings go.
// Every route is the signed-in person's own; a change names the version it was made against (`If-Match`).
import type { AskTodaySync, ChosenTodaySources, StartTodaySignIn, TodayBoard, TodayConnectionsView, TodayConnectionView, TodayFilter, TodayGroup, TodayItemDetail, TodayItemPage, TodayPreferencesView, TodayProvider, TodayScopePage, TodayScopePreview, TodayScopeRef, TodaySeen, TodaySignInView, TodaySourceRetried, TodaySourceView, TodaySyncAccepted, TodaySyncRunPage } from "@orbit-web/contracts";
import { get, ifMatch, send } from "../../services/api";

const BASE = "/api/today";
const connection = (id: string): string => `${BASE}/connections/${encodeURIComponent(id)}`;
const source = (id: string): string => `${BASE}/sources/${encodeURIComponent(id)}`;
const item = (key: string): string => `${BASE}/items/${encodeURIComponent(key)}`;
const signInAt = (provider: TodayProvider): string => `${BASE}/connections/${provider}/sign-in`;

const query = (fields: Record<string, string | null | undefined>): string => {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(fields)) if (v) p.set(k, v);
  const s = p.toString();
  return s === "" ? "" : `?${s}`;
};

export type SourceMove = "pause" | "resume" | "confirm" | "remove";

export const today = {
  board: (filter: TodayFilter, signal?: AbortSignal) => get<TodayBoard>(`${BASE}${query({ ...filter })}`, signal),
  more: (group: TodayGroup, filter: TodayFilter, cursor: string, signal?: AbortSignal) => get<TodayItemPage>(`${BASE}/items${query({ group, ...filter, cursor })}`, signal),
  item: (key: string, signal?: AbortSignal) => get<TodayItemDetail>(item(key), signal),
  seen: (key: string, upTo: number) => send<TodaySeen>("POST", `${item(key)}/seen`, { upTo }),
  preferences: (signal?: AbortSignal) => get<TodayPreferencesView>(`${BASE}/preferences`, signal),
  connections: (signal?: AbortSignal) => get<TodayConnectionsView>(`${BASE}/connections`, signal),
  signIn: (provider: TodayProvider, signal?: AbortSignal) => get<TodaySignInView>(signInAt(provider), signal),
  startSignIn: (provider: TodayProvider, asked: StartTodaySignIn) => send<TodaySignInView>("POST", signInAt(provider), asked),
  cancelSignIn: (provider: TodayProvider) => send<TodaySignInView>("POST", `${signInAt(provider)}/cancel`),
  check: (c: TodayConnectionView) => send<TodayConnectionView>("POST", `${connection(c.id)}/check`),
  disconnect: (c: TodayConnectionView) => send<TodayConnectionView>("POST", `${connection(c.id)}/disconnect`, undefined, ifMatch(c.version)),
  scopes: (connectionId: string, at: { organization?: string | null; cursor?: string | null }, signal?: AbortSignal) => get<TodayScopePage>(`${connection(connectionId)}/scopes${query(at)}`, signal),
  preview: (connectionId: string, s: TodayScopeRef, signal?: AbortSignal) => get<TodayScopePreview>(`${connection(connectionId)}/preview${query({ ...s })}`, signal),
  sources: (signal?: AbortSignal) => get<TodaySourceView[]>(`${BASE}/sources`, signal),
  choose: (connectionId: string, scopes: TodayScopeRef[]) => send<ChosenTodaySources>("POST", `${BASE}/sources`, { connectionId, scopes }),
  pace: (s: TodaySourceView, syncMinutes: number | null) => send<TodaySourceView>("PATCH", source(s.id), { syncMinutes }, ifMatch(s.version)),
  move: (s: TodaySourceView, what: SourceMove) => send<TodaySourceView>("POST", `${source(s.id)}/${what}`, undefined, ifMatch(s.version)),
  retry: (s: TodaySourceView) => send<TodaySourceRetried>("POST", `${source(s.id)}/retry`, undefined, ifMatch(s.version)),
  read: (asked: Partial<AskTodaySync>) => send<TodaySyncAccepted>("POST", `${BASE}/sync`, asked),
  runs: (at: { connectionId?: string; cursor?: string | null; limit?: number }, signal?: AbortSignal) => get<TodaySyncRunPage>(`${BASE}/sync-runs${query({ ...at, limit: at.limit === undefined ? null : String(at.limit) })}`, signal),
};
