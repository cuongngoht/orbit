import { act, fireEvent, screen, waitFor, within } from "@testing-library/react";
import type { CeoDayView, ExecutiveConversationDetail, ExecutiveIntent, ExecutiveMessage, ExecutiveState, ExecutiveTurn } from "@orbit-web/contracts";
import { describe, expect, test, vi } from "vitest";
import type { Resource } from "../../hooks/useResource";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { FakeEventSource } from "../../testing/fakeEventSource";
import { pushApp } from "../../testing/events";
import { renderLive } from "../../testing/render";
import { CEO_PLAN, ceoDayView, ceoPlanView, DECISION, ITEM_ISSUE, ITEM_REVIEW, itemDetail, orbitItem, talkItem, TODAY_DAY, TODAY_NOW, todayItem } from "../../testing/todayFixtures";
import { IntentCard, MissionProposalCard } from "./cards";
import { CeoChatView } from "./CeoChatView";
import { EMPTY, executiveReducer, spoken } from "./executiveReducer";

const CONV = "c1000000-0000-4000-8000-000000000001";
const AN = "e1000000-0000-4000-8000-000000000001";
const APPT = "a1000000-0000-4000-8000-000000000001";

const resource = (data: ExecutiveState): Resource<ExecutiveState> => ({ data, error: null, errorCode: null, refreshError: null, loading: false, current: true, loadedAt: null, reload: async () => undefined, set: () => undefined });

const ceo = (over: Partial<NonNullable<ExecutiveState["ceo"]>> = {}): NonNullable<ExecutiveState["ceo"]> => ({
  employeeId: AN,
  name: "An",
  title: "Chief executive",
  employment: "active",
  appointment: { id: APPT, revision: 1, state: "active", since: "2026-11-20T00:00:00.000Z" },
  execution: { runtime: "claude", connectionId: "k1", connectionName: "Claude (team)", model: "claude-sonnet-5-5", effort: "medium", sources: { connection: "employee", model: "employee", effort: "company" } },
  holding: null,
  ...over,
});
const available: ExecutiveState = { company: { id: "o1", name: "Chat Co" }, state: "available", ceo: ceo(), converse: { ok: true, code: null, reason: null }, assign: { ok: true, code: null, reason: null }, recruit: { ok: true, code: null, reason: null } };

const message = (over: Partial<ExecutiveMessage>): ExecutiveMessage => ({
  id: "m1",
  conversationId: CONV,
  position: 1,
  role: "owner",
  author: { name: "Octo Cat", userId: "u1", employeeId: null, appointmentId: null, appointmentRevision: null, current: false },
  text: "How are we doing?",
  partial: false,
  model: null,
  report: null,
  proposal: null,
  proposalState: null,
  proposalNote: null,
  intent: null,
  missionId: null,
  turnId: null,
  emptied: false,
  createdAt: "2026-11-20T00:00:00.000Z",
  ...over,
});
const turn = (over: Partial<ExecutiveTurn>): ExecutiveTurn => ({ id: "t1", conversationId: CONV, kind: "answer", state: "completed", requestMessageId: "m1", responseMessageId: "m2", employeeId: AN, authorName: "An", appointmentId: APPT, appointmentRevision: 1, waitingReason: null, code: null, detail: null, records: ["Company: Chat Co"], createdAt: "2026-11-20T00:00:00.000Z", startedAt: null, endedAt: null, ...over });
const ceoSaid = (over: Partial<ExecutiveMessage> = {}) => message({ id: "m2", position: 2, role: "ceo", author: { name: "An", userId: null, employeeId: AN, appointmentId: APPT, appointmentRevision: 1, current: true }, text: "We are **fine**.", model: "claude-sonnet-5-5", turnId: "t1", ...over });

const show = (state: ExecutiveState, conversationId: string | null = null, go = vi.fn()) => renderLive(<CeoChatView state={resource(state)} conversationId={conversationId} go={go} />);

let seq = 10;
const push = (type: string, data: unknown, durable = true) =>
  act(() => FakeEventSource.last(`/api/executive/conversations/${CONV}/events`).emit({ id: `e${seq}`, type, stream: "executive", sessionId: CONV, seq: durable ? ++seq : null, runId: "t2", at: "2026-11-20T00:00:00.000Z", data }));

