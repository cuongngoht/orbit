// Orbit Today as the owner's pages read it (0.9.0): who the person is at each provider, a sign-in under way, what is
// watched, what can be, how a reading goes -- and what waits for them, one thing of it, and how much of it was read.
import {
  TODAY_GROUPS,
  TODAY_NEEDS_YOU,
  TODAY_TIERS,
  type LoginSnapshot,
  type TodayBoard,
  type TodayConnectionsView,
  type TodayConnectionView,
  type TodayCoverage,
  type TodayGroup,
  type TodayHistoryEntry,
  type TodayItemDetail,
  type TodayItemView,
  type TodayPreferencesView,
  type TodayPreviewItem,
  type TodayProviderView,
  type TodayScopePage,
  type TodayScopePreview,
  type TodayScopeView,
  type TodaySignInView,
  type TodaySourceBehind,
  type TodaySourceView,
  type TodaySyncRunPage,
  type TodaySyncRunView,
  type TodaySyncSourceView,
} from "@orbit-web/contracts";

export const CONN_GITHUB = "c0000000-0000-4000-8000-000000000001";
export const CONN_AZURE = "c0000000-0000-4000-8000-000000000002";
export const SOURCE_APP = "50000000-0000-4000-8000-000000000001";
export const SOURCE_DOCS = "50000000-0000-4000-8000-000000000002";
const MADE = "2026-11-20T09:00:00.000Z";

// How the person's day runs, before they ever saved it.
export const todayPreferences = (over: Partial<TodayPreferencesView> = {}): TodayPreferencesView => ({
  timezone: "Asia/Ho_Chi_Minh",
  workDays: [1, 2, 3, 4, 5],
  daysOff: [],
  discoveryOn: true,
  syncMinutes: 30,
  briefingOn: true,
  briefingAt: "08:00",
  remindersOn: true,
  quietHours: { from: "19:00", until: "07:30" },
  reviewWaitHours: 4,
  staleDays: 5,
  dueSoonHours: 24,
  saved: false,
  nextBriefing: null,
  updatedAt: null,
  version: 0,
  ...over,
});

export const todayConnection = (over: Partial<TodayConnectionView> = {}): TodayConnectionView => ({
  id: CONN_GITHUB,
  provider: "github",
  generation: 1,
  login: "ann-codes",
  displayName: "Ann Nguyen",
  tenant: null,
  state: "connected",
  canWrite: true,
  checkedAt: MADE,
  trouble: null,
  waitUntil: null,
  connectedAt: MADE,
  connectedBy: "owner:1",
  endedAt: null,
  endedReason: null,
  version: 3,
  ...over,
});

export const azureConnection = (over: Partial<TodayConnectionView> = {}): TodayConnectionView =>
  todayConnection({ id: CONN_AZURE, provider: "azure_devops", login: "ann@fabrikam.example", tenant: "fabrikam-tenant", canWrite: null, ...over });

export const loginFlow = (over: Partial<LoginSnapshot> = {}): LoginSnapshot => ({ state: "awaiting_user", url: "https://github.com/login/device", code: "ABCD-1234", needsCode: false, message: null, startedAt: MADE, updatedAt: "2026-11-20T09:01:00.000Z", ...over });

export const signInView = (over: Partial<TodaySignInView> = {}): TodaySignInView => ({ provider: "github", mine: true, startedBy: "Ann Nguyen", replace: false, flow: loginFlow(), ...over });

export const providerView = (over: Partial<TodayProviderView> = {}): TodayProviderView => ({ provider: "github", connection: null, sources: { active: 0, paused: 0, unconfirmed: 0, accessLost: 0, failing: 0 }, signIn: null, ...over });

export const connectionsOf = (github: Partial<TodayProviderView> = {}, azure: Partial<TodayProviderView> = {}, ended: TodayConnectionView[] = []): TodayConnectionsView => ({
  providers: [providerView(github), providerView({ ...azure, provider: "azure_devops" })],
  ended,
  asOf: MADE,
});

