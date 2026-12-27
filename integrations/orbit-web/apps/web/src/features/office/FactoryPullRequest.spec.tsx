// WHERE A WORK ORDER'S PULL REQUEST STANDS (0.9.0, ADR 0067 F8): every state of it in words, its address only where its
// provider's own is, and of what may be done about it only what the server lets a person do -- what writes nothing at once,
// what may write once they were told what it would do.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FactoryPullRequestReview } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { INTENT_ID, PROPOSAL_ID, PULL_APPROVAL_ID, factoryOrder, pullRequest } from "../../testing/factoryFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderUi } from "../../testing/render";
import { FactoryPullRequest } from "./FactoryPullRequest";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const show = (over: Partial<FactoryPullRequestReview> = {}) => {
  const onChanged = vi.fn(async () => undefined);
  renderUi(<FactoryPullRequest review={pullRequest(over)} onChanged={onChanged} />);
  return { onChanged, panel: screen.getByRole("region", { name: "Pull request" }) };
};
const SENT = { approvalId: PULL_APPROVAL_ID, intentId: INTENT_ID };

describe("a work order's pull request", () => {
  test.each<[string, Partial<FactoryPullRequestReview>, string, RegExp]>([
    ["none asked for", { status: "not_applicable", may: [], target: null }, "None asked for", /nothing of it goes to a repository's provider/],
    ["none proposed", { status: "not_opened", may: [], target: null, title: null }, "Not proposed yet", /proposes one once the change is verified/],
    ["one that waits", {}, "Waits for you", /Nothing of it is sent before that/],
    ["its branch is next", { ...SENT, status: "opening" }, "Being opened", /makes its branch, reads it back, and then opens it/],
    ["its branch is there", { ...SENT, status: "opening", branchOut: true }, "Being opened", /Its branch is in the repository/],
    ["opened", { ...SENT, status: "opened", state: "open", may: [] }, "Open", /opened it at the commit that was verified/],
    ["merged", { ...SENT, status: "opened", state: "merged", may: [] }, "Merged", /It was merged/],
    ["closed", { ...SENT, status: "opened", state: "closed", may: [] }, "Closed", /closed without being merged/],
    ["nobody knows yet", { ...SENT, status: "unknown", may: ["look"] }, "Not known yet", /does not send it a second time by itself/],
    ["a person's to say", { ...SENT, status: "needs_you", may: ["look", "again", "stop"] }, "Needs you", /Say whether it goes on/],
    ["of an earlier state", { status: "outdated", may: [] }, "Out of date", /earlier state of the work/],
    ["not opened", { status: "failed", may: ["propose"] }, "Not opened", /does not try again by itself/],
  ])("says where it stands: %s", (_, over, badge, says) => {
    const { panel } = show(over);
    expect(within(panel).getByText(badge)).toBeInTheDocument();
    expect(within(panel).getByText(says)).toBeInTheDocument();
  });

  test("names it whole: what it is called, where it goes, its commit, why it stands there, and when Orbit Web goes on", () => {
    const { panel } = show({ ...SENT, status: "opening", draft: true, automatic: true, reason: "GitHub asks to be left alone for a while.", nextAt: "2026-12-18T09:00:00.000Z" });
    for (const said of ["Totals agree", "Draft", "acme/tools · orbit/totals onto main", "1234567890ab · tree d72997759474 · on abcdef123456", "GitHub asks to be left alone for a while."]) expect(within(panel).getByText(said)).toBeInTheDocument();
    expect(within(panel).getByText(/It went without your approval/)).toBeInTheDocument();
    expect(within(panel).getByText(/^Orbit Web goes on with it at /)).toBeInTheDocument();
  });

  test("one that waits leads to its approval, where it is decided", () => {
    const { panel } = show();
    expect(within(panel).getByRole("link", { name: "Open its approval" })).toHaveAttribute("href", `#/governance/approvals/${PULL_APPROVAL_ID}`);
  });

  test("its address is a link only at its provider's own, by the label that provider gives it; the ones it replaced are named", () => {
    const { panel } = show({
      ...SENT,
      status: "opened",
      state: "open",
      number: 99,
      url: "https://github.com/acme/tools/pull/99",
      may: [],
      earlier: [{ number: 97, url: "https://github.com/acme/tools/pull/97", state: "closed" }],
    });
    const link = within(panel).getByRole("link", { name: "Open #99 in GitHub" });
    expect(link).toHaveAttribute("href", "https://github.com/acme/tools/pull/99");
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer");
    expect(within(panel).getByRole("link", { name: "#97" })).toHaveAttribute("href", "https://github.com/acme/tools/pull/97");
    expect(panel).toHaveTextContent("Others of this work#97 (closed)");
  });

  test.each([
    ["Azure DevOps", "https://dev.azure.com/Fabrikam/Fiber/_git/Web/pullrequest/45", "Open !45 in Azure DevOps"],
    ["somewhere else", "https://github.com.evil.example/acme/tools/pull/45", null],
    ["no web address", "javascript:alert(1)", null],
  ])("an address at %s", (_, url, name) => {
    const { panel } = show({ ...SENT, status: "opened", state: "open", number: 45, url, may: [] });
    if (name === null) expect(within(panel).queryByRole("link")).toBeNull();
    else expect(within(panel).getByRole("link", { name })).toHaveAttribute("href", url);
  });

  test("one that is open is read with what checks it, and is asked about there", () => {
    const { panel } = show({ ...SENT, status: "opened", state: "open", number: 9, url: "https://github.com/acme/tools/pull/9", may: ["look"] });
    expect(within(panel).queryByRole("button")).toBeNull();
  });

  test("only what the server lets a person do is offered", () => {
    const { panel } = show({ ...SENT, status: "opened", state: "open", number: 9, url: "https://github.com/acme/tools/pull/9", may: [] });
    expect(within(panel).queryByRole("button")).toBeNull();
  });

  test("looking there writes nothing, so it is done at once: what was found is said, and the work order is read again", async () => {
    const api = fakeApi().on("POST", `/api/factory/intents/${INTENT_ID}/reconcile`, () => ({ order: factoryOrder(), said: "Nothing of it is on acme/tools." }));
    const { panel, onChanged } = show({ ...SENT, status: "needs_you", may: ["look", "again", "stop"] });
    await userEvent.click(within(panel).getByRole("button", { name: "Look there now" }));
    await waitFor(() => expect(within(panel).getByRole("status")).toHaveTextContent("Nothing of it is on acme/tools."));
    expect(onChanged).toHaveBeenCalledTimes(1);
    expect(api.calls).toHaveLength(1);
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  test("going on with it says what it would make, and is done once they say so again", async () => {
    const api = fakeApi().on("POST", `/api/factory/intents/${INTENT_ID}/decision`, () => ({ order: factoryOrder(), said: null }));
    const { panel, onChanged } = show({ ...SENT, status: "needs_you", may: ["look", "again", "stop"] });
    await userEvent.click(within(panel).getByRole("button", { name: "Go on with it…" }));
    const ask = await screen.findByRole("alertdialog", { name: "Go on with it?" });
    expect(ask).toHaveTextContent("Orbit Web looks at acme/tools first. What is missing it then makes: the branch orbit/totals, and the pull request.");
    await userEvent.click(within(ask).getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    expect(api.calls).toHaveLength(0);

    await userEvent.click(within(panel).getByRole("button", { name: "Go on with it…" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Go on" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(api.calls.map((c) => c.body)).toEqual([{ decision: "again" }]);
  });

  test("leaving it, and calling it off with a reason or without one, send nothing more and say so first", async () => {
    const api = fakeApi()
      .on("POST", `/api/factory/intents/${INTENT_ID}/decision`, () => ({ order: factoryOrder(), said: null }))
      .on("POST", `/api/factory/proposals/${PROPOSAL_ID}/cancel`, () => ({ order: factoryOrder(), said: null }));
    const { panel } = show({ ...SENT, status: "unknown", may: ["stop", "cancel"] });
    await userEvent.click(within(panel).getByRole("button", { name: "Leave it…" }));
    const leave = await screen.findByRole("alertdialog", { name: "Leave it as it is?" });
    expect(leave).toHaveTextContent("does nothing more about it");
    await userEvent.click(within(leave).getByRole("button", { name: "Leave it" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());

    for (const why of ["", "Another way was chosen"]) {
      await userEvent.click(within(panel).getByRole("button", { name: "Call it off…" }));
      const off = await screen.findByRole("alertdialog", { name: "Call it off?" });
      if (why !== "") await userEvent.type(within(off).getByRole("textbox", { name: "Why (optional)" }), why);
      await userEvent.click(within(off).getByRole("button", { name: "Call it off" }));
      await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    }
    expect(api.calls.map((c) => [c.path.split("/").at(-1), c.body])).toEqual([
      ["decision", { decision: "stop" }],
      ["cancel", {}],
      ["cancel", { reason: "Another way was chosen" }],
    ]);
  });

  test("one that came to nothing is put before its owner again", async () => {
    const api = fakeApi().on("POST", `/api/factory/proposals/${PROPOSAL_ID}/again`, () => ({ order: factoryOrder(), said: null }));
    const { panel, onChanged } = show({ status: "failed", reason: "The policy does not let it.", may: ["propose"] });
    await userEvent.click(within(panel).getByRole("button", { name: "Put it before me again" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(api.calls).toHaveLength(1);
  });

  test("a refusal is said where it was asked, and nothing else is claimed", async () => {
    fakeApi().on("POST", `/api/factory/proposals/${PROPOSAL_ID}/cancel`, () => withStatus(409, { error: { code: "already_open", message: "It is open already: close it at its provider." } }));
    const { panel, onChanged } = show();
    await userEvent.click(within(panel).getByRole("button", { name: "Call it off…" }));
    const off = await screen.findByRole("alertdialog");
    await userEvent.click(within(off).getByRole("button", { name: "Call it off" }));
    expect(await within(off).findByText("It is open already: close it at its provider.")).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });
});
