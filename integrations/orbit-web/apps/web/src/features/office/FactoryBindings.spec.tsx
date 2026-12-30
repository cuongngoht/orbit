// THE PROJECTS OF THE SOFTWARE FACTORY (0.9.0, ADR 0067 F8): what each one says, read back in words; and the form that changes
// it -- what is wrong said beside its field and nothing sent, the version read named, and what has no field kept as it was.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ProjectBindingConfig, ProjectBindingView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { useResource } from "../../hooks/useResource";
import { rememberSession } from "../../services/account";
import { BINDING_ID, REPOSITORY_ID, projectBinding, registeredRepository, repositoryWorkflow, repositoryWorkflows, requiredWorkflow } from "../../testing/factoryFixtures";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderUi } from "../../testing/render";
import { factoryApi } from "./factoryApi";
import { FactoryBindings, type KnownDatabase, type Registered } from "./FactoryBindings";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const SITE = "f0000000-0000-4000-8000-000000000007";
const REGISTERED: Registered[] = [registeredRepository(), registeredRepository({ id: SITE, fullName: "acme/site", name: "site", externalId: "acme/site" })];

interface Around {
  registered: readonly Registered[] | null;
  databases: readonly KnownDatabase[] | null;
  installationLets: boolean | null;
}
function Page(around: Around) {
  const bindings = useResource<ProjectBindingView[]>((signal) => factoryApi.bindings(signal), []);
  return <FactoryBindings bindings={bindings} {...around} />;
}

