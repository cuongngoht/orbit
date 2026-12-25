import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DeskEntry, DeskFile, DeskKept, DeskKeptAsked, DeskKeptResult, DeskKeptTree, DeskTree } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { pushApp } from "../../testing/events";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { CSRF, authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { COALESCE_MS } from "../office/api";
import { DeskBrowser } from "./DeskBrowser";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const ID = "e2000000-0000-4000-8000-000000000002";
const entry = (over: Partial<DeskEntry>): DeskEntry => ({ name: "x", path: "x", type: "file", bytes: 10, files: 1, modifiedAt: "2026-11-23T01:00:00.000Z", target: null, ...over });
const tree = (dir: string, entries: DeskEntry[], over: Partial<DeskTree> = {}): DeskTree => ({
  employee: { id: ID, name: "Lan", employment: "active" },
  dir,
  deskVersion: 3,
  entries,
  truncated: false,
  bytes: entries.reduce((n, e) => n + e.bytes, 0),
  files: entries.reduce((n, e) => n + e.files, 0),
  storage: { deskQuotaMiB: 2048, cacheQuotaMiB: 1024, deskUsedMiB: 1536, cacheUsedMiB: 700, measuredAt: "2026-11-23T01:00:00.000Z" },
  clean: { allowed: true, why: null },
  asOf: "2026-11-23T01:00:00.000Z",
  ...over,
});
const KEPT_QUOTA = "a1000000-0000-4000-8000-000000000001";
const KEPT_MOVED = "a1000000-0000-4000-8000-000000000002";
const KEPT_UNREADABLE = "a1000000-0000-4000-8000-000000000003";
const keptTree = (over: Partial<DeskKeptTree> = {}): DeskKeptTree => ({
  assignmentId: KEPT_QUOTA,
  missionId: "m1000000-0000-4000-8000-000000000001",
  missionTitle: "Q3 notes",
  state: "kept",
  refusal: "quota",
  reason: "the desk's quota cannot hold it: 1.1 MiB is more than its 1 MiB",
  keptAt: "2026-11-23T00:30:00.000Z",
  deskVersion: 3,
  canPublish: true,
  lastError: null,
  version: 2,
  ...over,
});
const keptOf = (trees: DeskKeptTree[], employment = "active", asked: DeskKeptAsked | null = null): DeskKept => ({ employee: { id: ID, name: "Lan", employment }, kept: trees, asked, asOf: "2026-11-23T01:00:00.000Z" });
const MISSION = "m1000000-0000-4000-8000-000000000001";
const result = (assignmentId: string, state: DeskKeptResult["state"], over: Partial<DeskKeptResult> = {}): DeskKeptResult => ({ assignmentId, state, deskVersion: 3, digest: null, version: 3, ...over });
const KEPT_URL = `/api/employees/${ID}/desk/kept`;
const REGION = "Accepted work not on the desk";
const ROOT = [entry({ name: "reports", path: "reports", type: "dir", bytes: 3 * 1024 * 1024, files: 2 }), entry({ name: "toolbox", path: "toolbox", type: "dir", bytes: 900, files: 1 }), entry({ name: "data.bin", path: "data.bin", bytes: 4 }), entry({ name: "out", path: "out", type: "link", bytes: 0, files: 0, target: "/etc" })];
const REPORTS = [entry({ name: "q3.html", path: "reports/q3.html", bytes: 31 })];
const file = (over: Partial<DeskFile>): DeskFile => ({ path: "reports/q3.html", bytes: 31, text: "<script>alert(1)</script>", truncated: false, deskVersion: 3, modifiedAt: "2026-11-23T01:00:00.000Z", ...over });

// The desk, and the accepted work not on it -- read apart, as the page reads them (the kept read names the tree it asks
// about, if any).
function desk(over: Partial<DeskTree> = {}, kept: (url: URL) => DeskKept = () => keptOf([])) {
  return fakeApi()
    .on("GET", `/api/employees/${ID}/desk`, (_b, url) => (url.searchParams.get("dir") === "reports" ? tree("reports", REPORTS, over) : tree("", ROOT, over)))
    .on("GET", KEPT_URL, (_b, url) => kept(url))
    .on("GET", `/api/employees/${ID}/desk/file`, (_b, url) => (url.searchParams.get("path") === "data.bin" ? file({ path: "data.bin", bytes: 4, text: null }) : file({})));
}

describe("an employee's desk, looked into and cleaned up", () => {
  test("a folder at a time, the biggest first, with sizes; a file opens as text -- a page's markup shown, never run; a binary file only named", async () => {
    desk();
    const { container } = renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    expect(await screen.findByText(/Lan's desk/)).toBeInTheDocument();
    expect(screen.getByText(/1.5 GiB of 2 GiB measured in the desk/)).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: REGION })).toBeNull();
    const rows = within(screen.getByRole("table", { name: "What the desk holds" })).getAllByRole("row").slice(1);
    expect(rows.map((r) => (within(r).getAllByRole("cell")[0]?.textContent ?? "").split(" ")[0])).toEqual(["reports", "toolbox", "data.bin", "out"]);
    expect(screen.getByText("3 MiB")).toBeInTheDocument();
    expect(screen.getByText(/→ \/etc/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "out" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "reports" }));
    await userEvent.click(await screen.findByRole("button", { name: "q3.html" }));
    await waitFor(() => expect(container.querySelector("pre")?.textContent).toContain("<script>alert(1)</script>"));
    expect(container.querySelector("pre script")).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Desk" }));
    await userEvent.click(await screen.findByRole("button", { name: "data.bin" }));
    expect(await screen.findByText(/Not text: 4 bytes/)).toBeInTheDocument();
  });

  test("Clean up…: the paths chosen are named before anything goes, and sent with the desk's version; a desk that moved since says so", async () => {
    let answer: unknown = { removed: 2, paths: ["reports"], missing: [], cacheEmptied: false, deskVersion: 3 };
    const api = desk().on("POST", `/api/employees/${ID}/desk/clean`, () => answer);
    renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    await userEvent.click(await screen.findByRole("button", { name: "Clean up…" }));
    await userEvent.click(screen.getByRole("checkbox", { name: "Choose reports" }));
    expect(screen.queryByRole("checkbox", { name: "Choose toolbox" })).toBeNull();
    await userEvent.click(screen.getByRole("button", { name: "Remove 1…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("reports");
    expect(dialog.textContent).toContain("cannot be undone");
    await userEvent.click(within(dialog).getByRole("button", { name: "Remove" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "POST")).toBe(true));
    const post = api.calls.find((c) => c.method === "POST");
    expect(post?.body).toEqual({ remove: ["reports"] });
    expect(post?.headers["if-match"]).toBe('"3"');
    expect(post?.headers["x-orbit-csrf"]).toBe(CSRF);
    expect(await screen.findByText(/Removed 2/)).toBeInTheDocument();

    answer = withStatus(412, { error: { code: "stale_version", message: "The desk is at version 4, not 3" } });
    await userEvent.click(await screen.findByRole("button", { name: "Empty the desk, keep the toolbox…" }));
    const empty = await screen.findByRole("dialog");
    expect(empty.textContent).toContain("toolbox");
    await userEvent.click(within(empty).getByRole("button", { name: "Empty the desk" }));
    expect(await screen.findByText(/changed since you opened it: nothing was removed/)).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === "POST").at(-1)?.body).toEqual({ empty: true });
  });

  test("accepted work not on the desk is listed first, with why: published at the version read -- refused while the desk is full, said -- or let go behind a confirmation; one made from an older desk, or holding what its employee cannot read, can only be let go; what the last answer did stays said once nothing is left", async () => {
    let trees = [
      keptTree(),
      keptTree({ assignmentId: KEPT_MOVED, missionTitle: "Q2 notes", refusal: "moved", reason: "the desk moved on since this work tree was made from it", canPublish: false, version: 1 }),
      keptTree({ assignmentId: KEPT_UNREADABLE, missionTitle: "Q1 notes", refusal: "unreadable", reason: "the work tree holds what its employee cannot read: notes/3.md: EACCES", canPublish: false, version: 5 }),
    ];
    const gone = (id: string) => (trees = trees.filter((k) => k.assignmentId !== id));
    let publish: unknown = withStatus(409, { error: { code: "desk_refused", message: "The desk could not take it: the desk's quota cannot hold it. Give the desk more room (the employee's resources), or let it go." } });
    const api = desk({ clean: { allowed: false, why: "Accepted work this employee's desk could not take is kept for you: publish it or let it go first." } }, () => keptOf(trees))
      .on("POST", `${KEPT_URL}/${KEPT_QUOTA}/publish`, () => publish)
      .on("POST", `${KEPT_URL}/${KEPT_MOVED}/let-go`, () => (gone(KEPT_MOVED), result(KEPT_MOVED, "let_go")))
      .on("POST", `${KEPT_URL}/${KEPT_UNREADABLE}/let-go`, () => (gone(KEPT_UNREADABLE), result(KEPT_UNREADABLE, "let_go", { version: 6 })));
    renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    const kept = await screen.findByRole("region", { name: REGION });
    expect(kept.textContent).toContain("Lan's next work waits until then");
    expect(within(kept).getByRole("list")).toHaveAttribute("role", "list");
    const quota = within(kept).getByRole("listitem", { name: "Q3 notes" });
    const moved = within(kept).getByRole("listitem", { name: "Q2 notes" });
    const unreadable = within(kept).getByRole("listitem", { name: "Q1 notes" });
    expect(quota.textContent).toContain("quota could not hold it");
    expect(within(quota).getByRole("link", { name: "Q3 notes" })).toHaveAttribute("href", "#/office/mission/m1000000-0000-4000-8000-000000000001");
    expect(within(quota).getByRole("link", { name: "Lan's resources" })).toHaveAttribute("href", `#/office/employee/${ID}/resources`);
    expect(moved.textContent).toContain("It can only be let go");
    expect(within(moved).queryByRole("button", { name: "Publish it" })).toBeNull();
    expect(unreadable.textContent).toContain("It holds what Lan cannot read");
    expect(unreadable.textContent).toContain("notes/3.md: EACCES");
    expect(within(unreadable).queryByRole("button", { name: "Publish it" })).toBeNull();
    expect(within(unreadable).queryByRole("link", { name: "Lan's resources" })).toBeNull();
    expect(screen.getByText(/kept for you: publish it or let it go first/)).toBeInTheDocument();

    // While the desk is full, publishing is refused and nothing changes; it is said in the server's words.
    await userEvent.click(within(quota).getByRole("button", { name: "Publish it" }));
    expect(await screen.findByText(/Give the desk more room/)).toBeInTheDocument();
    const first = api.calls.find((c) => c.method === "POST");
    expect([first?.path, first?.headers["if-match"], first?.headers["x-orbit-csrf"]]).toEqual([`${KEPT_URL}/${KEPT_QUOTA}/publish`, '"2"', CSRF]);
    publish = (gone(KEPT_QUOTA), result(KEPT_QUOTA, "published", { deskVersion: 4, digest: "a".repeat(64) }));
    await userEvent.click(within(quota).getByRole("button", { name: "Publish it" }));
    expect(await screen.findByText(/“Q3 notes” is on the desk now: desk version 4/)).toBeInTheDocument();
    await waitFor(() => expect(within(kept).queryByRole("listitem", { name: "Q3 notes" })).toBeNull());

    // Let go: said in full first.
    await userEvent.click(within(within(kept).getByRole("listitem", { name: "Q2 notes" })).getByRole("button", { name: "Let it go…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("never reaches Lan's desk");
    expect(dialog.textContent).toContain("Lan's next work starts from the desk as it is");
    await userEvent.click(within(dialog).getByRole("button", { name: "Let it go" }));
    expect(await screen.findByText(/“Q2 notes” was let go/)).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === "POST").at(-1)?.headers["if-match"]).toBe('"1"');

    // The last one let go: the list is gone, and what was done is still said.
    await userEvent.click(within(within(await screen.findByRole("region", { name: REGION })).getByRole("listitem", { name: "Q1 notes" })).getByRole("button", { name: "Let it go…" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Let it go" }));
    await waitFor(() => expect(screen.queryByRole("region", { name: REGION })).toBeNull());
    expect(screen.getByText(/“Q1 notes” was let go: it never reaches the desk/)).toBeInTheDocument();
    expect(api.calls.filter((c) => c.method === "POST").at(-1)?.headers["if-match"]).toBe('"5"');
  });

  test("a kept tree answered on a stale read changes nothing and says so; one that cannot be published now says when it can", async () => {
    desk({}, () => keptOf([keptTree({ canPublish: false }), keptTree({ assignmentId: KEPT_MOVED, missionTitle: "Q2 notes" })])).on("POST", `${KEPT_URL}/${KEPT_MOVED}/publish`, () =>
      withStatus(412, { error: { code: "stale_version", message: "The kept work tree is at version 3, not 2" } }),
    );
    renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    const kept = await screen.findByRole("region", { name: REGION });
    const notNow = within(kept).getByRole("listitem", { name: "Q3 notes" });
    expect(within(notNow).getByRole("button", { name: "Publish it" })).toBeDisabled();
    expect(notNow.textContent).toContain("It can be published once Lan's sandbox is ready");
    await userEvent.click(within(within(kept).getByRole("listitem", { name: "Q2 notes" })).getByRole("button", { name: "Publish it" }));
    expect(await screen.findByText(/changed since you opened the desk: nothing was done/)).toBeInTheDocument();
  });

  test("a desk that cannot be listed still shows the accepted work not on it, and it can be let go", async () => {
    let trees = [keptTree({ canPublish: false })];
    const api = fakeApi()
      .on("GET", `/api/employees/${ID}/desk`, () => withStatus(409, { error: { code: "desk_unavailable", message: "The employee's sandbox is PROVISIONING: there is no desk to look into." } }))
      .on("GET", KEPT_URL, () => keptOf(trees))
      .on("POST", `${KEPT_URL}/${KEPT_QUOTA}/let-go`, () => ((trees = []), result(KEPT_QUOTA, "let_go")));
    renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    expect(await screen.findByText(/sandbox is PROVISIONING/)).toBeInTheDocument();
    const quota = within(await screen.findByRole("region", { name: REGION })).getByRole("listitem", { name: "Q3 notes" });
    expect(within(quota).getByRole("button", { name: "Publish it" })).toBeDisabled();
    await userEvent.click(within(quota).getByRole("button", { name: "Let it go…" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Let it go" }));
    expect(await screen.findByText(/“Q3 notes” was let go/)).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole("region", { name: REGION })).toBeNull());
    expect(api.calls.find((c) => c.method === "POST")?.headers["if-match"]).toBe('"2"');
  });

  test("a publish the desk has not answered yet (202) is said as such, then as its record says it ended; a tree being published offers nothing and says how its last try went; the list is read again only when the office says the mission of a tree being published -- or of the publish asked -- changed, since every read of a desk is recorded", async () => {
    let trees = [keptTree()];
    let asked: DeskKeptAsked | null = null;
    const api = desk({}, (url) => keptOf(trees, "active", url.searchParams.get("asked") === KEPT_QUOTA ? asked : null)).on("POST", `${KEPT_URL}/${KEPT_QUOTA}/publish`, () => {
      trees = [keptTree({ state: "publishing", canPublish: false, version: 3 })];
      asked = { assignmentId: KEPT_QUOTA, state: "publishing", deskVersion: 3, reason: null };
      return withStatus(202, result(KEPT_QUOTA, "publishing"));
    });
    renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    const kept = await screen.findByRole("region", { name: REGION });
    const reads = () => api.calls.filter((c) => c.method === "GET" && c.path.split("?")[0] === KEPT_URL);
    const listings = () => api.calls.filter((c) => c.method === "GET" && c.path === `/api/employees/${ID}/desk`).length;
    const settled = () => act(() => new Promise<void>((done) => setTimeout(done, COALESCE_MS + 100)));
    // What the office says about no mission shown reads nothing again (the stream opening was the last read) -- nor about
    // the mission of a tree only kept: it changes by a person's word alone, and one given on a stale read is refused.
    await settled();
    const first = reads().length;
    pushApp("office.changed", { areas: ["roster"], missionId: null, version: 2 });
    pushApp("office.changed", { areas: ["roster", "missions"], missionId: "m9000000-0000-4000-8000-000000000009", version: 3 });
    pushApp("office.changed", { areas: ["roster", "missions"], missionId: MISSION, version: 3 });
    await settled();
    expect(reads().length).toBe(first);

    await userEvent.click(within(kept).getByRole("button", { name: "Publish it" }));
    expect(await screen.findByText(/“Q3 notes” is being published: the desk has not answered yet/)).toBeInTheDocument();
    expect(screen.queryByText(/is on the desk now/)).toBeNull();
    expect(await within(kept).findByText(/Being published: Orbit is asking the desk/)).toBeInTheDocument();
    expect(within(kept).queryByRole("button")).toBeNull();
    expect(reads().at(-1)?.path).toBe(`${KEPT_URL}?asked=${KEPT_QUOTA}`);

    // Its last try did not end: the office says so about the tree's mission, and the list is read again once.
    await settled();
    const before = reads().length;
    trees = [keptTree({ state: "publishing", canPublish: false, lastError: "the allocator could not be reached", version: 4 })];
    pushApp("office.changed", { areas: ["roster", "missions"], missionId: MISSION, version: 4 });
    expect(await within(kept).findByText(/the last try did not end \(the allocator could not be reached\)/)).toBeInTheDocument();
    expect(reads().length).toBe(before + 1);
    expect(screen.getByText(/“Q3 notes” is being published/)).toBeInTheDocument();

    // It reached the desk: said with the version it made, the list is gone, and the desk's listing is read again.
    await settled();
    const listed = listings();
    trees = [];
    asked = { assignmentId: KEPT_QUOTA, state: "published", deskVersion: 4, reason: null };
    pushApp("office.changed", { areas: ["roster", "missions"], missionId: MISSION, version: 5 });
    expect(await screen.findByText(/“Q3 notes” is on the desk now: desk version 4/)).toBeInTheDocument();
    expect(screen.queryByText(/is being published/)).toBeNull();
    await waitFor(() => expect(screen.queryByRole("region", { name: REGION })).toBeNull());
    await waitFor(() => expect(listings()).toBe(listed + 1));

    // Nothing shown is followed any more.
    await settled();
    const last = reads().length;
    pushApp("office.changed", { areas: ["roster", "missions"], missionId: MISSION, version: 6 });
    await settled();
    expect(reads().length).toBe(last);
  });

  test("a publish the desk had not answered and then refused is said as refused, and the tree is kept again -- to publish once there is room, or let go", async () => {
    let trees = [keptTree()];
    let asked: DeskKeptAsked | null = null;
    desk({}, (url) => keptOf(trees, "active", url.searchParams.get("asked") === KEPT_QUOTA ? asked : null)).on("POST", `${KEPT_URL}/${KEPT_QUOTA}/publish`, () => {
      trees = [keptTree({ state: "publishing", canPublish: false, version: 3 })];
      asked = { assignmentId: KEPT_QUOTA, state: "publishing", deskVersion: 3, reason: null };
      return withStatus(202, result(KEPT_QUOTA, "publishing"));
    });
    renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    const kept = await screen.findByRole("region", { name: REGION });
    await userEvent.click(within(kept).getByRole("button", { name: "Publish it" }));
    expect(await within(kept).findByText(/Being published: Orbit is asking the desk/)).toBeInTheDocument();

    const why = "the desk's quota cannot hold it: 1.2 MiB is more than its 1 MiB";
    trees = [keptTree({ reason: why, version: 4 })];
    asked = { assignmentId: KEPT_QUOTA, state: "kept", deskVersion: 3, reason: why };
    pushApp("office.changed", { areas: ["roster", "missions"], missionId: MISSION, version: 3 });
    expect(await screen.findByText(/The desk did not take “Q3 notes”: it is kept for you again/)).toBeInTheDocument();
    const again = within(kept).getByRole("listitem", { name: "Q3 notes" });
    expect(again.textContent).toContain("1.2 MiB is more than its 1 MiB");
    expect(within(again).getByRole("button", { name: "Publish it" })).toBeEnabled();
    expect(screen.queryByText(/is being published/)).toBeNull();
  });

  test("a tree whose publish failed is published again while its employee is in the office -- once its sandbox is ready -- and only let go once it left; the employee's resources are offered for the quota alone", async () => {
    const failed = (over: Partial<DeskKeptTree> = {}) => keptTree({ refusal: "failed", reason: "the publish failed before it wrote the desk (EIO)", ...over });
    desk({}, () => keptOf([failed(), failed({ assignmentId: KEPT_MOVED, missionTitle: "Q2 notes", canPublish: false })]));
    const inOffice = renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    const kept = await screen.findByRole("region", { name: REGION });
    const now = within(kept).getByRole("listitem", { name: "Q3 notes" });
    expect(now.textContent).toContain("Its publish failed, so the desk did not take it: publish it again, or let it go");
    expect(now.textContent).toContain("(EIO)");
    expect(within(now).getByRole("button", { name: "Publish it" })).toBeEnabled();
    expect(within(now).queryByRole("link", { name: "Lan's resources" })).toBeNull();
    const notNow = within(kept).getByRole("listitem", { name: "Q2 notes" });
    expect(notNow.textContent).toContain("It can be published again once Lan's sandbox is ready");
    expect(within(notNow).getByRole("button", { name: "Publish it" })).toBeDisabled();
    inOffice.unmount();

    desk({}, () => keptOf([failed({ canPublish: false, reason: "the employee is archived and its desk frozen: nothing of this tree was published" })], "archived"));
    renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    const left = within(await screen.findByRole("region", { name: REGION })).getByRole("listitem", { name: "Q3 notes" });
    expect(left.textContent).toContain("Lan has left the office: its desk is read only, so it can only be let go");
    expect(left.textContent).toContain("nothing of this tree was published");
    expect(within(left).queryByRole("button", { name: "Publish it" })).toBeNull();
    expect(within(left).getByRole("button", { name: "Let it go…" })).toBeEnabled();
  });

  test("Orbit publishing accepted work on its own is shown as asked, not kept; an employee who left is never offered a publish -- what was kept for it can only be let go, and the desk stays as it is", async () => {
    desk({}, () => keptOf([keptTree({ state: "publishing", refusal: null, reason: "", canPublish: false, keptAt: "2026-11-23T00:40:00.000Z" }), keptTree({ assignmentId: KEPT_MOVED, missionTitle: "Q2 notes", canPublish: false })], "archived"));
    renderLive(<DeskBrowser employeeId={ID} go={() => undefined} />);
    const kept = await screen.findByRole("region", { name: REGION });
    expect(kept.textContent).toContain("Each was accepted before Lan left the office");
    expect(kept.textContent).not.toContain("next work waits");
    const asked = within(kept).getByRole("listitem", { name: "Q3 notes" });
    expect(asked.textContent).toContain("Being published");
    expect(asked.textContent).toContain("Asked");
    expect(asked.textContent).not.toContain("Kept");
    const left = within(kept).getByRole("listitem", { name: "Q2 notes" });
    expect(left.textContent).toContain("Lan has left the office: its desk is read only, so it can only be let go");
    expect(within(left).queryByRole("button", { name: "Publish it" })).toBeNull();
    expect(within(left).queryByRole("link", { name: "Lan's resources" })).toBeNull();
    await userEvent.click(within(left).getByRole("button", { name: "Let it go…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.textContent).toContain("The desk stays as it is");
    expect(dialog.textContent).not.toContain("next work");
  });

  test("a desk that may not be cleaned now says why, and offers no clean-up; the way back goes to every desk", async () => {
    desk({ clean: { allowed: false, why: "This employee holds work: clean it once that work is done." } });
    const go = vi.fn();
    renderLive(<DeskBrowser employeeId={ID} go={go} />);
    expect(await screen.findByText(/holds work: clean it once that work is done/)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Clean up…" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Empty the cache…" })).toBeDisabled();
    await userEvent.click(screen.getByRole("button", { name: "All desks" }));
    expect(go).toHaveBeenCalledWith("desks");
  });
});
