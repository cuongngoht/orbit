// Orbit Today as the owner's pages read it (0.9.0): who the person is at each provider, a sign-in under way, what is
// watched, what can be, and how a reading goes.
import type { LoginSnapshot, TodayConnectionsView, TodayConnectionView, TodayPreferencesView, TodayPreviewItem, TodayProviderView, TodayScopePage, TodayScopePreview, TodayScopeView, TodaySignInView, TodaySourceView, TodaySyncRunPage, TodaySyncRunView, TodaySyncSourceView } from "@orbit-web/contracts";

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

export const previewItem = (over: Partial<TodayPreviewItem> = {}): TodayPreviewItem => ({ kind: "issue", label: "#7", title: "Fix the login", url: "https://github.com/acme/app/issues/7", reason: "assigned", state: "open", author: "bob", dueAt: null, dueFrom: null, ...over });

export const scopePreview = (scope: TodayScopeView, items: TodayPreviewItem[], more = false): TodayScopePreview => ({ scope, items, more, asOf: MADE });
