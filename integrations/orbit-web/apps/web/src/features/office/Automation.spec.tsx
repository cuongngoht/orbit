// AUTOMATION (0.8.2): its places -- event sources, trigger rules, grants, templates, schedules, execution history -- each
// at its own address. A source says what it takes and how a sender signs, shows its signing secret once (when made, and
// when replaced), is paused, resumed and retired against the version read, and has a page of its own listing the events
// it took; a grant names what it covers by name, and is revoked only with a reason; a rule says in words what it takes,
// when and what it starts, is written in rows that go to JSON and back unchanged, is held to its template's input before
// it is sent, and can be tried on an event without anything being started; the history says what each match came to,
// keeps its filters in the address, and lets a dispatch that gave up be tried again.
import { act, renderHook, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { AutomationGrantView, ConditionGroup, EventSourceView, IncomingEventView, SimulateRuleRequest, TriggerExecutionView, TriggerRuleView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import type { OfficeGo, OfficeKeep, OfficeParams } from "../../hooks/useHashRoute";
import { useStillAhead } from "../../hooks/useStillAhead";
import { rememberSession } from "../../services/account";
import {
  APPROVAL_AUTOMATION,
  AUTO_GRANT,
  automationGrant,
  EVENT_ONE,
  eventSource,
  EXECUTION_ONE,
  EXECUTION_WAITING,
  ignoredEvent,
  incomingEvent,
  internalSource,
  RULE_TICKETS,
  RULE_URGENT,
  ruleDocument,
  ruleSimulation,
  SOURCE_GITHUB,
  SOURCE_HOOK,
  SOURCE_SECRET,
  triggerExecution,
  triggerRule,
} from "../../testing/automationFixtures";
import { missionTemplate, TEMPLATE_TICKET, templateDocument } from "../../testing/enterpriseFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { pushApp } from "../../testing/events";
import { FakeEventSource } from "../../testing/fakeEventSource";
import { ACCOUNT_ID, authAccount, authSession } from "../../testing/fixtures";
import { DEPT_LEGAL, MISSION_ID, officeOperations } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { withRecord } from "./AutomationParts";
import { OfficeView } from "./OfficeView";
import { conditionRows } from "./RulesPage";

const A = "/api/automation";

interface World {
  sources?: EventSourceView[];
  rules?: TriggerRuleView[];
  grants?: AutomationGrantView[];
  events?: IncomingEventView[];
  executions?: TriggerExecutionView[];
}

// An account with a help desk hook and Orbit Web's own facts, one rule, one grant, the events the hook took and what
// the rule made of them -- each list read as the API reads it (events and executions filtered by the query they name).
function automation(w: World = {}) {
  const events = w.events ?? [incomingEvent(), ignoredEvent()];
  const executions = w.executions ?? [triggerExecution()];
  return fakeApi()
    .on("GET", `${A}/sources`, () => w.sources ?? [eventSource(), internalSource()])
    .on("GET", `${A}/rules`, () => w.rules ?? [triggerRule()])
    .on("GET", `${A}/grants`, () => w.grants ?? [automationGrant()])
    .on("GET", `${A}/templates`, () => [missionTemplate()])
    .on("GET", `${A}/destinations`, () => [])
    .on("GET", `${A}/templates/${TEMPLATE_TICKET}/revisions`, () => [{ revision: 1, document: templateDocument(), digest: "d".repeat(64), createdBy: `owner:${ACCOUNT_ID}`, createdAt: "2026-11-20T09:00:00.000Z" }])
    .on("GET", "/api/office/operations", () => officeOperations())
    .on("GET", `${A}/events`, (_, url) => {
      const source = url.searchParams.get("sourceId");
      const state = url.searchParams.get("state");
      return { items: events.filter((e) => (source === null || e.sourceId === source) && (state === null || e.state === state)), nextCursor: null };
    })
    .on("GET", `${A}/executions`, (_, url) => {
      const rule = url.searchParams.get("ruleId");
      const event = url.searchParams.get("eventId");
      const state = url.searchParams.get("state");
      return { items: executions.filter((x) => (rule === null || x.ruleId === rule) && (event === null || x.eventId === event) && (state === null || x.state === state)), nextCursor: null };
    });
}

const open = (item: string, tab: string | null = null, opts: { go?: OfficeGo; params?: OfficeParams; keep?: OfficeKeep } = {}) =>
  renderLive(<OfficeView page="automation" item={item} tab={tab} params={opts.params ?? null} go={opts.go ?? vi.fn()} keepParams={opts.keep} account={authAccount()} />);

const writes = (api: ReturnType<typeof fakeApi>) => api.calls.filter((c) => c.method !== "GET");

// The app stream is open and every component following it has subscribed: a notification pushed before a component's
// subscribing effect ran would reach nobody.
async function streamOpen() {
  await waitFor(() => expect(FakeEventSource.instances.some((s) => s.url === "/api/events" && !s.closed)).toBe(true));
  await act(async () => undefined);
}

// The office says automation's records moved.
const automationChanged = (version: number) => pushApp("office.changed", { areas: ["automation"], missionId: null, version });

// The executions the API lists, newest first, ONE a page (it pages by 50; one a page here is what a page past the first
// does), filtered as the API filters them.
function pageOf(rows: readonly TriggerExecutionView[], url: URL) {
  const state = url.searchParams.get("state");
  const kept = rows.filter((x) => state === null || x.state === state);
  const at = Number(url.searchParams.get("cursor") ?? "0");
  return { items: kept.slice(at, at + 1), nextCursor: at + 1 < kept.length ? String(at + 1) : null };
}

// A dispatch that gave up, and one that is waiting to run.
const JOB = "j0000000-0000-4000-8000-000000000001";
const gaveUp = (over: Partial<TriggerExecutionView> = {}) =>
  triggerExecution({ state: "pending", missionId: null, decisionId: null, decidedAt: null, departmentId: null, job: { id: JOB, state: "dead", attempts: 5, lastError: "the database could not be reached" }, ...over });

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("Automation's places", () => {
  test("its sources, rules, grants, templates, destinations, schedules and history are each a place of their own, with their own title", async () => {
    automation();
    const go = vi.fn();
    const view = open("sources", null, { go });
    expect(screen.getByRole("heading", { name: "Office · Automation · Event sources" })).toBeInTheDocument();
    const places = screen.getByRole("navigation", { name: "Automation" });
    expect(within(places).getAllByRole("button").map((b) => b.textContent)).toEqual(["Event sources", "Trigger rules", "Grants", "Templates", "Destinations", "Schedules", "Execution history"]);
    expect(within(places).getByRole("button", { name: "Event sources" })).toHaveAttribute("aria-current", "page");
    await userEvent.click(within(places).getByRole("button", { name: "Execution history" }));
    expect(go).toHaveBeenCalledWith("automation", "history");
    await screen.findByRole("listitem", { name: "Help desk hook" });
    view.unmount();

    for (const [item, title] of [
      ["rules", "Trigger rules"],
      ["grants", "Grants"],
      ["destinations", "Destinations"],
      ["history", "Execution history"],
    ] as const) {
      const one = open(item);
      expect(screen.getByRole("heading", { name: `Office · Automation · ${title}` })).toBeInTheDocument();
      expect(within(screen.getByRole("navigation", { name: "Automation" })).getByRole("button", { name: title })).toHaveAttribute("aria-current", "page");
      one.unmount();
    }
  });
});

describe("Automation › Event sources", () => {
  test("a source says what it takes, how its sender signs, when its secret was set and what it sent; Orbit Web's own facts have nothing to sign", async () => {
    automation();
    open("sources");
    const hook = await screen.findByRole("listitem", { name: "Help desk hook" });
    expect(within(hook).getByRole("link", { name: "Help desk hook" })).toHaveAttribute("href", `#/office/automation/sources/${SOURCE_HOOK}`);
    expect(hook.textContent).toContain("Webhook · revision 1");
    expect(within(hook).getByText("Active")).toBeInTheDocument();
    expect(hook.textContent).toContain("Events up to 256 KB, signed within 300 seconds · up to 3 rules per event");
    expect(hook.textContent).toContain(`/api/v1/hooks/${SOURCE_HOOK}`);
    expect(hook.textContent).toContain("Orbit-Signature");
    expect(hook.textContent).toContain("4 in the last 24 hours (1 ignored)");
    // No secret it replaced is still accepted.
    expect(hook.textContent).not.toContain("still accepted");
    expect(within(hook).getByRole("button", { name: "Replace secret" })).toBeInTheDocument();

    const internal = screen.getByRole("listitem", { name: "Finished work" });
    expect(internal.textContent).toContain("Orbit Web · revision 1");
    expect(internal.textContent).toContain("A mission completed · up to 3 rules per event");
    expect(internal.textContent).toContain("Orbit Web's own facts: no address and nothing to sign.");
    expect(internal.textContent).toContain("0 in the last 24 hours (0 ignored) · last never");
    expect(within(internal).queryByRole("button", { name: "Replace secret" })).toBeNull();
  });

  test("a new source is held to the API's rules before it is sent; its signing secret is shown once, and closing it leaves nothing of it", async () => {
    const api = automation().on("POST", `${A}/sources`, (body) => {
      const b = body as { name: string; kind: EventSourceView["kind"]; settings: EventSourceView["settings"] };
      return { source: eventSource({ id: SOURCE_GITHUB, name: b.name, description: "", kind: b.kind, settings: b.settings, hookPath: `/api/v1/hooks/${SOURCE_GITHUB}`, eventsLastDay: 0, ignoredLastDay: 0, lastEventAt: null }), secret: SOURCE_SECRET };
    });
    open("sources");
    await screen.findByRole("listitem", { name: "Help desk hook" });
    await userEvent.click(screen.getByRole("button", { name: "New source" }));
    const form = screen.getByRole("region", { name: "New event source" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Repo events");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: "Kind" }), "GitHub webhook");
    // GitHub signs no time: there is no tolerance to set.
    expect(within(form).queryByRole("textbox", { name: /Signature time tolerance/ })).toBeNull();
    const largest = within(form).getByRole("textbox", { name: "Largest event (KB)" });
    await userEvent.clear(largest);
    await userEvent.type(largest, "2048");
    await userEvent.click(within(form).getByRole("button", { name: "Create source" }));
    expect(await within(form).findByText(/settings\.maxBodyBytes must be 1024-1048576/)).toBeInTheDocument();
    expect(writes(api)).toEqual([]);

    await userEvent.clear(largest);
    await userEvent.type(largest, "512");
    await userEvent.click(within(form).getByRole("button", { name: "Create source" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(writes(api).map((c) => c.body)).toEqual([{ name: "Repo events", description: "", kind: "github", settings: { maxBodyBytes: 524_288, toleranceSeconds: 300, matchesPerEvent: 3, eventTypes: [] } }]);
    expect(dialog.textContent).toContain("Signing secret of Repo events");
    expect(within(dialog).getByRole("textbox", { name: "Signing secret" })).toHaveValue(SOURCE_SECRET);
    expect(dialog.textContent).toContain("shows it only this once");
    expect(dialog.textContent).toContain(`/api/v1/hooks/${SOURCE_GITHUB}`);
    await userEvent.click(within(dialog).getByRole("button", { name: "I have copied it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(screen.queryByDisplayValue(SOURCE_SECRET)).toBeNull();
    expect(document.body.textContent).not.toContain(SOURCE_SECRET);
    expect(screen.getByRole("listitem", { name: "Repo events" }).textContent).toContain("GitHub webhook · revision 1");
  });

  test("a source is paused and resumed against the version read; a new secret is shown once while the old one still verifies; retiring asks first", async () => {
    let version = 1;
    const ONE = `${A}/sources/${SOURCE_HOOK}`;
    const api = automation()
      .on("PATCH", ONE, (body) => {
        version += 1;
        return eventSource({ state: (body as { state: EventSourceView["state"] }).state, version });
      })
      .on("POST", `${ONE}/secret`, () => {
        version += 1;
        // The old secret is accepted for two days more: the line saying so stays while that time is ahead.
        return { source: eventSource({ version, secretSetAt: "2026-11-21T09:00:00.000Z", previousSecretUntil: new Date(Date.now() + 48 * 3_600_000).toISOString() }), secret: SOURCE_SECRET };
      });
    open("sources");
    const card = await screen.findByRole("listitem", { name: "Help desk hook" });
    await userEvent.click(within(card).getByRole("button", { name: "Pause" }));
    expect(await within(card).findByText("Paused")).toBeInTheDocument();
    await userEvent.click(within(card).getByRole("button", { name: "Resume" }));
    await within(card).findByRole("button", { name: "Pause" });
    expect(writes(api).map((c) => [c.body, c.headers["if-match"]])).toEqual([
      [{ state: "paused" }, '"1"'],
      [{ state: "active" }, '"2"'],
    ]);

    await userEvent.click(within(card).getByRole("button", { name: "Replace secret" }));
    const rotate = within(card).getByRole("region", { name: "Replace the signing secret of Help desk hook" });
    const hours = within(rotate).getByRole("textbox", { name: /Keep accepting the old secret/ });
    expect(hours).toHaveValue("24");
    await userEvent.clear(hours);
    await userEvent.type(hours, "200");
    expect(within(rotate).getByText("A whole number of hours, 0 to 168.")).toBeInTheDocument();
    expect(within(rotate).getByRole("button", { name: "Replace secret" })).toBeDisabled();
    await userEvent.clear(hours);
    await userEvent.type(hours, "48");
    await userEvent.click(within(rotate).getByRole("button", { name: "Replace secret" }));
    const dialog = await screen.findByRole("alertdialog");
    expect(within(dialog).getByRole("textbox", { name: "Signing secret" })).toHaveValue(SOURCE_SECRET);
    expect(writes(api)[2]).toMatchObject({ method: "POST", path: `${ONE}/secret`, body: { keepPreviousHours: 48 } });
    await userEvent.click(within(dialog).getByRole("button", { name: "I have copied it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(card.textContent).toContain("The one it replaced is still accepted until");
    expect(document.body.textContent).not.toContain(SOURCE_SECRET);

    await userEvent.click(within(card).getByRole("button", { name: "Retire" }));
    const confirm = within(card).getByRole("region", { name: "Retire Help desk hook?" });
    expect(confirm.textContent).toContain("A retired source takes no event again");
    expect(writes(api)).toHaveLength(3);
    await userEvent.click(within(confirm).getByRole("button", { name: "Retire Help desk hook" }));
    expect(await within(card).findByText("Retired")).toBeInTheDocument();
    expect(writes(api)[3]).toMatchObject({ method: "PATCH", body: { state: "retired" }, headers: { "if-match": '"4"' } });
    // A retired source is done with: nothing on it is changed again.
    expect(within(card).queryByRole("button", { name: "Edit" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Resume" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Replace secret" })).toBeNull();
  });

  test("an edit sends the size a source keeps to the byte while its kilobytes are left as they were, and what is written once they are not", async () => {
    // 1500 bytes, set through the API: shown as the kilobytes nearest to it.
    let now = eventSource({ settings: { ...eventSource().settings, maxBodyBytes: 1500 } });
    const api = automation({ sources: [now] }).on("PATCH", `${A}/sources/${SOURCE_HOOK}`, (body) => {
      const b = body as Pick<EventSourceView, "name" | "description" | "settings">;
      now = eventSource({ ...b, version: now.version + 1, revision: now.revision + 1 });
      return now;
    });
    open("sources");
    const edit = async () => {
      await userEvent.click(within(await screen.findByRole("listitem", { name: "Help desk hook" })).getByRole("button", { name: "Edit" }));
      return screen.getByRole("region", { name: "Edit Help desk hook" });
    };
    let form = await edit();
    expect(within(form).getByRole("textbox", { name: "Largest event (KB)" })).toHaveValue("1");
    const description = within(form).getByRole("textbox", { name: /^Description/ });
    await userEvent.clear(description);
    await userEvent.type(description, "Tickets and their updates");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes(api)).toHaveLength(1));
    expect(writes(api)[0]?.body).toMatchObject({ description: "Tickets and their updates", settings: { maxBodyBytes: 1500 } });

    form = await edit();
    const largest = within(form).getByRole("textbox", { name: "Largest event (KB)" });
    await userEvent.clear(largest);
    await userEvent.type(largest, "2");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(writes(api)).toHaveLength(2));
    expect(writes(api)[1]?.body).toMatchObject({ settings: { maxBodyBytes: 2048 } });
  });

  test("a source made here takes its place among the others by name, as the API lists them", async () => {
    automation({ sources: [internalSource(), eventSource()] }).on("POST", `${A}/sources`, (body) => {
      const b = body as { name: string; kind: EventSourceView["kind"]; settings: EventSourceView["settings"] };
      return { source: eventSource({ id: SOURCE_GITHUB, name: b.name, kind: b.kind, settings: b.settings, hookPath: `/api/v1/hooks/${SOURCE_GITHUB}` }), secret: SOURCE_SECRET };
    });
    open("sources");
    await screen.findByRole("listitem", { name: "Help desk hook" });
    await userEvent.click(screen.getByRole("button", { name: "New source" }));
    const form = screen.getByRole("region", { name: "New event source" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "github events");
    await userEvent.click(within(form).getByRole("button", { name: "Create source" }));
    const dialog = await screen.findByRole("alertdialog");
    await userEvent.click(within(dialog).getByRole("button", { name: "I have copied it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    const list = screen.getByRole("list", { name: "Event sources" });
    expect(Array.from(list.children, (c) => c.getAttribute("aria-label"))).toEqual(["Finished work", "github events", "Help desk hook"]);
  });

  test("one source has a page of its own with the events it took: what each is, why one was ignored, its fields when asked, and what came of it", async () => {
    const api = automation()
      .on("GET", `${A}/sources/${SOURCE_HOOK}`, () => eventSource())
      .on("GET", `${A}/events/${EVENT_ONE}`, () => incomingEvent({ projection: { "ticket.severity": 4, "ticket.text": "The invoice total is wrong" } }));
    open("sources", SOURCE_HOOK);
    expect(await screen.findByRole("link", { name: "All event sources" })).toHaveAttribute("href", "#/office/automation/sources");
    const card = screen.getByRole("listitem", { name: "Help desk hook" });
    // On its own page the source is no link to itself.
    expect(within(card).queryByRole("link", { name: "Help desk hook" })).toBeNull();

    const events = await screen.findByRole("list", { name: "Incoming events" });
    const one = within(events).getByRole("listitem", { name: "Event ticket.created, T-100" });
    const ignored = within(events).getByRole("listitem", { name: "Event ticket.created, T-101" });
    expect(one.textContent).toContain("Rules it matched: 1.");
    expect(within(one).getByRole("link", { name: "What came of it" })).toHaveAttribute("href", `#/office/automation/history?event=${EVENT_ONE}`);
    expect(ignored.textContent).toContain("Ignored: it was larger than its source takes.");
    expect(within(ignored).queryByRole("link", { name: "What came of it" })).toBeNull();

    // What an event said is read only when asked for, one event at a time.
    expect(api.calls.some((c) => c.path === `${A}/events/${EVENT_ONE}`)).toBe(false);
    await userEvent.click(within(one).getByRole("button", { name: "Fields" }));
    const fields = await within(one).findByRole("list", { name: "Fields of event T-100" });
    expect(fields.textContent).toContain("ticket.severity 4");
    expect(fields.textContent).toContain('ticket.text "The invoice total is wrong"');
    expect(api.calls.filter((c) => c.path.startsWith(`${A}/events/`)).map((c) => c.path)).toEqual([`${A}/events/${EVENT_ONE}`]);

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "State" }), "Ignored");
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Incoming events" })).queryByRole("listitem", { name: "Event ticket.created, T-100" })).toBeNull());
    expect(within(screen.getByRole("list", { name: "Incoming events" })).getByRole("listitem", { name: "Event ticket.created, T-101" })).toBeInTheDocument();
    expect(api.calls.some((c) => c.path === `${A}/events?sourceId=${SOURCE_HOOK}&state=ignored`)).toBe(true);
  });
});

describe("Automation › Grants", () => {
  test("a grant names what it covers by name, its limits and what it has used; a new one is held to the API's rules before it is sent", async () => {
    const api = automation().on("POST", `${A}/grants`, (body) => {
      const b = body as { name: string; scope: AutomationGrantView["scope"] };
      return automationGrant({ id: "9a000000-0000-4000-8000-000000000002", name: b.name, description: "", scope: b.scope, usage: { lastHour: 0, lastDay: 0, open: 0 }, expiresAt: "2027-02-19T09:00:00.000Z" });
    });
    open("grants");
    const card = await screen.findByRole("listitem", { name: "Help desk work" });
    expect(within(card).getByText("In force")).toBeInTheDocument();
    await waitFor(() => expect(card.textContent).toContain("Help desk hook"));
    await waitFor(() => expect(card.textContent).toContain("Support ticket"));
    await waitFor(() => expect(card.textContent).toContain("Accounting"));
    expect(card.textContent).toContain("at most 10 an hour · at most 5 open at once");
    expect(card.textContent).toContain("1 started in the last hour · 2 in the last 24 hours · 1 open now");
    expect(card.textContent).toContain("Until you revoke it");
    expect(card.textContent).not.toContain(SOURCE_HOOK);
    expect(card.textContent).not.toContain(TEMPLATE_TICKET);

    await waitFor(() => expect(screen.getByRole("button", { name: "New grant" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "New grant" }));
    const form = screen.getByRole("region", { name: "New grant" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Legal work");
    // It covers nothing yet: there is nothing to send.
    expect(within(form).getByRole("button", { name: "Create grant" })).toBeDisabled();
    await userEvent.click(within(within(form).getByRole("group", { name: "Event sources it covers" })).getByRole("checkbox", { name: "Help desk hook" }));
    await userEvent.click(within(within(form).getByRole("group", { name: "Templates it may start missions from" })).getByRole("checkbox", { name: "Support ticket" }));
    await userEvent.click(within(within(form).getByRole("group", { name: "Departments it may give work to" })).getByRole("checkbox", { name: "Legal" }));
    const perHour = within(form).getByRole("textbox", { name: "Missions an hour" });
    await userEvent.type(perHour, "0");
    await userEvent.click(within(form).getByRole("button", { name: "Create grant" }));
    expect(await within(form).findByText(/scope\.limits\.missionsPerHour must be 1-10000/)).toBeInTheDocument();
    expect(writes(api)).toEqual([]);

    await userEvent.clear(perHour);
    await userEvent.type(perHour, "5");
    await userEvent.click(within(form).getByRole("button", { name: "Create grant" }));
    expect(await screen.findByRole("listitem", { name: "Legal work" })).toBeInTheDocument();
    expect(writes(api).map((c) => c.body)).toEqual([
      {
        name: "Legal work",
        description: "",
        scope: { sourceIds: [SOURCE_HOOK], templateIds: [TEMPLATE_TICKET], departmentIds: [DEPT_LEGAL], limits: { missionsPerHour: 5, missionsPerDay: null, openMissions: null } },
        expiresInDays: 90,
      },
    ]);
  });

  test("revoking a grant waits for a reason, and the grant keeps it with who revoked it", async () => {
    const api = automation().on("POST", `${A}/grants/${AUTO_GRANT}/revoke`, (body) =>
      automationGrant({ state: "revoked", revokedAt: "2026-11-22T09:00:00.000Z", revokedBy: `owner:${ACCOUNT_ID}`, revokeReason: (body as { reason: string }).reason, version: 2 }),
    );
    open("grants");
    const card = await screen.findByRole("listitem", { name: "Help desk work" });
    await userEvent.click(within(card).getByRole("button", { name: "Revoke" }));
    const confirm = within(card).getByRole("region", { name: "Revoke Help desk work?" });
    expect(confirm.textContent).toContain("what still waits for your approval under it can no longer start");
    const revoke = within(confirm).getByRole("button", { name: "Revoke Help desk work" });
    expect(revoke).toBeDisabled();
    await userEvent.type(within(confirm).getByRole("textbox", { name: /Why/ }), "  The help desk moved to another system ");
    await userEvent.click(revoke);
    expect(await within(card).findByText("Revoked")).toBeInTheDocument();
    expect(writes(api).map((c) => c.body)).toEqual([{ reason: "The help desk moved to another system" }]);
    expect(card.textContent).toContain("by you: The help desk moved to another system");
    // A revoked grant is revoked for ever: nothing on it is changed again.
    expect(within(card).queryByRole("button", { name: "Revoke" })).toBeNull();
    expect(within(card).queryByRole("button", { name: "Edit" })).toBeNull();
  });
});

describe("Automation › Trigger rules", () => {
  test("a rule says what it takes, when, what it starts, with what input and under which grant -- by name; it moves against its version, and retiring asks first", async () => {
    let version = 1;
    const api = automation().on("PATCH", `${A}/rules/${RULE_TICKETS}`, (body) => {
      version += 1;
      return triggerRule({ state: (body as { state: TriggerRuleView["state"] }).state, version });
    });
    open("rules");
    const card = await screen.findByRole("listitem", { name: "Severe tickets" });
    expect(within(card).getByText("Enabled")).toBeInTheDocument();
    await waitFor(() => expect(card.textContent).toContain("ticket.created from Help desk hook"));
    expect(card.textContent).toContain("All of these hold:");
    expect(card.textContent).toContain("ticket.severity is more than 2");
    await waitFor(() => expect(card.textContent).toContain("A mission from Support ticket, revision 1"));
    expect(card.textContent).toContain("ticket ← the event's ticket.text");
    expect(card.textContent).toContain("severity = 3");
    expect(await within(card).findByRole("link", { name: "Help desk work" })).toHaveAttribute("href", `#/office/automation/grants/${AUTO_GRANT}`);
    expect(within(card).getByRole("link", { name: "What it started" })).toHaveAttribute("href", `#/office/automation/history?rule=${RULE_TICKETS}`);
    expect(card.textContent).not.toContain(SOURCE_HOOK);
    expect(card.textContent).not.toContain(TEMPLATE_TICKET);

    await userEvent.click(within(card).getByRole("button", { name: "Disable" }));
    expect(await within(card).findByText("Disabled")).toBeInTheDocument();
    await userEvent.click(within(card).getByRole("button", { name: "Enable" }));
    await within(card).findByRole("button", { name: "Disable" });
    await userEvent.click(within(card).getByRole("button", { name: "Retire" }));
    const confirm = within(card).getByRole("region", { name: "Retire Severe tickets?" });
    expect(confirm.textContent).toContain("A retired rule takes no event again");
    expect(writes(api)).toHaveLength(2);
    await userEvent.click(within(confirm).getByRole("button", { name: "Retire Severe tickets" }));
    expect(await within(card).findByText("Retired")).toBeInTheDocument();
    expect(writes(api).map((c) => [c.body, c.headers["if-match"]])).toEqual([
      [{ state: "disabled" }, '"1"'],
      [{ state: "enabled" }, '"2"'],
      [{ state: "retired" }, '"3"'],
    ]);
    expect(within(card).queryByRole("button", { name: "Try it" })).toBeNull();
  });

  test("a change against a version that moved meanwhile does nothing: the page says so and reads the rule again", async () => {
    let reads = 0;
    automation()
      .on("GET", `${A}/rules`, () => {
        reads += 1;
        return [reads === 1 ? triggerRule() : triggerRule({ revision: 2, version: 2 })];
      })
      .on("PATCH", `${A}/rules/${RULE_TICKETS}`, () => withStatus(412, { error: { code: "stale_version", message: "This trigger rule changed since you read it: load the latest.", details: { version: 2 } } }));
    open("rules");
    const card = await screen.findByRole("listitem", { name: "Severe tickets" });
    await userEvent.click(within(card).getByRole("button", { name: "Disable" }));
    expect(await within(card).findByText("This rule changed since the page read it: nothing was done. Read it again and try again.")).toBeInTheDocument();
    await waitFor(() => expect(card.textContent).toContain("revision 2"));
    expect(within(card).getByText("Enabled")).toBeInTheDocument();
  });

  test("a rule needs a source, an active template and a grant in force: the page says which is missing and where it is made", async () => {
    automation({ grants: [automationGrant({ state: "revoked" })] });
    open("rules");
    expect(await screen.findByText(/No grant is in force\./)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New rule" })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Grants" })).toHaveAttribute("href", "#/office/automation/grants");
    // The rule's own grant is named as it now stands.
    expect(await screen.findByRole("link", { name: "Help desk work (Revoked)" })).toBeInTheDocument();
  });

  test("a new rule's conditions are written in rows and go to JSON and back unchanged; it is held to the template's input before it is sent", async () => {
    const api = automation().on("POST", `${A}/rules`, (body) => {
      const b = body as { name: string; description: string; state: TriggerRuleView["state"]; document: TriggerRuleView["document"] };
      return triggerRule({ id: RULE_URGENT, name: b.name, description: b.description, state: b.state, document: b.document, lastStartedAt: null });
    });
    open("rules");
    await screen.findByRole("listitem", { name: "Severe tickets" });
    await waitFor(() => expect(screen.getByRole("button", { name: "New rule" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "New rule" }));
    const form = screen.getByRole("region", { name: "New trigger rule" });
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Urgent tickets");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Event source/ }), "Help desk hook (Webhook)");
    await userEvent.type(within(form).getByRole("textbox", { name: /^Event types it takes/ }), "ticket.created, ticket.updated");

    const conditions = within(form).getByRole("group", { name: "Conditions" });
    await userEvent.click(within(conditions).getByRole("button", { name: "Add a condition" }));
    const first = within(conditions).getByRole("group", { name: "Condition 1" });
    await userEvent.type(within(first).getByRole("textbox", { name: "Event field" }), "ticket.severity");
    await userEvent.selectOptions(within(first).getByRole("combobox", { name: "Comparison" }), "is more than");
    // A comparison of size compares numbers: the value's kind is not a choice.
    expect(within(first).getByRole("combobox", { name: "Value kind" })).toBeDisabled();
    await userEvent.type(within(first).getByRole("textbox", { name: "Value" }), "3");
    await userEvent.click(within(conditions).getByRole("button", { name: "Add a condition" }));
    const second = within(conditions).getByRole("group", { name: "Condition 2" });
    await userEvent.type(within(second).getByRole("textbox", { name: "Event field" }), "ticket.tags");
    await userEvent.selectOptions(within(second).getByRole("combobox", { name: "Comparison" }), "is one of");
    await userEvent.type(within(second).getByRole("textbox", { name: /^Values/ }), "urgent{Enter}vip");

    const expected: ConditionGroup = {
      all: [
        { field: "ticket.severity", op: "gt", value: 3 },
        { field: "ticket.tags", op: "in", value: ["urgent", "vip"] },
      ],
    };
    await userEvent.click(within(conditions).getByRole("button", { name: "Write as JSON" }));
    const json = within(form).getByRole("textbox", { name: "Conditions as JSON" });
    expect(JSON.parse((json as HTMLTextAreaElement).value)).toEqual(expected);
    await userEvent.click(within(form).getByRole("button", { name: "Back to rows" }));
    const again = within(form).getByRole("group", { name: "Conditions" });
    expect(within(within(again).getByRole("group", { name: "Condition 1" })).getByRole("textbox", { name: "Event field" })).toHaveValue("ticket.severity");
    expect(within(within(again).getByRole("group", { name: "Condition 1" })).getByRole("textbox", { name: "Value" })).toHaveValue("3");
    expect(within(within(again).getByRole("group", { name: "Condition 2" })).getByRole("textbox", { name: /^Values/ })).toHaveValue("urgent\nvip");

    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Mission template/ }), "Support ticket");
    const input = await within(form).findByRole("group", { name: "Input" });
    // Its required ticket is taken from the event until said otherwise; its optional severity is not given.
    expect(within(within(input).getByRole("group", { name: "ticket" })).getByRole("combobox")).toHaveValue("event");
    expect(within(within(input).getByRole("group", { name: "severity" })).getByRole("combobox")).toHaveValue("unset");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Grant/ }), "Help desk work");
    await userEvent.click(within(form).getByRole("button", { name: "Create rule" }));
    // Which of the event's fields the ticket comes from is not said yet: nothing is sent.
    expect(await within(form).findByText(/document\.input\.ticket must be/)).toBeInTheDocument();
    expect(writes(api)).toEqual([]);

    await userEvent.type(within(within(input).getByRole("group", { name: "ticket" })).getByRole("textbox", { name: "Event field" }), "ticket.text");
    await userEvent.click(within(form).getByRole("button", { name: "Create rule" }));
    expect(await screen.findByRole("listitem", { name: "Urgent tickets" })).toBeInTheDocument();
    expect(writes(api).map((c) => c.body)).toEqual([
      {
        name: "Urgent tickets",
        description: "",
        state: "disabled",
        document: {
          sourceId: SOURCE_HOOK,
          eventTypes: ["ticket.created", "ticket.updated"],
          conditions: expected,
          templateId: TEMPLATE_TICKET,
          templateRevision: 1,
          input: { ticket: { from: "ticket.text" } },
          grantId: AUTO_GRANT,
          cooldownSeconds: 0,
          review: null,
        },
      },
    ]);
  });

  test("conditions the rows cannot say stay JSON, and what is not JSON is said to be so", async () => {
    automation();
    open("rules");
    await screen.findByRole("listitem", { name: "Severe tickets" });
    await waitFor(() => expect(screen.getByRole("button", { name: "New rule" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "New rule" }));
    const form = screen.getByRole("region", { name: "New trigger rule" });
    await userEvent.click(within(form).getByRole("button", { name: "Write as JSON" }));
    const json = within(form).getByRole("textbox", { name: "Conditions as JSON" });
    expect(JSON.parse((json as HTMLTextAreaElement).value)).toEqual({ all: [] });

    await userEvent.clear(json);
    await userEvent.paste("{ not json");
    await userEvent.click(within(form).getByRole("button", { name: "Back to rows" }));
    expect(within(form).getByText("This is not JSON.")).toBeInTheDocument();

    await userEvent.clear(json);
    await userEvent.paste(JSON.stringify({ any: [{ all: [{ field: "ticket.severity", op: "gt", value: 2 }] }] }));
    await userEvent.click(within(form).getByRole("button", { name: "Back to rows" }));
    expect(within(form).getByText("The rows cannot say these conditions (groups within groups, values of more than one kind, or a value the rows would change), so they stay as JSON.")).toBeInTheDocument();
    expect(within(form).getByRole("textbox", { name: "Conditions as JSON" })).toBeInTheDocument();
  });

  test("a list the page needs that could not be read is said, and read again on asking -- never a button left disabled without a word", async () => {
    let fail = true;
    const api = automation().on("GET", `${A}/grants`, () => (fail ? withStatus(500, { error: { code: "internal", message: "The database could not be reached." } }) : [automationGrant()]));
    const grantReads = () => api.calls.filter((c) => c.method === "GET" && c.path === `${A}/grants`).length;
    open("rules");
    await screen.findByRole("listitem", { name: "Severe tickets" });
    // Read when the page opened, and again when the app's stream did: neither answered.
    await streamOpen();
    expect(await screen.findByText("Not everything this page needs could be read.")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "New rule" })).toBeDisabled();
    const before = grantReads();
    fail = false;
    await userEvent.click(screen.getByRole("button", { name: "Read again" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "New rule" })).toBeEnabled());
    expect(screen.queryByText("Not everything this page needs could be read.")).toBeNull();
    expect(grantReads()).toBe(before + 1);
  });

  test("a list's values become one value only when it held one; a list of yes-or-no values holds only true and false", async () => {
    const api = automation();
    open("rules");
    await screen.findByRole("listitem", { name: "Severe tickets" });
    await waitFor(() => expect(screen.getByRole("button", { name: "New rule" })).toBeEnabled());
    await userEvent.click(screen.getByRole("button", { name: "New rule" }));
    const form = screen.getByRole("region", { name: "New trigger rule" });
    const conditions = within(form).getByRole("group", { name: "Conditions" });
    await userEvent.click(within(conditions).getByRole("button", { name: "Add a condition" }));
    const row = within(conditions).getByRole("group", { name: "Condition 1" });
    await userEvent.type(within(row).getByRole("textbox", { name: "Event field" }), "ticket.tags");
    const comparison = within(row).getByRole("combobox", { name: "Comparison" });
    await userEvent.selectOptions(comparison, "is one of");
    await userEvent.type(within(row).getByRole("textbox", { name: /^Values/ }), "urgent{Enter}vip");
    // Two values are not one: the one-line field starts empty rather than hide a line break it would still send.
    await userEvent.selectOptions(comparison, "is");
    expect(within(row).getByRole("textbox", { name: "Value" })).toHaveValue("");
    await userEvent.selectOptions(comparison, "is one of");
    await userEvent.type(within(row).getByRole("textbox", { name: /^Values/ }), "urgent");
    await userEvent.selectOptions(comparison, "is");
    expect(within(row).getByRole("textbox", { name: "Value" })).toHaveValue("urgent");

    await userEvent.selectOptions(comparison, "is one of");
    await userEvent.selectOptions(within(row).getByRole("combobox", { name: "Value kind" }), "True or false");
    const values = within(row).getByRole("textbox", { name: /^Values/ });
    expect(values).toHaveValue("true");
    await userEvent.clear(values);
    await userEvent.type(values, "true{Enter}ture");
    await userEvent.type(within(form).getByRole("textbox", { name: /^Name/ }), "Flagged tickets");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Event source/ }), "Help desk hook (Webhook)");
    await userEvent.type(within(form).getByRole("textbox", { name: /^Event types it takes/ }), "ticket.created");
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Mission template/ }), "Support ticket");
    await within(form).findByRole("group", { name: "Input" });
    await userEvent.selectOptions(within(form).getByRole("combobox", { name: /^Grant/ }), "Help desk work");
    await userEvent.click(within(form).getByRole("button", { name: "Create rule" }));
    // "ture" is neither: nothing is sent (the rows would otherwise send it as a word, which no yes-or-no field equals).
    expect(await within(form).findByText("Condition 1: write each value as true or false, one to a line.")).toBeInTheDocument();
    expect(writes(api)).toEqual([]);
  });

  test("trying a rule shows what it would do with an event its source took, or one written here -- and starts, records and decides nothing", async () => {
    const api = automation().on("POST", `${A}/rules/simulate`, (body) =>
      "id" in (body as SimulateRuleRequest).event
        ? ruleSimulation()
        : ruleSimulation({
            event: { id: null, type: "ticket.created", projection: { "ticket.severity": 1 } },
            conditionsHold: false,
            matched: false,
            trace: [{ field: "ticket.severity", op: "gt", value: 2, actual: 1, present: true, holds: false }],
          }),
    );
    open("rules");
    const card = await screen.findByRole("listitem", { name: "Severe tickets" });
    await userEvent.click(within(card).getByRole("button", { name: "Try it" }));
    const panel = within(card).getByRole("region", { name: "Try the rule on an event" });
    expect(await within(panel).findByRole("radio", { name: "An event its source took" })).toBeChecked();
    // The newest event of a type the rule takes is the one tried, unless another is chosen.
    expect(within(panel).getByRole("combobox", { name: "Event" })).toHaveValue(EVENT_ONE);
    await userEvent.click(within(panel).getByRole("button", { name: "Try" }));
    const result = await within(panel).findByRole("region", { name: "What the rule would do" });
    expect(result.textContent).toContain("It matches: “Answer a support ticket” would wait for your approval.");
    expect(result.textContent).toContain("Holds: ticket.severity is more than 2 (the event says 4)");
    expect(result.textContent).toContain('ticket = "The invoice total is wrong"');
    await waitFor(() => expect(result.textContent).toContain("“Answer a support ticket”, revision 1, for Accounting (its manager in office) in Accounting"));
    expect(result.textContent).toContain("Asks for your approval");
    await userEvent.click(within(result).getByRole("button", { name: "Show the event's fields (2)" }));
    expect(within(result).getByRole("list", { name: "The event's fields" }).textContent).toContain('ticket.text = "The invoice total is wrong"');

    // An event written here is tried too -- once it is a JSON object.
    await userEvent.click(within(panel).getByRole("radio", { name: "One I write" }));
    const payload = within(panel).getByRole("textbox", { name: /^Event \(JSON\)/ });
    await userEvent.clear(payload);
    await userEvent.paste("{ not json");
    await userEvent.click(within(panel).getByRole("button", { name: "Try" }));
    expect(await within(panel).findByText("The event must be a JSON object.")).toBeInTheDocument();
    expect(writes(api)).toHaveLength(1);
    await userEvent.clear(payload);
    await userEvent.paste('{"ticket":{"severity":1}}');
    await userEvent.click(within(panel).getByRole("button", { name: "Try" }));
    expect(await within(panel).findByText("Its conditions do not hold for this event: nothing would start.")).toBeInTheDocument();
    expect(within(panel).getByRole("region", { name: "What the rule would do" }).textContent).toContain("Does not hold: ticket.severity is more than 2 (the event says 1)");

    // A try is a question: nothing but the two questions was sent.
    expect(writes(api).map((c) => [c.path, c.body])).toEqual([
      [`${A}/rules/simulate`, { document: ruleDocument(), event: { id: EVENT_ONE } }],
      [`${A}/rules/simulate`, { document: ruleDocument(), event: { type: "ticket.created", payload: { ticket: { severity: 1 } } } }],
    ]);
  });

  test("one rule has a page of its own; a missing one says so", async () => {
    automation()
      .on("GET", `${A}/rules/${RULE_TICKETS}`, () => triggerRule())
      .on("GET", `${A}/rules/${RULE_URGENT}`, () => withStatus(404, { error: { code: "not_found", message: "No such trigger rule." } }));
    const view = open("rules", RULE_TICKETS);
    const card = await screen.findByRole("listitem", { name: "Severe tickets" });
    expect(within(card).queryByRole("link", { name: "Severe tickets" })).toBeNull();
    expect(screen.getByRole("link", { name: "All trigger rules" })).toHaveAttribute("href", "#/office/automation/rules");
    view.unmount();
    open("rules", RULE_URGENT);
    expect(await screen.findByText("No such trigger rule in this account.")).toBeInTheDocument();
  });

  test("the rows a rule's conditions are written in say exactly those conditions, or leave them as JSON", () => {
    const sayable: ConditionGroup[] = [
      {
        all: [
          { field: "issue.state", op: "eq", value: "open" },
          { field: "issue.number", op: "gt", value: 10 },
          { field: "issue.labels.name", op: "in", value: ["bug", "urgent"] },
          { field: "issue.draft", op: "eq", value: false },
          { field: "issue.assignee", op: "exists", value: false },
          { field: "issue.title", op: "startsWith", value: "[ops]" },
          { field: "issue.body", op: "contains", value: "  spaced  " },
        ],
      },
      {
        any: [
          { field: "a", op: "neq", value: -1.5 },
          { field: "b", op: "lt", value: 0 },
          { field: "c", op: "in", value: [1, 2, 3] },
          { field: "d", op: "exists", value: true },
        ],
      },
      { all: [] },
      { any: [] },
    ];
    for (const g of sayable) {
      const rows = conditionRows.rowsOf(g);
      expect(rows).not.toBeNull();
      expect(conditionRows.groupOf(rows?.match ?? "all", rows?.rows ?? [])).toEqual(g);
    }
    const unsayable: ConditionGroup[] = [
      { all: [{ any: [{ field: "a", op: "eq", value: 1 }] }] },
      { all: [{ field: "a", op: "in", value: ["x", 1] }] },
      { all: [{ field: "a", op: "eq", value: "two\nlines" }] },
      { all: [{ field: "a", op: "in", value: [" padded"] }] },
    ];
    for (const g of unsayable) expect(conditionRows.rowsOf(g)).toBeNull();
    // What rows are sent as: a field without the spaces around it, and the values of "is one of" one a line, each
    // without its spaces, empty lines dropped.
    expect(conditionRows.groupOf("all", [{ key: 1, field: " ticket.tags ", op: "in", kind: "text", text: " urgent \n\n vip " }])).toEqual({ all: [{ field: "ticket.tags", op: "in", value: ["urgent", "vip"] }] });
  });
});