export const todaySource = (over: Partial<TodaySourceView> = {}): TodaySourceView => ({
  id: SOURCE_APP,
  connectionId: CONN_GITHUB,
  provider: "github",
  kind: "github_repository",
  scopeKey: "github:repo:42",
  organization: "acme",
  project: null,
  name: "app",
  url: "https://github.com/acme/app",
  state: "active",
  syncMinutes: null,
  nextSyncAt: MADE,
  lastSuccessAt: MADE,
  lastFullAt: MADE,
  complete: true,
  failures: 0,
  trouble: null,
  createdAt: MADE,
  createdBy: "owner:1",
  version: 5,
  ...over,
});

export const scopeView = (name: string, over: Partial<TodayScopeView> = {}): TodayScopeView => ({ kind: "github_repository", scopeKey: `github:repo:${name.length * 7}`, organization: "acme", project: null, name, archived: false, sourceId: null, ...over });

export const scopePage = (scopes: TodayScopeView[], over: Partial<TodayScopePage> = {}): TodayScopePage => ({ connectionId: CONN_GITHUB, organizations: [], organization: null, scopes, nextCursor: null, ...over });

export const readingOf = (over: Partial<TodaySyncSourceView> = {}): TodaySyncSourceView => ({ sourceId: SOURCE_APP, title: "acme/app", state: "completed", startedAt: MADE, finishedAt: MADE, pages: 1, seen: 1, changed: 0, trouble: null, ...over });

export const syncRun = (over: Partial<TodaySyncRunView> = {}): TodaySyncRunView => ({
  id: "70000000-0000-4000-8000-000000000001",
  connectionId: CONN_GITHUB,
  provider: "github",
  reason: "manual",
  state: "completed",
  requestedBy: "owner:1",
  requestedAt: MADE,
  startedAt: MADE,
  finishedAt: MADE,
  providerCalls: 3,
  retries: 0,
  trouble: null,
  sources: [readingOf()],
  ...over,
});

export const syncRuns = (...runs: TodaySyncRunView[]): TodaySyncRunPage => ({ runs, nextCursor: null, asOf: MADE });

export const previewItem = (over: Partial<TodayPreviewItem> = {}): TodayPreviewItem => ({ kind: "issue", label: "#7", title: "Fix the login", url: "https://github.com/acme/app/issues/7", reason: "assigned", state: "open", author: "bob", due: null, ...over });

export const scopePreview = (scope: TodayScopeView, items: TodayPreviewItem[], more = false): TodayScopePreview => ({ scope, items, more, asOf: MADE });

// ---- what waits for the person -------------------------------------------------------------------------------------------

// The moment a list is made at, half an hour after the last reading.
export const TODAY_NOW = "2026-11-20T09:30:00.000Z";
export const ITEM_ISSUE = "item:16000000-0000-4000-8000-000000000001";
export const ITEM_REVIEW = "item:16000000-0000-4000-8000-000000000002";
export const DECISION = "orbit:decision:de000000-0000-4000-8000-000000000001";
export const TODAY_MISSION = "a1000000-0000-4000-8000-0000000000f1";

// An issue of the person's at GitHub, opened before and not changed since.
export const todayItem = (over: Partial<TodayItemView> = {}): TodayItemView => ({
  key: ITEM_ISSUE,
  group: "today",
  tier: "follow_up",
  origin: "github",
  kind: "issue",
  type: "Bug",
  label: "#12",
  title: "Fix the login",
  place: "acme/app",
  url: "https://github.com/acme/app/issues/12",
  state: "open",
  draft: false,
  reason: "assigned",
  said: null,
  author: "bob",
  assignee: "ann-codes",
  turn: null,
  waiting: null,
  needs: [],
  due: null,
  since: { at: "2026-11-18T09:30:00.000Z", basis: "provider" },
  checkedAt: MADE,
  unsure: false,
  mission: null,
  look: { seen: true, changes: 0 },
  notice: false,
  done: null,
  ...over,
});

// A pull request that asks for the person's review.
export const reviewItem = (over: Partial<TodayItemView> = {}): TodayItemView =>
  todayItem({ key: ITEM_REVIEW, tier: "review", kind: "pull_request", type: null, label: "#34", title: "Rework the cache", url: "https://github.com/acme/app/pull/34", reason: "review_requested", assignee: null, waiting: { name: "bob", employeeId: null }, ...over });

