// Settings → Your CEO: nothing is given until it is saved; the AI that would be given it is named, and another one is never
// allowed by a save; and what is saved is the whole of it, against what was read.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CeoDaySettings, CeoDaySettingsView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { CEO_AN, CLAUDE_TEAM, ceoDaySettings } from "../../testing/todayFixtures";
import { CeoSection } from "./CeoSection";

beforeEach(() => rememberSession(authSession()));
afterEach(() => {
  rememberSession(null);
  vi.restoreAllMocks();
});

const SETTINGS = "/api/executive/day/settings";
const CODEX = "ac000000-0000-4000-8000-000000000002";
const given = (over: Partial<CeoDaySettingsView> = {}): CeoDaySettingsView => ceoDaySettings({ readsToday: true, receiver: { runtime: "claude", connectionId: CLAUDE_TEAM }, saved: true, updatedAt: "2026-11-20T09:00:00.000Z", version: 3, ...over });

async function open(first: CeoDaySettingsView) {
  const s: { v: CeoDaySettingsView; refuse?: unknown } = { v: first };
  const a = fakeApi()
    .on("GET", SETTINGS, () => s.v)
    .on("PUT", SETTINGS, (body) => {
      if (s.refuse !== undefined) {
        const said = s.refuse;
        s.refuse = undefined;
        return said;
      }
      return (s.v = { ...s.v, ...(body as CeoDaySettings), saved: true, version: s.v.version + 1 });
    });
  renderLive(<CeoSection />);
  await screen.findByRole("heading", { name: /is given$/ });
  const saved = () => a.calls.filter((c) => c.method === "PUT").map((c) => ({ body: c.body as CeoDaySettings, version: c.headers["if-match"] }));
  return { s, saved };
}
const save = () => userEvent.click(screen.getByRole("button", { name: "Save" }));
const reads = () => screen.getByRole("switch", { name: /^Let .* read what waits for me on Orbit Today$/ });
const byItself = () => screen.getByRole("switch", { name: "Prepare one by itself" });

