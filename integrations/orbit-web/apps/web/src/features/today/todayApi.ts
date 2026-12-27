// ORBIT TODAY, AS THE OWNER'S PAGES ASK FOR IT (0.9.0): what waits for the person, what they plan with it, what Orbit
// reminds them of and briefs them on, what work is made of it, who they are at each provider, what of theirs is watched,
// and how its readings go. Every route is the signed-in person's own; a change names the version it was made against
// (`If-Match`), and what may not be made twice the key of the one time it is meant (`Idempotency-Key`).
import type { AskTodaySync, ChangeTodayPlan, ChosenTodaySources, DelegateTodayItem, FinishMicrosoftSignIn, HandledTodayConversation, SetTodaySignsIn, StartedMicrosoftSignIn, StartTodaySignIn, TodayBoard, TodayBriefingPage, TodayBriefingSummary, TodayBriefingView, TodayCliProvider, TodayConnectionsView, TodayConnectionView, TodayConversationView, TodayDelegated, TodayDelegationAsk, TodayDelegationChoices, TodayDelegationPreview, TodayFilter, TodayGroup, TodayItemDetail, TodayItemPage, TodayLinkChanged, TodayLinkView, TodayMissionSources, TodayNamed, TodayNotices, TodayPins, TodayPlanChanged, TodayPreferences, TodayPreferencesView, TodayRequirementDrafted, TodayScopePage, TodayScopePreview, TodayScopeRef, TodaySeen, TodaySignInView, TodaySourceRetried, TodaySourceView, TodaySyncAccepted, TodaySyncRunPage, TodayVisited } from "@orbit-web/contracts";
import { get, idempotent, ifMatch, send } from "../../services/api";
import type { DraftFactoryRequirementInput } from "../office/factoryApi";

