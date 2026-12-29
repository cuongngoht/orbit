// From the CEO's chat to the Software Factory: when it is offered, what is filled in -- only what was said there -- and where
// it leads once it was given.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ExecutiveIntent, ExecutiveMessage, ExecutiveMissionLink } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { rememberSession } from "../../services/account";
import { factoryOff, factoryReadiness, factoryRequirement } from "../../testing/factoryFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { MISSION_ID } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { EMPTY, type ExecutiveView } from "./executiveReducer";
import { GiveToFactory } from "./GiveToFactory";
import { transferDraftOf } from "./transfer-draft";

beforeEach(() => rememberSession(authSession()));
afterEach(() => {
  rememberSession(null);
  window.location.hash = "";
});

const said = (role: "owner" | "ceo", text: string, over: Partial<ExecutiveMessage> = {}): ExecutiveMessage => ({ id: `${role}-${text}`, role, text, intent: null, proposal: null, ...over }) as ExecutiveMessage;
const cites = (records: { id: string; title: string }[], missions: string[] = []): ExecutiveIntent => ({ records, missions: missions.map((id) => ({ id })) }) as unknown as ExecutiveIntent;
const draft = (messages: ExecutiveMessage[], title: string | null = null, links: ExecutiveMissionLink[] = []) => transferDraftOf({ conversation: { title }, links, messages });

describe("what a conversation says of the work it led to", () => {
  // (0.8.2 made both up: "Implement verified feature from accepted record …", and a criterion of its own.)
  test("nothing nobody said: no objective where records say it, and no criterion where none was written", () => {
    expect(draft([said("owner", "Is it done?"), said("ceo", "See the record.", { intent: cites([{ id: "r1", title: "Session handling" }], ["m1"]) })])).toEqual({ missionIds: ["m1"], recordIds: ["r1"], recordTitles: ["Session handling"], objective: null, criteria: "" });
    expect(draft([])).toMatchObject({ objective: "", criteria: "" });
  });

  test("what was asked for last is what should be done, or the title of what the CEO proposed", () => {
    expect(draft([said("owner", "Keep the  session\nover a redirect"), said("ceo", "I can have that made.")]).objective).toBe("Keep the session over a redirect");
    expect(draft([said("owner", "Do it"), said("ceo", "Here is a plan.", { proposal: { title: "Session over redirects", acceptanceCriteria: ["The session survives"] } as ExecutiveMessage["proposal"] })])).toMatchObject({ objective: "Session over redirects", criteria: "The session survives" });
  });

  test("the criteria the CEO wrote down last, each once, however they were written", () => {
    const older = said("ceo", "AC-1: An older one that was replaced");
    const newest = said("ceo", "**AC-1**: The session survives\n- AC-2 (tests) — A test shows it\n| `AC-3` | It holds in two tabs |\nAC-4: The session survives");
    expect(draft([older, newest]).criteria.split("\n")).toEqual(["The session survives", "A test shows it", "It holds in two tabs"]);
  });

  test("a record cited twice is one record, and a mission it was linked to counts as one it speaks of", () => {
    const twice = [said("ceo", "a", { intent: cites([{ id: "r1", title: "One" }]) }), said("ceo", "b", { intent: cites([{ id: "r1", title: "One" }, { id: "r2", title: "Two" }], ["m1"]) })];
    expect(draft(twice, null, [{ missionId: "m1" }, { missionId: "m2" }] as ExecutiveMissionLink[])).toMatchObject({ recordIds: ["r1", "r2"], recordTitles: ["One", "Two"], missionIds: ["m1", "m2"] });
  });
});

describe("work for the Software Factory, from the CEO's chat", () => {
  const OFFER = { name: "Give it to the Software Factory…" };

  test("not offered while the Factory is off", async () => {
    const a = fakeApi().on("GET", "/api/factory/readiness", () => factoryOff());
    renderLive(<GiveToFactory busy={false} />);
    await waitFor(() => expect(a.calls.some((c) => c.path === "/api/factory/readiness")).toBe(true));
    await waitFor(() => expect(screen.queryByRole("button", OFFER)).toBeNull());
  });

  test("whether it is on could not be read: offered all the same, and the dialog says what could not be read", async () => {
    fakeApi().on("GET", "/api/factory/readiness", () => withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } }));
    renderLive(<GiveToFactory busy={false} />);
    await userEvent.click(await screen.findByRole("button", OFFER));
    expect(await within(await screen.findByRole("dialog")).findByText("Whether the Factory takes work now could not be read: The database is restarting.")).toBeInTheDocument();
  });

  test("given in two presses, it leads to the mission that came of it; left before that, the keyboard is back where it was", async () => {
    const a = fakeApi()
      .on("GET", "/api/factory/readiness", () => factoryReadiness())
      .on("GET", "/api/factory/bindings", () => [])
      .on("POST", "/api/factory/requirements", () => factoryRequirement(1))
      .on("POST", "/api/factory/requirements/req-1/accept", () => factoryRequirement(1, {}, "accepted"))
      .on("POST", "/api/factory/requirements/req-1/transfer", () => ({ orderId: "ord-1", missionId: MISSION_ID }));
    const view: ExecutiveView = { ...EMPTY, messages: [said("owner", "Keep the session over a redirect"), said("ceo", "AC-1: The session survives")] };
    renderLive(<GiveToFactory said={{ id: "conv-1", view }} busy={false} />);
    const offer = await screen.findByRole("button", OFFER);
    await userEvent.click(offer);
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Cancel" }));
    await waitFor(() => expect(offer).toHaveFocus());
    await userEvent.click(offer);
    const dialog = within(await screen.findByRole("dialog"));
    expect(dialog.getByRole("textbox", { name: /^What should be done/ })).toHaveValue("Keep the session over a redirect");
    await userEvent.click(dialog.getByRole("button", { name: "Accept it" }));
    await dialog.findByRole("heading", { name: "Give it to the Software Factory" });
    expect(a.calls.some((c) => c.path.endsWith("/transfer"))).toBe(false);
    await waitFor(() => expect(dialog.getByRole("button", { name: "Give it to the Factory" })).not.toHaveAttribute("aria-disabled"));
    await userEvent.click(dialog.getByRole("button", { name: "Give it to the Factory" }));
    await waitFor(() => expect(window.location.hash).toBe(`#/office/mission/${MISSION_ID}`));
    expect(a.calls.find((c) => c.path === "/api/factory/requirements")?.body).toMatchObject({ sourceKind: "ceo_research", conversationId: "conv-1", acceptanceCriteria: [{ id: "AC-1", description: "The session survives" }] });
  });
});
