// WHAT CHECKED A DELIVERY AT ITS PROVIDER (0.9.0, ADR 0067 F8): each state of the whole and of one check in words, on which
// commit, why one that is green does not count; an address only where it is its provider's own; and a look that asks once.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FactoryChecksReview, FactoryCheckView, FactoryRepairsView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { INTENT_ID, factoryCheck, factoryChecks, factoryOrder } from "../../testing/factoryFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderUi } from "../../testing/render";
import { t } from "../../i18n";
import { FactoryChecks, whatFailed } from "./FactoryChecks";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const HEAD = "1234567890abcdef1234567890abcdef12345678";
const show = (over: Partial<FactoryChecksReview> = {}, intentId: string | null = INTENT_ID, repairs: FactoryRepairsView | null = null) => {
  const onChanged = vi.fn(async () => undefined);
  renderUi(<FactoryChecks review={factoryChecks({ status: "passed", commit: HEAD, required: [factoryCheck()], ...over })} intentId={intentId} repairs={repairs} onChanged={onChanged} />);
  return { onChanged, panel: screen.getByRole("region", { name: "Checks" }) };
};
const one = (panel: HTMLElement, name = "CI") => within(panel).getByRole("listitem", { name });
const NO_RUN = { said: null, url: null, runNumber: null, attempt: null, startedBy: null, tested: null, at: null } as const;

