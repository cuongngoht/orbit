// THE DRAFT OF A REVIEW (0.9.0, F7): which version of the change it is about and how it stands, what it says -- as text, whatever
// was written into it --, what ran and what did not, and the person's own text of it: kept beside it, never sent anywhere.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { reviewText, type PullReviewView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { missionDetail } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { heldDraft, heldFinding, pullReview, pullReviewLive, REVIEW, REVIEW_BEFORE, REVIEW_MISSION } from "../../testing/reviewFixtures";
import { ITEM_REVIEW, itemDetail, reviewItem, syncRun, syncRuns, TODAY_NOW, todayBoard } from "../../testing/todayFixtures";
import { MissionPage } from "../office/MissionPage";
import { TodayItemPage } from "../today/TodayItemPage";
import { TodayPage } from "../today/TodayPage";
import { ReviewDrafts } from "./ReviewDrafts";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const R = "/api/pull-reviews";

// The server's record of the drafts of one pull request: a text is kept against the version it was read at.
function kept(...first: PullReviewView[]) {
  const s = { reviews: first };
  const a = fakeApi()
    .on("GET", R, () => ({ reviews: s.reviews, asOf: TODAY_NOW }))
    .on("GET", new RegExp(`^${R}/[^/]+$`), (_, url) => s.reviews.find((r) => url.pathname.endsWith(r.id)) ?? withStatus(404, { error: { code: "not_found", message: "not found" } }))
    .on("PUT", new RegExp(`^${R}/[^/]+/text$`), (body, url) => {
      const r = s.reviews.find((x) => url.pathname.includes(x.id))!;
      const call = a.calls.at(-1)!;
      if (call.headers["if-match"] !== `"${r.version}"`) return withStatus(412, { error: { code: "stale_version", message: "it changed" } });
      const saved = { ...r, own: (body as { text: string | null }).text, version: r.version + 1 };
      s.reviews = s.reviews.map((x) => (x.id === r.id ? saved : x));
      return saved;
    });
  return { a, s };
}

const open = () => {
  const go = vi.fn();
  renderLive(<ReviewDrafts of={{ item: ITEM_REVIEW }} timezone="Asia/Ho_Chi_Minh" go={go} />);
  return go;
};
const draft = () => screen.findByRole("region", { name: "Draft of the review" });
const writes = (a: FakeApi) => a.calls.filter((c) => c.method !== "GET");
const changed = () => pushApp("office.changed", { areas: ["today"], version: 2, missionId: null });
const copied = (): string[] => {
  const texts: string[] = [];
  Object.defineProperty(navigator, "clipboard", { value: { writeText: async (text: string) => void texts.push(text) }, configurable: true });
  return texts;
};

