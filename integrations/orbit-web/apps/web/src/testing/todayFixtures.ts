// Orbit Today as the owner's pages read it (0.9.0): who the person is at each provider, a sign-in under way, what is
// watched, what can be, how a reading goes -- and what waits for them, one thing of it, what was made of it and what could
// be, how much of it was read, what they were reminded of, the briefing of a day, and the plan their CEO made of it.
import {
  NO_TODAY_PLAN,
  TODAY_GROUPS,
  TODAY_NEEDS_YOU,
  TODAY_TIERS,
  type CeoDaySettingsView,
  type CeoDayView,
  type CeoPlanLineView,
  type CeoPlanView,
  type LoginSnapshot,
  type MicrosoftAppView,
  type MicrosoftCertificateView,
  type TodayAgendaEntry,
  type TodayBoard,
  type TodayBriefingLine,
  type TodayBriefingSummary,
  type TodayBriefingView,
  type TodayConnectionsView,
  type TodayConnectionView,
  type TodayConversationView,
  type TodayCoverage,
  type TodayDelegationChoices,
  type TodayDelegationPreview,
  type TodayDepartmentChoice,
  type TodayGroup,
  type TodayHistoryEntry,
  type TodayItemDetail,
  type TodayItemView,
  type TodayLinkedMission,
  type TodayLinkView,
  type TodayMessageView,
  type TodayMissionSources,
  type TodayNamedMission,
  type TodayNotices,
  type TodayPlan,
  type TodayPreferencesView,
  type TodayPreviewItem,
  type TodayProviderView,
  type TodayReminderView,
  type TodayScopePage,
  type TodayScopePreview,
  type TodayScopeView,
  type TodaySignInView,
  type TodaySourceBehind,
  type TodaySourceView,
  type TodaySyncRunPage,
  type TodaySyncRunView,
  type TodaySyncSourceView,
  type TodayTeamsAccount,
} from "@orbit-web/contracts";
import { browserTimeZone } from "../components/TimeZoneSelect";

export const CONN_GITHUB = "c0000000-0000-4000-8000-000000000001";
export const CONN_AZURE = "c0000000-0000-4000-8000-000000000002";
export const CONN_TEAMS = "c0000000-0000-4000-8000-000000000003";
export const CONN_TEAMS_TWO = "c0000000-0000-4000-8000-000000000004";
export const SOURCE_APP = "50000000-0000-4000-8000-000000000001";
export const SOURCE_DOCS = "50000000-0000-4000-8000-000000000002";
export const SOURCE_CHATS = "50000000-0000-4000-8000-000000000003";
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

// An account whose chats are watched, and Microsoft says when somebody writes there.
export const teamsAccount = (over: Partial<TodayConnectionView> = {}, more: Partial<Omit<TodayTeamsAccount, "connection">> = {}): TodayTeamsAccount => ({
  connection: todayConnection({ id: CONN_TEAMS, provider: "microsoft_teams", login: "ann@contoso.example", tenant: "7d1c2f4e-0000-4000-8000-00000000000a", canWrite: false, ...over }),
  sources: { active: 1, paused: 0, unconfirmed: 0, accessLost: 0, failing: 0 },
  hearing: { state: "told", lastAt: null, trouble: null },
  channels: false,
  signsIn: false,
  ...more,
});

export const certificateView = (over: Partial<MicrosoftCertificateView> = {}): MicrosoftCertificateView => ({
  id: "ce000000-0000-4000-8000-000000000001",
  state: "waiting",
  fileName: "orbit-3f2a1c04.cer",
  thumbprint: "9AF3A1B2C3D4E5F60718293A4B5C6D7E8F900121",
  notBefore: "2026-11-19T09:00:00.000Z",
  notAfter: "2027-11-20T09:00:00.000Z",
  checkedAt: null,
  trouble: null,
  createdAt: MADE,
  createdBy: "owner:1",
  ...over,
});

// The installation's Microsoft app before anything of it is entered, as whoever set Orbit Web up sees it.
export const microsoftAppView = (over: Partial<MicrosoftAppView> = {}): MicrosoftAppView => ({
  state: "none",
  unavailable: null,
  redirectUri: "https://orbit.example.com/oauth/microsoft/callback.html",
  mayEdit: true,
  clientId: null,
  tenantId: null,
  audience: null,
  certificates: [],
  uses: null,
  runsOutAt: null,
  approvalUrl: null,
  channelsApprovalUrl: null,
  sendingApprovalUrl: null,
  version: 0,
  ...over,
});