describe("the checks of a delivery", () => {
  test.each<[string, Partial<FactoryChecksReview>, string, RegExp]>([
    ["no pull request yet", { status: "not_opened", commit: null, required: [] }, "Not yet", /once its pull request is open/],
    ["the project names none", { status: "not_configured", required: [] }, "None named", /Until it does, nothing here can be accepted/],
    ["another commit is there now", { status: "changed", why: "its branch is at 999999999999, and 1234567890ab was verified" }, "Not what was verified", /nothing that ran on it counts/],
    ["closed", { status: "closed" }, "Closed", /nothing of it was merged/],
    ["still running", { status: "waiting", required: [factoryCheck({ state: "running", said: "in_progress" })] }, "Under way", /on exactly the commit that was verified/],
    ["one failed", { status: "failed", required: [factoryCheck({ state: "failed", said: "failure" })] }, "Failed", /at least one did not/],
    ["one does not count", { status: "unproven", required: [factoryCheck({ state: "unproven", tested: null })] }, "Does not count", /not known to have run on exactly what was verified/],
    ["all passed", {}, "Passed", /Each passed on exactly the commit/],
  ])("say where they stand: %s", (_, over, badge, says) => {
    const { panel } = show(over);
    expect(within(panel).getAllByText(badge)[0]).toBeInTheDocument();
    expect(within(panel).getByText(says)).toBeInTheDocument();
  });

  test("the commit is named, and why the pull request is not that one any more", () => {
    const { panel } = show({ status: "changed", why: "its branch is at 999999999999, and 1234567890ab was verified" });
    expect(within(panel).getByText("On commit 1234567890ab")).toBeInTheDocument();
    expect(within(panel).getByText("its branch is at 999999999999, and 1234567890ab was verified")).toBeInTheDocument();
  });

  test.each<[string, Partial<FactoryCheckView>, string[]]>([
    ["one nobody asked its provider for yet", { state: "unread", ...NO_RUN }, ["Not read yet"]],
    ["one that has not run", { state: "missing", ...NO_RUN }, ["No run yet"]],
    ["one that runs, at its second try", { state: "running", said: "in_progress", attempt: 2, tested: "head" }, ["Running", "Run 7, try 2 · in_progress", "On the commit itself."]],
    ["one that nothing starts", { state: "held", ...NO_RUN, why: "nothing has started it for this commit since the pull request was opened" }, ["Waits for somebody", "nothing has started it for this commit since the pull request was opened"]],
    ["one that somebody has to let run", { state: "held", said: "action_required", tested: "head", why: "GitHub runs it only once somebody there has approved it" }, ["Waits for somebody", "Run 7 · action_required", "On the commit itself.", "GitHub runs it only once somebody there has approved it"]],
    ["one that passed on a merge", { state: "passed" }, ["Passed", "Run 7 · success", "On a merge of this commit onto the one it was verified on."]],
    ["one that failed on something else", { state: "failed", said: "failure", tested: null, why: "it built a merge onto another commit of main" }, ["Failed", "Run 7 · failure", "it built a merge onto another commit of main"]],
    ["one whose failure was read", { state: "failed", said: "failure", failed: "test › npm test: ✖ rounds to cents" }, ["Failed", "What went wrong: test › npm test: ✖ rounds to cents"]],
    ["one of a version nobody trusts", { state: "other_version", why: "what ran is version 666666666666 of it" }, ["Another version", "what ran is version 666666666666 of it"]],
    ["one that is green and does not count", { state: "unproven", tested: null, why: "what it built cannot be read" }, ["Does not count", "what it built cannot be read"]],
  ])("of each check, its last run: %s", (_, over, says) => {
    const check = one(show({ required: [factoryCheck(over)] }).panel);
    for (const x of says) expect(check).toHaveTextContent(x);
  });

  test.each([
    ["GitHub", "https://github.com/acme/tools/actions/runs/9001", "Open CI in GitHub"],
    ["Azure DevOps", "https://dev.azure.com/Fabrikam/Fiber/_build/results?buildId=41", "Open CI in Azure DevOps"],
    ["somewhere else", "https://github.com.evil.example/acme/tools/actions/runs/9001", null],
    ["no web address", "javascript:alert(1)", null],
  ])("its run is a link only at its provider's own address: %s", (_, url, name) => {
    const { panel } = show({ required: [factoryCheck({ url })] });
    if (name === null) expect(within(panel).queryByRole("link")).toBeNull();
    else expect(within(panel).getByRole("link", { name })).toHaveAttribute("href", url);
  });

  test("two of one name are two", () => {
    const { panel } = show({ status: "failed", required: [factoryCheck(), factoryCheck({ workflowId: "502", state: "failed", said: "failure" })] });
    expect(within(panel).getAllByRole("listitem", { name: "CI" }).map((x) => within(x).getByText(/^(Passed|Failed)$/).textContent)).toEqual(["Passed", "Failed"]);
  });

  test("when they were read, when they are read next, and what kept Orbit Web from it", () => {
    const { panel } = show({ status: "waiting", readAt: "2026-12-18T08:20:00.000Z", nextAt: "2026-12-18T08:22:00.000Z", problem: { why: "GitHub did not answer in time.", passes: true } });
    expect(within(panel).getByText(/^Read .+\. Read again at .+\.$/)).toBeInTheDocument();
    expect(within(panel).getByText("They could not be read since: GitHub did not answer in time.")).toBeInTheDocument();
    expect(within(panel).queryByRole("link", { name: "Open the connectors" })).toBeNull();
  });

  test("what does not pass by itself leads to where it is put right", () => {
    const { panel } = show({ status: "waiting", problem: { why: "GitHub: Orbit Web is not signed in", passes: false } });
    expect(within(panel).getByText("They could not be read since: GitHub: Orbit Web is not signed in")).toBeInTheDocument();
    expect(within(panel).getByRole("link", { name: "Open the connectors" }).getAttribute("href")).toMatch(/[?&]settings=connectors$/);
    expect(within(panel).getByRole("link", { name: "Open the repositories" })).toHaveAttribute("href", "#/office/company/repositories");
  });

  test("a project that names none leads to where it is said", () => {
    expect(within(show({ status: "not_configured", required: [] }).panel).getByRole("link", { name: "Name them on the project" })).toHaveAttribute("href", "#/office/company/integrations");
  });

  test("a look is done at once: what was found is said, and the work order is read again", async () => {
    const api = fakeApi().on("POST", `/api/factory/intents/${INTENT_ID}/reconcile`, () => ({ order: factoryOrder(), said: "Its checks: CI passed on 1234567890ab." }));
    const { panel, onChanged } = show({ status: "waiting" });
    await userEvent.click(within(panel).getByRole("button", { name: "Read them now" }));
    await waitFor(() => expect(within(panel).getByRole("status")).toHaveTextContent("Its checks: CI passed on 1234567890ab."));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(api.calls).toHaveLength(1);
  });

  test("a look that came to nothing says why, and claims nothing", async () => {
    fakeApi().on("POST", `/api/factory/intents/${INTENT_ID}/reconcile`, () => withStatus(503, { error: { code: "not_read", message: "PR #99 and its checks could not be read: GitHub did not answer in time." } }));
    const { panel, onChanged } = show({ status: "waiting" });
    await userEvent.click(within(panel).getByRole("button", { name: "Read them now" }));
    expect(await within(panel).findByText("PR #99 and its checks could not be read: GitHub did not answer in time.")).toBeInTheDocument();
    expect(within(panel).getByRole("status")).toHaveTextContent("");
    expect(onChanged).not.toHaveBeenCalled();
  });

  test("where the server lets nobody look, no look is offered", () => {
    expect(within(show({}, null).panel).queryByRole("button")).toBeNull();
  });

  test("what failed, said to whoever mends it: which check, on which commit, at which try, and where its run is", () => {
    const failed = factoryCheck({ workflowId: "502", name: "Lint", state: "failed", said: "failure", runNumber: 8, attempt: 3, url: "https://github.com/acme/tools/actions/runs/9002" });
    expect(whatFailed(factoryChecks({ status: "failed", commit: HEAD, required: [factoryCheck(), failed] }), t)).toBe("Lint did not pass on commit 1234567890ab (Run 8, try 3 · failure): https://github.com/acme/tools/actions/runs/9002");
    expect(whatFailed(factoryChecks({ status: "passed", commit: HEAD, required: [factoryCheck()] }), t)).toBe("");
    const read = whatFailed(factoryChecks({ status: "failed", commit: HEAD, required: [{ ...failed, failed: "lint › eslint: 'x' is never read" }] }), t);
    expect(read.split("\n")[1]).toBe("What went wrong: lint › eslint: 'x' is never read");
  });

  test("how often it was mended for them, once it was; and that it is no further before its owner has a word", () => {
    const red: Partial<FactoryChecksReview> = { status: "failed", required: [factoryCheck({ state: "failed", said: "failure" })] };
    const say = (made: number, over: string | null): HTMLElement => show(red, null, { made, most: 2, over }).panel;
    const { unmount } = renderUi(<FactoryChecks review={factoryChecks(red)} intentId={null} repairs={{ made: 0, most: 2, over: null }} onChanged={vi.fn(async () => undefined)} />);
    expect(screen.queryByText(/^Mended/)).toBeNull();
    unmount();
    expect(within(say(1, null)).getByText("Mended 1 of at most 2 times since you last had a word on it.")).toBeInTheDocument();
    expect(screen.queryByText(/No other pull request is proposed/)).toBeNull();
  });

  test("and why it is mended no further", () => {
    const { panel } = show({ status: "failed" }, null, { made: 2, most: 2, over: "3 pull requests were opened for it since its owner last had a word on it, and none of them has passed its checks" });
    expect(within(panel).getByText(/^No other pull request is proposed until you send the work back: 3 pull requests were opened .* passed its checks\.$/)).toBeInTheDocument();
  });
});