describe("Automation › Execution history", () => {
  test("each match says what it came to, naming its event, rule, grant, template and department; its filters are kept in the address", async () => {
    const waiting = triggerExecution({ id: EXECUTION_WAITING, state: "awaiting_approval", missionId: null, approvalId: APPROVAL_AUTOMATION, createdAt: "2026-11-21T09:00:01.000Z", updatedAt: "2026-11-21T09:00:02.000Z" });
    // Newest first, as the API answers.
    const api = automation({ executions: [waiting, triggerExecution()] });
    const keep = vi.fn();
    open("history", null, { params: { rule: RULE_TICKETS }, keep });
    const list = await screen.findByRole("list", { name: "Executions" });
    const [newest, started] = within(list).getAllByRole("listitem", { name: "Severe tickets, for an event ticket.created" });
    expect(api.calls.some((c) => c.path === `${A}/executions?ruleId=${RULE_TICKETS}&limit=50`)).toBe(true);
    await waitFor(() => expect(screen.getByRole("combobox", { name: "Rule" })).toHaveDisplayValue("Severe tickets"));

    if (newest === undefined || started === undefined) throw new Error("two executions are listed");
    expect(within(newest).getByText("Waiting for your approval")).toBeInTheDocument();
    expect(within(newest).getByRole("link", { name: "Open the approval" })).toHaveAttribute("href", `#/governance/approvals/${APPROVAL_AUTOMATION}`);
    expect(within(newest).getByRole("link", { name: "Severe tickets · ticket.created" })).toHaveAttribute("href", `#/office/automation/history/${EXECUTION_WAITING}`);

    expect(within(started).getByText("Started")).toBeInTheDocument();
    expect(within(started).getByRole("link", { name: "ticket.created from Help desk hook (e5000000)" })).toHaveAttribute("href", `#/office/automation/history?event=${EVENT_ONE}`);
    expect(within(started).getByRole("link", { name: "Severe tickets, revision 1" })).toHaveAttribute("href", `#/office/automation/rules/${RULE_TICKETS}`);
    expect(within(started).getByRole("link", { name: "Help desk work" })).toHaveAttribute("href", `#/office/automation/grants/${AUTO_GRANT}`);
    expect(within(started).getByRole("link", { name: "Open the mission" })).toHaveAttribute("href", `#/office/mission/${MISSION_ID}`);
    await waitFor(() => expect(started.textContent).toContain("Support ticket, revision 1"));
    await waitFor(() => expect(started.textContent).toContain("Accounting"));
    expect(started.textContent).toContain("0: its event came from outside");
    expect(started.textContent).not.toContain(TEMPLATE_TICKET);

    // The address keeps what the page shows: Back from a mission comes back to it.
    expect(keep).not.toHaveBeenCalled();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "State" }), "Started");
    await waitFor(() => expect(within(screen.getByRole("list", { name: "Executions" })).getAllByRole("listitem")).toHaveLength(1));
    expect(keep).toHaveBeenLastCalledWith({ rule: RULE_TICKETS, state: "started" });
    expect(api.calls.some((c) => c.path === `${A}/executions?ruleId=${RULE_TICKETS}&state=started&limit=50`)).toBe(true);
  });

  test("an event's filter is said and can be put aside", async () => {
    const api = automation();
    const keep = vi.fn();
    open("history", null, { params: { event: EVENT_ONE }, keep });
    await screen.findByRole("list", { name: "Executions" });
    expect(api.calls.some((c) => c.path === `${A}/executions?eventId=${EVENT_ONE}&limit=50`)).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Show the executions of every event, not only e5000000" }));
    await waitFor(() => expect(keep).toHaveBeenLastCalledWith({}));
    expect(screen.queryByRole("button", { name: /not only e5000000/ })).toBeNull();
    expect(api.calls.some((c) => c.path === `${A}/executions?limit=50`)).toBe(true);
  });

  test("a dispatch that gave up says why and can be tried again", async () => {
    const dead = triggerExecution({ state: "pending", missionId: null, decisionId: null, decidedAt: null, departmentId: null, job: { id: "j0000000-0000-4000-8000-000000000001", state: "dead", attempts: 5, lastError: "the database could not be reached" } });
    const api = automation({ executions: [dead] }).on("POST", `${A}/executions/${EXECUTION_ONE}/retry`, () => ({ ...dead, job: { id: "j0000000-0000-4000-8000-000000000001", state: "ready", attempts: 0, lastError: null }, updatedAt: "2026-11-21T10:00:00.000Z" }));
    open("history");
    const card = await screen.findByRole("listitem", { name: "Severe tickets, for an event ticket.created" });
    expect(within(card).getByText("Pending")).toBeInTheDocument();
    expect(card.textContent).toContain("given up · attempts: 5 · Last error: the database could not be reached");
    expect(card.textContent).toContain("Not decided yet");
    await userEvent.click(within(card).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(card.textContent).toContain("waiting to run · attempts: 0"));
    expect(within(card).queryByRole("button", { name: "Try again" })).toBeNull();
    expect(writes(api).map((c) => c.path)).toEqual([`${A}/executions/${EXECUTION_ONE}/retry`]);
  });

  test("rows past the first page are read again with it when the office says they moved: one further down says what it came to now", async () => {
    const newest = triggerExecution({ id: EXECUTION_WAITING, state: "awaiting_approval", missionId: null, approvalId: APPROVAL_AUTOMATION, createdAt: "2026-11-21T09:00:01.000Z", updatedAt: "2026-11-21T09:00:02.000Z" });
    let rows = [newest, gaveUp()];
    const api = automation().on("GET", `${A}/executions`, (_, url) => pageOf(rows, url));
    open("history");
    const list = await screen.findByRole("list", { name: "Executions" });
    expect(within(list).getAllByRole("listitem")).toHaveLength(1);
    await userEvent.click(screen.getByRole("button", { name: "More executions" }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(2));
    expect(within(list).getAllByRole("listitem")[1]?.textContent).toContain("given up");
    expect(screen.queryByRole("button", { name: "More executions" })).toBeNull();

    // Somebody tried it again elsewhere, and it started work.
    rows = [newest, triggerExecution({ updatedAt: "2026-11-21T10:00:00.000Z" })];
    await streamOpen();
    automationChanged(2);
    await waitFor(() => expect(within(within(list).getAllByRole("listitem")[1] ?? list).getByText("Started")).toBeInTheDocument());
    expect(within(list).getAllByRole("listitem")).toHaveLength(2);
    // Both pages were read again: the first, and the one after it from the first's new cursor.
    expect(api.calls.filter((c) => c.method === "GET" && c.path.startsWith(`${A}/executions?`) && c.path.includes("cursor=1"))).toHaveLength(2);
  });

  test("a row past the first page that the filter no longer holds leaves when the list is read again", async () => {
    const waitingToRun = gaveUp({ id: EXECUTION_WAITING, createdAt: "2026-11-21T09:00:01.000Z", updatedAt: "2026-11-21T09:00:02.000Z", job: { id: JOB, state: "ready", attempts: 0, lastError: null } });
    let rows = [waitingToRun, gaveUp()];
    automation().on("GET", `${A}/executions`, (_, url) => pageOf(rows, url));
    open("history", null, { params: { state: "pending" } });
    const list = await screen.findByRole("list", { name: "Executions" });
    await userEvent.click(screen.getByRole("button", { name: "More executions" }));
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(2));

    rows = [waitingToRun, triggerExecution({ updatedAt: "2026-11-21T10:00:00.000Z" })];
    await streamOpen();
    automationChanged(2);
    await waitFor(() => expect(within(list).getAllByRole("listitem")).toHaveLength(1));
    expect(within(list).getByRole("listitem").textContent).toContain("waiting to run");
    expect(screen.queryByRole("button", { name: "More executions" })).toBeNull();
  });

  test("what trying again answered stays shown over a list read before it, and gives way to one read after", async () => {
    let listed = gaveUp();
    const api = automation()
      .on("GET", `${A}/executions`, () => ({ items: [listed], nextCursor: null }))
      .on("POST", `${A}/executions/${EXECUTION_ONE}/retry`, () => gaveUp({ job: { id: JOB, state: "ready", attempts: 0, lastError: null }, updatedAt: "2026-11-21T10:00:00.000Z" }));
    open("history");
    const card = await screen.findByRole("listitem", { name: "Severe tickets, for an event ticket.created" });
    await userEvent.click(within(card).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(card.textContent).toContain("waiting to run · attempts: 0"));

    // The list answers with the copy it held before the retry (a read still on its way when the retry was answered).
    const reads = () => api.calls.filter((c) => c.method === "GET" && c.path.startsWith(`${A}/executions?`)).length;
    const before = reads();
    await streamOpen();
    automationChanged(2);
    await waitFor(() => expect(reads()).toBe(before + 1));
    await act(async () => undefined);
    expect(card.textContent).toContain("waiting to run · attempts: 0");
    expect(within(card).queryByRole("button", { name: "Try again" })).toBeNull();

    // A copy newer than the answer: it started work.
    listed = triggerExecution({ updatedAt: "2026-11-21T10:05:00.000Z" });
    automationChanged(3);
    expect(await within(card).findByText("Started")).toBeInTheDocument();
  });

  test("one execution has a page of its own; a missing one says so", async () => {
    automation()
      .on("GET", `${A}/executions/${EXECUTION_ONE}`, () => triggerExecution())
      .on("GET", `${A}/executions/${EXECUTION_WAITING}`, () => withStatus(404, { error: { code: "not_found", message: "No such execution." } }));
    const view = open("history", EXECUTION_ONE);
    const card = await screen.findByRole("listitem", { name: "Severe tickets, for an event ticket.created" });
    expect(within(card).queryByRole("link", { name: "Severe tickets · ticket.created" })).toBeNull();
    expect(screen.getByRole("link", { name: "All executions" })).toHaveAttribute("href", "#/office/automation/history");
    view.unmount();
    open("history", EXECUTION_WAITING);
    expect(await screen.findByText("No such execution in this account.")).toBeInTheDocument();
  });
});