const ENTERED = { clientId: "3f2a1c04-1111-4222-8333-444455559c1e", tenantId: "7d1c2f4e-0000-4000-8000-00000000000a", audience: "organizations", uses: { teamsAccounts: 0, mailboxes: 0, signIns: 0 } } as const;
export const appWithCertificate = (over: Partial<MicrosoftAppView> = {}): MicrosoftAppView => microsoftAppView({ ...ENTERED, state: "certificate", certificates: [certificateView()], version: 1, ...over });
const APPROVAL = "https://login.microsoftonline.com/organizations/v2.0/adminconsent?client_id=3f2a1c04";
export const readyApp = (over: Partial<MicrosoftAppView> = {}): MicrosoftAppView =>
  microsoftAppView({ ...ENTERED, state: "ready", certificates: [certificateView({ state: "in_use", checkedAt: MADE })], approvalUrl: `${APPROVAL}&scope=Chat.Read`, channelsApprovalUrl: `${APPROVAL}&scope=ChannelMessage.Read.All`, sendingApprovalUrl: `${APPROVAL}&scope=ChatMessage.Send`, version: 2, ...over });

export const connectionsOf = (github: Partial<TodayProviderView> = {}, azure: Partial<TodayProviderView> = {}, ended: TodayConnectionView[] = [], teams: TodayTeamsAccount[] = []): TodayConnectionsView => ({
  providers: [providerView(github), providerView({ ...azure, provider: "azure_devops" })],
  teams,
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

// The chats of a Teams account, which are watched as soon as it is added.
export const chatsSource = (over: Partial<TodaySourceView> = {}): TodaySourceView =>
  todaySource({ id: SOURCE_CHATS, connectionId: CONN_TEAMS, provider: "microsoft_teams", kind: "teams_chats", scopeKey: "teams:chats:7d1c2f4e-0000-4000-8000-00000000000a:0b1e0000-0000-4000-8000-00000000000a", organization: "ann@contoso.example", name: "Chats", url: "https://teams.microsoft.com/l/chat/", syncMinutes: 1440, ...over });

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
export const TODAY_DAY = "2026-11-20";
export const ITEM_ISSUE = "item:16000000-0000-4000-8000-000000000001";
export const ITEM_REVIEW = "item:16000000-0000-4000-8000-000000000002";
export const ITEM_TALK = "item:16000000-0000-4000-8000-000000000003";
export const DECISION = "orbit:decision:de000000-0000-4000-8000-000000000001";
export const TODAY_MISSION = "a1000000-0000-4000-8000-0000000000f1";

export const planOf = (over: Partial<TodayPlan> = {}): TodayPlan => ({ ...NO_TODAY_PLAN, version: 1, ...over });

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
  talk: null,
  checkedAt: MADE,
  unsure: false,
  mission: null,
  prepared: null,
  look: { seen: true, changes: 0 },
  notice: false,
  plan: NO_TODAY_PLAN,
  done: null,
  ...over,
});

// A pull request that asks for the person's review.
export const reviewItem = (over: Partial<TodayItemView> = {}): TodayItemView =>
  todayItem({ key: ITEM_REVIEW, tier: "review", kind: "pull_request", type: null, label: "#34", title: "Rework the cache", url: "https://github.com/acme/app/pull/34", reason: "review_requested", assignee: null, waiting: { name: "bob", employeeId: null }, ...over });

// Two messages Lan wrote to the person in a chat of theirs, which they have not read.
export const talkItem = (over: Partial<TodayItemView> = {}): TodayItemView =>
  todayItem({
    key: ITEM_TALK,
    tier: "message",
    origin: "microsoft_teams",
    kind: "conversation",
    type: null,
    label: null,
    title: "Lan",
    place: null,
    url: "https://teams.microsoft.com/l/chat/19%3Alan%40thread.v2/0?tenantId=7d1c2f4e-0000-4000-8000-00000000000a",
    state: null,
    reason: "messaged",
    author: "Lan",
    assignee: null,
    waiting: { name: "Lan", employeeId: null },
    since: { at: "2026-11-20T09:10:00.000Z", basis: "provider" },
    talk: { type: "oneOnOne", account: null, messages: 2, lastAt: "2026-11-20T09:25:00.000Z", excerpt: "Can you look at the quote before ten?", mention: false },
    ...over,
  });

export const messageView = (id: string, over: Partial<TodayMessageView> = {}): TodayMessageView => ({ id, at: "2026-11-20T09:10:00.000Z", by: "Lan", mine: false, mention: false, waits: true, text: "The quote is in the folder.", cut: false, attachments: 0, ...over });