// A question of Needs me that holds an employee's work.
export const orbitItem = (over: Partial<TodayItemView> = {}): TodayItemView =>
  todayItem({
    key: DECISION,
    group: "decide",
    tier: "blocking",
    origin: "orbit",
    kind: "decision",
    type: "information",
    label: null,
    title: "Which market comes first?",
    place: null,
    url: null,
    state: null,
    reason: null,
    said: "The plan names two, and only one can be paid for.",
    author: null,
    assignee: null,
    waiting: { name: "Lan", employeeId: "e1000000-0000-4000-8000-000000000062" },
    since: { at: "2026-11-20T07:30:00.000Z", basis: "provider" },
    checkedAt: null,
    look: null,
    mission: { id: TODAY_MISSION, title: "Market plan", state: "open", purpose: null },
    ...over,
  });

export const sourceBehind = (over: Partial<TodaySourceBehind> = {}): TodaySourceBehind => ({ sourceId: SOURCE_DOCS, connectionId: CONN_GITHUB, provider: "github", title: "acme/docs", standing: "failing", trouble: { code: "provider_unavailable", message: "GitHub gave no answer: the connection failed." }, lastSuccessAt: "2026-11-20T06:30:00.000Z", ...over });

// Everything watched was read whole.
export const todayCoverage = (over: Partial<TodayCoverage> = {}): TodayCoverage => ({ sources: 2, updated: 2, behind: [], paused: 0, readingOn: true, hidden: 0, complete: true, lastReadAt: MADE, ...over });

const perGroup = <V>(of: (g: TodayGroup) => V): Record<TodayGroup, V> => Object.fromEntries(TODAY_GROUPS.map((g) => [g, of(g)])) as Record<TodayGroup, V>;

// The board of these things, counted as the server counts them: each once, and what was only delivered to be read is
// nothing the person has to do.
export function todayBoard(items: TodayItemView[], over: Partial<TodayBoard> = {}): TodayBoard {
  const groups = perGroup((g) => {
    const mine = items.filter((i) => i.group === g);
    return { items: mine, total: mine.length, nextCursor: null as string | null };
  });
  const todo = items.filter((i) => TODAY_NEEDS_YOU.includes(i.group) && !i.notice);
  const waiting = new Map<string, TodayBoard["waitingForYou"][number]>();
  for (const { waiting: w } of todo) if (w !== null) waiting.set(w.name, { ...w, items: (waiting.get(w.name)?.items ?? 0) + 1 });
  return {
    day: "2026-11-20",
    timezone: new Intl.DateTimeFormat().resolvedOptions().timeZone,
    groups,
    counts: perGroup((g) => groups[g].total),
    needsYou: todo.length,
    pressing: Object.fromEntries(TODAY_TIERS.map((x) => [x, todo.filter((i) => i.tier === x).length])) as TodayBoard["pressing"],
    waitingForYou: [...waiting.values()],
    choices: { origins: [...new Set(items.map((i) => i.origin))], sources: [], kinds: [...new Set(items.map((i) => i.kind))], states: [...new Set(items.map((i) => i.state).filter((x) => x !== null))] },
    coverage: todayCoverage(),
    setup: { company: true, connections: 1 },
    asOf: TODAY_NOW,
    ...over,
  };
}

export const historyEntry = (seq: number, over: Partial<TodayHistoryEntry> = {}): TodayHistoryEntry => ({ seq, round: 1, type: "found", detail: { reason: "assigned", at: "2026-11-18T09:30:00.000Z", basis: "provider", by: null }, at: "2026-11-18T10:00:00.000Z", unseen: false, ...over });

export const itemDetail = (over: Partial<TodayItemDetail> = {}): TodayItemDetail => ({
  item: todayItem(),
  baseRef: null,
  headSha: null,
  fork: false,
  createdAt: "2026-11-17T08:00:00.000Z",
  foundIn: [{ sourceId: SOURCE_APP, title: "acme/app" }],
  rounds: [{ number: 1, reason: "assigned", since: { at: "2026-11-18T09:30:00.000Z", basis: "provider" }, requestedBy: null, endedAt: null, ended: null }],
  history: [historyEntry(11)],
  upTo: 11,
  lookedAt: "2026-11-19T09:30:00.000Z",
  links: [],
  asOf: TODAY_NOW,
  ...over,
});
