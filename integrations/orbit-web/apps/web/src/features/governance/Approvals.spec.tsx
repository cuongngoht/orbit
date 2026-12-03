// APPROVALS (0.8.2): read by state from the server, a page at a time, with a count of each state -- an old one waiting
// is never pushed out of sight by newer ones; one approval by its id, however old; an external system's request named by
// its service account, department and template, and a trigger rule's match by its grant, rule, template and department,
// never by ids; and how carrying one out ended said by its result.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApprovalList, ApprovalView, AutomationGrantView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { APPROVAL_AUTOMATION, AUTO_GRANT, automationApproval, automationGrant, EXECUTION_WAITING, RULE_TICKETS, triggerRule } from "../../testing/automationFixtures";
import { intakeApproval, missionTemplate, SA_TICKETING, serviceAccount } from "../../testing/enterpriseFixtures";
import { pushApp } from "../../testing/events";
import { FakeEventSource } from "../../testing/fakeEventSource";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { approval, authSession } from "../../testing/fixtures";
import { roster } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { GovernanceView } from "./GovernanceView";

const ACCOUNT = { displayName: "Octo & Co", email: "octo@example.com" };
const COUNTS = { pending: 3, granted: 0, consumed: 1, rejected: 2, expired: 0, all: 6 };

const reads = (api: ReturnType<typeof fakeApi>): string[] => api.calls.filter((c) => c.method === "GET" && c.path.startsWith("/api/governance/approvals")).map((c) => c.path);

// The app stream is open and every component following it has subscribed.
async function streamOpen() {
  await waitFor(() => expect(FakeEventSource.instances.some((s) => s.url === "/api/events" && !s.closed)).toBe(true));
  await act(async () => undefined);
}

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

