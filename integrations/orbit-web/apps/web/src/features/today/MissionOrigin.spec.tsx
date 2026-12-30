// Where a mission came from, on the mission's own page: what its person may see of it now, and nothing where there is nothing.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { TodayMissionSources } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { ITEM_ISSUE, missionSources, TODAY_MISSION } from "../../testing/todayFixtures";
import { MissionOrigin } from "./MissionOrigin";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

function open(answer: () => unknown) {
  const go = vi.fn();
  const a = fakeApi().on("GET", `/api/today/missions/${TODAY_MISSION}`, answer);
  renderLive(<MissionOrigin missionId={TODAY_MISSION} go={go} />);
  return { a, go };
}
const from = async (sources: TodayMissionSources) => {
  const { go } = open(() => sources);
  return { go, region: within(await screen.findByRole("region", { name: "Where it came from" })) };
};

describe("where a mission came from", () => {
  test("the thing it was given from, where that is, and since when; what went along is shown when it is asked for", async () => {
    const { go, region } = await from(missionSources());
    expect(region.getByRole("listitem")).toHaveTextContent("#12 Fix the loginacme/app · given from Orbit Today 2 hours ago");
    await userEvent.click(region.getByRole("link", { name: "#12 Fix the login" }));
    expect(go).toHaveBeenLastCalledWith("today", ITEM_ISSUE);
    const along = region.getByRole("button", { name: "What went along" });
    expect(along).toHaveAttribute("aria-expanded", "false");
    expect(region.queryByRole("term")).toBeNull();
    await userEvent.click(along);
    expect(along).toHaveAttribute("aria-expanded", "true");
    expect(region.getByRole("term")).toHaveTextContent("title");
    expect(region.getByRole("definition")).toHaveTextContent("Fix the login");
  });

  test("of a mission nothing was given with, nothing is said to have gone along; one that ended at its provider says so", async () => {
    const [one] = missionSources().items;
    const { region } = await from(missionSources({ items: [{ ...one!, purpose: "mission", over: true }], shared: null }));
    expect(region.getByRole("listitem")).toHaveTextContent("linked 2 hours ago. It ended there.");
    expect(region.queryByRole("button", { name: "What went along" })).toBeNull();
  });

  test("what cannot be shown now is counted, never named", async () => {
    const { region } = await from(missionSources({ items: [], hidden: 2, shared: null }));
    expect(region.getByText("2 more cannot be shown now.")).toBeInTheDocument();
    expect(region.queryByRole("list")).toBeNull();
  });

  test.each([
    ["that came from none", () => missionSources({ items: [], shared: null })],
    ["whose person may not read Orbit Today", () => withStatus(403, { error: { code: "policy_denied", message: "Not allowed." } })],
  ])("a mission %s says nothing here", async (_, answer) => {
    const { a } = open(answer);
    await waitFor(() => expect(a.calls).toHaveLength(1));
    expect(screen.queryByRole("region", { name: "Where it came from" })).toBeNull();
  });
});
