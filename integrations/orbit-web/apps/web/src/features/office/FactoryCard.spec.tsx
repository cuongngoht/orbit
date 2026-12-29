// The Software Factory in the office: what is known of it, and what is not; what stands in its way, with what ends it; and what
// a person does about the whole -- asked again first where it stops something.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FactoryReadinessView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { FACTORY_DEPARTMENT_ID, factoryMetrics, factoryOff, factoryOrder, factoryReadiness, factoryWithoutEngineer } from "../../testing/factoryFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { MISSION_ID, connectionsView, resourceSummary } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { FactoryOfficeCard } from "./FactoryCard";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const FAILED = withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } });

// (`has`: what its reads answer. What is asked of the Factory changes what it answers next.)
function open(first: FactoryReadinessView | typeof FAILED, has: { metrics?: unknown; orders?: unknown } = {}) {
  let now: unknown = first;
  const go = vi.fn();
  const a = fakeApi()
    .on("GET", "/api/factory/readiness", () => now)
    .on("GET", "/api/factory/metrics", () => has.metrics ?? factoryMetrics())
    .on("GET", "/api/factory/orders", () => has.orders ?? [])
    .on("GET", "/api/office/resources", () => resourceSummary())
    .on("GET", "/api/connections", () => connectionsView());
  renderLive(<FactoryOfficeCard go={go} />);
  return { a, go, becomes: (next: FactoryReadinessView) => (now = next) };
}
const card = () => screen.findByRole("region", { name: "Software Factory" });
const tile = async (name: string) => within(within(await card()).getByRole("group", { name }));