describe("Automation's parts", () => {
  test("a record made or changed here takes its place as the API keeps the list -- by name whatever its case, then id -- and a changed one keeps its place", () => {
    const r = (id: string, name: string) => ({ id, name });
    const list = [r("b", "Alpha"), r("c", "beta"), r("a", "Gamma")];
    expect(withRecord(list, r("d", "Beta")).map((x) => x.id)).toEqual(["b", "c", "d", "a"]);
    expect(withRecord(list, r("0", "BETA")).map((x) => x.id)).toEqual(["b", "0", "c", "a"]);
    expect(withRecord(list, r("z", "zeta")).map((x) => x.id)).toEqual(["b", "c", "a", "z"]);
    expect(withRecord(list, r("0", "aardvark")).map((x) => x.id)).toEqual(["0", "b", "c", "a"]);
    expect(withRecord([], r("x", "Only"))).toEqual([r("x", "Only")]);
    expect(withRecord(list, r("c", "Delta"))).toEqual([r("b", "Alpha"), r("c", "Delta"), r("a", "Gamma")]);
  });

  test("a time a line holds until is said to be ahead until it comes, and never once it has", () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.setSystemTime(new Date("2026-11-21T09:00:00.000Z"));
      const { result, rerender } = renderHook(({ at }: { at: string | null }) => useStillAhead(at), { initialProps: { at: "2026-11-21T09:00:05.000Z" as string | null } });
      expect(result.current).toBe(true);
      act(() => vi.advanceTimersByTime(4_999));
      expect(result.current).toBe(true);
      act(() => vi.advanceTimersByTime(1));
      expect(result.current).toBe(false);
      // A later time is ahead again; none is never ahead; one already past stops being said at once.
      rerender({ at: "2026-11-21T10:00:00.000Z" });
      expect(result.current).toBe(true);
      rerender({ at: null });
      expect(result.current).toBe(false);
      rerender({ at: "2026-11-21T08:00:00.000Z" });
      act(() => vi.advanceTimersByTime(0));
      expect(result.current).toBe(false);
      // A time already past when the page first draws is never said to be ahead, not even on that first draw.
      const late = renderHook(() => useStillAhead("2026-11-21T08:59:00.000Z"));
      expect(late.result.current).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
