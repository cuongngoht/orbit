// What the Software Factory may use, under Company Settings › Integrations: databases, pipelines, capabilities and the Orbit
// plugin. What a form cannot save is said at its field before anything goes out; what ends something is asked again first; and
// a list that could not be read is never shown as an empty one. (Its projects: FactoryBindings.spec.)
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { CapabilityRecordView, FactoryEngineStatusView, FactoryReadinessView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { rememberSession } from "../../services/account";
import { BINDING_ID, DATABASE_ID, PLUGIN, databaseReport, factoryCapability, factoryDatabase, factoryOff, factoryPipeline, factoryPlugin, factoryReadiness, factoryWithoutEngineer, projectBinding } from "../../testing/factoryFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { FactoryGovernancePanel } from "./FactoryGovernancePanel";
import { pluginStanding } from "./FactoryPlugin";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const FAILED = withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } });
const LISTS = ["bindings", "databases", "pipelines", "capabilities"] as const;

function open(has: { readiness?: FactoryReadinessView; engine?: FactoryEngineStatusView } & Partial<Record<(typeof LISTS)[number], unknown>> = {}) {
  const now: Record<string, unknown> = { ...has };
  const a = fakeApi()
    .on("GET", "/api/factory/readiness", () => now.readiness ?? factoryReadiness())
    .on("GET", "/api/factory/engine", () => now.engine ?? factoryPlugin())
    .on("GET", "/api/company/access", () => ({ repositories: [] }));
  for (const list of LISTS) a.on("GET", `/api/factory/${list}`, () => now[list] ?? []);
  renderLive(<FactoryGovernancePanel />);
  // (What a list answers from now on.)
  const becomes = (list: string, next: unknown): void => {
    now[list] = next;
  };
  const sent = () => a.calls.filter((c) => c.method !== "GET");
  return { a, becomes, sent };
}
const region = (name: string) => screen.findByRole("region", { name });
const part = async (name: string) => within(await region(name));
const thing = async (list: string, name: string) => within((await (await part(list)).findByRole("heading", { name, level: 4 })).closest("li") as HTMLElement);
const press = (name: string) => userEvent.click(screen.getByRole("button", { name }));

