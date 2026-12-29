// The Factory's engineer, set up and changed: what a person did not touch is not sent, so saving a new model no longer switches
// its web search off, gives back a plugin that was taken away or moves it to another AI. Its desk is made to fit the host.
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { FactoryReadinessView, ResourceSummary, RuntimeConnection } from "@orbit-web/contracts";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { factoryReadiness, factoryWithoutEngineer } from "../../testing/factoryFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { CONN_CLAUDE, connection, connectionsView, profile, resourceSummary } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { FactorySetupDialog } from "./FactorySetupDialog";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const AGY = "c1000000-0000-4000-8000-0000000000a9";
const antigravity = (over: Partial<RuntimeConnection> = {}): RuntimeConnection =>
  connection({ id: AGY, runtime: "agy", label: "Google Antigravity", isDefault: false, catalog: { source: "account", models: [{ id: "gemini-4-neon", label: "Gemini 4 Neon", description: null, efforts: [], autoMode: true }], recommended: "gemini-4-neon", checkedAt: null }, ...over });

function open(readiness: FactoryReadinessView, o: { connections?: RuntimeConnection[]; summary?: ResourceSummary } = {}) {
  const [onClose, onSaved, onLatest] = [vi.fn(), vi.fn(async (): Promise<void> => undefined), vi.fn(async (): Promise<void> => undefined)];
  const a = fakeApi()
    .on("GET", "/api/connections", () => connectionsView({ connections: o.connections ?? [connection(), antigravity()] }))
    .on("GET", "/api/office/resources", () => o.summary ?? resourceSummary())
    .on("POST", "/api/factory/engineer", () => factoryReadiness())
    .on("PATCH", "/api/factory/engineer", () => factoryReadiness());
  const latest: { is: (r: FactoryReadinessView) => void } = { is: () => undefined };
  function Page() {
    const [now, setNow] = useState(readiness);
    latest.is = setNow;
    return <FactorySetupDialog open readiness={now} onClose={onClose} onSaved={onSaved} onLatest={onLatest} />;
  }
  renderLive(<Page />);
  const sent = () => a.calls.filter((c) => c.method !== "GET");
  return { a, onClose, onSaved, onLatest, latest, sent };
}
const field = (name: string | RegExp) => screen.findByRole("textbox", { name });
const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));

describe("the Factory's engineer is set up", () => {
  test("with the account's own AI, a desk that fits, and nothing said for the owner that they did not say", async () => {
    const { sent, onClose, onSaved } = open(factoryWithoutEngineer());
    expect(await field("Name")).toHaveValue("Software Factory Engineer");
    expect(screen.getByRole("combobox", { name: "AI connection" })).toHaveDisplayValue("Claude subscription (Claude Code, your default)");
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveDisplayValue("Sonnet 5.5");
    expect(screen.getByText(/^It may use the Orbit plugin of this installation, unless you take that away/)).toBeInTheDocument();
    await press("Set it up");
    await waitFor(() => expect(onSaved).toHaveBeenCalledTimes(1));
    expect(onClose).toHaveBeenCalled();
    const [call] = sent();
    expect(call?.body).toMatchObject({ name: "Software Factory Engineer", connectionId: CONN_CLAUDE, runtime: "claude", model: "sonnet", effort: "medium", webSearch: false, resourceStrategy: "MAX_AUTHORIZED", consentGranted: true, skipProbation: true });
    expect(call?.body).not.toHaveProperty("skipReason");
    expect(call?.body).not.toHaveProperty("note");
    expect(sent()).toHaveLength(1);
  });

  test("an AI without a choice of effort says so; another model brings its own", async () => {
    const { sent, onSaved } = open(factoryWithoutEngineer());
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "AI connection" }), AGY);
    expect(screen.getByRole("textbox", { name: "Effort" })).toHaveValue("Chosen by the model");
    await press("Set it up");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent()[0]?.body).toMatchObject({ connectionId: AGY, runtime: "agy", model: "gemini-4-neon", effort: null });
  });

  test("without a name it is asked for, at its field, and nothing goes out", async () => {
    const { sent } = open(factoryWithoutEngineer());
    await userEvent.clear(await field("Name"));
    await press("Set it up");
    expect(await screen.findByText("Give it a name.")).toBeInTheDocument();
    expect(sent()).toHaveLength(0);
  });

  test("no AI that can run an employee: where one is connected, and nothing to press", async () => {
    const { onClose, sent } = open(factoryWithoutEngineer(), { connections: [connection({ auth: "auth_required", reason: "signed out", reasonCode: null })] });
    const link = await screen.findByRole("link", { name: "Open Settings › AI Connections" });
    expect(link).toHaveAttribute("href", expect.stringContaining("settings=ai-connections"));
    await press("Set it up");
    expect(sent()).toHaveLength(0);
    await userEvent.click(link);
    expect(onClose).toHaveBeenCalled();
  });

  test("what the server refuses is said, and what was typed stays", async () => {
    const { a, onClose } = open(factoryWithoutEngineer());
    a.on("POST", "/api/factory/engineer", () => withStatus(409, { error: { code: "conflict", message: "Your company has no room for another employee." } }));
    const name = await field("Name");
    await userEvent.clear(name);
    await userEvent.type(name, "Kim");
    await press("Set it up");
    expect(await screen.findByText("Your company has no room for another employee.")).toBeInTheDocument();
    expect(name).toHaveValue("Kim");
    expect(onClose).not.toHaveBeenCalled();
  });
});

