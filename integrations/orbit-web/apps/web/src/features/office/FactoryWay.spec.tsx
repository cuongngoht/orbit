// WHOSE MOVE A DELIVERY WAITS FOR (0.9.0, ADR 0067 F8): the server's own answer in words -- every move it knows, the steps it
// says are needed and no other, and the way to where a result is decided on.
import { screen, within } from "@testing-library/react";
import { FACTORY_NEXT_MOVES, type FactoryDeliveryReviewView } from "@orbit-web/contracts";
import { describe, expect, test } from "vitest";
import { deliveryReview, factoryCheck, factoryChecks, factorySteps, openedPull } from "../../testing/factoryFixtures";
import { renderUi } from "../../testing/render";
import { FactoryWay } from "./FactoryWay";

const show = (over: Partial<FactoryDeliveryReviewView> = {}, resultAt: string | null = null) => {
  renderUi(<FactoryWay review={deliveryReview(over)} resultAt={resultAt} />);
  return screen.getByRole("region", { name: "Where it stands" });
};

describe("the way of a delivery", () => {
  test.each<[string, Partial<FactoryDeliveryReviewView>, string, string]>([
    ["its owner's", { next: { whose: "you", move: "approve" } }, "Your move", "Approve its pull request, or turn it down."],
    ["its engineer's", { next: { whose: "engineer", move: "mend" } }, "The engineer's move", "Mend what a check found."],
    ["Orbit Web's own", { next: { whose: "orbit", move: "look" } }, "Orbit Web's move", "Find out what became of what was sent."],
    ["Orbit Web's, while its provider does not answer", { next: { whose: "orbit", move: "read" } }, "Orbit Web's move", "Read its checks."],
    ["its owner's, once nobody lets it in there", { next: { whose: "you", move: "access" } }, "Your move", "Let Orbit Web read its checks again."],
    ["its owner's, where a check does not get going by itself", { next: { whose: "you", move: "start" } }, "Your move", "See that its checks get going: at least one does not by itself."],
    ["its owner's, once nobody looks by itself any more", { next: { whose: "you", move: "read_now" } }, "Your move", "Have its checks read now: Orbit Web does not do it by itself any more."],
    ["GitHub's", { next: { whose: "provider", move: "checks" }, checks: factoryChecks({ status: "waiting", required: [factoryCheck({ state: "running" })] }) }, "GitHub's move", "Finish the checks that have to pass."],
    ["Azure DevOps's", { next: { whose: "provider", move: "checks" }, checks: factoryChecks({ status: "waiting", required: [factoryCheck({ state: "running", provider: "azure_pipelines" })] }) }, "Azure DevOps's move", "Finish the checks that have to pass."],
    ["nobody's: accepted", { next: { whose: "nobody", move: "over" }, state: "ACCEPTED" }, "Over", "It was accepted."],
    ["nobody's: called off", { next: { whose: "nobody", move: "over" }, state: "CANCELLED" }, "Over", "It ended without being accepted."],
  ])("says whose move is next: %s", (_, over, whose, move) => {
    const way = show(over);
    expect(within(way).getByText(whose)).toBeInTheDocument();
    expect(within(way).getByText(move)).toBeInTheDocument();
  });

  test("every move the server knows has its words", () => {
    for (const move of FACTORY_NEXT_MOVES) {
      const { unmount } = renderUi(<FactoryWay review={deliveryReview({ next: { whose: "you", move } })} resultAt={null} />);
      expect(screen.getByRole("region", { name: "Where it stands" })).not.toHaveTextContent("factory.way");
      unmount();
    }
  });

  test("each step is told apart from the others, in their order; one that nothing asks for is not among them", () => {
    const way = show({ steps: factorySteps({ verification: "done", approval: "done", branch: "done", pull_request: "done", checks: "failed", acceptance: "yours" }), pullRequest: openedPull() });
    const steps = within(within(way).getByRole("list", { name: "The steps of this delivery" })).getAllByRole("listitem");
    expect(steps.map((x) => x.textContent)).toEqual([
      "Verification here: done",
      "Approval: done",
      "Branch: done",
      "Pull request: done",
      "Checks: failed",
      "Acceptance: waits for you",
      "Company record: not yet",
    ]);
  });

  test("a result is decided on where it was handed in: the way there is given, and not where one is already", () => {
    const at = "#/office/mission/m-1/handoffs";
    expect(within(show({ next: { whose: "you", move: "accept" } }, at)).getByRole("link", { name: "Open its result" })).toHaveAttribute("href", at);
  });

  test.each<[string, FactoryDeliveryReviewView["next"], string | null]>([
    ["it is on this very page", { whose: "you", move: "accept" }, null],
    ["nothing was handed in yet", { whose: "engineer", move: "mend" }, "#/office/mission/m-1/handoffs"],
  ])("no way to a result where %s", (_, next, at) => {
    expect(within(show({ next }, at)).queryByRole("link")).toBeNull();
  });
});