describe("the Factory under Company Settings", () => {
  test("off, it says what it is and nothing more is asked; turned on, it says what comes next", async () => {
    const { a, becomes } = open({ readiness: factoryOff() });
    a.on("POST", "/api/factory/provision", () => {
      becomes("readiness", factoryWithoutEngineer());
      return factoryWithoutEngineer();
    });
    const panel = await part("Software Factory");
    expect(await panel.findByText("Off")).toBeInTheDocument();
    expect(a.calls.filter((c) => c.path.startsWith("/api/factory")).map((c) => c.path)).toEqual(["/api/factory/readiness"]);
    await userEvent.click(panel.getByRole("button", { name: "Turn it on" }));
    expect(await panel.findByText("The Software Factory is on. It needs an engineer next.")).toBeInTheDocument();
    expect(panel.getByRole("link", { name: "Set one up in the office" })).toHaveAttribute("href", "#/office");
    await waitFor(() => expect(panel.getByRole("heading", { name: "Software Factory" })).toHaveFocus());
  });

  test("turned off once it was asked again: said, and its lists are gone", async () => {
    const { a, becomes } = open();
    a.on("POST", "/api/factory/disable", () => {
      becomes("readiness", factoryOff());
      return factoryOff();
    });
    await userEvent.click(await screen.findByRole("button", { name: "Turn the Factory off…" }));
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Turn it off" }));
    expect(await screen.findByText("The Software Factory is off.")).toBeInTheDocument();
    expect(screen.queryByRole("region", { name: "Databases" })).toBeNull();
  });

  test("each part by itself, with how many there are only once that was read", async () => {
    open({ databases: [factoryDatabase()], pipelines: FAILED });
    expect(await screen.findByRole("tab", { name: "Databases (1)" })).toBeInTheDocument();
    expect(await screen.findByRole("tab", { name: "Capabilities (0)" })).toBeInTheDocument();
    // (What could not be read has no number.)
    expect(screen.getByRole("tab", { name: "Pipelines" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("tab", { name: "Databases (1)" }));
    expect(await region("Databases")).toBeInTheDocument();
    for (const other of ["Project bindings", "Deployment pipelines", "Capabilities", "The Orbit plugin"]) expect(screen.queryByRole("region", { name: other })).toBeNull();
  });

  test("lists that are empty say what they are for; one that could not be read says that instead", async () => {
    open({ capabilities: FAILED });
    expect(await (await part("Databases")).findByText("No database yet. Add one with a sign-in that can only read, then have it checked.")).toBeInTheDocument();
    const capabilities = await part("Capabilities");
    expect(await capabilities.findByText("This could not be read: The database is restarting.")).toBeInTheDocument();
    expect(capabilities.queryByText(/^None yet/)).toBeNull();
  });
});

describe("the databases its work may read", () => {
  test("what of each is shown, what never is, and whether it was found to be a reader only", async () => {
    open({
      databases: [
        factoryDatabase({ allowedTables: ["orders", "sales.lines"], maskedColumns: { iban: "last4", email: "masked" }, tenantFilterColumn: "tenant_id", tenantFilterValue: "acme" }),
        factoryDatabase({ id: "d-2", name: "Payroll", lastAttestation: databaseReport({ passed: false, rejectionReasons: ["Its sign-in is a superuser."] }) }),
        factoryDatabase({ id: "d-3", name: "Archive", lastAttestation: null, allowProviderExport: true }),
      ],
    });
    const freight = await thing("Databases", "Freight");
    expect(freight.getByText("Checked")).toBeInTheDocument();
    expect(freight.getByText("db.example.com:5432/freight")).toBeInTheDocument();
    expect(freight.getByText("Of public, only orders, sales.lines")).toBeInTheDocument();
    expect(freight.getByText("Those whose tenant_id is acme. A table without that column is refused.")).toBeInTheDocument();
    expect(freight.getByText("iban (last four characters), email (covered)")).toBeInTheDocument();
    expect(freight.getByText("Its values stay here: the AI is told how many rows there are, and what kind each value is.")).toBeInTheDocument();
    const payroll = await thing("Databases", "Payroll");
    expect(payroll.getByText("Refused")).toBeInTheDocument();
    expect(within(payroll.getByRole("group", { name: "Nobody reads it, because of what was found:" })).getByText("Its sign-in is a superuser.")).toBeInTheDocument();
    expect((await thing("Databases", "Archive")).getByText("Not checked yet")).toBeInTheDocument();
  });

  test("checked where it stands: what was found is said, and stands with it", async () => {
    const { a, becomes } = open({ databases: [factoryDatabase({ lastAttestation: null })] });
    a.on("POST", `/api/factory/databases/${DATABASE_ID}/attest`, () => {
      const found = databaseReport({ passed: false, rejectionReasons: ["It may write to public.orders."] });
      becomes("databases", [factoryDatabase({ lastAttestation: found })]);
      return found;
    });
    await userEvent.click(await screen.findByRole("button", { name: "Check it: Freight" }));
    expect(await screen.findByText("Freight was checked and refused. What was found stands with it.")).toBeInTheDocument();
    expect(screen.getByText("It may write to public.orders.")).toBeInTheDocument();
  });

  test("a new one: what is wrong is said at each field, in words, and nothing goes out", async () => {
    const { sent } = open();
    await userEvent.click(await screen.findByRole("button", { name: "Add a database" }));
    const form = within(await screen.findByRole("form", { name: "A new database" }));
    expect(form.getByRole("textbox", { name: "Name" })).toHaveFocus();
    await userEvent.type(form.getByRole("textbox", { name: "Column (optional)" }), "tenant id");
    await userEvent.clear(form.getByRole("spinbutton", { name: "Port" }));
    await userEvent.click(form.getByRole("button", { name: "Add it" }));
    for (const said of ["Give it a name.", "Give the server's name or address, without a path.", "A port is a number from 1 to 65535.", "Name the database.", "Give the sign-in's name.", "Give its password."]) expect(form.getByText(said)).toBeInTheDocument();
    // (A row filter without its value is one that would hold nothing back.)
    expect(form.getByText("Name the column the value stands in: letters, digits and underscores.")).toBeInTheDocument();
    expect(sent()).toHaveLength(0);
  });

  test("a new one, as it was filled in: the row filter, the masks and the tables go with it", async () => {
    const { a, becomes, sent } = open();
    a.on("POST", "/api/factory/databases", () => {
      becomes("databases", [factoryDatabase({ lastAttestation: null })]);
      return withStatus(201, factoryDatabase({ lastAttestation: null }));
    });
    const add = await screen.findByRole("button", { name: "Add a database" });
    await userEvent.click(add);
    const form = within(await screen.findByRole("form", { name: "A new database" }));
    const type = (name: string, text: string) => userEvent.type(form.getByRole("textbox", { name }), text);
    await type("Name", "Freight");
    await type("Server", "db.example.com");
    await type("Database", "freight");
    await type("Sign-in", "reader");
    await userEvent.type(form.getByLabelText("Password"), "not-a-real-one");
    await type("Only these tables (optional)", "orders, sales.lines");
    await type("Column (optional)", "tenant_id");
    await type("Its value", "acme");
    await type("Only the last four characters", "iban");
    await type("Shown as [masked]", "email, phone");
    await userEvent.click(form.getByRole("button", { name: "Add it" }));
    expect(await screen.findByText("Freight was added. Have it checked before anybody reads it.")).toBeInTheDocument();
    expect(sent()[0]?.body).toEqual({
      name: "Freight",
      engine: "postgresql",
      environment: "staging",
      host: "db.example.com",
      port: 5432,
      databaseName: "freight",
      tlsMode: "require",
      user: "reader",
      password: "not-a-real-one",
      allowedSchemas: ["public"],
      allowedTables: ["orders", "sales.lines"],
      maskedColumns: { iban: "last4", email: "masked", phone: "masked" },
      tenantFilterColumn: "tenant_id",
      tenantFilterValue: "acme",
      allowProviderExport: false,
      maxRows: 100,
    });
    await waitFor(() => expect(screen.getByRole("button", { name: "Add a database" })).toHaveFocus());
  });

  test("archived only once it was asked again; the keyboard goes on from the list", async () => {
    const { a, becomes, sent } = open({ databases: [factoryDatabase()] });
    a.on("DELETE", `/api/factory/databases/${DATABASE_ID}`, () => {
      becomes("databases", []);
      return withStatus(204);
    });
    const archive = await screen.findByRole("button", { name: "Archive…: Freight" });
    await userEvent.click(archive);
    const asked = within(await screen.findByRole("alertdialog", { name: "Archive Freight?" }));
    expect(asked.getByText(/its passwords are removed from here\. What was read and written stays on record\. The database itself is not touched\.$/)).toBeInTheDocument();
    await userEvent.click(asked.getByRole("button", { name: "Not now" }));
    await waitFor(() => expect(archive).toHaveFocus());
    expect(sent()).toHaveLength(0);
    await userEvent.click(archive);
    await userEvent.click(within(await screen.findByRole("alertdialog")).getByRole("button", { name: "Archive it" }));
    expect(await screen.findByText("Freight was archived.")).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole("heading", { name: "Databases" })).toHaveFocus());
  });
});