describe("what fits this host", () => {
  // A host with 20 GiB of disk: a developer's desk is more than one employee may have there.
  const small = (): ResourceSummary => {
    const perEmployee = { cpuMillis: 4_700, memoryMiB: 24_474, deskStorageMiB: 9_187, scratchStorageMiB: 9_187, cacheStorageMiB: 4_593 };
    const limits = { cpuMillis: 4_700, memoryMiB: 24_474, storageMiB: 18_374, maxConcurrent: 4, perEmployee };
    const is = resourceSummary();
    return resourceSummary({
      capacity: { ...is.capacity, usable: { cpuMillis: 4_700, memoryMiB: 24_474, storageMiB: 18_374 } },
      budget: { ...is.budget, ...limits, authorized: { ...is.budget.authorized, ...limits } },
      storage: { ...is.storage, budgetMiB: 18_374, committedMiB: 0, usedMiB: 0 },
      modelPlane: [{ runtime: "claude", cpuMillis: 500, memoryMiB: 1_024 }],
    });
  };

  test("a desk made for it is chosen, those that are too large say why, and a smaller one may be taken", async () => {
    const { sent, onSaved } = open(factoryWithoutEngineer(), { summary: small() });
    const desk = within(await screen.findByRole("radiogroup", { name: "Desk and limits" }));
    await waitFor(() => expect(desk.getByRole("radio", { name: /^Fits this host Recommended/ })).toBeChecked());
    for (const name of [/^Developer Too large here/, /^Build \/ Test Too large here/]) expect(desk.getByRole("radio", { name })).toBeDisabled();
    expect(screen.getByRole("link", { name: "Open the company's resources" })).toHaveAttribute("href", "#/office/company/resources");
    await userEvent.click(desk.getByRole("radio", { name: /^Lightweight/ }));
    expect(desk.getByRole("radio", { name: /^Lightweight/ })).toBeChecked();
    await press("Set it up");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent()[0]?.body).toMatchObject({ resources: { presetId: "lightweight", deskStorageMiB: 400, scratchStorageMiB: 500, cacheStorageMiB: 100 } });
  });

  test("a limit of one's own that no run could start with is refused before it is sent", async () => {
    const { sent } = open(factoryWithoutEngineer(), { summary: small() });
    await userEvent.click(await screen.findByRole("button", { name: "Set them myself" }));
    const memory = await screen.findByRole("spinbutton", { name: /^Memory/ });
    await userEvent.clear(memory);
    await userEvent.type(memory, "99");
    expect((await screen.findAllByRole("group")).length).toBeGreaterThan(0);
    await press("Set it up");
    expect(sent()).toHaveLength(0);
  });
});