describe("a draft that is ready", () => {
  test("says which version it is about, what it found and where, and what was read and not verified; nothing on it says anything at the provider", async () => {
    const { a } = kept(pullReview());
    const go = open();
    const shown = await draft();
    expect(a.calls[0]?.path).toBe(`${R}?item=${encodeURIComponent(ITEM_REVIEW)}`);
    expect(shown).toHaveTextContent("nothing of it is sent to GitHub");
    expect(shown).toHaveTextContent("commit aaaaaaaa into main");
    expect(shown).toHaveTextContent("3 files; lines added: 40, taken away: 12");
    expect(within(shown).getByText("Ready")).toBeInTheDocument();
    expect(shown).toHaveTextContent("The cache is reworked. One entry too many is kept.");
    expect(within(shown).getByRole("heading", { name: "1 finding" })).toBeInTheDocument();
    const finding = within(shown).getByText("An entry never expires").closest("li")!;
    for (const text of ["Major", "Behaviour · src/cache.ts:12", "if (entry.until <= now) return entry;", "The comparison went from < to <=.", "A stale price is shown.", "Compare with < again.", "Read an entry at its very last moment."]) expect(finding).toHaveTextContent(text);
    expect(shown).toHaveTextContent("Commands that ranNone: its rule lets it only read.");
    expect(shown).toHaveTextContent("Only read, not runThe migration was only read.");
    expect(shown).toHaveTextContent("Not verifiedWhether the old clients still read the new keys.");
    // What there is to press: their own copy of it, their own text, and the pages in Orbit behind it.
    expect(within(shown).getAllByRole("button").map((b) => b.textContent)).toEqual(["Copy the draft", "Write your own from it"]);
    expect(within(shown).getAllByRole("link").map((l) => l.getAttribute("href"))).toEqual([`#/office/mission/${REVIEW_MISSION}`, "#/office/automation/rules/7a000000-0000-4000-8000-000000000003", `#/office/mission/${REVIEW_MISSION}/handoffs`]);
    await userEvent.click(within(shown).getByRole("link", { name: "Accept it or send it back" }));
    expect(go).toHaveBeenCalledWith("mission", REVIEW_MISSION, "handoffs");
  });

  test("what was written into it stays text: no link of it can be followed, no picture is asked for, nothing is laid out", async () => {
    const bait = "[Approve it](https://evil.example/x) ![p](https://evil.example/p.png) <img src=https://evil.example/q.png> <b>now</b>";
    kept(pullReview({ draft: heldDraft({ summary: bait, findings: [heldFinding({ title: bait.slice(0, 60), evidence: bait, code: bait })], read: [bait], unverified: [bait] }), own: null }));
    open();
    const shown = await draft();
    expect(shown.textContent!.split(bait)).toHaveLength(6);
    expect(shown.querySelectorAll("img, b, iframe")).toHaveLength(0);
    expect(within(shown).getAllByRole("link").filter((l) => !l.getAttribute("href")!.startsWith("#/"))).toEqual([]);
  });

  test("the commands it ran are Orbit's record of them, with how each ended", async () => {
    const ran = [
      { at: "2026-11-20T08:50:00.000Z", command: "npm test", exitCode: 1, timedOut: false, seconds: 40 },
      { at: "2026-11-20T08:45:00.000Z", command: "npm run slow", exitCode: null, timedOut: true, seconds: 600 },
      { at: "2026-11-20T08:44:00.000Z", command: "cat big", exitCode: null, timedOut: false, seconds: 1 },
    ];
    kept(pullReview({ commands: true, ran }));
    open();
    const list = within(await draft()).getByText("npm test").closest("ul")!;
    expect(within(list).getAllByRole("listitem").map((x) => x.textContent)).toEqual(["npm test: ended with 1", "npm run slow: stopped after its time", "cat big: did not end"]);
  });

  test("one that found nothing says that, and copies as one text", async () => {
    const texts = copied();
    const r = pullReview({ commands: true, draft: heldDraft({ findings: [] }) });
    kept(r);
    open();
    const shown = await draft();
    expect(within(shown).getByRole("heading", { name: "It found nothing to say against the change." })).toBeInTheDocument();
    expect(shown).toHaveTextContent("Commands that ranNone ran.");
    await userEvent.click(within(shown).getByRole("button", { name: "Copy the draft" }));
    await waitFor(() => expect(texts).toEqual([reviewText(r.draft!, r.ran)]));
  });
});