describe("the Software Factory in the office", () => {
  test("who works there, on what, what is under way and what was verified", async () => {
    open(factoryReadiness({ activeOrderId: MISSION_ID, queuedOrders: 2 }), { orders: [factoryOrder()] });
    expect((await tile("Engineer")).getByText("Kim")).toBeInTheDocument();
    expect((await tile("Runs on")).getByText("sonnet · Takes what is free, within your limits")).toBeInTheDocument();
    const work = await tile("Work");
    expect(work.getByText("1 under way")).toBeInTheDocument();
    expect(work.getByText("2 waiting")).toBeInTheDocument();
    expect(within(work.getByRole("group", { name: "What it can bring work to" })).getByText("PR & CI Verified")).toBeInTheDocument();
    const verified = await tile("Verified");
    expect(await verified.findByText("2 verified")).toBeInTheDocument();
    expect(verified.getByText("Repairs: 1. What an AI subscription costs is not known.")).toBeInTheDocument();
  });

  test("the latest work order leads to its mission", async () => {
    const { go } = open(factoryReadiness(), { orders: [factoryOrder({ state: "DELIVERED", stage: "DELIVERY" })] });
    const latest = within(await within(await card()).findByRole("group", { name: "Latest work order" }));
    expect(latest.getByText("Handed in")).toBeInTheDocument();
    await userEvent.click(latest.getByRole("button", { name: "Open it" }));
    expect(go).toHaveBeenCalledWith("mission", MISSION_ID);
  });

  test("off, there is no card, and nothing more is asked", async () => {
    const { a } = open(factoryOff());
    await waitFor(() => expect(a.calls.some((c) => c.path === "/api/factory/readiness")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Software Factory" })).toBeNull());
    expect(a.calls.some((c) => /metrics|orders/.test(c.path))).toBe(false);
  });

  // ---- what could not be read ------------------------------------------------------------------------------------------------

  test("how it stands could not be read: that is said, and the card is not left out", async () => {
    open(FAILED);
    expect(await within(await card()).findByText("How the Software Factory stands could not be read: The database is restarting.")).toBeInTheDocument();
  });

  test("what it measured could not be read: it is not shown as having verified nothing", async () => {
    open(factoryReadiness(), { metrics: FAILED });
    expect(await screen.findByText("This could not be read: The database is restarting.")).toBeInTheDocument();
    expect((await tile("Verified")).getByText("Not read")).toBeInTheDocument();
    expect(screen.queryByText("0 verified")).toBeNull();
  });

  // ---- what stands in its way ------------------------------------------------------------------------------------------------

  const blocked = (code: FactoryReadinessView["blockers"][number]["code"], message = "") => ({ code, message, remedy: "POST /api/factory" });

  test("without an engineer, it is said and set up from there; how the API does it is no concern of a person's", async () => {
    open(factoryWithoutEngineer());
    const way = within(await within(await card()).findByRole("group", { name: "What stands in its way" }));
    expect(way.getByText("No engineer yet.")).toBeInTheDocument();
    expect(screen.queryByText(/POST|\/api\//)).toBeNull();
    const setUp = way.getByRole("button", { name: "Set up its engineer" });
    await userEvent.click(setUp);
    expect(await screen.findByRole("dialog", { name: "Set up the Factory's engineer" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(setUp).toHaveFocus());
    expect(screen.queryByRole("button", { name: "New work order" })).toBeNull();
  });

  test("set up, the keyboard goes on from where its engineer is changed: what opened it is gone", async () => {
    const { a, becomes } = open(factoryWithoutEngineer());
    a.on("POST", "/api/factory/engineer", () => {
      becomes(factoryReadiness());
      return factoryReadiness();
    });
    await userEvent.click(await screen.findByRole("button", { name: "Set up its engineer" }));
    await screen.findByRole("textbox", { name: "Name" });
    await userEvent.click(screen.getByRole("button", { name: "Set it up" }));
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
    await waitFor(() => expect(screen.getByRole("button", { name: "Change its engineer" })).toHaveFocus());
    expect(screen.queryByRole("group", { name: "What stands in its way" })).toBeNull();
  });

  test("suspended is one thing, though its engineer is too: said once with the reason, and ended where it is said", async () => {
    const suspended = factoryReadiness({ status: "SUSPENDED", suspended: true, suspendedReason: "Audit week", appointmentState: "suspended", employment: "suspended", blockers: [blocked("factory_suspended"), blocked("appointment_suspended"), blocked("employee_ineligible", "The employee is suspended.")] });
    const { a, becomes } = open(suspended);
    const way = within(await within(await card()).findByRole("group", { name: "What stands in its way" }));
    expect(way.getByText("Its work waits until you let it go on. What you gave as the reason: Audit week")).toBeInTheDocument();
    expect(way.queryByText("The employee is suspended.")).toBeNull();
    a.on("POST", "/api/factory/resume", () => {
      becomes(factoryReadiness());
      return factoryReadiness();
    });
    await userEvent.click(way.getByRole("button", { name: "Let the Factory go on" }));
    await waitFor(() => expect(screen.queryByRole("group", { name: "What stands in its way" })).toBeNull());
    await waitFor(() => expect(screen.getByRole("heading", { name: "Software Factory" })).toHaveFocus());
  });

  test("an engineer who cannot work: why, in the server's own words, and where it is mended", async () => {
    open(factoryReadiness({ status: "NOT_READY", blockers: [blocked("employee_ineligible", "Its AI connection is signed out.")] }));
    const way = within(await within(await card()).findByRole("group", { name: "What stands in its way" }));
    expect(way.getByText("Its AI connection is signed out.")).toBeInTheDocument();
    expect(way.getByRole("link", { name: "Open Settings › AI Connections" })).toHaveAttribute("href", expect.stringContaining("settings=ai-connections"));
  });

  test("what has no known outcome, and records that could not be published: each leads to where it is dealt with", async () => {
    open(factoryReadiness(), { metrics: factoryMetrics({ overdueUnknownEffectsCount: 1, pendingHumanReconciliationsCount: 2, publicationFailuresCount: 1 }) });
    const c = within(await card());
    expect(await c.findByText(/^One operation outside Orbit Web has no known outcome\./)).toBeInTheDocument();
    expect(c.getByText(/^2 wait for you to say what came of them\./)).toBeInTheDocument();
    expect(c.getByRole("link", { name: "Open Settings › Activity" })).toHaveAttribute("href", expect.stringContaining("settings=activity"));
    expect(c.getByText(/^One company record could not be published\./)).toBeInTheDocument();
    expect(c.getByRole("link", { name: "Open Needs me" })).toHaveAttribute("href", "#/office/inbox");
  });

  // ---- what a person does about it -------------------------------------------------------------------------------------------

  test("suspended only once it was asked again, with a reason where one is given -- and none is made up", async () => {
    const { a, becomes } = open(factoryReadiness());
    a.on("POST", "/api/factory/suspend", () => {
      becomes(factoryReadiness({ status: "SUSPENDED", suspended: true, blockers: [blocked("factory_suspended")] }));
      return factoryReadiness();
    });
    const button = await screen.findByRole("button", { name: "Suspend the Factory…" });
    await userEvent.click(button);
    const asked = within(await screen.findByRole("alertdialog", { name: "Suspend the Factory?" }));
    await userEvent.click(asked.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(button).toHaveFocus());
    expect(a.calls.some((c) => c.method === "POST")).toBe(false);
    await userEvent.click(button);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Suspend it" }));
    await waitFor(() => expect(a.calls.find((c) => c.path === "/api/factory/suspend")?.body).toEqual({}));
    expect(await screen.findByText("Its work waits until you let it go on.")).toBeInTheDocument();
  });

  test("turned off only once it was asked again; refused while a work order is open, it stays and says so", async () => {
    const { a, becomes } = open(factoryReadiness());
    a.on("POST", "/api/factory/disable", () => withStatus(409, { error: { code: "factory_has_active_orders", message: "A work order is open." } }));
    await userEvent.click(await screen.findByRole("button", { name: "Turn the Factory off…" }));
    const asked = within(await screen.findByRole("alertdialog", { name: "Turn the Factory off?" }));
    await userEvent.click(asked.getByRole("button", { name: "Turn it off" }));
    expect(await asked.findByText("A work order is open.")).toBeInTheDocument();
    a.on("POST", "/api/factory/disable", () => {
      becomes(factoryOff());
      return factoryOff();
    });
    await userEvent.click(asked.getByRole("button", { name: "Turn it off" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: "Software Factory" })).toBeNull());
  });

  test("its department and what its projects may do are pages of their own", async () => {
    const { go } = open(factoryReadiness());
    await userEvent.click(await screen.findByRole("button", { name: "Its department" }));
    await userEvent.click(screen.getByRole("button", { name: "Projects, databases and capabilities" }));
    expect(go.mock.calls).toEqual([["department", FACTORY_DEPARTMENT_ID], ["company", "integrations"]]);
  });
});