describe("the Factory's engineer is changed", () => {
  // (0.8.2 sent the whole form: its web search went off, the plugin its owner had taken away came back, and a connection that
  // was signed out was silently exchanged for another.)
  const working = factoryReadiness({ webSearch: true, connectionId: CONN_CLAUDE, model: "sonnet", effort: "medium", resources: profile() });

  test("only what was changed is sent, on the version that was read, and the plugin is left alone", async () => {
    const { sent, onSaved } = open(working);
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Model" }), "opus");
    await press("Save");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent()).toHaveLength(1);
    expect(sent()[0]).toMatchObject({ method: "PATCH", path: "/api/factory/engineer" });
    expect(sent()[0]?.headers["if-match"]).toBe('"3"');
    expect(sent()[0]?.body).toEqual({ model: "opus", effort: "medium" });
  });

  test("a new name alone is a new name alone", async () => {
    const { sent, onSaved } = open(working);
    expect(await screen.findByRole("switch", { name: "Let it search the web, as its AI's provider does it" })).toBeChecked();
    await userEvent.type(await field("Name"), " Lee");
    await press("Save");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent()[0]?.body).toEqual({ name: "Kim Lee" });
  });

  test("nothing changed: nothing is sent, and it closes", async () => {
    const { sent, onClose, onSaved } = open(working);
    await field("Name");
    await press("Save");
    expect(onClose).toHaveBeenCalled();
    expect(onSaved).not.toHaveBeenCalled();
    expect(sent()).toHaveLength(0);
  });

  test("the AI it has is signed out: said, kept until another is chosen, and never exchanged by itself", async () => {
    const { sent, onSaved } = open(working, { connections: [connection({ auth: "auth_required", reason: "signed out", reasonCode: null }), antigravity()] });
    const ai = await screen.findByRole("combobox", { name: "AI connection" });
    expect(ai).toHaveDisplayValue("The one it has");
    expect(screen.getByText("The one it has cannot run an employee now. Choose another, or leave it and sign it in again.")).toBeInTheDocument();
    await userEvent.type(await field("Name"), " Lee");
    await press("Save");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent()[0]?.body).toEqual({ name: "Kim Lee" });
  });

  test("its desk is what it has, even where a new one would not be given one so large", async () => {
    const tight = resourceSummary({ budget: { ...resourceSummary().budget, perEmployee: { cpuMillis: 1_000, memoryMiB: 1_024, deskStorageMiB: 500, scratchStorageMiB: 500, cacheStorageMiB: 100 } } });
    const { sent, onSaved } = open({ ...working, resources: profile({ presetId: null, deskStorageMiB: 20_000 }) }, { summary: tight });
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Model" }), "opus");
    await press("Save");
    await waitFor(() => expect(onSaved).toHaveBeenCalled());
    expect(sent()[0]?.body).not.toHaveProperty("resources");
  });

  test("somebody changed it meanwhile: nothing is overwritten, and what was typed is kept over what it is by now", async () => {
    const { a, onClose, onLatest, latest, sent } = open(working);
    a.on("PATCH", "/api/factory/engineer", () => withStatus(412, { error: { code: "stale_version", message: "It changed meanwhile." } }));
    await userEvent.selectOptions(await screen.findByRole("combobox", { name: "Model" }), "opus");
    await press("Save");
    expect(await screen.findByText("This changed since the page read it: nothing was done.")).toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
    // Somebody gave it another name and switched its web search off: both stay as they are now.
    onLatest.mockImplementation(async () => act(() => latest.is({ ...working, employeeVersion: 4, employeeName: "Lee", webSearch: false })));
    a.on("PATCH", "/api/factory/engineer", () => factoryReadiness());
    await press("Load the latest");
    await waitFor(() => expect(screen.queryByText("This changed since the page read it: nothing was done.")).toBeNull());
    expect(await field("Name")).toHaveValue("Lee");
    expect(screen.getByRole("combobox", { name: "Model" })).toHaveDisplayValue("Opus 5.5");
    await press("Save");
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const last = sent().at(-1);
    expect(last?.headers["if-match"]).toBe('"4"');
    expect(last?.body).toEqual({ model: "opus", effort: "medium" });
  });
});
