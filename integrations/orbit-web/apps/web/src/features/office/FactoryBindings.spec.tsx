// THE PROJECTS OF THE SOFTWARE FACTORY (0.9.0, ADR 0067 F8): what each one says, read back in words; and the form that changes
// it -- what is wrong said beside its field and nothing sent, the version read named, and what has no field kept as it was.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ProjectBindingConfig, ProjectBindingView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { useResource } from "../../hooks/useResource";
import { rememberSession } from "../../services/account";
import { BINDING_ID, REPOSITORY_ID, projectBinding, registeredRepository } from "../../testing/factoryFixtures";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderUi } from "../../testing/render";
import { factoryApi } from "./factoryApi";
import { FactoryBindings, type Registered } from "./FactoryBindings";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const SITE = "f0000000-0000-4000-8000-000000000007";
const REGISTERED: Registered[] = [registeredRepository(), registeredRepository({ id: SITE, fullName: "acme/site", name: "site", externalId: "acme/site" })];

function Page({ registered, installationLets }: { registered: readonly Registered[] | null; installationLets: boolean | null }) {
  const bindings = useResource<ProjectBindingView[]>((signal) => factoryApi.bindings(signal), []);
  return <FactoryBindings bindings={bindings} registered={registered} installationLets={installationLets} />;
}

// The projects as the server keeps them: what is written there is what is read next.
function kept(first: ProjectBindingView[]): { api: FakeApi; all: () => ProjectBindingView[] } {
  let all = first;
  const api = fakeApi()
    .on("GET", "/api/factory/bindings", () => all)
    .on("POST", "/api/factory/bindings", (body) => {
      const { name, config } = body as { name: string; config: ProjectBindingConfig };
      const made = projectBinding(config, { id: "f0000000-0000-4000-8000-000000000008", name });
      all = [made, ...all];
      return withStatus(201, made);
    })
    .on("PATCH", `/api/factory/bindings/${BINDING_ID}`, (body) => {
      const { name, config } = body as { name: string; config: ProjectBindingConfig };
      const was = all.find((b) => b.id === BINDING_ID) as ProjectBindingView;
      const next = projectBinding(config, { name, revision: was.revision + 1, version: was.version + 1 });
      all = all.map((b) => (b.id === BINDING_ID ? next : b));
      return next;
    });
  return { api, all: () => all };
}

const show = (o: { registered?: readonly Registered[] | null; installationLets?: boolean | null } = {}) =>
  renderUi(<Page registered={o.registered === undefined ? REGISTERED : o.registered} installationLets={o.installationLets === undefined ? true : o.installationLets} />);