// What was written there: what the person had answered before, and the two that wait.
export const conversationView = (over: Partial<TodayConversationView> = {}): TodayConversationView => ({
  key: ITEM_TALK,
  messages: [messageView("1", { at: "2026-11-19T15:00:00.000Z", by: "Ann Nguyen", mine: true, waits: false, text: "Send it when it is ready." }), messageView("2"), messageView("3", { at: "2026-11-20T09:25:00.000Z", text: "Can you look at the quote before ten?" })],
  more: false,
  upTo: "2026-11-20T09:25:00.000Z",
  asOf: TODAY_NOW,
  ...over,
});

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
    mission: { id: TODAY_MISSION, title: "Market plan", state: "open", purpose: null, asks: false },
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
  for (const { origin, waiting: w } of todo) {
    if (w === null) continue;
    const who = w.employeeId ?? `${origin}:${w.name}`;
    waiting.set(who, { ...w, origin, items: (waiting.get(who)?.items ?? 0) + 1 });
  }
  return {
    day: TODAY_DAY,
    timezone: browserTimeZone(),
    groups,
    counts: perGroup((g) => groups[g].total),
    needsYou: todo.length,
    pressing: Object.fromEntries(TODAY_TIERS.map((x) => [x, todo.filter((i) => i.tier === x).length])) as TodayBoard["pressing"],
    waitingForYou: [...waiting.values()],
    choices: { origins: [...new Set(items.map((i) => i.origin))], sources: [], kinds: [...new Set(items.map((i) => i.kind))], states: [...new Set(items.map((i) => i.state).filter((x) => x !== null))] },
    agenda: [],
    pins: items.filter((i) => i.plan.pinned).map((i) => i.key),
    briefing: null,
    coverage: todayCoverage(),
    setup: { company: true, connections: 1, day: true, certificateRunsOutAt: null },
    asOf: TODAY_NOW,
    ...over,
  };
}

export const historyEntry = (seq: number, over: Partial<TodayHistoryEntry> = {}): TodayHistoryEntry => ({ seq, round: 1, type: "found", detail: { reason: "assigned", at: "2026-11-18T09:30:00.000Z", basis: "provider", by: null }, at: "2026-11-18T10:00:00.000Z", unseen: false, ...over });

export const itemDetail = (over: Partial<TodayItemDetail> = {}): TodayItemDetail => ({
  day: TODAY_DAY,
  timezone: browserTimeZone(),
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
  named: [],
  company: true,
  asOf: TODAY_NOW,
  ...over,
});

// ---- work made of it ------------------------------------------------------------------------------------------------------

export const MAI = "e1000000-0000-4000-8000-000000000061";
export const LINK_ONE = "11000000-0000-4000-8000-000000000001";
export const LINK_TWO = "11000000-0000-4000-8000-000000000002";
export const ENGINEERING = "d0000000-0000-4000-8000-000000000001";
export const FINANCE = "d0000000-0000-4000-8000-000000000002";

// The mission Mai is at work on for it.
export const linkedMission = (over: Partial<TodayLinkedMission> = {}): TodayLinkedMission => ({
  id: TODAY_MISSION,
  title: "Look into acme/app #12",
  state: "open",
  stage: "RUNNING",
  waitingOn: null,
  holder: { name: "Mai", employeeId: MAI, department: "Engineering" },
  deadline: null,
  result: null,
  record: null,
  ...over,
});

export const linkOf = (over: Partial<TodayLinkView> = {}): TodayLinkView => ({ id: LINK_ONE, purpose: "delegation", round: 1, linkedAt: "2026-11-20T07:30:00.000Z", mission: linkedMission(), requirement: null, orderId: null, changes: [], asks: false, followed: false, version: 1, ...over });

export const namedMission = (over: Partial<TodayNamedMission> = {}): TodayNamedMission => ({ id: "a1000000-0000-4000-8000-0000000000f2", title: "Tidy the sign-in", stage: "RUNNING", holder: { name: "Binh", employeeId: null, department: "Engineering" }, ...over });

// Engineering, which may read the place and has a mission in hand.
export const departmentChoice = (over: Partial<TodayDepartmentChoice> = {}): TodayDepartmentChoice => ({
  id: ENGINEERING,
  name: "Engineering",
  responsibilities: "The app and its login",
  manager: { employeeId: MAI, name: "Mai" },
  closed: null,
  fit: { reads: true, words: ["login"], open: 1, executing: 1, waiting: 0, reviews: 0 },
  ...over,
});

