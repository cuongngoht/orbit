// What the Software Factory did for one work order, and what it delivers: only what was written down. Which stage its work went
// through and which it never did, who recorded each finding, what was run on which commit, and what stands still and why.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FactoryOrderView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import type { Resource } from "../../hooks/useResource";
import { rememberSession } from "../../services/account";
import { INTENT_ID, ORDER_ID, PULL_APPROVAL_ID, deliveryReview, factoryCheckpoint, factoryEffect, factoryEvidence, factoryOrder, factoryReceipt, openedPull, pullRequest } from "../../testing/factoryFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { MISSION_ID } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { FactoryMissionDeliveryReview } from "./FactoryDeliveryReviewCard";
import { FactoryOrderTimeline, stagesOf } from "./FactoryOrderTimeline";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const FAILED = withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } });

describe("how far a work order is", () => {
  const at = (stage: FactoryOrderView["stage"], over: Partial<FactoryOrderView> = {}) => Object.fromEntries(stagesOf(factoryOrder({ stage, ...over })).map((x) => [x.stage, x.state]));

  test("all eleven stages, each by what was written down of it", () => {
    const stages = at("VERIFICATION", { checkpoints: [factoryCheckpoint({ stage: "IMPLEMENTATION" })] });
    expect(Object.keys(stages)).toHaveLength(11);
    expect(stages).toMatchObject({ INTAKE: "done", IMPLEMENTATION: "done", VERIFICATION: "under_way", CANDIDATE: "not_yet", RELEASE: "left_out", POST_RELEASE_VERIFICATION: "left_out" });
  });

  // (0.8.2 called "6. Repair" done as soon as the work was past it.)
  test("a repair nobody made is none that was done", () => {
    expect(at("CANDIDATE").BOUNDED_REPAIR).toBe("not_needed");
    expect(at("CANDIDATE", { checkpoints: [factoryCheckpoint({ stage: "BOUNDED_REPAIR" })] }).BOUNDED_REPAIR).toBe("done");
    expect(at("VERIFICATION").BOUNDED_REPAIR).toBe("not_yet");
  });

  test.each([
    ["it waits for something", { state: "BLOCKED" }, "waits"],
    ["its last checkpoint says what it waits for", { checkpoints: [factoryCheckpoint({ stage: "PR_AND_CI", waitingReason: "the freeze ends" })] }, "waits"],
    ["it failed", { state: "FAILED" }, "failed"],
    ["it was called off", { state: "CANCELLED" }, "ended"],
    ["it was accepted", { state: "ACCEPTED" }, "done"],
  ])("where it stands, where %s", (_, over, is) => {
    expect(at("PR_AND_CI", over).PR_AND_CI).toBe(is);
  });
});