// The projects as the server keeps them: what is written there is what is read next.
function kept(first: ProjectBindingView[]): { api: FakeApi; all: () => ProjectBindingView[] } {
  let all = first;
  const api = fakeApi()
    .on("GET", "/api/factory/bindings", () => all)
    .on("GET", `/api/factory/repositories/${REPOSITORY_ID}/workflows`, () => repositoryWorkflows())
    .on("GET", `/api/factory/repositories/${SITE}/workflows`, () => repositoryWorkflows([], { repositoryId: SITE, repository: "acme/site" }))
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

const show = (o: Partial<Around> = {}) => renderUi(<Page registered={REGISTERED} databases={[]} installationLets {...o} />);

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
    const { api } = kept([projectBinding({ databaseConnectionIds: ["db-1"], maxSpendUsd: 40, dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false } }, { version: 6, revision: 3 })]);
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
      databaseConnectionIds: ["db-1"],
      maxSpendUsd: 40,
      dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false },
    });
    expect(within(await screen.findByRole("listitem", { name: "Tools" })).getByText("staging")).toBeInTheDocument();
  });

  // ---- what else its work is held to -------------------------------------------------------------------------------------------

  const FREIGHT = { id: "f0000000-0000-4000-8000-000000000031", name: "Freight" };
  const PAYROLL = { id: "f0000000-0000-4000-8000-000000000032", name: "Payroll" };
  const GONE = "f00000dd-0000-4000-8000-000000000033";

  // (0.8.2 held the work to all three, and showed none of them to anybody.)
  test("which databases, which AI and how much an attempt may cost are said where the project says it", async () => {
    kept([
      projectBinding({ databaseConnectionIds: [FREIGHT.id, GONE], maxSpendUsd: 40, dataExportPolicy: { allowedProviders: ["claude", "agy"], allowRawDataExport: false } }),
      projectBinding({}, { id: "f0000000-0000-4000-8000-000000000009", name: "Open" }),
    ]);
    show({ databases: [FREIGHT, PAYROLL] });
    const tools = within(await screen.findByRole("listitem", { name: "Tools" }));
    expect(tools.getByText("Freight, a database that is not here any more (f00000dd)")).toBeInTheDocument();
    expect(tools.getByText("Claude Code, Google Antigravity")).toBeInTheDocument();
    expect(tools.getByText("40 USD. An AI is used only where its cost is known, and a subscription's is not.")).toBeInTheDocument();
    const free = within(screen.getByRole("listitem", { name: "Open" }));
    expect(free.getByText("Every one its engineer may read")).toBeInTheDocument();
    expect(free.queryByText("AI it may run on")).toBeNull();
    expect(free.queryByText("Most an attempt may cost")).toBeNull();
  });

  test("they are chosen there: a database, and at least one AI", async () => {
    const { api } = kept([projectBinding({ maxSpendUsd: 40 })]);
    show({ databases: [FREIGHT, PAYROLL] });
    await userEvent.click(await screen.findByRole("button", { name: "Change Tools" }));
    const form = within(screen.getByRole("form", { name: "Change Tools" }));
    const databases = within(form.getByRole("group", { name: "Databases its work may read" }));
    await userEvent.click(databases.getByRole("checkbox", { name: "Payroll" }));
    const group = form.getByRole("group", { name: "AI its work may run on" });
    const ai = within(group);
    for (const name of ["Claude Code", "OpenAI Codex", "Google Antigravity"]) await userEvent.click(ai.getByRole("checkbox", { name }));
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    expect(form.getByRole("alert")).toHaveTextContent("Choose at least one: without any, no work of it can be given to anybody.");
    expect(group).toHaveAccessibleDescription(/^What its work reads goes to the provider of the one it runs on\. Choose at least one/);
    expect(api.calls.some((c) => c.method === "PATCH")).toBe(false);
    await userEvent.click(ai.getByRole("checkbox", { name: "Claude Code" }));
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tools was changed."));
    expect(api.calls.find((c) => c.method === "PATCH")?.body).toMatchObject({ config: { databaseConnectionIds: [PAYROLL.id], dataExportPolicy: { allowedProviders: ["claude"], allowRawDataExport: false }, maxSpendUsd: 40 } });
  });

  // A project that names databases which are all gone may read none; one that names none may read every one. So one that is
  // gone stays named until somebody lets it go.
  test("a database that is gone stays named until it is let go: dropping it silently would open every other", async () => {
    const { api } = kept([projectBinding({ databaseConnectionIds: [GONE] })]);
    show({ databases: [FREIGHT] });
    await userEvent.click(await screen.findByRole("button", { name: "Change Tools" }));
    let form = within(screen.getByRole("form", { name: "Change Tools" }));
    expect(form.getByRole("checkbox", { name: "a database that is not here any more (f00000dd)" })).toBeChecked();
    await userEvent.type(form.getByRole("textbox", { name: "Environments it may change" }), "staging");
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tools was changed."));
    expect(api.calls.find((c) => c.method === "PATCH")?.body).toMatchObject({ config: { databaseConnectionIds: [GONE] } });
    await userEvent.click(await screen.findByRole("button", { name: "Change Tools" }));
    form = within(screen.getByRole("form", { name: "Change Tools" }));
    await userEvent.click(form.getByRole("checkbox", { name: "a database that is not here any more (f00000dd)" }));
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.calls.filter((c) => c.method === "PATCH")).toHaveLength(2));
    expect(api.calls.filter((c) => c.method === "PATCH")[1]?.body).toMatchObject({ config: { databaseConnectionIds: [] } });
  });

  test("the databases could not be read: said, and what the project names of them stays", async () => {
    const { api } = kept([projectBinding({ databaseConnectionIds: [FREIGHT.id] })]);
    show({ databases: null });
    await userEvent.click(await screen.findByRole("button", { name: "Change Tools" }));
    const form = within(screen.getByRole("form", { name: "Change Tools" }));
    expect(form.getByText("The databases could not be read. The ones it names stay as they are.")).toBeInTheDocument();
    await userEvent.type(form.getByRole("textbox", { name: "Environments it may change" }), "staging");
    await userEvent.click(form.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.calls.find((c) => c.method === "PATCH")?.body).toMatchObject({ config: { databaseConnectionIds: [FREIGHT.id] } }));
  });

  // ---- which checks have to pass ---------------------------------------------------------------------------------------------

  const LINT = repositoryWorkflow({ workflowId: "502", name: "Lint", path: ".github/workflows/lint.yml", revision: "6".repeat(40) });
  // The form of a project, with what acme/tools has to choose from (a function: what it has when it is asked).
  async function changing(config: Partial<ProjectBindingConfig>, has: () => unknown = () => repositoryWorkflows([repositoryWorkflow(), LINT])) {
    const { api } = kept([projectBinding(config)]);
    api.on("GET", `/api/factory/repositories/${REPOSITORY_ID}/workflows`, has);
    show();
    await userEvent.click(await screen.findByRole("button", { name: "Change Tools" }));
    const form = screen.getByRole("form", { name: "Change Tools" });
    const of = (name: string) => within(form).getByRole("group", { name: `Checks in ${name}` });
    const saved = async (): Promise<ProjectBindingConfig> => {
      await userEvent.click(within(form).getByRole("button", { name: "Save" }));
      await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Tools was changed."));
      return (api.calls.filter((c) => c.method === "PATCH").at(-1)?.body as { config: ProjectBindingConfig }).config;
    };
    return { api, form, of, saved };
  }

  test.each<[string, Partial<ProjectBindingConfig>, string]>([
    ["names none", {}, "None named: no pull request of its work can be accepted"],
    ["has one repository", { requiredWorkflows: [requiredWorkflow(), requiredWorkflow({ workflowId: "502", name: "Lint" })] }, "CI, Lint"],
    ["trusts one version of it", { requiredWorkflows: [requiredWorkflow({ revision: "5".repeat(40) })] }, "CI (only version 555555555555)"],
    ["has several, one of them without any", { allowedRepositoryIds: [REPOSITORY_ID, SITE], requiredWorkflows: [requiredWorkflow()] }, "CI in acme/tools; none in acme/site, so no pull request there can be accepted"],
    ["is in Azure DevOps", { requiredWorkflows: [requiredWorkflow({ provider: "azure_pipelines", name: "Web CI", revision: `12@${"7".repeat(40)}` })] }, "Web CI (only version 12@777777777777)"],
  ])("which checks have to pass is said of a project that %s", async (_, config, says) => {
    kept([projectBinding(config)]);
    show();
    const row = await screen.findByRole("listitem", { name: "Tools" });
    expect(within(row).getByText(says)).toBeInTheDocument();
  });

  test("they are chosen from what the repository has, by the id its provider gives each; one may be held to the version that is there", async () => {
    const { api, of, saved } = await changing({});
    const tools = of("acme/tools");
    await userEvent.click(await within(tools).findByRole("checkbox", { name: /^Lint · \.github\/workflows\/lint\.yml$/ }));
    await userEvent.click(within(tools).getByRole("checkbox", { name: /^CI / }));
    await userEvent.click(within(tools).getAllByRole("checkbox", { name: /^Count only the version that is there now/ })[0] as HTMLElement);
    expect((await saved()).requiredWorkflows).toEqual([
      { provider: "github_actions", repositoryId: REPOSITORY_ID, workflowId: "502", name: "Lint", path: ".github/workflows/lint.yml", revision: null },
      { provider: "github_actions", repositoryId: REPOSITORY_ID, workflowId: "501", name: "CI", path: ".github/workflows/ci.yml", revision: "5".repeat(40) },
    ]);
    expect(api.calls.filter((c) => c.path.endsWith("/workflows"))).toHaveLength(1);
  });

  test("one that is not there any more is said to be that, and is let go -- or kept after all, as it was", async () => {
    const { of, saved } = await changing({ requiredWorkflows: [requiredWorkflow({ workflowId: "400", name: "Old CI", revision: "4".repeat(40) })] });
    const old = await within(of("acme/tools")).findByRole("checkbox", { name: /^Old CI .+ · not there any more$/ });
    expect(old).toBeChecked();
    await userEvent.click(old);
    await userEvent.click(old);
    expect(old).toBeChecked();
    expect(within(of("acme/tools")).getByRole("checkbox", { name: "Count only version 444444444444" })).toBeChecked();
    await userEvent.click(old);
    expect((await saved()).requiredWorkflows).toEqual([]);
  });

  test("another version is there than the one it is held to: that is said, and the new one is chosen by letting the old one go", async () => {
    const { of, saved } = await changing({ requiredWorkflows: [requiredWorkflow({ revision: "4".repeat(40) })] });
    const tools = of("acme/tools");
    expect(await within(tools).findByText("Another version is there now (555555555555).")).toBeInTheDocument();
    await userEvent.click(within(tools).getByRole("checkbox", { name: "Count only version 444444444444" }));
    await userEvent.click(within(tools).getByRole("checkbox", { name: "Count only the version that is there now (555555555555)" }));
    expect((await saved()).requiredWorkflows).toEqual([requiredWorkflow({ revision: "5".repeat(40) })]);
  });

  test("one that is switched off at its provider is said to be", async () => {
    const { of } = await changing({}, () => repositoryWorkflows([repositoryWorkflow({ enabled: false })]));
    expect(await within(of("acme/tools")).findByRole("checkbox", { name: /^CI .+ · switched off there$/ })).toBeInTheDocument();
  });

  test("a repository that is let go takes its checks with it; named again, it has them again", async () => {
    const { form, of, saved } = await changing({ allowedRepositoryIds: [REPOSITORY_ID, SITE], requiredWorkflows: [requiredWorkflow()] });
    expect(await within(of("acme/site")).findByText("Nothing checks changes in acme/site yet.")).toBeInTheDocument();
    const tools = within(form).getByRole("checkbox", { name: "acme/tools" });
    await userEvent.click(tools);
    expect(within(form).queryByRole("group", { name: "Checks in acme/tools" })).toBeNull();
    await userEvent.click(tools);
    expect(await within(of("acme/tools")).findByRole("checkbox", { name: /^CI / })).toBeChecked();
    await userEvent.click(tools);
    expect(await saved()).toMatchObject({ allowedRepositoryIds: [SITE], requiredWorkflows: [] });
  });

  test("what a repository has could not be read: that is said, what was chosen stays, and it is asked again", async () => {
    let up = false;
    const { of, saved } = await changing({ requiredWorkflows: [requiredWorkflow()] }, () => (up ? repositoryWorkflows() : withStatus(503, { error: { code: "not_read", message: "GitHub did not answer in time." } })));
    const tools = of("acme/tools");
    expect(await within(tools).findByText("What acme/tools has could not be read: GitHub did not answer in time.")).toBeInTheDocument();
    expect(within(tools).getByRole("checkbox", { name: "CI · .github/workflows/ci.yml" })).toBeChecked();
    up = true;
    await userEvent.click(within(tools).getByRole("button", { name: "Try again" }));
    await waitFor(() => expect(within(tools).queryByText(/could not be read/)).toBeNull());
    expect((await saved()).requiredWorkflows).toEqual([requiredWorkflow()]);
  });

  test("more than a project may name is said before anything is sent", async () => {
    const many = Array.from({ length: 21 }, (_, i) => repositoryWorkflow({ workflowId: String(600 + i), name: `Check ${i + 1}` }));
    const { api, form } = await changing({ requiredWorkflows: many.slice(0, 20).map((w) => requiredWorkflow({ workflowId: w.workflowId, name: w.name })) }, () => repositoryWorkflows(many));
    await userEvent.click(await within(form).findByRole("checkbox", { name: /^Check 21 / }));
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    expect(within(form).getByRole("alert")).toHaveTextContent("A project names at most 20 checks.");
    expect(api.calls.some((c) => c.method === "PATCH")).toBe(false);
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

  test("the company's repositories could not be read: that is said, and the ones a project names are kept, with their checks", async () => {
    const { api } = kept([projectBinding({ allowedRepositoryIds: [REPOSITORY_ID, SITE], requiredWorkflows: [requiredWorkflow()] })]);
    show({ registered: null });
    await userEvent.click(await screen.findByRole("button", { name: "Change Tools" }));
    const form = screen.getByRole("form", { name: "Change Tools" });
    expect(within(form).getByText(/The company's repositories could not be read/)).toBeInTheDocument();
    expect(within(within(form).getByRole("group", { name: "Repositories its work may use" })).queryByRole("checkbox")).toBeNull();
    expect(within(form).queryByRole("group", { name: /^Checks/ })).toBeNull();
    await userEvent.click(within(form).getByRole("button", { name: "Save" }));
    await waitFor(() => expect(api.calls.some((c) => c.method === "PATCH")).toBe(true));
    expect((api.calls.find((c) => c.method === "PATCH")?.body as { config: ProjectBindingConfig }).config).toMatchObject({ allowedRepositoryIds: [REPOSITORY_ID, SITE], requiredWorkflows: [requiredWorkflow()] });
  });

  test("projects that could not be read are said to be that, never shown as none", async () => {
    fakeApi().on("GET", "/api/factory/bindings", () => withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } }));
    show();
    expect(await screen.findByText(/The database is restarting/)).toBeInTheDocument();
    expect(screen.queryByText(/No project binding yet/)).toBeNull();
  });
});