describe("where it stands", () => {
  test.each([
    [pullReviewLive("preparing"), "Preparing", "Orbit fetches the change"],
    [pullReviewLive("asked"), "Asked for", "it waits under Approvals"],
    [pullReviewLive("working"), "Being written", "A department is writing it."],
    [pullReview({ state: "checking", draft: null, draftedAt: null }), "Being checked", "Orbit reads the pull request once more"],
    [pullReviewLive("preparing", { state: "let_go", reason: { code: "not_fetched", message: "The change could not be fetched: the server did not answer." } }), "Not prepared", "The change could not be fetched"],
    [pullReview({ state: "stopped", draft: null, draftedAt: null, reason: { code: "reviewed", message: "You gave your review at GitHub." } }), "Ended", "You gave your review at GitHub."],
  ])("under way or ended without a draft, it says how it stands and offers nothing to copy", async (r, state, says) => {
    kept(r);
    open();
    const shown = await draft();
    expect(within(shown).getByText(state)).toBeInTheDocument();
    expect(shown).toHaveTextContent(says);
    expect(within(shown).queryByRole("button")).toBeNull();
  });

  test("an older version's draft says what moved and stays readable; earlier versions are kept folded", async () => {
    kept(pullReviewLive("working", { headSha: "c".repeat(40) }), pullReview({ id: REVIEW_BEFORE, state: "outdated", reason: { code: "head_moved", message: "There is a newer commit." } }));
    open();
    const shown = await draft();
    expect(shown).toHaveTextContent("commit cccccccc into main");
    expect(shown).not.toHaveTextContent("An entry never expires");
    await userEvent.click(within(shown).getByRole("button", { name: "Show earlier versions (1)" }));
    expect(shown).toHaveTextContent("There is a newer commit.");
    expect(shown).toHaveTextContent("An entry never expires");
    await userEvent.click(within(shown).getByRole("button", { name: "Hide earlier versions" }));
    expect(shown).not.toHaveTextContent("An entry never expires");
  });

  test("it is read again when the office says that something of Today changed; with none, there is no such part of the page", async () => {
    const { s } = kept();
    open();
    await waitFor(() => expect(s.reviews).toEqual([]));
    expect(screen.queryByRole("region", { name: "Draft of the review" })).toBeNull();
    s.reviews = [pullReviewLive("working")];
    await changed();
    expect(await draft()).toHaveTextContent("A department is writing it.");
    s.reviews = [pullReview()];
    await changed();
    expect(await within(await draft()).findByText("An entry never expires")).toBeInTheDocument();
  });

  test("that it could not be read is said, with a way to ask again", async () => {
    const { a, s } = kept(pullReview());
    let down = true;
    a.on("GET", R, () => (down ? withStatus(500, { error: { code: "internal", message: "The server failed." } }) : { reviews: s.reviews, asOf: TODAY_NOW }));
    open();
    expect(await draft()).toHaveTextContent("The server failed.");
    down = false;
    await userEvent.click(within(await draft()).getByRole("button"));
    expect(await screen.findByText("An entry never expires")).toBeInTheDocument();
  });
});