describe("approvals", () => {
  test("are read by state from the server, a page at a time, with a count of each state", async () => {
    const pending = [approval({ id: "apr-1", summary: "First waiting" }), approval({ id: "apr-2", summary: "Second waiting" })];
    const api = fakeApi().on("GET", "/api/governance/approvals", (_, url): ApprovalList => {
      const state = url.searchParams.get("state");
      if (state === "rejected") return { approvals: [approval({ id: "apr-9", summary: "Turned down", state: "rejected" })], nextCursor: null, counts: COUNTS };
      if (url.searchParams.get("cursor") === "c1") return { approvals: [approval({ id: "apr-3", summary: "The oldest waiting" })], nextCursor: null, counts: COUNTS };
      return { approvals: pending, nextCursor: "c1", counts: COUNTS };
    });
    renderLive(<GovernanceView page="approvals" item={null} go={vi.fn()} account={ACCOUNT} />);
    expect(await screen.findByText(/First waiting/)).toBeInTheDocument();
    expect(reads(api)).toEqual(["/api/governance/approvals?state=pending&limit=50"]);
    // Each state says how many stand in it, the account's whole count -- not the page's.
    expect(screen.getByRole("button", { name: "Waiting (3)" })).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("button", { name: "Rejected (2)" })).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "All (6)" })).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Show more" }));
    expect(await screen.findByText(/The oldest waiting/)).toBeInTheDocument();
    expect(reads(api).at(-1)).toBe("/api/governance/approvals?state=pending&limit=50&cursor=c1");
    expect(screen.getAllByText(/waiting/i).length).toBeGreaterThan(0);
    expect(screen.queryByRole("button", { name: "Show more" })).toBeNull();

    // Another state is another read, and nothing of the one before is shown as its.
    await userEvent.click(screen.getByRole("button", { name: "Rejected (2)" }));
    expect(await screen.findByText(/Turned down/)).toBeInTheDocument();
    expect(screen.queryByText(/First waiting/)).toBeNull();
    expect(reads(api).at(-1)).toBe("/api/governance/approvals?state=rejected&limit=50");
  });

  test("choosing another state keeps the choices where they are: the one pressed keeps the keyboard's focus while it reads", async () => {
    let answer: (l: ApprovalList) => void = () => undefined;
    fakeApi().on("GET", "/api/governance/approvals", (_, url): ApprovalList | Promise<ApprovalList> => {
      if (url.searchParams.get("state") === "rejected") return new Promise<ApprovalList>((r) => (answer = r));
      return { approvals: [approval({ id: "apr-1", summary: "First waiting" })], nextCursor: null, counts: COUNTS };
    });
    renderLive(<GovernanceView page="approvals" item={null} go={vi.fn()} account={ACCOUNT} />);
    expect(await screen.findByText(/First waiting/)).toBeInTheDocument();
    const rejected = screen.getByRole("button", { name: "Rejected (2)" });
    await userEvent.click(rejected);
    // While the other state is read, its choices stay, with their counts, and the pressed one keeps the focus.
    expect(screen.getByRole("button", { name: "Rejected (2)" })).toBe(rejected);
    expect(rejected).toHaveFocus();
    expect(rejected).toHaveAttribute("aria-pressed", "true");
    expect(screen.getByRole("progressbar", { name: "Reading approvals…" })).toBeInTheDocument();
    answer({ approvals: [approval({ id: "apr-9", summary: "Turned down", state: "rejected" })], nextCursor: null, counts: COUNTS });
    expect(await screen.findByText(/Turned down/)).toBeInTheDocument();
    expect(screen.queryByText(/First waiting/)).toBeNull();
    expect(screen.getByRole("button", { name: "Rejected (2)" })).toBe(rejected);
    expect(rejected).toHaveFocus();
  });

  test("a link to one approval reads that one, however old -- and says so when there is none", async () => {
    const api = fakeApi()
      .on("GET", "/api/governance/approvals/apr-old", () => approval({ id: "apr-old", summary: "From last year", state: "consumed", outcome: "pushed it", result: "ok" }))
      .on("GET", "/api/governance/approvals/apr-gone", () => withStatus(404, { error: { code: "not_found", message: "The approval does not exist." } }));
    const { unmount } = renderLive(<GovernanceView page="approvals" item="apr-old" go={vi.fn()} account={ACCOUNT} />);
    expect(await screen.findByText(/From last year/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "All approvals" })).toHaveAttribute("href", "#/governance/approvals");
    expect(reads(api)).toEqual(["/api/governance/approvals/apr-old"]);
    unmount();
    renderLive(<GovernanceView page="approvals" item="apr-gone" go={vi.fn()} account={ACCOUNT} />);
    expect(await screen.findByText("No approval of this account has this id.")).toBeInTheDocument();
  });

  test("an external system's request is named by its service account, department and template -- never by ids -- and approving it says what happens", async () => {
    const api = fakeApi()
      .on("GET", "/api/governance/approvals", (): ApprovalList => ({ approvals: [intakeApproval()], nextCursor: null, counts: { ...COUNTS, pending: 1 } }))
      .on("GET", "/api/enterprise/service-accounts", () => [serviceAccount()])
      .on("GET", "/api/automation/templates", () => [missionTemplate()])
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/office/desks", () => ({ desks: [] }))
      .on("POST", "/api/governance/approvals/apr-intake/grant", (): ApprovalView => intakeApproval({ state: "consumed", outcome: "mission 3a000000 made", result: "ok" }));
    renderLive(<GovernanceView page="approvals" item={null} go={vi.fn()} account={ACCOUNT} />);
    expect(await screen.findByText(/by Ticketing \(external system\)/)).toBeInTheDocument();
    const params = screen.getByRole("table", { name: "What exactly is approved" });
    await waitFor(() => expect(within(params).getByText("Support ticket")).toBeInTheDocument());
    expect(within(params).getByText("service account")).toBeInTheDocument();
    expect(within(params).getByText("Ticketing")).toBeInTheDocument();
    expect(within(params).getByText("Accounting")).toBeInTheDocument();
    expect(within(params).queryByText(SA_TICKETING)).toBeNull();
    expect(screen.getByText(/only its digest is shown here/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Approve…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/The mission is made at once, as the service account/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/commit, the branch or the remote/)).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "POST" && c.path === "/api/governance/approvals/apr-intake/grant")).toBe(true));
  });

  test("a trigger rule's match is named by its grant, rule, template and department -- never by ids -- and links to what it came to", async () => {
    const api = fakeApi()
      .on("GET", "/api/governance/approvals", (): ApprovalList => ({ approvals: [automationApproval()], nextCursor: null, counts: { ...COUNTS, pending: 1 } }))
      .on("GET", "/api/automation/grants", () => [automationGrant()])
      .on("GET", "/api/automation/rules", () => [triggerRule()])
      .on("GET", "/api/automation/templates", () => [missionTemplate()])
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/office/desks", () => ({ desks: [] }))
      .on("POST", `/api/governance/approvals/${APPROVAL_AUTOMATION}/grant`, (): ApprovalView => automationApproval({ state: "consumed", outcome: "mission made", result: "ok" }));
    renderLive(<GovernanceView page="approvals" item={null} go={vi.fn()} account={ACCOUNT} />);
    // Who asked: the automation, under the owner's grant -- not "Orbit Web".
    expect(await screen.findByText(/by automation under Help desk work/)).toBeInTheDocument();
    const params = screen.getByRole("table", { name: "What exactly is approved" });
    await waitFor(() => expect(within(params).getByText("Severe tickets")).toBeInTheDocument());
    expect(within(params).getByText("Help desk work")).toBeInTheDocument();
    expect(within(params).getByText("Support ticket")).toBeInTheDocument();
    expect(within(params).getByText("Accounting")).toBeInTheDocument();
    for (const id of [AUTO_GRANT, RULE_TICKETS]) expect(within(params).queryByText(id)).toBeNull();
    expect(screen.getByText(/nothing it says changes the template's words/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "What this match came to" })).toHaveAttribute("href", `#/office/automation/history/${EXECUTION_WAITING}`);
    // Nothing it names is a service account: none is read.
    expect(api.calls.some((c) => c.path === "/api/enterprise/service-accounts")).toBe(false);

    await userEvent.click(screen.getByRole("button", { name: "Approve…" }));
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/as the automation under the grant/)).toBeInTheDocument();
    expect(within(dialog).queryByText(/commit, the branch or the remote/)).toBeNull();
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "POST" && c.path === `/api/governance/approvals/${APPROVAL_AUTOMATION}/grant`)).toBe(true));
  });

  test("a grant made after the page opened is named once the office says automation changed -- not left as an id", async () => {
    let grants: AutomationGrantView[] = [];
    const api = fakeApi()
      .on("GET", "/api/governance/approvals", (): ApprovalList => ({ approvals: [automationApproval()], nextCursor: null, counts: { ...COUNTS, pending: 1 } }))
      .on("GET", "/api/automation/grants", () => grants)
      .on("GET", "/api/automation/rules", () => [triggerRule()])
      .on("GET", "/api/automation/templates", () => [missionTemplate()])
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/office/desks", () => ({ desks: [] }));
    renderLive(<GovernanceView page="approvals" item={null} go={vi.fn()} account={ACCOUNT} />);
    await streamOpen();
    await waitFor(() => expect(api.calls.some((c) => c.path === "/api/automation/grants")).toBe(true));
    expect(await screen.findByText(/by automation under a grant \(9a000000/)).toBeInTheDocument();
    expect(screen.queryByText(/by automation under Help desk work/)).toBeNull();

    grants = [automationGrant()];
    pushApp("office.changed", { areas: ["automation"], missionId: null, version: 2 });
    expect(await screen.findByText(/by automation under Help desk work/)).toBeInTheDocument();
    expect(within(screen.getByRole("table", { name: "What exactly is approved" })).getByText("Help desk work")).toBeInTheDocument();
  });

  test("how carrying one out ended is said by its result, never read off its words", async () => {
    fakeApi().on("GET", "/api/governance/approvals", (): ApprovalList => ({
      approvals: [
        intakeApproval({ id: "apr-made", state: "consumed", outcome: "mission 3a000000 made", result: "ok" }),
        intakeApproval({ id: "apr-failed", state: "consumed", outcome: "pushed nothing: its mission was not made", result: "failed" }),
      ],
      nextCursor: null,
      counts: { ...COUNTS, consumed: 2 },
    }))
      .on("GET", "/api/enterprise/service-accounts", () => [serviceAccount()])
      .on("GET", "/api/automation/templates", () => [missionTemplate()])
      .on("GET", "/api/office/roster", () => roster())
      .on("GET", "/api/office/desks", () => ({ desks: [] }));
    renderLive(<GovernanceView page="approvals" item={null} go={vi.fn()} account={ACCOUNT} />);
    // In words, not only in colour: a failure whose words begin like a success is still a failure.
    const made = (await screen.findByText(/mission 3a000000 made/)).closest(".fui-MessageBar") as HTMLElement;
    const failed = screen.getByText(/pushed nothing/).closest(".fui-MessageBar") as HTMLElement;
    expect(within(made).getByText("Carried out")).toBeInTheDocument();
    expect(within(failed).getByText("Failed")).toBeInTheDocument();
    expect(within(failed).queryByText("Carried out")).toBeNull();
  });
});