export const delegationChoices = (over: Partial<TodayDelegationChoices> = {}): TodayDelegationChoices => ({
  day: TODAY_DAY,
  timezone: browserTimeZone(),
  key: ITEM_ISSUE,
  place: "acme/app",
  registered: true,
  departments: [departmentChoice(), departmentChoice({ id: FINANCE, name: "Finance", responsibilities: "Prices", manager: { employeeId: "e1000000-0000-4000-8000-000000000062", name: "Lan" }, fit: { reads: false, words: [], open: 0, executing: 0, waiting: 0, reviews: 0 } })],
  templates: [],
  factory: { ready: false, reads: false },
  asOf: TODAY_NOW,
  ...over,
});

const digest = (c: string): string => c.repeat(64);

export const delegationPreview = (over: Partial<TodayDelegationPreview> = {}): TodayDelegationPreview => ({
  day: TODAY_DAY,
  timezone: browserTimeZone(),
  key: ITEM_ISSUE,
  round: 1,
  receiver: { kind: "department", department: { id: ENGINEERING, name: "Engineering" }, employee: { id: MAI, name: "Mai" } },
  fit: departmentChoice().fit,
  starts: { now: true, behind: null, notReady: null },
  work: { title: "Look into acme/app #12", goal: "Find out what causes this issue and what it would take to settle it.", deliverables: [{ name: "analysis.md", required: true }], acceptanceCriteria: ["It ends with one recommendation and the reason for it"], deadline: null },
  template: null,
  shared: [
    { name: "label", value: "#12" },
    { name: "title", value: "Fix the login" },
  ],
  withheld: null,
  access: { place: "acme/app", registered: true, reads: true, copies: [], notCopied: null },
  limits: { runtime: "claude", model: "sonnet", effort: "high", minutes: 60, cpuMillis: 1000, memoryMiB: 2048 },
  follows: null,
  checkedAt: TODAY_NOW,
  basis: { source: digest("1"), shared: digest("2"), receiver: digest("3"), work: digest("4"), access: digest("5"), limits: digest("6"), standing: digest("7") },
  asOf: TODAY_NOW,
  ...over,
});

export const missionSources = (over: Partial<TodayMissionSources> = {}): TodayMissionSources => ({
  missionId: TODAY_MISSION,
  items: [{ key: ITEM_ISSUE, origin: "github", label: "#12", title: "Fix the login", place: "acme/app", purpose: "delegation", linkedAt: "2026-11-20T07:30:00.000Z", over: false }],
  hidden: 0,
  shared: [{ name: "title", value: "Fix the login" }],
  asOf: TODAY_NOW,
  ...over,
});

export const agendaEntry = (item: TodayItemView, start: string, end: string, overlaps: string[] = []): TodayAgendaEntry => ({ key: item.key, origin: item.origin, label: item.label, title: item.title, start, end, overlaps });

// ---- what the person is told ---------------------------------------------------------------------------------------------

export const REMINDER_ONE = "4e000000-0000-4000-8000-000000000001";
export const REMINDER_TWO = "4e000000-0000-4000-8000-000000000002";

// The issue was put off until half past nine, and that is now.
export const reminderView = (over: Partial<TodayReminderView> = {}): TodayReminderView => ({
  id: REMINDER_ONE,
  kind: "snooze",
  key: ITEM_ISSUE,
  origin: "github",
  label: "#12",
  title: "Fix the login",
  place: "acme/app",
  at: TODAY_NOW,
  due: null,
  change: null,
  dueAt: TODAY_NOW,
  toldAt: TODAY_NOW,
  behind: null,
  ...over,
});

export const todayNotices = (over: Partial<TodayNotices> = {}): TodayNotices => ({
  day: TODAY_DAY,
  timezone: browserTimeZone(),
  reminders: [],
  unread: over.reminders?.length ?? 0,
  unchecked: [],
  briefing: null,
  asOf: TODAY_NOW,
  ...over,
});

// ---- the briefing of a day -------------------------------------------------------------------------------------------------

export const BRIEFING = "b0000000-0000-4000-8000-000000000001";