describe("the pipelines a delivery is released through", () => {
  test("where nothing on the installation deploys, that is said first", async () => {
    open({ pipelines: [factoryPipeline()] });
    const pipelines = await part("Deployment pipelines");
    expect(pipelines.getByText("Nothing on this installation deploys: a pipeline can be registered here, and no release goes through it. No work can be brought to Staging Verified or Production Verified.")).toBeInTheDocument();
    const staging = await thing("Deployment pipelines", "Staging");
    expect(staging.getByText("GitHub Actions")).toBeInTheDocument();
    expect(staging.getByText("staging.yml at 1234567890ab")).toBeInTheDocument();
    expect(staging.getByText("Nothing yet")).toBeInTheDocument();
  });

  test("a new one stands at the version that was looked at: without it, it is asked for", async () => {
    const { a, becomes, sent } = open({ readiness: factoryReadiness({ closedTargets: [] }) });
    a.on("POST", "/api/factory/pipelines", () => {
      becomes("pipelines", [factoryPipeline()]);
      return withStatus(201, factoryPipeline());
    });
    await userEvent.click(await screen.findByRole("button", { name: "Add a pipeline" }));
    const form = within(await screen.findByRole("form", { name: "A new pipeline" }));
    const type = (name: string, text: string) => userEvent.type(form.getByRole("textbox", { name }), text);
    await type("Name", "Staging");
    await type("Repository", "github:acme/tools");
    await type("Workflow", "staging.yml");
    await type("Releases to", "staging:tools");
    await userEvent.click(form.getByRole("button", { name: "Add it" }));
    expect(form.getByText("Say which version of it you looked at.")).toBeInTheDocument();
    expect(sent()).toHaveLength(0);
    await type("Its version", "1234567890abcdef1234567890abcdef12345678");
    await userEvent.click(form.getByRole("button", { name: "Add it" }));
    expect(await screen.findByText("Staging was added.")).toBeInTheDocument();
    expect(sent()[0]?.body).toEqual({ name: "Staging", provider: "github_actions", repositoryRef: "github:acme/tools", workflowKey: "staging.yml", workflowRevision: "1234567890abcdef1234567890abcdef12345678", environment: "staging", targetKey: "staging:tools", verifiesPinnedInput: true });
  });
});

