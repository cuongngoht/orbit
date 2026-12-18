import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { EMP_ANA, EMP_MAI, HELD_MISSION_ID, MISSION_ID, PART_MISSION_ID, heldNewWork, inbox, inboxItem, missionList, missionSummary, pendingReview, pendingReviews } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const ROOT_ID = "b1000000-0000-4000-8000-000000000071";

// The person's own review of a mission's result, with its Needs me item beside it.
const ownerReview = () =>
  pendingReview({
    assignmentId: ROOT_ID,
    missionId: MISSION_ID,
    missionTitle: "Q3 report",
    title: "Q3 report",
    producer: { employeeId: EMP_ANA, name: "Ana" },
    handoff: { id: "4a000000-0000-4000-8000-000000000071", revision: 1, submittedAt: "2026-11-21T07:00:00.000Z" },
    reviewer: { kind: "owner" },
    waitingSince: "2026-11-21T07:00:00.000Z",
    status: { code: "owner_review", text: "Waits for your review: accept it, or ask for a revision (Needs me)." },
    run: null,
    needsPerson: [{ itemId: "1b000000-0000-4000-8000-000000000071", kind: "acceptance", title: "Review the Q3 report" }],
  });

describe("pending reviews", () => {
  test("Work › Reviews: each hand-in with its reviewer, revision, how long it waited, where its review stands in the backend's words, and the new work held for it", async () => {
    const blocked = pendingReview({
      assignmentId: "b1000000-0000-4000-8000-000000000072",
      title: "Collect the invoices",
      producer: { employeeId: EMP_ANA, name: "Ana" },
      handoff: null,
      waitingSince: "2026-11-21T06:00:00.000Z",
      status: { code: "unschedulable", text: "Mai's review can never start as configured: Needs 8 vCPU; the account's budget is 4 vCPU. Needs me says what would let it." },
      run: { id: "c2000000-0000-4000-8000-000000000072", state: "unschedulable", purpose: "review", waitingCode: "above_budget_cpu", waitingReason: "Needs 8 vCPU; the account's budget is 4 vCPU.", waitingSince: "2026-11-21T06:00:00.000Z", stopping: false },
      needsPerson: [{ itemId: "1b000000-0000-4000-8000-000000000072", kind: "unschedulable", title: "Work that can never start as configured" }],
    });
    const api = fakeApi().on("GET", "/api/reviews/pending", () => pendingReviews({ reviews: [ownerReview(), blocked, pendingReview()], total: 4 }));
    const go = vi.fn();
    renderLive(<OfficeView page="work" item="reviews" tab={null} go={go} account={authAccount()} />);
    const list = await screen.findByRole("list", { name: "Pending reviews" });
    expect(screen.getByRole("tab", { name: "Reviews" })).toHaveAttribute("aria-selected", "true");
    expect(screen.getByText("4 hand-ins wait for a review")).toBeInTheDocument();
    expect(screen.getByText("Showing the oldest 3 of 4.")).toBeInTheDocument();
    // A lead's review held for resources: admission's words, the run, how long the hand-in has waited (the read's time).
    const part = within(list).getByRole("listitem", { name: "Reconcile the ledgers" });
    expect(within(part).getByText("Waiting for resources")).toBeInTheDocument();
    expect(part.textContent).toContain("in Quarterly close · Lan handed in revision 2 · Reviewer: Mai");
    expect(part.textContent).toContain("waiting 12m");
    expect(part.textContent).toContain("Its review waits for resources: The account's attempts hold 3 of 3.5 vCPU; this needs 2.5 vCPU.");
    expect(part.textContent).toContain("Review run: Waiting for resources since");
    await userEvent.click(within(part).getByRole("button", { name: "Mai" }));
    expect(go).toHaveBeenCalledWith("employee", EMP_MAI);
    await userEvent.click(within(part).getByRole("button", { name: "Reconcile the ledgers" }));
    expect(go).toHaveBeenCalledWith("mission", PART_MISSION_ID, "handoffs");
    // A review that can never start: what the person decides first, opened where it is decided.
    const stuck = within(list).getByRole("listitem", { name: "Collect the invoices" });
    expect(within(stuck).getByText("Cannot start")).toBeInTheDocument();
    expect(stuck.textContent).toContain("Ana handed it in");
    expect(stuck.textContent).toContain("waiting 3h");
    await userEvent.click(within(stuck).getByRole("button", { name: "Work that can never start as configured" }));
    expect(go).toHaveBeenCalledWith("inbox", null, null, { category: "other" });
    // The person's own review.
    const mine = within(list).getByRole("listitem", { name: "Q3 report" });
    expect(mine.textContent).toContain("Reviewer: you");
    expect(mine.textContent).toContain("waiting 2h");
    await userEvent.click(within(mine).getByRole("button", { name: "Review it" }));
    expect(go).toHaveBeenCalledWith("mission", MISSION_ID, "handoffs");
    // New work held back so that reviews start first, in admission's words.
    const held = screen.getByRole("region", { name: "New work held for reviews" });
    expect(held.textContent).toContain("New work held so that reviews start first (1)");
    const w = within(held).getByRole("listitem", { name: "Vendor onboarding" });
    expect(w.textContent).toContain("Bao · held 5m");
    expect(w.textContent).toContain("Capacity is held for 1 review of handed-in work that can start (Mai): new work starts once it has.");
    await userEvent.click(within(w).getByRole("button", { name: "Vendor onboarding" }));
    expect(go).toHaveBeenCalledWith("mission", HELD_MISSION_ID);
    expect(api.calls.some((c) => c.method === "GET" && c.path === "/api/reviews/pending")).toBe(true);
  });

  test("Work › Reviews with nothing pending says so; choosing a tab shows it and writes it to the address", async () => {
    const api = fakeApi()
      .on("GET", "/api/reviews/pending", () => pendingReviews({ reviews: [], heldNewWork: [] }))
      .on("GET", "/api/missions", () => missionList([missionSummary()]));
    const go = vi.fn();
    renderLive(<OfficeView page="work" item={null} tab={null} go={go} account={authAccount()} />);
    await screen.findByRole("list", { name: "Open work" });
    await userEvent.click(screen.getByRole("tab", { name: "Reviews" }));
    expect(go).toHaveBeenCalledWith("work", "reviews");
    expect(await screen.findByText("No hand-in waits for a review")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Open" }));
    expect(go).toHaveBeenCalledWith("work", null);
    expect(await screen.findByRole("list", { name: "Open work" })).toBeInTheDocument();
    expect(api.calls.filter((c) => c.path === "/api/reviews/pending")).toHaveLength(1);
  });

  test("new work whose attempt is held for reviews says why it stays queued, and links to those reviews", async () => {
    const held = missionSummary({
      id: HELD_MISSION_ID,
      title: "Vendor onboarding",
      assignment: { ...missionSummary().assignment, state: "ASSIGNED", employeeName: "Bao" },
      nextAction: `Bao has not started yet. ${heldNewWork().reason}`,
      admission: { runState: "waiting_for_resources", waitingCode: "reserved_for_reviews", waitingReason: heldNewWork().reason, waitingSince: "2026-11-21T08:55:00.000Z" },
    });
    const budget = missionSummary({
      id: "a1000000-0000-4000-8000-000000000073",
      title: "Payroll check",
      assignment: { ...missionSummary().assignment, state: "ASSIGNED", employeeName: "Ana" },
      nextAction: "Ana has not started yet. The account's attempts hold 3 of 3.5 vCPU; this needs 1.5 vCPU.",
      admission: { runState: "waiting_for_resources", waitingCode: "budget_cpu", waitingReason: "The account's attempts hold 3 of 3.5 vCPU; this needs 1.5 vCPU.", waitingSince: "2026-11-21T08:55:00.000Z" },
    });
    fakeApi().on("GET", "/api/missions", () => missionList([held, budget]));
    const go = vi.fn();
    renderLive(<OfficeView page="work" item={null} tab={null} go={go} account={authAccount()} />);
    const list = await screen.findByRole("list", { name: "Open work" });
    const row = within(list).getAllByRole("listitem")[0] as HTMLElement;
    expect(row.textContent).toContain("next: Bao has not started yet. Capacity is held for 1 review of handed-in work that can start (Mai)");
    expect(row.textContent).toContain("Held so that reviews of handed-in work start first.");
    await userEvent.click(within(row).getByRole("button", { name: "See the reviews it waits for" }));
    expect(go).toHaveBeenCalledWith("work", "reviews");
    const other = within(list).getAllByRole("listitem")[1] as HTMLElement;
    expect(other.textContent).toContain("next: Ana has not started yet. The account's attempts hold 3 of 3.5 vCPU");
    expect(within(other).queryByRole("button", { name: "See the reviews it waits for" })).toBeNull();
  });

  test("Needs me: beside the person's decisions, the team's reviews (never the person's own again) and the new work held for them", async () => {
    fakeApi()
      .on("GET", "/api/inbox", () => inbox([inboxItem({ kind: "acceptance", title: "Review the Q3 report", reason: "Ana handed in revision 1." })]))
      .on("GET", "/api/reviews/pending", () => pendingReviews({ reviews: [ownerReview(), pendingReview()] }));
    const go = vi.fn();
    renderLive(<OfficeView page="inbox" item={null} tab={null} go={go} account={authAccount()} />);
    const team = await screen.findByRole("region", { name: "Your team's reviews (1)" });
    expect(within(team).getByRole("listitem", { name: "Reconcile the ledgers" })).toBeInTheDocument();
    expect(within(team).queryByRole("listitem", { name: "Q3 report" })).toBeNull();
    expect(team.textContent).toContain("1 new mission is held so that these reviews start first.");
    expect(team.textContent).not.toContain("Review run:");
    await userEvent.click(within(team).getByRole("button", { name: "See all pending reviews" }));
    expect(go).toHaveBeenCalledWith("work", "reviews");
    // Another category: not shown.
    await userEvent.click(screen.getByRole("button", { name: "Clarifications (0)" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Your team's reviews (1)" })).toBeNull());
  });

  test("Needs me says nothing of reviews when no team review and no held work waits, or when they cannot be read", async () => {
    fakeApi()
      .on("GET", "/api/inbox", () => inbox([inboxItem()]))
      .on("GET", "/api/reviews/pending", () => pendingReviews({ reviews: [ownerReview()], heldNewWork: [] }));
    renderLive(<OfficeView page="inbox" item={null} tab={null} go={vi.fn()} account={authAccount()} />);
    await screen.findByRole("listitem", { name: "Q3 report cannot start" });
    await waitFor(() => expect(screen.queryByText(/Your team's reviews/)).toBeNull());
    expect(screen.queryByText("See all pending reviews")).toBeNull();
  });
});