const BASE = "/api/today";
const connection = (id: string): string => `${BASE}/connections/${encodeURIComponent(id)}`;
const source = (id: string): string => `${BASE}/sources/${encodeURIComponent(id)}`;
const item = (key: string): string => `${BASE}/items/${encodeURIComponent(key)}`;
const briefing = (period: string): string => `${BASE}/briefings/${encodeURIComponent(period)}`;
const link = (id: string): string => `${BASE}/links/${encodeURIComponent(id)}`;
const signInAt = (provider: TodayCliProvider): string => `${BASE}/connections/${provider}/sign-in`;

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
  // Some things by their keys, as they are now: those the person may not see, and those that are gone, are not among them.
  named: (keys: readonly string[], signal?: AbortSignal) => get<TodayNamed>(`${BASE}/named${query({ keys: keys.join(",") })}`, signal),
  seen: (key: string, upTo: number) => send<TodaySeen>("POST", `${item(key)}/seen`, { upTo }),
  // What was written in a conversation, read from where it is kept; and that the person is done with it, up to what was
  // written when they were shown it.
  messages: (key: string, signal?: AbortSignal) => get<TodayConversationView>(`${item(key)}/messages`, signal),
  handled: (key: string, upTo: string | null) => send<HandledTodayConversation>("POST", `${item(key)}/handled`, { upTo }),
  // The person came to look: what waits for them in conversations is looked at again.
  visit: () => send<TodayVisited>("POST", `${BASE}/visit`),
  // What work a thing could be made into, and by whom; exactly what would be given; and giving that, as it was shown.
  delegation: (key: string, signal?: AbortSignal) => get<TodayDelegationChoices>(`${item(key)}/delegation`, signal),
  delegationPreview: (key: string, asked: TodayDelegationAsk) => send<TodayDelegationPreview>("POST", `${item(key)}/delegation-preview`, asked),
  delegate: (key: string, asked: DelegateTodayItem, once: string) => send<TodayDelegated>("POST", `${item(key)}/delegate`, asked, idempotent(once)),
  draftRequirement: (key: string, asked: DraftFactoryRequirementInput, once: string) => send<TodayRequirementDrafted>("POST", `${item(key)}/requirement`, asked, idempotent(once)),
  link: (key: string, missionId: string) => send<TodayLinkChanged>("POST", `${item(key)}/link`, { missionId }),
  // The work goes on as it is. `upTo`: the last change of the thing that was shown; of a conversation, when the last message
  // that was shown was written.
  goesOn: (l: TodayLinkView, upTo: number | string) => send<TodayLinkChanged>("POST", `${link(l.id)}/confirm`, { upTo }, ifMatch(l.version)),
  unlink: (l: TodayLinkView) => send<TodayLinkChanged>("POST", `${link(l.id)}/end`, undefined, ifMatch(l.version)),
  // The things a mission was made from, and what of them went with it.
  missionSources: (missionId: string, signal?: AbortSignal) => get<TodayMissionSources>(`${BASE}/missions/${encodeURIComponent(missionId)}`, signal),
  // `version`: of the plan that was read (0: nothing was planned with it yet).
  plan: (key: string, change: ChangeTodayPlan, version: number) => send<TodayPlanChanged>("PATCH", `${item(key)}/plan`, change, ifMatch(version)),
  order: (keys: string[]) => send<TodayPins>("PUT", `${BASE}/pins`, { keys }),
  notices: (signal?: AbortSignal) => get<TodayNotices>(`${BASE}/reminders`, signal),
  gotReminders: (ids: string[]) => send<TodayNotices>("POST", `${BASE}/reminders/read`, { ids }),
  briefings: (cursor: string | null, signal?: AbortSignal) => get<TodayBriefingPage>(`${BASE}/briefings${query({ cursor })}`, signal),
  briefing: (period: string, signal?: AbortSignal) => get<TodayBriefingView>(briefing(period), signal),
  readBriefing: (period: string) => send<TodayBriefingSummary>("POST", `${briefing(period)}/read`),
  preferences: (signal?: AbortSignal) => get<TodayPreferencesView>(`${BASE}/preferences`, signal),
  // `version`: of the preferences that were read (0: they were never saved).
  savePreferences: (p: TodayPreferences, version: number) => send<TodayPreferencesView>("PUT", `${BASE}/preferences`, p, ifMatch(version)),
  connections: (signal?: AbortSignal) => get<TodayConnectionsView>(`${BASE}/connections`, signal),
  signIn: (provider: TodayCliProvider, signal?: AbortSignal) => get<TodaySignInView>(signInAt(provider), signal),
  startSignIn: (provider: TodayCliProvider, asked: StartTodaySignIn) => send<TodaySignInView>("POST", signInAt(provider), asked),
  cancelSignIn: (provider: TodayCliProvider) => send<TodaySignInView>("POST", `${signInAt(provider)}/cancel`),
  // Where the person's browser goes to add a Teams account (`connectionId` null), or to sign in to one again -- for its
  // channels too, or to let it send the messages they approve, when they want that.
  startTeams: (loginHint: string | null, connectionId: string | null, more: { channels?: boolean; sending?: boolean } = {}) => send<StartedMicrosoftSignIn>("POST", `${BASE}/microsoft/sign-in`, { loginHint, connectionId, channels: more.channels === true, sending: more.sending === true }),
  finishTeams: (answer: FinishMicrosoftSignIn) => send<TodayConnectionView>("POST", `${BASE}/microsoft/sign-in/finish`, answer),
  // Whether a Teams account signs its person in to Orbit Web too.
  signsIn: (c: TodayConnectionView, asked: SetTodaySignsIn) => send<TodayConnectionsView>("POST", `${connection(c.id)}/orbit-sign-in`, asked),
  // Nothing an employee proposes goes out from it any more, until its person lets it at Microsoft again.
  stopSending: (c: TodayConnectionView) => send<TodayConnectionView>("POST", `${connection(c.id)}/stop-sending`, undefined, ifMatch(c.version)),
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
