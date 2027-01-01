// The page's place, kept in the URL hash so a reload or a bookmark comes back to it and the server needs no route but
// `/`: `#/` is a new session, `#/chat/<id>` an open chat, `#/research/<id>` an open research session,
// `#/governance/<page>[/<item>]` the Governance console, `#/office[/<page>[/<item>[/<tab>]]]` the virtual office,
// `#/ceo[/<conversationId>]` CEO Chat (a company's: the page sends a person with no company back to `#/`; a new conversation
// may begin about one thing of Orbit Today, `#/ceo?about=<key>`, or with a question about the day, `#/ceo?ask=<name>`,
// 0.9.0),
// `#/ceo/desk[/<page>[/<id>]]` the CEO Desk (the company's records and what it decided; a company's too), and
// `?settings=<section>` opens Settings over any of them.
import { useCallback, useEffect, useState } from "react";

export const SETTINGS_SECTIONS = ["account", "appearance", "code", "today", "ceo", "ai-connections", "compute", "connections", "connectors", "mcp-servers", "claude-connectors", "skills", "plugins", "company", "api-access", "activity", "system"] as const;

export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

// The pages of the account's governance: `workspaces` (its chats) and `research` (its research workspaces) open one of
// them as `#/governance/workspaces/<id>`, `policy` opens a revision as `#/governance/policy/<id>`, `departments` opens
// one department's policy as `#/governance/departments/<departmentId>`, and `desks` opens one employee's desk as
// `#/governance/desks/<employeeId>`.
export const GOVERNANCE_PAGES = ["overview", "policy", "departments", "workspaces", "research", "desks", "approvals", "decisions", "audit", "findings", "runtime-security", "reports"] as const;

export type GovernancePage = (typeof GOVERNANCE_PAGES)[number];

// The pages of the office: Orbit Today (0.9.0: what waits for the person, `#/office/today`, filtered by
// `?origin=&source=&kind=&state=`; one thing of it is `#/office/today/<key>`, the briefing of a day
// `#/office/today/briefing:<day>`, a plan of the CEO's `#/office/today/plan:<id>`; it opens with no company too), the overview
// (`#/office`), the workforce (its employees on the floor or in a list, filtered
// by `?department=&status=&waitingFor=&view=`), the work (`#/office/work[/<section>]`), what needs the owner
// (`?category=`), automation
// (`#/office/automation/<page>[/<id>]`, its execution history filtered by `?rule=&event=&state=`; `#/office/schedule` is
// kept as the address of its schedules), Company settings (`#/office/company[/<section>]`, 0.8.2) -- and one employee, one
// department or one mission, each its own screen (`#/office/employee/<id>`, `#/office/department/<id>`,
// `#/office/mission/<id>`, with an optional tab).
export const OFFICE_PAGES = ["today", "overview", "workforce", "work", "inbox", "performance", "automation", "company", "employee", "department", "mission"] as const;

export type OfficePage = (typeof OFFICE_PAGES)[number];

// What Automation holds, each its own page: where events come from, what they start, what automation may start at all,
// the templates of its missions, where their accepted results are delivered, its schedules, and what each rule matching
// each event came to.
export const AUTOMATION_PAGES = ["sources", "rules", "grants", "templates", "destinations", "schedules", "history"] as const;

export type AutomationPage = (typeof AUTOMATION_PAGES)[number];

// The pages of Automation whose records each have an address of their own (#/office/automation/<page>/<id>).
const AUTOMATION_RECORDS: readonly AutomationPage[] = ["sources", "rules", "grants", "templates", "destinations", "history"];

// The filters a link may open a page of the office with: Today's (where a thing is kept, in which repository or project,
// of what kind, in what state), the workforce's, which of Needs me's categories, and which executions of Automation's
// history (one rule's, one event's, in one state).
export const TODAY_PARAMS = ["origin", "source", "kind", "state"] as const;
export const WORKFORCE_PARAMS = ["department", "status", "waitingFor", "view"] as const;
export const INBOX_PARAMS = ["category"] as const;
export const HISTORY_PARAMS = ["rule", "event", "state"] as const;
const PAGE_PARAMS: Partial<Record<OfficePage, readonly OfficeParam[]>> = { today: TODAY_PARAMS, workforce: WORKFORCE_PARAMS, inbox: INBOX_PARAMS };

export type OfficeParam = (typeof TODAY_PARAMS)[number] | (typeof WORKFORCE_PARAMS)[number] | (typeof INBOX_PARAMS)[number] | (typeof HISTORY_PARAMS)[number];
export type OfficeParams = Partial<Record<OfficeParam, string>>;