describe("what the CEO is given", () => {
  test("nothing, until it is saved; allowed, it is the AI that is named, and whose work goes along is a choice", async () => {
    const { saved } = await open(ceoDaySettings());
    expect(reads()).not.toBeChecked();
    expect(screen.getByText(/^It is sent to Claude Code, which An runs on, through the connection “Claude \(team\)”: .* Descriptions, comments and code never go\.$/)).toBeInTheDocument();
    expect(screen.queryByRole("group", { name: "Whose work goes along" })).toBeNull();
    expect(screen.queryByRole("heading", { name: "A plan of your day" })).toBeNull();
    await userEvent.click(reads());
    const whose = within(screen.getByRole("group", { name: "Whose work goes along" }));
    expect(whose.getAllByRole("checkbox").map((c) => [c.closest("span")!.textContent, (c as HTMLInputElement).checked])).toEqual([["GitHub", true], ["Azure DevOps", true]]);
    expect(whose.getByText("What waits for you inside Orbit always goes along.")).toBeInTheDocument();
    await userEvent.click(whose.getByRole("checkbox", { name: "Azure DevOps" }));
    await save();
    expect(await screen.findByText("Saved")).toBeInTheDocument();
    // The language is the browser's until another was chosen.
    expect(saved()).toEqual([{ body: { readsToday: true, providers: ["github"], receiver: { runtime: "claude", connectionId: CLAUDE_TEAM }, plansDay: false, planDays: [1, 2, 3, 4, 5], planAt: null, runsADay: 2, language: "en-US" }, version: '"0"' }]);
  });

  test("Teams says what of a conversation goes; one they chose and are not connected to any more can be taken back", async () => {
    const { saved } = await open(given({ connected: ["github", "microsoft_teams"], providers: ["github", "azure_devops"] }));
    const whose = within(screen.getByRole("group", { name: "Whose work goes along" }));
    expect(whose.getByRole("checkbox", { name: "Microsoft Teams: who wrote, how much, and how the last message begins" })).not.toBeChecked();
    await userEvent.click(whose.getByRole("checkbox", { name: "Azure DevOps" }));
    await save();
    await waitFor(() => expect(saved()[0]?.body.providers).toEqual(["github"]));
    expect(saved()[0]?.version).toBe('"3"');
  });

  test("another AI is given nothing until it is allowed by name: saving something else does not allow it", async () => {
    const { saved } = await open(given({ runsOn: { ...CEO_AN, runtime: "codex", connectionId: CODEX, connectionName: "OpenAI" } }));
    expect(screen.getByText("An runs on OpenAI Codex now, through the connection “OpenAI”. You allowed another one, so nothing is given until you allow this one.")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("checkbox", { name: "Azure DevOps" }));
    await save();
    await waitFor(() => expect(saved()[0]?.body.receiver).toEqual({ runtime: "claude", connectionId: CLAUDE_TEAM }));
    await userEvent.click(screen.getByRole("button", { name: "Allow this one" }));
    expect(screen.queryByRole("button", { name: "Allow this one" })).toBeNull();
    expect(screen.getByText(/^It is sent to OpenAI Codex, which An runs on/)).toBeInTheDocument();
    await save();
    await waitFor(() => expect(saved()[1]?.body.receiver).toEqual({ runtime: "codex", connectionId: CODEX }));
  });

  test("taken back, no AI is allowed and no plan is made any more", async () => {
    const { saved } = await open(given({ plansDay: true }));
    await userEvent.click(reads());
    await save();
    await waitFor(() => expect(saved()[0]?.body).toMatchObject({ readsToday: false, receiver: null, plansDay: false }));
    // What else was chosen is kept for another day.
    expect(saved()[0]?.body).toMatchObject({ providers: ["github", "azure_devops"], planDays: [1, 2, 3, 4, 5], runsADay: 2 });
  });

  test("with nobody to give it to, why is said and nothing can be allowed; what was allowed can be taken back", async () => {
    const none = { runsOn: null, noneRuns: { code: "no_ceo" as const, message: "Your company has no CEO yet." } };
    const { s } = await open(ceoDaySettings(none));
    expect(screen.getByText(/^Your company has no CEO yet\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the Office" })).toHaveAttribute("href", "#/office");
    expect(screen.getByRole("switch", { name: "Let your CEO read what waits for me on Orbit Today" })).toBeDisabled();
    s.v = given(none);
    renderLive(<CeoSection />);
    await waitFor(() => expect(screen.getAllByRole("switch", { name: /^Let your CEO read/ }).at(-1)).toBeEnabled());
  });

  test("connected to no provider, it is said where that is done", async () => {
    await open(given({ connected: [], providers: [] }));
    expect(screen.getByRole("link", { name: "Open Connections" })).toHaveAttribute("href", "#/?settings=connections");
  });
});

describe("the plan it makes by itself", () => {
  test("on the days, at the time and in the language they choose, within the runs they allow", async () => {
    const { saved } = await open(given());
    await userEvent.click(byItself());
    const days = within(screen.getByRole("group", { name: "On these days" }));
    await userEvent.click(days.getByRole("checkbox", { name: "Friday" }));
    expect(screen.getByRole("radio", { name: "With the briefing, at 08:00" })).toBeChecked();
    expect(screen.queryByLabelText(/^Not before/)).toBeNull();
    await userEvent.click(screen.getByRole("radio", { name: "Later" }));
    const at = screen.getByLabelText(/^Not before/, { selector: "input" });
    await userEvent.clear(at);
    await userEvent.type(at, "09:30");
    const runs = screen.getByRole("spinbutton", { name: /^Runs of its AI, at most/ });
    expect(runs).toHaveAttribute("max", "10");
    await userEvent.clear(runs);
    await userEvent.type(runs, "3");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Language of the plan" }), "Vietnamese");
    await save();
    await waitFor(() => expect(saved()).toHaveLength(1));
    expect(saved()[0]?.body).toMatchObject({ plansDay: true, planDays: [1, 2, 3, 4], planAt: "09:30", runsADay: 3, language: "vi" });
  });

  test("follows the briefing: one that is off is said; with no day chosen there is nothing to save", async () => {
    await open(given({ plansDay: true, planDays: [1], briefing: { on: false, at: "08:00" } }));
    expect(screen.getByText(/^A plan is made from the day's briefing, and yours is off\./)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open Today's settings" })).toHaveAttribute("href", "#/?settings=today");
    await userEvent.click(within(screen.getByRole("group", { name: "On these days" })).getByRole("checkbox", { name: "Monday" }));
    expect(screen.getByRole("alert")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  });
});

describe("saving it", () => {
  test("changed somewhere else, nothing is saved over it: the latest is read first", async () => {
    const { s, saved } = await open(given());
    s.refuse = withStatus(412, { error: { code: "stale_version", message: "These settings changed." } });
    await userEvent.click(byItself());
    await save();
    expect(await screen.findByText("This changed since the page read it: nothing was done.")).toBeInTheDocument();
    expect(screen.queryByText("Saved")).toBeNull();
    s.v = given({ version: 9, runsADay: 5 });
    await userEvent.click(screen.getByRole("button", { name: "Load the latest" }));
    await waitFor(() => expect(byItself()).not.toBeChecked());
    await save();
    await waitFor(() => expect(saved().at(-1)).toMatchObject({ version: '"9"', body: { runsADay: 5 } }));
  });

  test("a refusal is said in the server's words, and what was typed stays", async () => {
    const { s } = await open(given({ plansDay: true, planAt: "17:55" }));
    s.refuse = withStatus(422, { error: { code: "plan_too_late", message: "Choose a time before your quiet hours begin." } });
    await save();
    expect(await screen.findByText("Choose a time before your quiet hours begin.")).toBeInTheDocument();
    expect(screen.getByLabelText(/^Not before/, { selector: "input" })).toHaveValue("17:55");
  });

  test("settings that could not be read can be read again", async () => {
    let answer: unknown = withStatus(500, { error: { code: "internal", message: "Something went wrong on the server." } });
    fakeApi().on("GET", SETTINGS, () => answer);
    renderLive(<CeoSection />);
    const again = await screen.findByRole("button", { name: "Try again" });
    answer = ceoDaySettings();
    await userEvent.click(again);
    expect(await screen.findByRole("heading", { name: "What An is given" })).toBeInTheDocument();
  });
});