describe("the capabilities it was taught", () => {
  const passed = { capabilityId: "c", passed: true, checks: [{ name: "pg.discovery", passed: true, detail: "" }], testedAt: "2026-11-21T09:00:00.000Z" };
  const path = (c: CapabilityRecordView, what: string) => `/api/factory/capabilities/${c.id}/${what}`;

  // (0.8.2 had the button that turns one on, and nothing anywhere that tried a draft: none could ever be turned on.)
  test("a draft is tried on a database that was checked, then waits for its owner's word", async () => {
    const draft = factoryCapability();
    const { a, becomes, sent } = open({ capabilities: [draft], databases: [factoryDatabase(), factoryDatabase({ id: "d-3", name: "Never checked", lastAttestation: null })] });
    a.on("POST", path(draft, "trial"), () => {
      const tried = { ...draft, state: "validated", conformanceWitness: passed } as unknown as CapabilityRecordView;
      becomes("capabilities", [tried]);
      return tried;
    });
    await userEvent.click(await screen.findByRole("button", { name: "Try it…: pg.quotes 1.0.0" }));
    const form = within(await screen.findByRole("form", { name: "Try it…: pg.quotes 1.0.0" }));
    const on = form.getByRole("combobox", { name: "Database" });
    expect(on).toHaveFocus();
    expect(within(on).getAllByRole("option").map((x) => x.textContent)).toEqual(["Freight"]);
    // (It starts from what the capability itself reads.)
    expect(form.getByRole("textbox", { name: "What it should read" })).toHaveValue("SELECT id FROM quotes WHERE state = $1");
    await userEvent.type(form.getByRole("textbox", { name: "Values for it (optional)" }), "open");
    await userEvent.click(form.getByRole("button", { name: "Try it" }));
    expect(await screen.findByText("pg.quotes 1.0.0 holds to everything it has to. You can turn it on now.")).toBeInTheDocument();
    expect(sent()[0]?.body).toEqual({ connectionId: DATABASE_ID, probeSql: "SELECT id FROM quotes WHERE state = $1", probeParams: ["open"] });
    expect(screen.getByRole("button", { name: "Turn it on: pg.quotes 1.0.0" })).toBeInTheDocument();
  });

  test("what a trial found it does not hold to stands with it, in words", async () => {
    const failed = { ...passed, passed: false, checks: [{ name: "pg.discovery", passed: true, detail: "" }, { name: "pg.restricted_schema_denied", passed: false, detail: "It read private.wages." }] };
    open({ capabilities: [factoryCapability({ conformanceWitness: failed as unknown as CapabilityRecordView["conformanceWitness"] })] });
    const found = within(await screen.findByRole("group", { name: "What it did not hold to when it was tried:" }));
    expect(found.getAllByRole("listitem")).toHaveLength(1);
    expect(found.getByText("Being refused what is not shown: It read private.wages.")).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Turn it on/ })).toBeNull();
  });

  test("no database was checked yet: said, and there is nothing to try it on", async () => {
    const { sent } = open({ capabilities: [factoryCapability()] });
    await userEvent.click(await screen.findByRole("button", { name: "Try it…: pg.quotes 1.0.0" }));
    const form = within(await screen.findByRole("form", { name: "Try it…: pg.quotes 1.0.0" }));
    expect(form.getByText("None was checked yet: add one under Databases and have it checked.")).toBeInTheDocument();
    await userEvent.click(form.getByRole("button", { name: "Try it" }));
    expect(sent()).toHaveLength(0);
  });

  test("turned on: exactly the one that was tried, by its digest", async () => {
    const tried = factoryCapability({ state: "validated", scope: "project", projectBindingId: BINDING_ID, conformanceWitness: passed as unknown as CapabilityRecordView["conformanceWitness"] });
    const { a, becomes, sent } = open({ capabilities: [tried], bindings: [projectBinding()] });
    a.on("POST", path(tried, "activate"), () => {
      const active = { ...tried, state: "active" as const, activatedAt: "2026-11-21T10:00:00.000Z" };
      becomes("capabilities", [active]);
      return { capability: active, resumedCheckpointId: null };
    });
    expect((await thing("Capabilities", "pg.quotes 1.0.0")).getByText("The project Tools")).toBeInTheDocument();
    await press("Turn it on: pg.quotes 1.0.0");
    expect(await screen.findByText("pg.quotes 1.0.0 is in use now.")).toBeInTheDocument();
    expect(sent()[0]?.body).toEqual({ expectedDigest: tried.digest });
    await waitFor(() => expect(screen.getByRole("heading", { name: "Capabilities" })).toHaveFocus());
  });

  test("one in use is taken away, or given up for the version before it -- and it says what that one was ended for", async () => {
    const before = factoryCapability({ id: "c-0", version: "0.9.0", state: "revoked", activatedAt: "2026-11-01T00:00:00.000Z", revokedAt: "2026-11-10T00:00:00.000Z", revokedReason: "It read one column too many." });
    const now = factoryCapability({ id: "c-1", state: "active", activatedAt: "2026-11-11T00:00:00.000Z", previousRevisionId: "c-0" });
    const { a, sent } = open({ capabilities: [now, before] });
    a.on("POST", path(now, "revoke"), () => ({ ...now, state: "revoked" }));
    // (One that ended has nothing left to press.)
    expect((await thing("Capabilities", "pg.quotes 0.9.0")).queryByRole("button")).toBeNull();
    await press("Go back to 0.9.0…: pg.quotes 1.0.0");
    const back = within(await screen.findByRole("alertdialog", { name: "Go back to pg.quotes 0.9.0?" }));
    expect(back.getByText(/Version 0\.9\.0 was ended with these words: It read one column too many\.$/)).toBeInTheDocument();
    await userEvent.click(back.getByRole("button", { name: "Go back to it" }));
    await waitFor(() => expect(sent()[0]?.body).toEqual({ state: "rolled_back" }));
    await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
    await press("Take it away…: pg.quotes 1.0.0");
    const away = within(await screen.findByRole("alertdialog", { name: "Take pg.quotes 1.0.0 away?" }));
    await userEvent.type(away.getByRole("textbox"), "Not needed any more");
    await userEvent.click(away.getByRole("button", { name: "Take it away" }));
    await waitFor(() => expect(sent()[1]?.body).toEqual({ state: "revoked", reason: "Not needed any more" }));
  });

  test("a version that was never in use is none to go back to", async () => {
    const before = factoryCapability({ id: "c-0", version: "0.9.0", state: "retired" });
    open({ capabilities: [factoryCapability({ id: "c-1", state: "active", activatedAt: "2026-11-11T00:00:00.000Z", previousRevisionId: "c-0" }), before] });
    expect(await screen.findByRole("button", { name: "Take it away…: pg.quotes 1.0.0" })).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: /^Go back to/ })).toBeNull();
  });
});