// How a page of the office moves to another place of it (the workforce with its filters).
export type OfficeGo = (page: OfficePage, item?: string | null, tab?: string | null, params?: OfficeParams | null) => void;

// How a page of the office writes the filters it shows back to the address, in place (no entry for Back to step through).
export type OfficeKeep = (params: OfficeParams | null) => void;

// One spelling of a set of office filters, whatever order they were named in and with empty ones left out.
export const officeParamsKey = (params: OfficeParams | null | undefined): string =>
  JSON.stringify(
    Object.entries(params ?? {})
      .filter(([, v]) => v !== undefined && v !== "")
      .sort(([a], [b]) => a.localeCompare(b)),
  );

// The pages that show one record and need its id.
const OFFICE_DETAIL: readonly OfficePage[] = ["employee", "department", "mission"];

// Whether a place of the office is one record's own screen, with a way back: a detail page, or one thing or one briefing of
// Today.
export const isOfficeDetail = (page: OfficePage, item: string | null | undefined): boolean => OFFICE_DETAIL.includes(page) || (page === "today" && typeof item === "string");

// The sections of Company settings (0.8.2), each its own address (#/office/company/<section>): what every employee may use
// of the company's resources, the repositories it registered, its integrations, its execution defaults, its resources and
// budgets, and the policies it is held to.
export const COMPANY_SECTIONS = ["access", "repositories", "integrations", "execution", "resources", "policies"] as const;

export type CompanySection = (typeof COMPANY_SECTIONS)[number];

export const isCompanySection = (v: string | null | undefined): v is CompanySection => typeof v === "string" && (COMPANY_SECTIONS as readonly string[]).includes(v);

// The sections of the work, each its own address (#/office/work/<section>; the open work is `#/office/work`): its open
// missions, its closed ones, and every hand-in that waits for a review with the new work held back for them (0.8.2).
export const WORK_SECTIONS = ["open", "closed", "reviews"] as const;

export type WorkSection = (typeof WORK_SECTIONS)[number];

export const isWorkSection = (v: string | null | undefined): v is WorkSection => typeof v === "string" && (WORK_SECTIONS as readonly string[]).includes(v);

// The pages of the CEO Desk (0.8.2): the company's and its departments' records (one opens as
// `#/ceo/desk/records/<id>`), the departments' records counted per department, the missions done, the objectives, and the
// decisions a person took. `desk` is never a conversation's id (those are UUIDs), so `#/ceo/<id>` keeps its meaning.
export const DESK_PAGES = ["records", "departments", "missions", "objectives", "decisions"] as const;

export type DeskPage = (typeof DESK_PAGES)[number];

export const isDeskPage = (v: string | undefined): v is DeskPage => v !== undefined && (DESK_PAGES as readonly string[]).includes(v);

export type View =
  | { view: "new" }
  | { view: "chat"; sessionId: string }
  | { view: "research"; sessionId: string }
  | { view: "governance"; page: GovernancePage; item: string | null }
  | { view: "office"; page: OfficePage; item: string | null; tab: string | null; params?: OfficeParams | null }
  | { view: "objectives"; item: string | null }
  // What a new conversation begins with, if anything: a thing of Orbit Today, or a question about the day.
  | { view: "ceo"; conversationId: string | null; about?: string | null; ask?: string | null }
  | { view: "desk"; page: DeskPage; item: string | null };

const isGovernancePage = (v: string | undefined): v is GovernancePage => v !== undefined && (GOVERNANCE_PAGES as readonly string[]).includes(v);
const isOfficePage = (v: string | undefined): v is OfficePage => v !== undefined && (OFFICE_PAGES as readonly string[]).includes(v);
export const isAutomationPage = (v: string | undefined): v is AutomationPage => v !== undefined && (AUTOMATION_PAGES as readonly string[]).includes(v);

function paramsOf(query: URLSearchParams, keys: readonly OfficeParam[]): OfficeParams | null {
  const out: OfficeParams = {};
  for (const k of keys) {
    const v = query.get(k);
    if (v !== null && v !== "") out[k] = v;
  }
  return Object.keys(out).length > 0 ? out : null;
}