export const briefingSummary = (over: Partial<TodayBriefingSummary> = {}): TodayBriefingSummary => ({
  id: BRIEFING,
  period: TODAY_DAY,
  timezone: browserTimeZone(),
  dueAt: "2026-11-20T08:00:00.000Z",
  madeAt: "2026-11-20T08:00:00.000Z",
  readAt: null,
  first: false,
  since: "2026-11-19T08:00:00.000Z",
  needsYou: 2,
  pressing: { blocking: 1, overdue: 0, due_today: 0, review: 1, message: 0, new: 0, follow_up: 0 },
  news: { new: 1, changed: 1, done: 0 },
  complete: true,
  ...over,
});

export const briefingLine = (item: TodayItemView, over: Partial<TodayBriefingLine> = {}): TodayBriefingLine => ({ key: item.key, tier: item.tier, pinned: false, due: null, item, title: null, changes: [], ended: null, stillSince: null, ...over });

export const briefingView = (over: Partial<TodayBriefingView> = {}): TodayBriefingView => ({
  ...briefingSummary(),
  day: TODAY_DAY,
  top: [briefingLine(orbitItem()), briefingLine(reviewItem())],
  parts: [
    { section: "decide", total: 1, lines: [briefingLine(orbitItem())] },
    { section: "review", total: 1, lines: [briefingLine(reviewItem())] },
  ],
  sources: { watched: 2, updated: 2, paused: 0, hidden: 0, behind: [] },
  asOf: TODAY_NOW,
  ...over,
});

// ---- their day with their CEO -----------------------------------------------------------------------------------------------

export const CEO_AN = { employeeId: "e1000000-0000-4000-8000-000000000001", name: "An" };
export const CEO_PLAN = "da000000-0000-4000-8000-000000000001";
export const CLAUDE_TEAM = "ac000000-0000-4000-8000-000000000001";

// The issue comes first, and the half hour from ten is free for it.
export const ceoPlanLine = (over: Partial<CeoPlanLineView> = {}): CeoPlanLineView => ({
  key: ITEM_ISSUE,
  item: todayItem(),
  why: "Nobody can sign in until it is fixed.",
  minutes: 30,
  department: null,
  evidence: [],
  standing: "free",
  slot: { day: TODAY_DAY, from: "10:00", until: "10:30" },
  ...over,
});

// And the review after it.
export const ceoReviewLine = (over: Partial<CeoPlanLineView> = {}): CeoPlanLineView => ceoPlanLine({ key: ITEM_REVIEW, item: reviewItem(), why: "Bob waits for it.", minutes: 45, slot: { day: TODAY_DAY, from: "10:30", until: "11:15" }, ...over });

// What An wrote of a day with two things in it, both of which it was given.
export const ceoPlanView = (over: Partial<CeoPlanView> = {}): CeoPlanView => ({
  id: CEO_PLAN,
  period: TODAY_DAY,
  timezone: browserTimeZone(),
  author: CEO_AN,
  madeAt: "2026-11-20T08:01:00.000Z",
  conversationId: null,
  summary: "The login first: it holds everybody up.",
  unclear: [],
  lines: [ceoPlanLine(), ceoReviewLine()],
  busy: [],
  given: 2,
  waited: 2,
  withheld: [],
  sources: { watched: 2, updated: 2, paused: 0, hidden: 0, behind: [] },
  complete: true,
  notes: [],
  open: true,
  settled: null,
  version: 1,
  asOf: TODAY_NOW,
  ...over,
});

// They allowed An to read it, and no plan was made yet.
export const ceoDayView = (over: Partial<CeoDayView> = {}): CeoDayView => ({
  day: TODAY_DAY,
  timezone: browserTimeZone(),
  chosen: true,
  readsToday: true,
  plansDay: true,
  ceo: CEO_AN,
  blocked: null,
  next: null,
  preparing: null,
  failed: null,
  plan: null,
  runs: { used: 0, allowed: 2 },
  asOf: TODAY_NOW,
  ...over,
});

// What Orbit suggests to a person who is connected to GitHub and Azure DevOps and has An for a CEO.
export const ceoDaySettings = (over: Partial<CeoDaySettingsView> = {}): CeoDaySettingsView => ({
  readsToday: false,
  providers: ["github", "azure_devops"],
  receiver: null,
  plansDay: false,
  planDays: [1, 2, 3, 4, 5],
  planAt: null,
  runsADay: 2,
  language: "en",
  saved: false,
  updatedAt: null,
  version: 0,
  runsOn: { ...CEO_AN, runtime: "claude", connectionId: CLAUDE_TEAM, connectionName: "Claude (team)" },
  noneRuns: null,
  connected: ["github", "azure_devops"],
  briefing: { on: true, at: "08:00" },
  ...over,
});
