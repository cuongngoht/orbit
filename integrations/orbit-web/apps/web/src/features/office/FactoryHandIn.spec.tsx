// THE HAND-IN OF A SOFTWARE FACTORY'S WORK (0.9.0, ADR 0067 F8): what keeps it from being what its target says is read before
// anything is pressed; what is accepted is named by its commit; and what failed out there is already written when it is sent
// back. The page reads its work order again once the time has come that it gives itself for what comes next.
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FactoryDeliveryReviewView, FactoryOrderView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { AppEventsProvider } from "../../services/events/AppEvents";
import { deliveryReview, factoryCheck, factoryChecks, factoryOrder, openedPull } from "../../testing/factoryFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { ASSIGNMENT_ID, HANDOFF_DIGEST, MISSION_ID, missionDetail } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { useMissionOrder } from "./factoryApi";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const HEAD = "1234567890abcdef1234567890abcdef12345678";
const failed = factoryCheck({ state: "failed", said: "failure" });
const RED = "CI (run 7: failure) did not pass";

function open(review: Partial<FactoryDeliveryReviewView>, over: Partial<FactoryOrderView> = {}) {
  const order = factoryOrder({ rootAssignmentId: ASSIGNMENT_ID, deliveryReview: deliveryReview({ pullRequest: openedPull(), ...review }), ...over });
  const api = fakeApi()
    .on("GET", `/api/missions/${MISSION_ID}`, () => missionDetail())
    .on("GET", "/api/factory/orders", () => [order]);
  renderLive(<OfficeView page="mission" item={MISSION_ID} tab="handoffs" go={vi.fn()} account={authAccount()} />);
  return { api };
}
const newest = () => screen.findByRole("article", { name: "Revision 2" });

describe("the hand-in of a Factory's work order", () => {
  test("what it is short of is said before anything is pressed, and what is accepted is named by its commit", async () => {
    const { api } = open({ checks: factoryChecks({ status: "failed", commit: HEAD, required: [failed] }), short: [RED], next: { whose: "you", move: "revise" } });
    api.on("POST", `/api/assignments/${ASSIGNMENT_ID}/accept`, () => withStatus(409, { error: { code: "factory_target_not_reached", message: `It cannot be accepted as PR_VERIFIED yet: ${RED}` } }));
    const r2 = await newest();
    expect(await within(r2).findByText(`It is not PR & CI Verified yet: ${RED}. If you accept it, Orbit Web reads it once more and takes your word only if that has changed.`)).toBeInTheDocument();
    await userEvent.click(within(r2).getByRole("button", { name: "Accept…" }));
    const dialog = await screen.findByRole("dialog", { name: "Accept revision 2?" });
    expect(dialog).toHaveTextContent("What you accept is commit 1234567890ab, as Orbit Web finds its pull request and its checks when you press.");
    await userEvent.click(within(dialog).getByRole("button", { name: "Accept revision 2" }));
    // The server has the last word, and it is said as it was given.
    expect(await within(r2).findByText(`It cannot be accepted as PR_VERIFIED yet: ${RED}`)).toBeInTheDocument();
  });

  test("sent back, what failed is written already: which check, on which commit, and where its run is", async () => {
    const { api } = open({ checks: factoryChecks({ status: "failed", commit: HEAD, required: [failed] }), short: [RED], next: { whose: "you", move: "revise" } });
    api.on("POST", `/api/assignments/${ASSIGNMENT_ID}/request-revision`, () => ({ assignmentId: ASSIGNMENT_ID, state: "RUNNING", version: 10, resourceVersion: 13, correlationId: "c" }));
    const r2 = await newest();
    await within(r2).findByText(/^It is not PR & CI Verified yet/);
    await userEvent.click(within(r2).getByRole("button", { name: "Request revision" }));
    const said = "CI did not pass on commit 1234567890ab (Run 7 · failure): https://github.com/acme/tools/actions/runs/9001";
    const must = within(r2).getByRole("textbox", { name: /What must change/ });
    expect(must).toHaveValue(said);
    await userEvent.type(must, "{enter}Keep the public names.");
    await userEvent.click(within(r2).getByRole("button", { name: "Send the request" }));
    await waitFor(() => expect(api.calls.find((c) => c.path.endsWith("/request-revision"))?.body).toEqual({ handoffDigest: HANDOFF_DIGEST, criteria: `${said}\nKeep the public names.` }));
  });

  test("one that has come where its target says is accepted as any other", async () => {
    open({ checks: factoryChecks({ status: "passed", commit: HEAD, required: [factoryCheck()] }), short: [], next: { whose: "you", move: "accept" } });
    const r2 = await newest();
    expect(await screen.findByText("Accept it, or send it back.")).toBeInTheDocument();
    expect(within(r2).queryByText(/Verified yet/)).toBeNull();
    await userEvent.click(within(r2).getByRole("button", { name: "Request revision" }));
    expect(within(r2).getByRole("textbox", { name: /What must change/ })).toHaveValue("");
  });

  test("a hand-in its work order is not accepted by has nothing of it", async () => {
    open({ short: [RED], next: { whose: "you", move: "revise" } }, { rootAssignmentId: "b1000000-0000-4000-8000-0000000000ff" });
    const r2 = await newest();
    expect(await screen.findByText("Send it back with what must change, or call the work off.")).toBeInTheDocument();
    expect(within(r2).queryByText(/Verified yet/)).toBeNull();
  });
});

describe("a work order that waits for something", () => {
  function Standing() {
    const { data } = useMissionOrder(MISSION_ID);
    return <p>{data?.deliveryReview.checks.status ?? "not read"}</p>;
  }

  test("is read again once the time has come it gives for that, and then no more", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    try {
      vi.setSystemTime(new Date("2026-12-18T08:20:00.000Z"));
      let status: "waiting" | "passed" = "waiting";
      const api = fakeApi().on("GET", "/api/factory/orders", () => [
        factoryOrder({ deliveryReview: deliveryReview({ checks: factoryChecks({ status, nextAt: status === "waiting" ? "2026-12-18T08:22:00.000Z" : null }) }) }),
      ]);
      render(
        <AppEventsProvider>
          <Standing />
        </AppEventsProvider>,
      );
      const pass = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));
      await pass(0);
      expect(screen.getByText("waiting")).toBeInTheDocument();
      const before = api.calls.length;
      status = "passed";
      await pass(120_000);
      expect(api.calls).toHaveLength(before);
      await pass(20_000);
      expect(screen.getByText("passed")).toBeInTheDocument();
      const after = api.calls.length;
      await pass(3 * 60 * 60_000);
      expect(api.calls).toHaveLength(after);
    } finally {
      vi.useRealTimers();
    }
  });
});