function officeOf(parts: string[], query: URLSearchParams): View {
  // The schedules' 0.8.1 address is Automation's schedules.
  if (parts[1] === "schedule") return { view: "office", page: "automation", item: "schedules", tab: null };
  const page = isOfficePage(parts[1]) ? parts[1] : "overview";
  if (page === "automation") {
    const item = isAutomationPage(parts[2]) ? parts[2] : "schedules";
    // One record has an address of its own (#/office/automation/templates/<id>); the history's list, its filters.
    const tab = AUTOMATION_RECORDS.includes(item) && parts[3] ? decodeURIComponent(parts[3]) : null;
    if (item === "history" && tab === null) return { view: "office", page, item, tab, params: paramsOf(query, HISTORY_PARAMS) };
    return { view: "office", page, item, tab };
  }
  if (page === "company") return { view: "office", page, item: isCompanySection(parts[2]) ? parts[2] : null, tab: null };
  if (page === "work") return { view: "office", page, item: isWorkSection(parts[2]) && parts[2] !== "open" ? parts[2] : null, tab: null };
  if (page === "today" && parts[2]) return { view: "office", page, item: decodeURIComponent(parts[2]), tab: null };
  const keys = PAGE_PARAMS[page];
  if (keys !== undefined) return { view: "office", page, item: null, tab: null, params: paramsOf(query, keys) };
  const item = parts[2] ? decodeURIComponent(parts[2]) : null;
  // A detail page without its record is the overview.
  if (OFFICE_DETAIL.includes(page) && item === null) return { view: "office", page: "overview", item: null, tab: null };
  return { view: "office", page, item: OFFICE_DETAIL.includes(page) ? item : null, tab: OFFICE_DETAIL.includes(page) && parts[3] ? decodeURIComponent(parts[3]) : null };
}

// A page of the Desk that does not exist is its records; only a record has an address of its own.
function deskOf(parts: string[]): View {
  const page = isDeskPage(parts[2]) ? parts[2] : "records";
  return { view: "desk", page, item: page === "records" && parts[3] ? decodeURIComponent(parts[3]) : null };
}

// What a conversation is about is said as it begins: an open one says it itself.
function ceoOf(id: string | undefined, about: string | null, ask: string | null): View {
  if (id) return { view: "ceo", conversationId: decodeURIComponent(id) };
  return { view: "ceo", conversationId: null, ...(about ? { about } : ask ? { ask } : {}) };
}

function ceoPath({ conversationId, about, ask }: Extract<View, { view: "ceo" }>): string {
  if (conversationId !== null) return `#/ceo/${encodeURIComponent(conversationId)}`;
  if (about) return `#/ceo?about=${encodeURIComponent(about)}`;
  return ask ? `#/ceo?ask=${encodeURIComponent(ask)}` : "#/ceo";
}

function viewOf(parts: string[], query: URLSearchParams): View {
  if (parts[0] === "chat" && parts[1]) return { view: "chat", sessionId: decodeURIComponent(parts[1]) };
  if (parts[0] === "research" && parts[1]) return { view: "research", sessionId: decodeURIComponent(parts[1]) };
  if (parts[0] === "governance") return { view: "governance", page: isGovernancePage(parts[1]) ? parts[1] : "overview", item: parts[2] ? decodeURIComponent(parts[2]) : null };
  if (parts[0] === "office") return officeOf(parts, query);
  if (parts[0] === "objectives") return { view: "objectives", item: parts[1] ? decodeURIComponent(parts[1]) : null };
  if (parts[0] === "ceo" && parts[1] === "desk") return deskOf(parts);
  if (parts[0] === "ceo") return ceoOf(parts[1], query.get("about"), query.get("ask"));
  return { view: "new" };
}

function officePath(v: Extract<View, { view: "office" }>): string {
  if (v.page === "overview") return "#/office";
  if (v.page === "automation") {
    const item: AutomationPage = isAutomationPage(v.item ?? undefined) ? (v.item as AutomationPage) : "schedules";
    if (AUTOMATION_RECORDS.includes(item) && v.tab) return `#/office/automation/${item}/${encodeURIComponent(v.tab)}`;
    const q = new URLSearchParams();
    if (item === "history") for (const k of HISTORY_PARAMS) if (v.params?.[k]) q.set(k, v.params[k] as string);
    const query = q.toString();
    return query === "" ? `#/office/automation/${item}` : `#/office/automation/${item}?${query}`;
  }
  if (v.page === "company") return isCompanySection(v.item) ? `#/office/company/${v.item}` : "#/office/company";
  if (v.page === "work") return isWorkSection(v.item) && v.item !== "open" ? `#/office/work/${v.item}` : "#/office/work";
  if (v.page === "today" && v.item !== null) return `#/office/today/${encodeURIComponent(v.item)}`;
  const keys = PAGE_PARAMS[v.page];
  if (keys !== undefined) {
    const q = new URLSearchParams();
    for (const k of keys) if (v.params?.[k]) q.set(k, v.params[k] as string);
    const query = q.toString();
    return query === "" ? `#/office/${v.page}` : `#/office/${v.page}?${query}`;
  }
  if (!OFFICE_DETAIL.includes(v.page) || v.item === null) return `#/office/${v.page}`;
  return `#/office/${v.page}/${encodeURIComponent(v.item)}${v.tab ? `/${encodeURIComponent(v.tab)}` : ""}`;
}