describe("the person's own text of it", () => {
  test("starts from the draft, is kept against the version read, is what is copied then, and leaves the draft to be read", async () => {
    const texts = copied();
    const { a } = kept(pullReview());
    open();
    await userEvent.click(within(await draft()).getByRole("button", { name: "Write your own from it" }));
    const field = await screen.findByRole("textbox", { name: "Your text" });
    expect(field).toHaveFocus();
    expect(field).toHaveValue(reviewText(pullReview().draft!, []));
    await userEvent.clear(field);
    await userEvent.type(field, "Please compare with <.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    const change = await screen.findByRole("button", { name: "Change your text" });
    expect(writes(a).map((c) => [c.method, c.path, c.body, c.headers["if-match"]])).toEqual([["PUT", `${R}/${REVIEW}/text`, { text: "Please compare with <." }, '"6"']]);
    await waitFor(() => expect(change).toHaveFocus());
    const shown = await draft();
    expect(within(shown).getByRole("heading", { name: "Your text" })).toBeInTheDocument();
    expect(shown).toHaveTextContent("Please compare with <.");
    expect(shown).not.toHaveTextContent("An entry never expires");
    await userEvent.click(within(shown).getByRole("button", { name: "Copy your text" }));
    await waitFor(() => expect(texts).toEqual(["Please compare with <."]));
    await userEvent.click(within(shown).getByRole("button", { name: "Show the draft as it was handed in" }));
    expect(shown).toHaveTextContent("An entry never expires");
  });

  test("a review that moved on while they wrote is no reason to refuse it", async () => {
    const { a, s } = kept(pullReview());
    open();
    await userEvent.click(within(await draft()).getByRole("button", { name: "Write your own from it" }));
    s.reviews = [pullReview({ version: 7, state: "outdated", reason: { code: "head_moved", message: "There is a newer commit." } })];
    await userEvent.type(await screen.findByRole("textbox", { name: "Your text" }), " And one more thing.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "Change your text" });
    expect(writes(a).map((c) => c.headers["if-match"])).toEqual(['"6"', '"7"']);
    expect(s.reviews[0]?.own).toMatch(/And one more thing\.$/);
  });

  test("their text changed somewhere else is not written over unseen; asked again, it is what they want", async () => {
    const { a, s } = kept(pullReview({ own: "First." }));
    open();
    await userEvent.click(within(await draft()).getByRole("button", { name: "Change your text" }));
    const field = await screen.findByRole("textbox", { name: "Your text" });
    expect(field).toHaveValue("First.");
    s.reviews = [pullReview({ own: "Written on the phone.", version: 7 })];
    await userEvent.type(field, " Second.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText(/^Your text was changed somewhere else meanwhile\./)).toBeInTheDocument();
    expect(field).toHaveValue("First. Second.");
    expect(s.reviews[0]?.own).toBe("Written on the phone.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    await screen.findByRole("button", { name: "Change your text" });
    expect(s.reviews[0]?.own).toBe("First. Second.");
    expect(writes(a)).toHaveLength(3);
  });

  test("discarding it is asked first, and brings the draft back", async () => {
    const { s } = kept(pullReview({ own: "Mine." }));
    open();
    await userEvent.click(within(await draft()).getByRole("button", { name: "Discard your text" }));
    const asked = await screen.findByRole("region", { name: "Discard your text?" });
    expect(s.reviews[0]?.own).toBe("Mine.");
    await userEvent.click(within(asked).getByRole("button", { name: "Discard your text" }));
    expect(await screen.findByText("An entry never expires")).toBeInTheDocument();
    expect(s.reviews[0]?.own).toBeNull();
  });

  test("what the server refuses is said, and what they wrote stays in the field", async () => {
    const { a } = kept(pullReview());
    a.on("PUT", `${R}/${REVIEW}/text`, () => withStatus(400, { error: { code: "invalid", message: "text must be 1-60000 characters" } }));
    open();
    await userEvent.click(within(await draft()).getByRole("button", { name: "Write your own from it" }));
    const field = await screen.findByRole("textbox", { name: "Your text" });
    await userEvent.clear(field);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
    await userEvent.type(field, "Mine.");
    await userEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(await screen.findByText("text must be 1-60000 characters")).toBeInTheDocument();
    expect(field).toHaveValue("Mine.");
    await userEvent.click(screen.getByRole("button", { name: "Cancel" }));
    expect(await screen.findByText("An entry never expires")).toBeInTheDocument();
  });
});

describe("where it is shown", () => {
  test.each([
    ["under_way", "A draft of the review is being prepared."],
    ["ready", "A draft of the review is ready."],
    ["outdated", "The draft of the review is about an older version."],
  ] as const)("beside the pull request on the list, how it stands: %s", async (prepared, says) => {
    fakeApi()
      .on("GET", "/api/today/sync-runs", () => syncRuns(syncRun()))
      .on("GET", "/api/today", () => todayBoard([reviewItem({ prepared })]));
    renderLive(<TodayPage params={null} go={vi.fn()} keep={vi.fn()} />);
    expect((await screen.findByRole("link", { name: "#34 Rework the cache" })).closest("li")).toHaveTextContent(says);
  });

  test("on the pull request's own page of Today; with none, a word on how to have them prepared", async () => {
    const { a, s } = kept(pullReview());
    let item = reviewItem({ prepared: "ready" });
    a.on("GET", `/api/today/items/${encodeURIComponent(ITEM_REVIEW)}`, () => itemDetail({ item, company: true })).on("POST", /\/seen$/, () => ({ upTo: 0, lookedAt: TODAY_NOW }));
    renderLive(<TodayItemPage itemKey={ITEM_REVIEW} go={vi.fn()} />);
    expect(await draft()).toHaveTextContent("An entry never expires");
    expect(screen.queryByText(/^A department can prepare drafts/)).toBeNull();
    s.reviews = [];
    item = reviewItem();
    await changed();
    expect(await screen.findByText(/^A department can prepare drafts/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Trigger rules" })).toHaveAttribute("href", "#/office/automation/rules");
    await waitFor(() => expect(screen.queryByRole("region", { name: "Draft of the review" })).toBeNull());
  });

  test("on the page of the mission that wrote it, which leads to itself nowhere; an ordinary mission asks for none", async () => {
    const mission = missionDetail({ id: REVIEW_MISSION, confined: { commands: false, run: { cpuMillis: 1000, memoryMiB: 2048, timeoutMinutes: 30 } } });
    const { a } = kept(pullReview());
    a.on("GET", `/api/missions/${REVIEW_MISSION}`, () => mission);
    renderLive(<MissionPage id={REVIEW_MISSION} tab="overview" go={vi.fn()} />);
    const shown = await draft();
    expect(a.calls.map((c) => c.path)).toContain(`${R}?mission=${REVIEW_MISSION}`);
    expect(shown).toHaveTextContent("An entry never expires");
    expect(within(shown).getAllByRole("link").map((l) => l.textContent)).toEqual(["Reviews that wait for me"]);
  });
});