describe("the Orbit plugin of its engineer", () => {
  test.each([
    [factoryPlugin(), "automatic"],
    [factoryPlugin({ autoApproved: false, decidedBy: "owner" }), "allowed"],
    [factoryPlugin({ approved: false, matchesInstalled: false, autoApproved: false, decidedBy: "owner" }), "taken"],
    [factoryPlugin({ approved: true, matchesInstalled: false, autoApproved: false, decidedBy: "owner", approvedDigest: "1".repeat(64) }), "moved"],
    [factoryPlugin({ approved: false, matchesInstalled: false, autoApproved: false, decidedBy: null, approvedDigest: null }), "asks"],
    [factoryPlugin({}, { manifestValid: false, manifestError: "skills/x was changed" }), "broken"],
    [factoryPlugin({}, { installed: false, digest: null }), "missing"],
  ])("how it stands (%#)", (e, is) => {
    expect(pluginStanding(e)).toBe(is);
  });

  test("taken away only once it was asked again, and allowed again at once", async () => {
    const { a, sent } = open();
    a.on("PUT", "/api/factory/engine/consent", (body) => {
      const { approved } = body as { approved: boolean };
      return factoryPlugin({ approved, matchesInstalled: approved, autoApproved: false, decidedBy: "owner" });
    });
    const plugin = await part("The Orbit plugin");
    expect(await plugin.findByText("Allowed by this installation")).toBeInTheDocument();
    expect(plugin.getByText(/^Version 0\.7\.0: 2 skills, 1 helpers, 3 commands\./)).toBeInTheDocument();
    await userEvent.click(plugin.getByRole("button", { name: "Take it away…" }));
    await userEvent.click(within(await screen.findByRole("alertdialog", { name: "Take the Orbit plugin away?" })).getByRole("button", { name: "Take it away" }));
    expect(await plugin.findByText("It was taken away.")).toBeInTheDocument();
    expect(plugin.getByText("Taken away")).toBeInTheDocument();
    await userEvent.click(plugin.getByRole("button", { name: "Allow it" }));
    expect(await plugin.findByText("The Factory's engineer may use it now.")).toBeInTheDocument();
    expect(sent().map((c) => c.body)).toEqual([
      { digest: PLUGIN, approved: false, reason: "" },
      { digest: PLUGIN, approved: true, reason: "" },
    ]);
  });

  test("files that are not as they were shipped: nobody uses it, and nobody is asked to allow it", async () => {
    open({ engine: factoryPlugin({}, { manifestValid: false, manifestError: "skills/x was changed" }) });
    const plugin = await part("The Orbit plugin");
    expect(await plugin.findByText("Its files are not as they were shipped, so nobody uses it: skills/x was changed")).toBeInTheDocument();
    expect(plugin.queryByRole("button")).toBeNull();
  });
});