describe("CEO Chat", () => {
  test("home: who the CEO is, the question, the composer; a message starts a conversation, sent under an Idempotency-Key", async () => {
    const api = fakeApi().on("GET", "/api/executive/conversations", () => ({ conversations: [], nextCursor: null })).on("POST", "/api/executive/conversations", () => ({ conversationId: CONV, message: message({}), turn: turn({ state: "waiting" }) }));
    const go = vi.fn();
    show(available, null, go);
    expect(screen.getByText("What should we work on today?")).toBeTruthy();
    expect(screen.getByText("An")).toBeTruthy();
    expect(screen.getByText("CEO of Chat Co")).toBeTruthy();
    expect(screen.getByText("Available")).toBeTruthy();
    const box = screen.getByPlaceholderText("Talk to your CEO, ask about your company, or assign work...");
    fireEvent.change(box, { target: { value: "How are we doing?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(go).toHaveBeenCalledWith(CONV));
    const sent = api.calls.find((c) => c.method === "POST" && c.path === "/api/executive/conversations");
    expect(sent?.body).toEqual({ text: "How are we doing?" });
    expect(Object.keys(sent?.headers ?? {}).map((k) => k.toLowerCase())).toContain("idempotency-key");
  });

  test("begun about a thing of Orbit Today, the message names it and is the person's to go on with; what was written to them is not in it", async () => {
    const api = fakeApi()
      .on("GET", "/api/executive/conversations", () => ({ conversations: [], nextCursor: null }))
      .on("GET", `/api/today/items/${encodeURIComponent(ITEM_ISSUE)}`, () => itemDetail())
      .on("POST", "/api/executive/conversations", () => ({ conversationId: CONV, message: message({}), turn: turn({ state: "waiting" }) }));
    const go = vi.fn();
    renderLive(<CeoChatView state={resource(available)} conversationId={null} about={ITEM_ISSUE} go={go} />);
    const box = await screen.findByPlaceholderText("Talk to your CEO, ask about your company, or assign work...");
    expect(box).toHaveValue("About acme/app #12, “Fix the login”: ");
    // Nothing is sent by coming here.
    expect(api.calls.filter((c) => c.method === "POST")).toEqual([]);
    fireEvent.change(box, { target: { value: "About acme/app #12, “Fix the login”: who should take it?" } });
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(go).toHaveBeenCalledWith(CONV));
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ text: "About acme/app #12, “Fix the login”: who should take it?" });
  });

  test("about a conversation it names who and where, never what was written; about one that cannot be read it begins with nothing", async () => {
    const api = fakeApi().on("GET", "/api/executive/conversations", () => ({ conversations: [], nextCursor: null }));
    api.on("GET", `/api/today/items/${encodeURIComponent(ITEM_ISSUE)}`, () => itemDetail({ item: talkItem() }));
    const { unmount } = renderLive(<CeoChatView state={resource(available)} conversationId={null} about={ITEM_ISSUE} go={vi.fn()} />);
    expect(await screen.findByPlaceholderText(/^Talk to your CEO/)).toHaveValue("About my conversation “Lan” in Microsoft Teams: ");
    unmount();
    renderLive(<CeoChatView state={resource(available)} conversationId={null} about="item:00000000-0000-4000-8000-000000000000" go={vi.fn()} />);
    expect(await screen.findByPlaceholderText(/^Talk to your CEO/)).toHaveValue("");
  });

  test("begun with a question of the day, it is there to be read, changed and sent; an address nobody was given asks nothing", async () => {
    const api = fakeApi()
      .on("GET", "/api/executive/conversations", () => ({ conversations: [], nextCursor: null }))
      .on("POST", "/api/executive/conversations", () => ({ conversationId: CONV, message: message({}), turn: turn({ state: "waiting" }) }));
    const go = vi.fn();
    const { unmount } = renderLive(<CeoChatView state={resource(available)} conversationId={null} ask="afternoon" go={go} />);
    const box = await screen.findByPlaceholderText(/^Talk to your CEO/);
    expect(box).toHaveValue("Plan my afternoon");
    expect(api.calls.filter((c) => c.method === "POST")).toEqual([]);
    fireEvent.keyDown(box, { key: "Enter" });
    await waitFor(() => expect(go).toHaveBeenCalledWith(CONV));
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ text: "Plan my afternoon" });
    unmount();
    renderLive(<CeoChatView state={resource(available)} conversationId={null} ask="everything" go={go} />);
    expect(await screen.findByPlaceholderText(/^Talk to your CEO/)).toHaveValue("");
  });

  test("the questions of a day are at hand once the CEO is given it; until then, where that is allowed", async () => {
    let day: CeoDayView = ceoDayView({ chosen: false, readsToday: false, plansDay: false, blocked: { code: "off", message: "An is given nothing." } });
    fakeApi()
      .on("GET", "/api/executive/conversations", () => ({ conversations: [], nextCursor: null }))
      .on("GET", "/api/executive/day", () => day);
    show(available);
    expect(await screen.findByText(/^An is given nothing of what waits for you on Orbit Today\./)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Choose what An is given" }).getAttribute("href")).toBe("#/?settings=ceo");
    expect(screen.queryByRole("group", { name: "Ask about your day" })).toBeNull();
    day = ceoDayView();
    pushApp("office.changed", { areas: ["today"], missionId: null, version: 2 });
    const asks = within(await screen.findByRole("group", { name: "Ask about your day" })).getAllByRole("link");
    expect(asks.map((x) => [x.textContent, x.getAttribute("href")])).toEqual([
      ["What should I handle before 10:00?", "#/ceo?ask=before"],
      ["Who is waiting for me?", "#/ceo?ask=waiting"],
      ["Which of my work already has a mission?", "#/ceo?ask=missions"],
      ["Plan my afternoon", "#/ceo?ask=afternoon"],
    ]);
    expect(screen.queryByText(/is given nothing/)).toBeNull();
  });

  test("a company without a CEO: said so, with the Office's own hire and appoint; Orbit's records still answer", async () => {
    const api = fakeApi().on("POST", "/api/executive/conversations", () => ({ conversationId: CONV, message: message({ role: "system" }), turn: null }));
    const go = vi.fn();
    show({ ...available, state: "no_ceo", ceo: null, converse: { ok: false, code: "no_ceo", reason: "The company has no CEO yet." }, assign: { ok: false, code: "no_ceo", reason: "No CEO." } }, null, go);
    expect(screen.getByText("Your company has no CEO yet")).toBeTruthy();
    expect(screen.getByRole("button", { name: /^Hire CEO$/ })).toBeTruthy();
    expect(screen.getByRole("button", { name: /Appoint the CEO/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Company status/ }));
    await waitFor(() => expect(go).toHaveBeenCalledWith(CONV));
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({ report: "status" });
  });

  test("a CEO who cannot answer: the composer is closed, and why is said", () => {
    fakeApi().on("GET", "/api/executive/conversations", () => ({ conversations: [], nextCursor: null }));
    show({ ...available, state: "unavailable", converse: { ok: false, code: "ceo_unavailable", reason: "An's AI connection cannot run work now." } });
    expect(screen.getByText(/The CEO cannot answer now: An's AI connection cannot run work now\./)).toBeTruthy();
    expect(screen.getByText("Cannot answer now")).toBeTruthy();
  });

  test("a conversation: what was said, the answer as it is written, then whole; a proposal given to the CEO as the owner saw it", async () => {
    const detail: ExecutiveConversationDetail = {
      conversation: { id: CONV, title: "How are we doing?", messages: 2, createdAt: "2026-11-20T00:00:00.000Z", lastMessageAt: null },
      messages: [message({}), ceoSaid()],
      hasOlder: false,
      turns: [turn({})],
      links: [],
      lastSeq: 10,
    };
    const api = fakeApi()
      .on("GET", `/api/executive/conversations/${CONV}`, () => detail)
      .on("GET", "/api/missions/target", () => ({ target: { kind: "ceo" }, responsible: { employeeId: AN, appointmentId: APPT, appointmentRevision: 1, employeeName: "An", role: "ceo", departmentName: null }, code: null, reason: null, repositories: [] }))
      .on("POST", `/api/executive/conversations/${CONV}/missions`, () => ({ missionId: "x1", assignmentId: "y1", state: "QUEUED", employeeId: AN, resourceVersion: 1, href: "#/office/mission/x1", correlationId: "c" }));
    show(available, CONV);
    expect(await screen.findByText("fine")).toBeTruthy();
    expect(screen.getByText("An · CEO")).toBeTruthy();
    await waitFor(() => expect(FakeEventSource.last(`/api/executive/conversations/${CONV}/events`).url).toContain("after=10"));
    const t2 = turn({ id: "t2", state: "running", responseMessageId: null, requestMessageId: "m3" });
    push("executive.message.created", { message: message({ id: "m3", position: 3, text: "Research the AI agent market." }) });
    push("executive.response.started", { turn: t2, messageId: "m4", authorName: "An", model: "claude-sonnet-5-5" });
    push("executive.response.delta", { messageId: "m4", offset: 0, text: "I propose we " }, false);
    expect(await screen.findByText("I propose we")).toBeTruthy();
    const proposal = { title: "AI agent market", goal: "Size the market.", deliverables: [{ name: "market.md", required: true }], acceptanceCriteria: ["Three segments"], deadline: null, priority: 6, repositories: [] };
    push("executive.response.completed", { turn: { ...t2, state: "completed", responseMessageId: "m4" }, message: ceoSaid({ id: "m4", position: 4, text: "I propose we size it first.", turnId: "t2", proposal, proposalState: "open" }) });
    expect(await screen.findByText("I propose we size it first.")).toBeTruthy();
    expect(screen.getByText("Proposed mission")).toBeTruthy();
    await screen.findByText(/Goes to An, who gives it to the departments\./);
    fireEvent.click(screen.getByRole("button", { name: "Give it to the CEO" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "POST" && c.path.endsWith("/missions"))).toBe(true));
    const given = api.calls.find((c) => c.method === "POST" && c.path.endsWith("/missions"));
    expect(given?.body).toEqual({ proposalMessageId: "m4", mission: proposal, expectedAssignee: { employeeId: AN, appointmentId: APPT, appointmentRevision: 1 } });
    expect(Object.keys(given?.headers ?? {}).map((k) => k.toLowerCase())).toContain("idempotency-key");
  });

  test("Orbit's records are Orbit's: a report shows as one, never as the CEO's words; a former CEO's answer stays theirs", async () => {
    const report = { kind: "status" as const, title: "Chat Co today", at: "2026-11-20T00:00:00.000Z", facts: [{ label: "CEO", value: "An — Ready" }], items: [] };
    fakeApi().on("GET", `/api/executive/conversations/${CONV}`, () => ({
      conversation: { id: CONV, title: "Status", messages: 2, createdAt: "2026-11-20T00:00:00.000Z", lastMessageAt: null },
      messages: [message({ id: "m1", role: "system", author: { name: "Orbit", userId: null, employeeId: null, appointmentId: null, appointmentRevision: null, current: false }, text: "Chat Co today", report }), ceoSaid({ author: { name: "Eve", userId: null, employeeId: "e9", appointmentId: "a9", appointmentRevision: 1, current: false } })],
      hasOlder: false,
      turns: [],
      links: [],
      lastSeq: 2,
    }));
    show(available, CONV);
    expect(await screen.findByText("Chat Co today")).toBeTruthy();
    expect(screen.getByText(/From Orbit's records/)).toBeTruthy();
    expect(screen.getByText("Eve · former CEO")).toBeTruthy();
  });

  test("an answer that was written from work which may not be shown any more shows none of its words", async () => {
    fakeApi().on("GET", `/api/executive/conversations/${CONV}`, () => ({
      conversation: { id: CONV, title: "My day", messages: 2, createdAt: "2026-11-20T00:00:00.000Z", lastMessageAt: null },
      messages: [message({ text: "Who is waiting for me?" }), ceoSaid({ text: "", emptied: true })],
      hasOlder: false,
      turns: [turn({})],
      links: [],
      lastSeq: 2,
    }));
    show(available, CONV);
    expect(await screen.findByText("This answer was written from work that may not be shown now, so it is not shown either.")).toBeTruthy();
    // What the person asked is theirs, and stays.
    expect(screen.getByText("Who is waiting for me?", { selector: "p, div, span" })).toBeTruthy();
  });

  test("what the CEO writes for Orbit is not shown while it is being written", async () => {
    fakeApi().on("GET", `/api/executive/conversations/${CONV}`, () => ({ conversation: { id: CONV, title: "My day", messages: 1, createdAt: "2026-11-20T00:00:00.000Z", lastMessageAt: null }, messages: [message({ text: "Plan my afternoon" })], hasOlder: false, turns: [], links: [], lastSeq: 1 }));
    show(available, CONV);
    await waitFor(() => expect(FakeEventSource.last(`/api/executive/conversations/${CONV}/events`).url).toContain("after=1"));
    push("executive.response.started", { turn: turn({ id: "t2", state: "running", responseMessageId: null }), messageId: "m4", authorName: "An", model: "claude-sonnet-5-5" });
    push("executive.response.delta", { messageId: "m4", offset: 0, text: 'The login first.\n\n```orbit-day-plan\n{"summary":"The lo' }, false);
    expect(await screen.findByText("The login first.")).toBeTruthy();
    expect(screen.queryByText(/orbit-day-plan|summary/)).toBeNull();
  });
});

describe("a proposal the CEO cannot be given yet", () => {
  test("it says why and where to fix it, and is checked again when the office changes: a manager appointed lets it be given", async () => {
    const proposal = { title: "FX hiring", goal: "Assess FX hiring needs.", deliverables: [{ name: "report.md", required: true }], acceptanceCriteria: [], deadline: null, priority: 5, repositories: [] };
    const refused = { target: { kind: "ceo" }, responsible: null, code: "ceo_needs_departments", reason: "The CEO gives work only to departments, and none has a manager yet: create a department and appoint its manager, or give the work to an employee.", repositories: [] };
    const given = { target: { kind: "ceo" }, responsible: { employeeId: AN, appointmentId: APPT, appointmentRevision: 1, employeeName: "An", role: "ceo", departmentName: null }, code: null, reason: null, repositories: [] };
    let preview: unknown = refused;
    fakeApi().on("GET", "/api/missions/target", () => preview);
    renderLive(<MissionProposalCard conversationId={CONV} message={ceoSaid({ id: "m4", proposal, proposalState: "open" })} canAssign />);
    expect(await screen.findByText(/none has a manager yet/)).toBeTruthy();
    expect(screen.getByRole("link", { name: "Open the Office" }).getAttribute("href")).toBe("#/office");
    expect((screen.getByRole("button", { name: "Give it to the CEO" }) as HTMLButtonElement).disabled).toBe(true);
    preview = given;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 2 });
    await screen.findByText(/Goes to An, who gives it to the departments\./);
    expect((screen.getByRole("button", { name: "Give it to the CEO" }) as HTMLButtonElement).disabled).toBe(false);
  });
});

// (0.8.2) What an answer is, and where its plan sends the work.
const RESEARCH = "d1000000-0000-4000-8000-000000000001";
const LEGAL = "d1000000-0000-4000-8000-000000000002";
const MIA = "e1000000-0000-4000-8000-000000000009";
const intentOf = (over: Partial<ExecutiveIntent>): ExecutiveIntent => ({ kind: "DIRECT_ANSWER", records: [], missions: [], work: [], dayPlan: null, departments: [], question: null, action: null, rationale: null, notes: [], problems: [], route: null, ...over });
const single = intentOf({
  kind: "SINGLE_DEPARTMENT_MISSION",
  departments: [{ label: "D1", id: RESEARCH, name: "Research", contribution: "Size the market from the accepted studies.", deliverable: "market.md" }],
  rationale: "Research owns market studies and reads the data repository.",
  route: { kind: "department", departmentId: RESEARCH },
});
const manager = { target: { kind: "department", departmentId: RESEARCH }, responsible: { employeeId: MIA, appointmentId: APPT, appointmentRevision: 2, employeeName: "Mia", role: "manager", departmentName: "Research" }, code: null, reason: null, repositories: [] };
const sizing = { title: "AI agent market", goal: "Size the market.", deliverables: [{ name: "market.md", required: true }], acceptanceCriteria: [], deadline: null, priority: 5, repositories: [{ source: "github" as const, id: "acme/data", branch: null }] };

describe("a mission plan, given where it goes", () => {
  test("one department: the card names it and its manager, asks that department's manager, and is given to it", async () => {
    const api = fakeApi()
      .on("GET", "/api/missions/target", () => manager)
      .on("POST", `/api/executive/conversations/${CONV}/missions`, () => ({ missionId: "x1", assignmentId: "y1", state: "QUEUED", employeeId: MIA, resourceVersion: 1, href: "#/office/mission/x1", correlationId: "c" }));
    const given = vi.fn();
    renderLive(<MissionProposalCard conversationId={CONV} message={ceoSaid({ id: "m4", proposal: sizing, proposalState: "open", intent: single })} canAssign onGiven={given} />);
    await screen.findByText(/Goes to Mia, who manages Research\./);
    expect(api.calls.find((c) => c.path.startsWith("/api/missions/target"))?.path).toBe(`/api/missions/target?kind=department&departmentId=${RESEARCH}`);
    expect(screen.getByText("Research: Size the market from the accepted studies. — delivers market.md")).toBeTruthy();
    expect(screen.getByText("Why: Research owns market studies and reads the data repository.")).toBeTruthy();
    expect(screen.getByText("Repositories: acme/data")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Give it to Research" }));
    await waitFor(() => expect(given).toHaveBeenCalledWith("x1"));
    const body = api.calls.find((c) => c.method === "POST")?.body;
    expect(body).toEqual({ proposalMessageId: "m4", mission: sizing, expectedAssignee: { employeeId: MIA, appointmentId: APPT, appointmentRevision: 2 } });
  });

  test("a mission like one still open: said so, and given again only when the owner says it is not the same work", async () => {
    const duplicate = "A mission like it is still open: AI agent market. Follow it, or give this again, saying it is not the same work, to give it anyway.";
    let reply: unknown = withStatus(409, { error: { code: "duplicate_mission", message: duplicate, details: { problems: [] } } });
    const api = fakeApi()
      .on("GET", "/api/missions/target", () => manager)
      .on("POST", `/api/executive/conversations/${CONV}/missions`, () => reply);
    const given = vi.fn();
    renderLive(<MissionProposalCard conversationId={CONV} message={ceoSaid({ id: "m4", proposal: sizing, proposalState: "open", intent: single })} canAssign onGiven={given} />);
    await screen.findByText(/Goes to Mia/);
    fireEvent.click(screen.getByRole("button", { name: "Give it to Research" }));
    expect(await screen.findByText(duplicate)).toBeTruthy();
    expect(given).not.toHaveBeenCalled();
    reply = { missionId: "x2", assignmentId: "y2", state: "QUEUED", employeeId: MIA, resourceVersion: 1, href: "#/office/mission/x2", correlationId: "c" };
    fireEvent.click(screen.getByRole("button", { name: "It is not the same work: give it anyway" }));
    await waitFor(() => expect(given).toHaveBeenCalledWith("x2"));
    const posts = api.calls.filter((c) => c.method === "POST");
    expect(posts.map((c) => (c.body as { confirmDuplicate?: boolean }).confirmDuplicate ?? false)).toEqual([false, true]);
    // A different body is a different request: its own Idempotency-Key.
    const keys = posts.map((c) => Object.entries(c.headers).find(([k]) => k.toLowerCase() === "idempotency-key")?.[1]);
    expect(new Set(keys).size).toBe(2);
  });

  test("several departments: each with its own part, given to the CEO; what stands in the way is shown; a given one says where it went", () => {
    fakeApi().on("GET", "/api/missions/target", () => ({ target: { kind: "ceo" }, responsible: { employeeId: AN, appointmentId: APPT, appointmentRevision: 1, employeeName: "An", role: "ceo", departmentName: null }, code: null, reason: null, repositories: [] }));
    const multi = intentOf({
      kind: "MULTI_DEPARTMENT_MISSION",
      departments: [single.departments[0]!, { label: "D2", id: LEGAL, name: "Legal", contribution: "Check the terms of the data used.", deliverable: "terms.md" }],
      problems: [{ code: "repository_not_readable", message: "Legal cannot read acme/data: give it access, or leave the repository out.", blocking: true, departmentId: LEGAL, missionId: null }],
      route: { kind: "ceo" },
    });
    const { unmount } = renderLive(<MissionProposalCard conversationId={CONV} message={ceoSaid({ id: "m4", proposal: sizing, proposalState: "open", intent: multi })} canAssign />);
    expect(screen.getByText("The departments chosen, each for its own part")).toBeTruthy();
    expect(screen.getByText("Legal: Check the terms of the data used. — delivers terms.md")).toBeTruthy();
    expect(screen.getByText("Legal cannot read acme/data: give it access, or leave the repository out.")).toBeTruthy();
    expect(screen.getByRole("button", { name: "Give it to the CEO" })).toBeTruthy();
    unmount();
    renderLive(<MissionProposalCard conversationId={CONV} message={ceoSaid({ id: "m4", proposal: sizing, proposalState: "given", intent: single })} canAssign />);
    expect(screen.getByText("Given to Research")).toBeTruthy();
  });

  test("owner can uncheck unneeded departments on a multi-department proposal, routing directly to the remaining department manager", async () => {
    const api = fakeApi()
      .on("GET", "/api/missions/target", (_body, url) =>
        url.searchParams.get("departmentId") === RESEARCH
          ? manager
          : { target: { kind: "ceo" }, responsible: { employeeId: AN, appointmentId: APPT, appointmentRevision: 1, employeeName: "An", role: "ceo", departmentName: null }, code: null, reason: null, repositories: [] },
      )
      .on("POST", `/api/executive/conversations/${CONV}/missions`, () => ({
        missionId: "x3",
        assignmentId: "y3",
        state: "ASSIGNED",
        employeeId: MIA,
        resourceVersion: 1,
        href: "#/office/mission/x3",
        correlationId: "c",
      }));
    const multi = intentOf({
      kind: "MULTI_DEPARTMENT_MISSION",
      departments: [single.departments[0]!, { label: "D2", id: LEGAL, name: "Legal", contribution: "Check the terms of the data used.", deliverable: "terms.md" }],
      problems: [{ code: "repository_not_readable", message: "Legal cannot read acme/data.", blocking: true, departmentId: LEGAL, missionId: null }],
      route: { kind: "ceo" },
    });
    const given = vi.fn();
    renderLive(<MissionProposalCard conversationId={CONV} message={ceoSaid({ id: "m5", proposal: sizing, proposalState: "open", intent: multi })} canAssign onGiven={given} />);
    await screen.findByRole("button", { name: "Give it to the CEO" });
    expect(screen.getByText("Legal cannot read acme/data.")).toBeTruthy();
    // Uncheck Legal: Legal's blocker disappears and the mission re-targets directly to Research.
    fireEvent.click(screen.getByRole("checkbox", { name: /Legal:/ }));
    expect(screen.queryByText("Legal cannot read acme/data.")).toBeNull();
    await screen.findByText(/Goes to Mia/);
    const giveBtn = screen.getByRole("button", { name: "Give it to Research" });
    fireEvent.click(giveBtn);
    await waitFor(() => expect(given).toHaveBeenCalledWith("x3"));
    const post = api.calls.find((c) => c.method === "POST");
    expect((post?.body as { selectedDepartmentIds?: string[] })?.selectedDepartmentIds).toEqual([RESEARCH]);
  });
});

describe("what an answer is", () => {
  test("the records it stands on (as accepted, with when), the missions it follows up, a question, a change only a person makes", () => {
    const intent = intentOf({
      kind: "RETRIEVE_EXISTING_RECORD",
      records: [{ label: "R1", id: "rec-1", title: "Market study", acceptedAt: "2026-10-01T00:00:00.000Z", href: "#/ceo/desk/records/rec-1" }],
      missions: [{ label: "M1", id: "x1", title: "AI agent market", state: "open · executing", href: "#/office/mission/x1" }],
      question: "Which region first?",
      action: { kind: "budget", summary: "Raise the research budget.", page: "Settings → Compute & storage", href: "#/settings/compute" },
      notes: ["The CEO named D9, which it was not given: left out."],
    });
    renderLive(<IntentCard intent={intent} />);
    expect(screen.getByText("From the records")).toBeTruthy();
    expect(screen.getByRole("link", { name: "[R1] Market study" }).getAttribute("href")).toBe("#/ceo/desk/records/rec-1");
    expect(screen.getByRole("link", { name: "AI agent market" }).getAttribute("href")).toBe("#/office/mission/x1");
    expect(screen.getByText("The CEO asks: Which region first?")).toBeTruthy();
    expect(screen.getByRole("link", { name: "Settings → Compute & storage" }).getAttribute("href")).toBe("#/settings/compute");
    expect(screen.getByText(/Proposed: Raise the research budget\. The CEO changes nothing itself/)).toBeTruthy();
    expect(screen.getByText("The CEO named D9, which it was not given: left out.")).toBeTruthy();
  });

  test("the work of the owner's day it speaks of, called and due as it is now; one they may not see now is only said to be one", async () => {
    const asked = new Set<string>();
    fakeApi().on("GET", "/api/today/named", (_body, url) => {
      asked.add(url.searchParams.get("keys") ?? "");
      return { day: TODAY_DAY, timezone: "UTC", items: [todayItem({ title: "Fix the login, again", due: { day: TODAY_DAY, at: null, from: "Milestone v2" } }), orbitItem()], asOf: TODAY_NOW };
    });
    renderLive(
      <IntentCard
        intent={intentOf({
          work: [
            { label: "W1", key: ITEM_ISSUE },
            { label: "W2", key: DECISION },
            { label: "W5", key: ITEM_REVIEW },
          ],
        })}
      />,
    );
    const list = within(await screen.findByRole("list", { name: "What waits for you that it speaks of" }));
    expect(list.getByRole("link", { name: "[W1] Fix the login, again" }).getAttribute("href")).toBe(`#/office/today/${encodeURIComponent(ITEM_ISSUE)}`);
    expect(list.getAllByRole("listitem").map((x) => x.textContent!.replace(/\s+/g, " ").trim())).toEqual(["[W1] Fix the login, again — due today (Milestone v2)", "[W2] Which market comes first?", "[W5] something Orbit may not show now"]);
    expect([...asked]).toEqual([[ITEM_ISSUE, DECISION, ITEM_REVIEW].join(",")]);
  });

  test("a plan it wrote stands in the conversation as it is now, and is taken there; one that is not kept says so", async () => {
    const at = `/api/executive/day/plans/${CEO_PLAN}`;
    let plan = ceoPlanView({ timezone: "UTC" });
    const api = fakeApi()
      .on("GET", at, () => plan)
      .on("POST", `${at}/apply`, () => (plan = ceoPlanView({ timezone: "UTC", open: false, settled: { how: "applied", at: TODAY_NOW }, version: 2 })));
    const { unmount } = renderLive(<IntentCard intent={intentOf({ dayPlan: CEO_PLAN })} />);
    const card = within(await screen.findByRole("region", { name: "An's plan for Friday, November 20" }));
    expect(card.getAllByRole("listitem").map((x) => x.textContent!.replace(/\s+/g, " ").trim())).toEqual(["10:00 AM–10:30 AM#12 Fix the login", "10:30 AM–11:15 AM#34 Rework the cache"]);
    fireEvent.click(card.getByRole("button", { name: "Set 2 times aside" }));
    expect(await card.findByText(/^You took this plan: /)).toBeTruthy();
    // It is a part of what was said: what it held stays to be read.
    expect(card.getAllByRole("listitem")).toHaveLength(2);
    expect(card.queryByRole("button", { name: /aside/ })).toBeNull();
    expect(api.calls.filter((c) => c.method === "POST")).toHaveLength(1);
    unmount();
    renderLive(<IntentCard intent={intentOf({ dayPlan: "da000000-0000-4000-8000-000000000009" })} />);
    expect(await screen.findByText("A plan goes with what it was written from, and after 90 days.")).toBeTruthy();
  });

  test("a plain answer shows nothing more", () => {
    const { container } = renderLive(<IntentCard intent={intentOf({})} />);
    expect(container.textContent).toBe("");
  });

  test("Transfer to Software Factory from a conversation forwards cited records and missions from intents", async () => {
    const REC_1 = "11111111-1111-4111-8111-111111111111";
    const MIS_1 = "22222222-2222-4222-8222-222222222222";
    const detail: ExecutiveConversationDetail = {
      conversation: { id: CONV, title: "Factory handoff", messages: 2, createdAt: "2026-12-18T00:00:00.000Z", lastMessageAt: null },
      messages: [
        message({}),
        ceoSaid({
          intent: intentOf({
            kind: "RETRIEVE_EXISTING_RECORD",
            records: [{ label: "R1", id: REC_1, title: "cuong.docx", acceptedAt: "2026-12-18T00:00:00.000Z", href: `#/ceo/desk/records/${REC_1}` }],
            missions: [{ label: "M1", id: MIS_1, title: "Scheduled audit", state: "completed", href: `#/office/mission/${MIS_1}` }],
          }),
        }),
      ],
      hasOlder: false,
      turns: [turn({})],
      links: [],
      lastSeq: 2,
    };
    fakeApi()
      .on("GET", `/api/executive/conversations/${CONV}`, () => detail)
      .on("GET", "/api/factory/readiness", () => ({
        status: "READY",
        departmentId: "d-sf",
        departmentName: "Software Factory",
        departmentVersion: 1,
        positionId: "p-1",
        positions: 1,
        headcount: 1,
        employeeId: "e-sf",
        employeeName: "Software Factory Engineer",
        employeeVersion: 1,
        employment: "active",
        appointmentId: "a-sf",
        appointmentState: "active",
        slotRevision: 1,
        sandboxState: "READY",
        runtime: "agy",
        connectionId: "k1",
        model: "gemini-4-neon",
        effort: null,
        resourceStrategy: "MAX_AUTHORIZED",
        consentGranted: true,
        suspended: false,
        suspendedReason: null,
        activeOrderId: null,
        queuedOrders: 0,
        supportedTargets: ["LOCAL_VERIFIED", "PR_VERIFIED"],
        closedTargets: [],
        blockers: [],
        asOf: "2026-12-18T00:00:00.000Z",
      }))
      .on("GET", "/api/factory/bindings", () => []);
    show(available, CONV);
    const btn = await screen.findByRole("button", { name: "Transfer to Software Factory…" });
    fireEvent.click(btn);
    const dialog = await screen.findByRole("dialog");
    const linkCheckbox = (await within(dialog).findByRole("checkbox", {
      name: /Link 1 cited accepted record\(s\) from this conversation \(staged read-only in \/input\/\): cuong\.docx/i,
    })) as HTMLInputElement;
    expect(linkCheckbox.checked).toBe(true);
    const objectiveBox = within(dialog).getByPlaceholderText(/Describe the approved software requirement/i) as HTMLTextAreaElement;
    expect(objectiveBox.value).toContain("cuong.docx");
  });
});

describe("a conversation, folded", () => {
  test("of an answer on its way, what is written for Orbit is left out: whole, half written, or only begun", () => {
    const cases: [string, string][] = [
      ["Hello there.", "Hello there."],
      ["Before.\n\n```orbit-intent\n{}\n```\nAfter.", "Before.\n\n\nAfter."],
      ['Before.\n\n```orbit-mission\n{"title":"x', "Before."],
      ["Before.\n\n```orb", "Before."],
      ["Before.\n\n```", "Before."],
      // Code for the person to read is theirs, also while it is written.
      ["Run this:\n```ts\nconst a = 1;", "Run this:\n```ts\nconst a = 1;"],
      ["Run this:\n```sh\nls\n```\nThen ```orbit-day-plan\n{", "Run this:\n```sh\nls\n```\nThen"],
      ["```orbit-intent\r\n{}\r\n```", ""],
    ];
    for (const [written, said] of cases) expect(spoken(written)).toBe(said);
  });

  test("a durable event applies once (by its number); a delta grows the answer; the completed answer replaces it", () => {
    const loaded = executiveReducer(EMPTY, { type: "loaded", detail: { conversation: { id: CONV, title: "x", messages: 0, createdAt: "", lastMessageAt: null }, messages: [], hasOlder: false, turns: [], links: [], lastSeq: 5 } });
    const ev = (type: string, data: unknown, seq: number | null) => ({ type: "event" as const, event: { id: `x${seq}`, type, stream: "executive", sessionId: CONV, seq, runId: "t1", at: "", data } as never });
    const old = executiveReducer(loaded, ev("executive.message.created", { message: message({}) }, 5));
    expect(old.messages).toEqual([]);
    const started = executiveReducer(loaded, ev("executive.response.started", { turn: turn({ state: "running" }), messageId: "m2", authorName: "An", model: null }, 6));
    const grown = executiveReducer(executiveReducer(started, ev("executive.response.delta", { messageId: "m2", offset: 0, text: "Hel" }, null)), ev("executive.response.delta", { messageId: "m2", offset: 0, text: "Hello" }, null));
    expect(grown.live?.text).toBe("Hello");
    const done = executiveReducer(grown, ev("executive.response.completed", { turn: turn({}), message: ceoSaid({ text: "Hello there." }) }, 7));
    expect([done.live, done.messages.map((m) => m.text), done.lastSeq]).toEqual([null, ["Hello there."], 7]);
    expect(executiveReducer(done, ev("executive.response.completed", { turn: turn({}), message: ceoSaid({ text: "again" }) }, 7)).messages.map((m) => m.text)).toEqual(["Hello there."]);
  });
});