describe("what the Software Factory did", () => {
  const open = (order: FactoryOrderView) => {
    let now = order;
    const a = fakeApi().on("GET", /^\/api\/factory\/orders/, () => [now]);
    renderLive(<FactoryOrderTimeline missionId={MISSION_ID} />);
    return { a, becomes: (next: FactoryOrderView) => (now = next) };
  };
  const heading = () => screen.findByRole("heading", { name: "What the Software Factory did" });

  test("its stages without a percentage, what it runs on, the tree of its candidate, and only that mission's order asked for", async () => {
    const { a } = open(factoryOrder({ checkpoints: [factoryCheckpoint({ stage: "PR_AND_CI" })] }));
    await heading();
    expect(within(screen.getByRole("list", { name: "The stages of this work order" })).getAllByRole("listitem")).toHaveLength(11);
    expect(screen.getByText("8. Pull request and checks")).toBeInTheDocument();
    expect(screen.getByText("Last finished: The totals are summed once")).toBeInTheDocument();
    expect(screen.queryByText(/%/)).toBeNull();
    expect(screen.getByText("Target: PR & CI Verified")).toBeInTheDocument();
    expect(screen.getByText("Claude Code")).toBeInTheDocument();
    // (What a tree is called: it is the candidate's; whether it was verified is said by its receipts.)
    expect(screen.getAllByText("Candidate tree").length).toBeGreaterThan(0);
    expect(screen.queryByText("Verified tree")).toBeNull();
    expect(a.calls.filter((c) => c.path.startsWith("/api/factory/orders")).every((c) => c.path === `/api/factory/orders?mission=${MISSION_ID}`)).toBe(true);
  });

  test("who recorded each finding, of which revision, and how sure it is", async () => {
    open(
      factoryOrder({
        evidence: [
          factoryEvidence(),
          factoryEvidence({ id: "ev-2", classification: "VERIFIED", sourceKind: "control_plane.sandbox_verification", recordedBy: "system:factory-verifier", summary: "435 tests passed" }),
          factoryEvidence({ id: "ev-3", classification: "BLOCKED", sourceKind: "a.word.nobody.knows", recordedBy: "owner:5d0b3f3e-0000-4000-8000-000000000000", summary: "The freeze is on" }),
        ],
      }),
    );
    const found = await screen.findByRole("table", { name: "What was found" });
    expect(within(found).getByRole("row", { name: /^Seen How the code is laid out Two packages; the totals are summed in both\. The engineer 1234567890ab/ })).toBeInTheDocument();
    expect(within(found).getByRole("row", { name: /^Verified Verification here 435 tests passed Orbit Web's verifier/ })).toBeInTheDocument();
    // (A kind this page has no words for is shown as it was written, and an account's id is nothing to read.)
    expect(within(found).getByRole("row", { name: /^Holds it up a\.word\.nobody\.knows The freeze is on You / })).toBeInTheDocument();
    expect(within(found).queryByText(/5d0b3f3e/)).toBeNull();
  });

  test("a long list of findings says how many there are, and shows them all when asked", async () => {
    open(factoryOrder({ evidence: Array.from({ length: 30 }, (_, i) => factoryEvidence({ id: `ev-${i}`, summary: `Finding ${i}` })) }));
    const found = await screen.findByRole("table", { name: "What was found" });
    expect(within(found).getAllByRole("row")).toHaveLength(13);
    await userEvent.click(screen.getByRole("button", { name: "Show all 30" }));
    expect(within(found).getAllByRole("row")).toHaveLength(31);
    await userEvent.click(screen.getByRole("button", { name: "Show the newest 12" }));
    expect(within(found).getAllByRole("row")).toHaveLength(13);
  });

  test("each independent verification, and one that does not count any more as that", async () => {
    open(factoryOrder({ verificationReceipts: [factoryReceipt(), factoryReceipt({ id: "vr-0", criterionKey: "AC-2", verdict: "INVALIDATED", failedCount: 1 })] }));
    const table = await screen.findByRole("table", { name: "Independent verifications" });
    expect(within(table).getByRole("row", { name: "AC-1 tools-suite@1.0.0 d72997759474 12 passed, 0 failed, 1 skipped Passed" })).toBeInTheDocument();
    expect(within(table).getByRole("row", { name: /AC-2 .* Does not count any more$/ })).toBeInTheDocument();
    // A table wider than its page is scrolled by the keyboard too.
    const scrolls = screen.getByRole("region", { name: "Independent verifications" });
    await userEvent.tab();
    while (document.activeElement !== scrolls && document.activeElement !== document.body) await userEvent.tab();
    expect(scrolls).toHaveFocus();
  });

  test("what nobody knows the outcome of is said, and looked up again", async () => {
    const { a } = open(factoryOrder({ actions: [factoryEffect({ intentId: INTENT_ID })] }));
    a.on("POST", `/api/factory/intents/${INTENT_ID}/reconcile`, () => ({ action: "WAIT", intentState: "unknown", proposalState: "reconciling" }));
    await userEvent.click(await screen.findByRole("button", { name: /^Look again/ }));
    await waitFor(() => expect(a.calls.some((c) => c.method === "POST" && c.path === `/api/factory/intents/${INTENT_ID}/reconcile`)).toBe(true));
  });

  // ---- what stands still -------------------------------------------------------------------------------------------------------

  test("why it waits is said once: not again where its pull request says it", async () => {
    const { becomes } = open(factoryOrder({ state: "BLOCKED", checkpoints: [factoryCheckpoint({ stage: "PR_AND_CI", waitingReason: "the freeze ends" })] }));
    expect(await screen.findByText("It waits: the freeze ends")).toBeInTheDocument();
    becomes(factoryOrder({ state: "BLOCKED", checkpoints: [factoryCheckpoint({ stage: "PR_AND_CI", waitingReason: "waits for approval", pendingDecisionKey: PULL_APPROVAL_ID })] }));
    renderLive(<FactoryOrderTimeline missionId={MISSION_ID} />);
    await waitFor(() => expect(screen.getAllByRole("heading", { name: "What the Software Factory did" })).toHaveLength(2));
    expect(screen.queryByText("It waits: waits for approval")).toBeNull();
  });

  test("one that failed says so, and not what it waited for before", async () => {
    open(factoryOrder({ state: "FAILED", checkpoints: [factoryCheckpoint({ waitingReason: "the freeze ends" })] }));
    expect(await screen.findByText("It failed.")).toBeInTheDocument();
    expect(screen.queryByText(/: the freeze ends/)).toBeNull();
  });

  test.each(["ACCEPTED", "CANCELLED", "FAILED", "DELIVERED"])("%s: no attempt comes after it, and no AI is chosen for one", async (state) => {
    open(factoryOrder({ state }));
    await heading();
    expect(screen.queryByRole("button", { name: "Another AI for its next attempt…" })).toBeNull();
  });

  // (0.8.2 sent fields the server did not know: the note was lost and another AI was never chosen for sure.)
  test("another AI for its next attempt: exactly that is asked, and said", async () => {
    const { a } = open(factoryOrder({ checkpoints: [factoryCheckpoint()] }));
    a.on("POST", `/api/factory/orders/${ORDER_ID}/select-runtime`, () => ({}));
    const another = await screen.findByRole("button", { name: "Another AI for its next attempt…" });
    await userEvent.click(another);
    const choice = screen.getByRole("combobox", { name: "Its next attempt runs on" });
    // (Not the one it runs on now.)
    expect(choice).toHaveValue("codex");
    await userEvent.selectOptions(choice, "agy");
    await userEvent.click(screen.getByRole("button", { name: "Use it" }));
    expect(await screen.findByText("Its next attempt runs on Google Antigravity.")).toBeInTheDocument();
    expect(a.calls.find((c) => c.method === "POST")?.body).toEqual({ mode: "FIXED", preferredRuntime: "agy" });
    await waitFor(() => expect(another).toHaveFocus());
  });

  test("a choice that is refused stays open, and says why", async () => {
    const { a } = open(factoryOrder({ checkpoints: [factoryCheckpoint()] }));
    a.on("POST", `/api/factory/orders/${ORDER_ID}/select-runtime`, () => withStatus(409, { error: { code: "runtime_change_while_executing", message: "An attempt is under way." } }));
    await userEvent.click(await screen.findByRole("button", { name: "Another AI for its next attempt…" }));
    await userEvent.click(screen.getByRole("button", { name: "Use it" }));
    expect(await screen.findByText("An attempt is under way.")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Its next attempt runs on" })).toBeInTheDocument();
  });

  test("could not be read: said, and not shown as a mission the Factory did nothing for", async () => {
    fakeApi().on("GET", /^\/api\/factory\/orders/, () => FAILED);
    renderLive(<FactoryOrderTimeline missionId={MISSION_ID} />);
    expect(await screen.findByText("What the Software Factory did for this work could not be read: The database is restarting.")).toBeInTheDocument();
  });
});

describe("what it delivers", () => {
  const read = (over: Partial<Resource<FactoryOrderView | null>> = {}): Resource<FactoryOrderView | null> => ({ data: null, error: null, errorCode: null, refreshError: null, loading: false, current: true, loadedAt: null, reload: async () => undefined, set: () => undefined, ...over });
  const show = (order: FactoryOrderView) => renderLive(<FactoryMissionDeliveryReview order={read({ data: order })} />);

  test("what was verified, by which commands, against which criteria -- and its pull request where its own part says it stands", async () => {
    show(factoryOrder({ deliveryReview: deliveryReview({ pullRequest: openedPull() }) }));
    expect(await screen.findByRole("heading", { name: "What the Software Factory delivers" })).toBeInTheDocument();
    const verified = within(screen.getByRole("group", { name: "Verified here" }));
    expect(verified.getByText("435 passed, 0 failed, 0 skipped (2 signed receipts)")).toBeInTheDocument();
    expect(verified.getByText("AC-1")).toBeInTheDocument();
    expect(verified.getByText("AC-2")).toBeInTheDocument();
    const runs = within(verified.getByRole("list", { name: "What was run" })).getAllByRole("listitem");
    expect(runs).toHaveLength(2);
    expect(runs[0]).toHaveTextContent("$ npm run build (apps/api)");
    expect(runs[0]).toHaveTextContent("exit code 0, 0.9 s, digest of what it printed: aaaabbbbcccc");
    expect(runs[1]).toHaveTextContent("$ npm test (apps/api)");
    expect(runs[1]).toHaveTextContent("434 passed, 0 failed, 0 skipped, exit code 0, 2.4 s");
    const pull = within(screen.getByRole("region", { name: "Pull request" }));
    expect(pull.getByRole("link", { name: "Open #99 in GitHub" })).toHaveAttribute("href", "https://github.com/acme/tools/pull/99");
    expect(pull.getByText("acme/tools · orbit/totals onto main")).toBeInTheDocument();
    expect(verified.queryByText(/holds exactly this tree/)).toBeNull();
  });

  test("what Orbit Web sends is a commit of its own with the very tree that was verified, and that is said where the two are compared", async () => {
    const there = openedPull();
    const made = "77723eb328e9000000000000000000000000abcd";
    show(factoryOrder({ deliveryReview: deliveryReview({ pullRequest: { ...there, headCommit: made } }) }));
    expect(within(await screen.findByRole("group", { name: "Verified here" })).getByText("The commit of its pull request, 77723eb328e9, holds exactly this tree.")).toBeInTheDocument();
  });

  test("of a pull request of another change that is not said", async () => {
    show(factoryOrder({ deliveryReview: deliveryReview({ pullRequest: { ...openedPull(), headCommit: "77723eb328e9000000000000000000000000abcd", tree: "0".repeat(40) } }) }));
    expect(within(await screen.findByRole("group", { name: "Verified here" })).queryByText(/holds exactly this tree/)).toBeNull();
  });

  // (0.8.2 stopped at the eighth, without a word.)
  test("every command that was run is there, however many", async () => {
    const [check] = deliveryReview().testEvidence.checks;
    if (check === undefined) throw new Error("the fixture has checks");
    const checks = Array.from({ length: 11 }, (_, i) => ({ ...check, name: `suite-${i}` }));
    show(factoryOrder({ deliveryReview: deliveryReview({ testEvidence: { ...deliveryReview().testEvidence, checks } }) }));
    expect(within(await screen.findByRole("list", { name: "What was run" })).getAllByRole("listitem")).toHaveLength(11);
  });

  test("before anything was verified, that is what it says -- not zero of zero", async () => {
    const none = { ...deliveryReview().testEvidence, verdict: "PENDING" as const, passedCount: 0, receiptCount: 0, criteriaCovered: [], candidateRef: null, candidateCommit: null, candidateTree: null, suite: null, checks: [] };
    show(factoryOrder({ deliveryReview: deliveryReview({ testEvidence: none, pullRequest: pullRequest({ status: "not_opened", may: [] }) }) }));
    const verified = within(await screen.findByRole("group", { name: "Verified here" }));
    expect(verified.getByText("Nothing of it was verified here yet.")).toBeInTheDocument();
    expect(verified.queryByText(/0 passed/)).toBeNull();
    expect(verified.queryByRole("list")).toBeNull();
  });

  test("a mission of another kind has none of it; an order that could not be read is said to be that", () => {
    const { container, unmount } = renderLive(<FactoryMissionDeliveryReview order={read()} />);
    expect(container.querySelector("section, [role=region]")).toBeNull();
    unmount();
    renderLive(<FactoryMissionDeliveryReview order={read({ error: "The database is restarting." })} />);
    expect(screen.getByText("What the Software Factory did for this work could not be read: The database is restarting.")).toBeInTheDocument();
  });
});