describe("the Factory's projects", () => {
  test("each says what its work may use and do, in words", async () => {
    kept([
      projectBinding({
        allowedRepositoryIds: [REPOSITORY_ID, SITE],
        baseBranches: ["main", "release/4.2"],
        branchPrefix: "orbit/",
        automaticPullRequests: true,
        protectedPaths: ["db/**"],
        environments: ["staging"],
      }),
    ]);
    show();
    const row = await screen.findByRole("listitem", { name: "Tools" });
    for (const said of [
      "acme/tools, acme/site",
      "main, release/4.2",
      "orbit/",
      "A verified one goes without asking you, where the policy lets it",
      "db/**, and what decides how changes are built, checked and released. A change that touches it is refused.",
      "staging",
      "Not allowed",
    ])
      expect(within(row).getByText(said)).toBeInTheDocument();
  });

  test.each<[string, Partial<ProjectBindingConfig>, boolean | null, string]>([
    ["asks for each", {}, true, "Each one waits for you"],
    ["would let one go, and the installation does not", { automaticPullRequests: true }, false, "This installation asks you for each, though the project would let a verified one go"],
    ["would let one go, and nobody could say what the installation does", { automaticPullRequests: true }, null, "A verified one goes without asking you, where the policy and this installation let it"],
  ])("what becomes of a verified pull request is what both let: the project %s", async (_, config, installationLets, says) => {
    kept([projectBinding(config)]);
    show({ installationLets });
    expect(within(await screen.findByRole("listitem", { name: "Tools" })).getByText(says)).toBeInTheDocument();
  });

  test("a project whose repository is gone, or that names none, says so -- never an id", async () => {
    kept([projectBinding({ allowedRepositoryIds: ["f0000000-0000-4000-8000-00000000dead"] }), projectBinding({ allowedRepositoryIds: [] }, { id: "f0000000-0000-4000-8000-000000000009", name: "Empty" })]);
    show();
    expect(within(await screen.findByRole("listitem", { name: "Tools" })).getByText("a repository that is not registered any more")).toBeInTheDocument();
    expect(within(screen.getByRole("listitem", { name: "Empty" })).getByText("None: its work gets no repository")).toBeInTheDocument();
  });

  test("a new one is made as it was written, said once it is there, and the keyboard is back where it was", async () => {
    const { api } = kept([]);
    show();
    expect(await screen.findByText(/No project binding yet/)).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "New binding" }));
    const form = screen.getByRole("form", { name: "A new project binding" });
    expect(within(form).getByRole("textbox", { name: "Name" })).toHaveFocus();
    await userEvent.type(within(form).getByRole("textbox", { name: "Name" }), "Site");
    await userEvent.click(within(form).getByRole("checkbox", { name: "acme/site" }));
    await userEvent.type(within(form).getByRole("textbox", { name: "Branches a change may go onto" }), "main, release/4.2, main");
    await userEvent.type(within(form).getByRole("textbox", { name: "What each new branch begins with" }), "orbit/");
    await userEvent.type(within(form).getByRole("textbox", { name: "Files and folders held apart" }), "db/**{enter}{enter}**/*.pem");
    await userEvent.click(within(form).getByRole("switch", { name: "Let a change touch what is held apart, and ask me each time" }));
    await userEvent.click(within(form).getByRole("switch", { name: "Open a verified pull request without asking me" }));
    await userEvent.click(within(form).getByRole("button", { name: "Create binding" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Site was created."));
    expect(await screen.findByRole("listitem", { name: "Site" })).toBeInTheDocument();
    expect(api.calls.find((c) => c.method === "POST")?.body).toEqual({
      name: "Site",
      config: {
        ...projectBinding().config,
        allowedRepositoryIds: [SITE],
        baseBranches: ["main", "release/4.2"],
        branchPrefix: "orbit/",
        protectedPaths: ["db/**", "**/*.pem"],
        allowSensitiveChanges: true,
        automaticPullRequests: true,
      },
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "New binding" })).toHaveFocus());
  });

  test("what is wrong is said beside its field, and nothing is sent until it is right", async () => {
    const { api } = kept([]);
    show();
    await screen.findByText(/No project binding yet/);
    await userEvent.click(screen.getByRole("button", { name: "New binding" }));
    const form = screen.getByRole("form", { name: "A new project binding" });
    await userEvent.type(within(form).getByRole("textbox", { name: "Branches a change may go onto" }), "main, feat/*");
    await userEvent.type(within(form).getByRole("textbox", { name: "What each new branch begins with" }), "orbit ");
    await userEvent.type(within(form).getByRole("textbox", { name: "Files and folders held apart" }), "../secrets");
    expect(within(form).queryByText("Give it a name.")).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: "Create binding" }));
    expect(within(form).getByText("Give it a name.")).toBeInTheDocument();
    expect(within(form).getByText("feat/* is not a branch's name. Name each branch exactly, such as main or release/4.2.")).toBeInTheDocument();
    expect(within(form).getByText("../secrets names no file or folder of a repository.")).toBeInTheDocument();
    expect(within(form).getByRole("textbox", { name: "Name" })).toHaveAttribute("aria-invalid", "true");
    expect(api.calls.some((c) => c.method === "POST")).toBe(false);
  });

  test("a change names the version it was read at, and what the form has no field for stays as it is", async () => {
    const { api } = kept([projectBinding({ gateDefinitions: ["build", "test"], databaseConnectionIds: ["db-1"], maxSpendUsd: 40, dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false } }, { version: 6, revision: 3 })]);
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Change Tools" }));
    const form = screen.getByRole("form", { name: "Change Tools" });
    expect(within(form).getByRole("checkbox", { name: "acme/tools" })).toBeChecked();
    await userEvent.type(within(form).getByRole("textbox", { name: "Environments it may change" }), "staging");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tools was changed."));
    const sent = api.calls.find((c) => c.method === "PATCH");
    expect(sent?.headers["if-match"]).toBe('"6"');
    expect((sent?.body as { config: ProjectBindingConfig }).config).toEqual({
      ...projectBinding().config,
      environments: ["staging"],
      gateDefinitions: ["build", "test"],
      databaseConnectionIds: ["db-1"],
      maxSpendUsd: 40,
      dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false },
    });
    expect(within(await screen.findByRole("listitem", { name: "Tools" })).getByText("staging")).toBeInTheDocument();
  });

  test("somebody else changed it meanwhile: it is said, what was typed stays, and the latest is a press away", async () => {
    let theirs = projectBinding();
    fakeApi()
      .on("GET", "/api/factory/bindings", () => [theirs])
      .on("PATCH", `/api/factory/bindings/${BINDING_ID}`, () => {
        theirs = projectBinding({ branchPrefix: "theirs/" }, { version: 2, revision: 2 });
        return withStatus(412, { error: { code: "stale_version", message: "The binding changed." } });
      });
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Change Tools" }));
    const form = screen.getByRole("form", { name: "Change Tools" });
    await userEvent.type(within(form).getByRole("textbox", { name: "What each new branch begins with" }), "bot/");
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(await within(form).findByText("Somebody changed this project since you opened it. Load it again, then make your change.")).toBeInTheDocument();
    expect(within(form).getByRole("textbox", { name: "What each new branch begins with" })).toHaveValue("bot/");
    await userEvent.click(within(form).getByRole("button", { name: "Load the latest" }));
    await waitFor(() => expect(within(screen.getByRole("form", { name: "Change Tools" })).getByRole("textbox", { name: "What each new branch begins with" })).toHaveValue("theirs/"));
  });

  test("the company's repositories could not be read: that is said, and the ones a project names are kept", async () => {
    const { api } = kept([projectBinding({ allowedRepositoryIds: [REPOSITORY_ID, SITE] })]);
    show({ registered: null });
    await userEvent.click(await screen.findByRole("button", { name: "Change Tools" }));
    const form = screen.getByRole("form", { name: "Change Tools" });
    expect(within(form).getByText(/The company's repositories could not be read/)).toBeInTheDocument();
    expect(within(form).queryByRole("checkbox")).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "PATCH")).toBe(true));
    expect((api.calls.find((c) => c.method === "PATCH")?.body as { config: ProjectBindingConfig }).config.allowedRepositoryIds).toEqual([REPOSITORY_ID, SITE]);
  });

  test("projects that could not be read are said to be that, never shown as none", async () => {
    fakeApi().on("GET", "/api/factory/bindings", () => withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } }));
    show();
    expect(await screen.findByText(/The database is restarting/)).toBeInTheDocument();
    expect(screen.queryByText(/No project binding yet/)).toBeNull();
  });
});