function pathOf(v: View): string {
  if (v.view === "chat") return `#/chat/${encodeURIComponent(v.sessionId)}`;
  if (v.view === "research") return `#/research/${encodeURIComponent(v.sessionId)}`;
  if (v.view === "governance") return `#/governance/${v.page}${v.item ? `/${encodeURIComponent(v.item)}` : ""}`;
  if (v.view === "office") return officePath(v);
  if (v.view === "objectives") return v.item === null ? "#/objectives" : `#/objectives/${encodeURIComponent(v.item)}`;
  if (v.view === "ceo") return ceoPath(v);
  if (v.view === "desk") return v.page !== "records" ? `#/ceo/desk/${v.page}` : v.item === null ? "#/ceo/desk" : `#/ceo/desk/records/${encodeURIComponent(v.item)}`;
  return "#/";
}

export interface Route {
  view: View;
  settings: SettingsSection | null;
}

const isSection = (v: string | null): v is SettingsSection => v !== null && (SETTINGS_SECTIONS as readonly string[]).includes(v);

export function parseRoute(hash: string): Route {
  const [path = "", query = ""] = hash.replace(/^#\/?/, "").split("?");
  const parts = path.split("/").filter(Boolean);
  const params = new URLSearchParams(query);
  const wanted = params.get("settings");
  const settings = isSection(wanted) ? wanted : parts[0] === "settings" ? (isSection(parts[1] ?? null) ? (parts[1] as SettingsSection) : "account") : null;
  return { view: viewOf(parts, params), settings };
}

export function hrefOf(r: Route): string {
  const path = pathOf(r.view);
  return r.settings ? `${path}${path.includes("?") ? "&" : "?"}settings=${r.settings}` : path;
}

// A link that opens a section of Settings over whatever page is open now.
export const settingsHref = (section: SettingsSection): string => hrefOf({ view: parseRoute(window.location.hash).view, settings: section });

// The office's own places, as links.
export const officeHref = (page: OfficePage, item: string | null = null, tab: string | null = null, params: OfficeParams | null = null): string => hrefOf({ view: { view: "office", page, item, tab, params }, settings: null });

export interface Navigation {
  route: Route;
  open: (view: View) => void;
  // The same, in place of the page that is open (a place a person may not be: Back does not return to it).
  replace: (view: View) => void;
  // The open office page's filters, in place of those in the address; Settings open over it stay open.
  keepOfficeParams: OfficeKeep;
  openSettings: (section: SettingsSection) => void;
  closeSettings: () => void;
}

export function useHashRoute(): Navigation {
  const [route, setRoute] = useState<Route>(() => parseRoute(window.location.hash));
  useEffect(() => {
    const onChange = () => setRoute(parseRoute(window.location.hash));
    window.addEventListener("hashchange", onChange);
    return () => window.removeEventListener("hashchange", onChange);
  }, []);
  const go = useCallback((next: Route) => {
    window.location.hash = hrefOf(next);
    setRoute(next);
  }, []);
  const swap = useCallback((next: Route) => {
    window.history.replaceState(window.history.state, "", hrefOf(next));
    setRoute(next);
  }, []);
  return {
    route,
    open: useCallback((view: View) => go({ view, settings: null }), [go]),
    replace: useCallback((view: View) => swap({ view, settings: null }), [swap]),
    keepOfficeParams: useCallback(
      (params: OfficeParams | null) => {
        const now = parseRoute(window.location.hash);
        if (now.view.view === "office") swap({ view: { ...now.view, params }, settings: now.settings });
      },
      [swap],
    ),
    openSettings: useCallback((section: SettingsSection) => go({ view: parseRoute(window.location.hash).view, settings: section }), [go]),
    closeSettings: useCallback(() => go({ view: parseRoute(window.location.hash).view, settings: null }), [go]),
  };
}
