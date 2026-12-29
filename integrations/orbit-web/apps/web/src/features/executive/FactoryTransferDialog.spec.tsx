// A software requirement on its way to the Factory: drafted once, whatever is refused after it; said in other words as a new
// revision; accepted by one press and transferred by another; and gone on with where it was left.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DeliveryTarget, FactoryClosedTarget, FactoryRequirementView, FactoryTargetClosedBy } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { BINDING_ID, REPOSITORY_ID, factoryPlugin, factoryReadiness, factoryRequirement as requirement, factoryWithoutEngineer, projectBinding, requiredWorkflow } from "../../testing/factoryFixtures";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { MISSION_ID } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { FactoryTransferDialog, type FactoryTransferDialogProps } from "./FactoryTransferDialog";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const READY = factoryReadiness({ supportedTargets: ["LOCAL_VERIFIED"], closedTargets: [] });

// (`has`: what is there to be read when it opens.)
function open(over: Partial<FactoryTransferDialogProps> = {}, has: { readiness?: unknown; bindings?: unknown; engine?: unknown } = {}) {
  const onClose = vi.fn();
  const a = fakeApi().on("GET", "/api/factory/readiness", () => has.readiness ?? READY).on("GET", "/api/factory/bindings", () => has.bindings ?? []);
  if (has.engine !== undefined) a.on("GET", "/api/factory/engine", () => has.engine);
  renderLive(<FactoryTransferDialog open initialObjective="Keep the session over a redirect" initialCriteria="The session survives" onClose={onClose} {...over} />);
  return { a, onClose, dialog: within(screen.getByRole("dialog")) };
}
const sent = (a: FakeApi) => a.calls.filter((c) => c.method === "POST");
const press = (dialog: ReturnType<typeof within>, name: string) => userEvent.click(dialog.getByRole("button", { name }));
const box = (dialog: ReturnType<typeof within>, name: RegExp) => dialog.getByRole("textbox", { name });
const ACCEPT = "Accept it";
const GIVE = "Give it to the Factory";
const SECOND = "Give it to the Software Factory";

describe("a software requirement", () => {
  test("refused at its acceptance, it stays the one that was drafted: the next press accepts it, and drafts no second one", async () => {
    const { a, dialog } = open();
    let times = 0;
    a.on("POST", "/api/factory/requirements", (body) => requirement(1, body as Partial<FactoryRequirementView["current"]>)).on("POST", "/api/factory/requirements/req-1/accept", () => ((times += 1) === 1 ? withStatus(403, { error: { code: "policy_denied", message: "The policy does not allow it now." } }) : requirement(1, {}, "accepted")));
    await press(dialog, ACCEPT);
    expect(await dialog.findByText("The policy does not allow it now.")).toBeInTheDocument();
    await press(dialog, ACCEPT);
    expect(await dialog.findByRole("heading", { name: SECOND })).toHaveFocus();
    expect(sent(a).map((c) => c.path)).toEqual(["/api/factory/requirements", "/api/factory/requirements/req-1/accept", "/api/factory/requirements/req-1/accept"]);
  });

  test("left as a draft where it can be: nothing is accepted, and it is drafted by who asked for it, under one key", async () => {
    const draftWith = vi.fn(async () => requirement(1));
    const { a, dialog, onClose } = open({ draftWith });
    await press(dialog, "Save as a draft");
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(draftWith).toHaveBeenCalledWith(expect.objectContaining({ sourceKind: "direct", objective: "Keep the session over a redirect", acceptanceCriteria: [{ id: "AC-1", description: "The session survives" }] }), expect.stringMatching(/.{8,}/));
    expect(sent(a)).toEqual([]);
  });

  test("on its own it is not left as a draft: nobody would find it again", () => {
    expect(open().dialog.queryByRole("button", { name: "Save as a draft" })).toBeNull();
  });

  test("gone on with, it says what it said; in other words it is a new revision, which keeps what this dialog has no field for", async () => {
    const drafted = requirement(1);
    const { a, dialog } = open({ drafted });
    expect(box(dialog, /^What should be done/)).toHaveValue("Keep the session over a redirect");
    expect(box(dialog, /^What makes it good enough/)).toHaveValue("The session survives\nA test shows it");
    expect(box(dialog, /^What could go wrong/)).toHaveValue("Old browsers\nTwo tabs");
    a.on("POST", "/api/factory/requirements/req-1/revisions", (body) => requirement(2, body as Partial<FactoryRequirementView["current"]>)).on("POST", "/api/factory/requirements/req-1/accept", () => requirement(2, {}, "accepted"));
    await userEvent.clear(box(dialog, /^What makes it good enough/));
    await userEvent.type(box(dialog, /^What makes it good enough/), "A test shows it{enter}It holds in two tabs");
    await press(dialog, ACCEPT);
    await dialog.findByRole("heading", { name: SECOND });
    const [revised, accepted] = sent(a);
    expect(revised).toMatchObject({ path: "/api/factory/requirements/req-1/revisions", body: { objective: "Keep the session over a redirect", functionalRequirements: ["The cookie is kept"], constraints: ["No new dependency"], risks: ["Old browsers", "Two tabs"] } });
    // One that says what it said keeps its id; a new one takes one nobody had.
    expect((revised!.body as { acceptanceCriteria: unknown }).acceptanceCriteria).toEqual([{ id: "AC-2", description: "A test shows it" }, { id: "AC-3", description: "It holds in two tabs" }]);
    expect(revised!.headers["if-match"]).toBe('"1"');
    expect(accepted).toMatchObject({ body: { revisionId: "rev-2", digest: "2".repeat(64) } });
  });

  test("gone on with unchanged, no revision is made of it", async () => {
    const { a, dialog } = open({ drafted: requirement(1) });
    a.on("POST", "/api/factory/requirements/req-1/accept", () => requirement(1, {}, "accepted"));
    await press(dialog, ACCEPT);
    await dialog.findByRole("heading", { name: SECOND });
    expect(sent(a).map((c) => c.path)).toEqual(["/api/factory/requirements/req-1/accept"]);
  });

  test("an accepted one opens at its transfer; it can be changed, and is then to be accepted again", async () => {
    const { a, dialog } = open({ drafted: requirement(1, {}, "accepted") });
    expect(dialog.getByRole("heading", { name: SECOND })).toBeInTheDocument();
    await press(dialog, "Change it");
    expect(dialog.getByRole("heading", { name: "Accept the requirement" })).toHaveFocus();
    // Changed back to what was accepted, it is accepted as it is.
    await press(dialog, ACCEPT);
    await dialog.findByRole("heading", { name: SECOND });
    expect(sent(a)).toEqual([]);
    await press(dialog, "Change it");
    a.on("POST", "/api/factory/requirements/req-1/revisions", (body) => requirement(2, body as Partial<FactoryRequirementView["current"]>)).on("POST", "/api/factory/requirements/req-1/accept", () => requirement(2, {}, "accepted"));
    await userEvent.type(box(dialog, /^What should be done/), ", in every browser");
    await press(dialog, ACCEPT);
    expect(await dialog.findByText("Accepted as revision 2. Nothing has started, and nothing does if you leave it at that.")).toBeInTheDocument();
    expect(sent(a).map((c) => c.path)).toEqual(["/api/factory/requirements/req-1/revisions", "/api/factory/requirements/req-1/accept"]);
  });

  // ---- only what its owner said ------------------------------------------------------------------------------------------------

  // (0.8.2 filled in an exclusion, a risk, a criterion and two reasons, and kept them as its owner's word.)
  test("it says what was typed and nothing besides: what was left empty is kept empty", async () => {
    const { a, dialog } = open({ initialCriteria: "" });
    expect(box(dialog, /^What makes it good enough/)).toHaveValue("");
    expect(box(dialog, /^What is not part of it/)).toHaveValue("");
    expect(box(dialog, /^What could go wrong/)).toHaveValue("");
    a.on("POST", "/api/factory/requirements", (body) => requirement(1, body as Partial<FactoryRequirementView["current"]>)).on("POST", "/api/factory/requirements/req-1/accept", () => requirement(1, {}, "accepted"));
    await userEvent.type(box(dialog, /^What makes it good enough/), "The session survives");
    await press(dialog, ACCEPT);
    await dialog.findByRole("heading", { name: SECOND });
    const [drafted, accepted] = sent(a);
    expect(drafted?.body).toMatchObject({ objective: "Keep the session over a redirect", exclusions: [], risks: [], constraints: [], acceptanceCriteria: [{ id: "AC-1", description: "The session survives" }], deliverables: [{ name: "delivery-report.md", required: true }] });
    expect(accepted?.body).toEqual({ revisionId: "rev-1", digest: "1".repeat(64), note: "" });
  });

  test("what is missing is said at its field, and nothing goes out", async () => {
    const { a, dialog } = open({ initialObjective: "", initialCriteria: "" });
    await userEvent.clear(box(dialog, /^Files to hand in/));
    await press(dialog, ACCEPT);
    for (const said of ["Say what should be done.", "Say at least one thing it is held to: its result is checked against exactly these.", "Name at least one file."]) expect(dialog.getByText(said)).toBeInTheDocument();
    expect(sent(a)).toEqual([]);
  });

  test("the files to hand in are its owner's to name; one that was there stays as needed as it was", async () => {
    const { a, dialog } = open({ drafted: requirement(1, { deliverables: [{ name: "delivery-report.md", required: true }, { name: "notes.md", required: false }] }) });
    a.on("POST", "/api/factory/requirements/req-1/revisions", (body) => requirement(2, body as Partial<FactoryRequirementView["current"]>)).on("POST", "/api/factory/requirements/req-1/accept", () => requirement(2, {}, "accepted"));
    expect(box(dialog, /^Files to hand in/)).toHaveValue("delivery-report.md\nnotes.md");
    await userEvent.type(box(dialog, /^Files to hand in/), "{enter}totals.csv");
    await press(dialog, ACCEPT);
    await dialog.findByRole("heading", { name: SECOND });
    expect(sent(a)[0]?.body).toMatchObject({ deliverables: [{ name: "delivery-report.md", required: true }, { name: "notes.md", required: false }, { name: "totals.csv", required: true }] });
  });

  // (In 0.8.2 one field held both: a word meant for the work order was written into the next acceptance.)
  test("a note goes with the work order it was typed for, and into no acceptance", async () => {
    const { a, dialog, onClose } = open({ drafted: requirement(1, {}, "accepted") });
    a.on("POST", "/api/factory/requirements/req-1/revisions", (body) => requirement(2, body as Partial<FactoryRequirementView["current"]>))
      .on("POST", "/api/factory/requirements/req-1/accept", () => requirement(2, {}, "accepted"))
      .on("POST", "/api/factory/requirements/req-1/transfer", () => ({ orderId: "ord-1" }));
    await userEvent.type(await dialog.findByRole("textbox", { name: "A note for the record, if you want one" }), "Before the freeze");
    await press(dialog, "Change it");
    await userEvent.type(box(dialog, /^What should be done/), ", in every browser");
    await press(dialog, ACCEPT);
    await dialog.findByRole("heading", { name: SECOND });
    await press(dialog, GIVE);
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    const [, accepted, given] = sent(a);
    expect(accepted?.body).toMatchObject({ note: "" });
    expect(given?.body).toMatchObject({ note: "Before the freeze", deliveryTarget: "LOCAL_VERIFIED" });
  });

  test("what a conversation cites goes along to be read, by its titles, unless that is unticked; the only project there is, is offered", async () => {
    const cited = { conversationId: "conv-1", sourceRecordIds: ["rec-1", "rec-2"], sourceRecordTitles: ["Session handling", "Redirects"] };
    const first = open(cited, { bindings: [projectBinding()] });
    first.a.on("POST", "/api/factory/requirements", () => withStatus(403, { error: { code: "policy_denied", message: "Not now." } }));
    await waitFor(() => expect(first.dialog.getByRole("combobox", { name: "Project" })).toHaveDisplayValue("Tools"));
    const along = first.dialog.getByRole("checkbox", { name: "Give it the 2 accepted records this conversation cites, to read: Session handling, Redirects" });
    expect(along).toBeChecked();
    await press(first.dialog, ACCEPT);
    await first.dialog.findByText("Not now.");
    await userEvent.click(along);
    await press(first.dialog, ACCEPT);
    await waitFor(() => expect(sent(first.a)).toHaveLength(2));
    expect(sent(first.a).map((c) => c.body)).toMatchObject([{ sourceKind: "ceo_research", conversationId: "conv-1", sourceRecordIds: ["rec-1", "rec-2"], projectBindingId: BINDING_ID }, { sourceRecordIds: [] }]);
  });

  // ---- whether the Factory takes work now --------------------------------------------------------------------------------------

  test("it takes none now: why, and where that is put right; what is wanted can be accepted all the same", async () => {
    const { a, dialog } = open({}, { readiness: factoryWithoutEngineer() });
    a.on("POST", "/api/factory/requirements", (body) => requirement(1, body as Partial<FactoryRequirementView["current"]>)).on("POST", "/api/factory/requirements/req-1/accept", () => requirement(1, {}, "accepted"));
    expect(await dialog.findByText(/^The Software Factory takes no work now\. No engineer yet\./)).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "Open the office's overview" })).toHaveAttribute("href", "#/office");
    await press(dialog, ACCEPT);
    await dialog.findByRole("heading", { name: SECOND });
    expect(dialog.getByRole("button", { name: GIVE })).toHaveAttribute("aria-disabled", "true");
  });

  test("whether it takes work could not be read: that is said, and nothing is claimed", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } }) });
    expect(await dialog.findByText("Whether the Factory takes work now could not be read: The database is restarting.")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: GIVE })).toHaveAttribute("aria-disabled", "true");
    expect(dialog.queryByText(/takes no work now/)).toBeNull();
  });

  test("its engineer has work in hand: this one waits its turn, and that is said before it is given", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: { ...READY, activeOrderId: MISSION_ID } });
    expect(await dialog.findByText(/Its engineer has other work in hand, so this one waits its turn\.$/)).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: GIVE })).not.toHaveAttribute("aria-disabled");
  });

  // ---- what goes to a repository's provider ---------------------------------------------------------------------------------

  const PULLS = { ...READY, supportedTargets: ["LOCAL_VERIFIED", "PR_VERIFIED"] };

  const closed = (target: DeliveryTarget, by: FactoryTargetClosedBy): FactoryClosedTarget => ({ target, by });
  test("a target nothing on the installation can bring work to is closed, and it is said that it is this installation's", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: { ...PULLS, closedTargets: [closed("STAGING_VERIFIED", "installation"), closed("PRODUCTION_VERIFIED", "installation")] } });
    expect(await dialog.findByText("Nothing on this installation deploys, so no work can be brought to Staging Verified or Production Verified.")).toBeInTheDocument();
    for (const name of [/^Staging Verified Not on this installation/, /^Production Verified Not on this installation/]) expect(dialog.getByRole("radio", { name })).toBeDisabled();
    expect(dialog.queryByRole("link", { name: "Review Company Governance Policies" })).toBeNull();
  });

  test("one the account's policy closes leads to that policy", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: { ...PULLS, supportedTargets: ["LOCAL_VERIFIED", "PR_VERIFIED", "STAGING_VERIFIED"], closedTargets: [closed("PRODUCTION_VERIFIED", "policy")] } });
    expect(await dialog.findByText(/^This account's policy denies deployments to production, so no work can be brought to Production Verified\./)).toBeInTheDocument();
    expect(dialog.getByRole("radio", { name: /^Production Verified Policy closed/ })).toBeDisabled();
    expect(dialog.getByRole("radio", { name: /^Staging Verified/ })).toBeEnabled();
    expect(dialog.getByRole("link", { name: "Review Company Governance Policies" })).toHaveAttribute("href", "#/office/company/policies");
  });

  test("a target beyond this machine needs a project: without one it is said, and nothing can be transferred", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: PULLS });
    const local = await dialog.findByRole("radio", { name: /^Local Verified/ });
    await waitFor(() => expect(dialog.getByRole("radio", { name: /^PR & CI Verified/ })).toBeEnabled());
    await userEvent.click(dialog.getByRole("radio", { name: /^PR & CI Verified/ }));
    expect(dialog.getByText(/^PR & CI Verified needs a project: it says which repositories and branches the work goes to, and which checks have to pass\./)).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "Open the projects" })).toHaveAttribute("href", "#/office/company/integrations");
    expect(dialog.getByRole("button", { name: GIVE })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(local);
    expect(dialog.queryByText(/needs a project/i)).toBeNull();
    expect(dialog.getByRole("button", { name: GIVE })).not.toHaveAttribute("aria-disabled");
  });

  test("the projects could not be read: that is said, and not that one is missing", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: PULLS, bindings: withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } }) });
    await waitFor(() => expect(dialog.getByRole("radio", { name: /^PR & CI Verified/ })).toBeEnabled());
    await userEvent.click(dialog.getByRole("radio", { name: /^PR & CI Verified/ }));
    expect(await dialog.findByText("The project bindings could not be read: The database is restarting.")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: GIVE })).toHaveAttribute("aria-disabled", "true");
  });

  const SITE = "f0000000-0000-4000-8000-000000000007";
  test.each<[string, Parameters<typeof projectBinding>[0], RegExp]>([
    ["names them", { requiredWorkflows: [requiredWorkflow(), requiredWorkflow({ workflowId: "502", name: "Lint" })] }, /They are: CI, Lint\.$/],
    ["names them for one of its repositories", { allowedRepositoryIds: [REPOSITORY_ID, SITE], requiredWorkflows: [requiredWorkflow()] }, /They are: CI\. In 1 of its repositories Tools names none: a pull request there cannot be accepted until it does\.$/],
    ["names none", {}, /Tools names no check yet: its pull request cannot be accepted until it does\.$/],
  ])("which checks have to pass is said before the transfer: the project %s", async (_, config, says) => {
    const { dialog } = open({ drafted: requirement(1, { projectBindingId: BINDING_ID }, "accepted") }, { readiness: PULLS, bindings: [projectBinding(config)] });
    expect(await dialog.findByText(says)).toBeInTheDocument();
    await waitFor(() => expect(dialog.getByRole("button", { name: GIVE })).not.toHaveAttribute("aria-disabled"));
  });

  test.each<[string, boolean, boolean | null, string]>([
    ["asks for each", false, true, "Its pull request waits for your approval."],
    ["would let one go, and the installation too", true, true, "Its pull request goes without asking you once the change is verified, where the policy lets it and it touches nothing Tools holds apart."],
    ["would let one go, and the installation does not", true, false, "Its pull request waits for your approval."],
    ["would let one go, and what the installation does could not be read", true, null, "Its pull request goes without asking you once the change is verified, if this installation lets it. Otherwise it waits for your approval."],
  ])("what waits for its owner is what both let: the project %s", async (_, automaticPullRequests, installation, says) => {
    const engine = installation === null ? undefined : factoryPlugin({}, { defaults: { ...factoryPlugin().defaults!, automaticPullRequests: installation } });
    const { dialog } = open({ drafted: requirement(1, { projectBindingId: BINDING_ID }, "accepted") }, { readiness: PULLS, bindings: [projectBinding({ automaticPullRequests })], engine });
    expect(await dialog.findByText(says)).toBeInTheDocument();
    await userEvent.click(dialog.getByRole("radio", { name: /^Local Verified/ }));
    expect(dialog.getByText("Only your acceptance of the result: nothing goes outside.")).toBeInTheDocument();
  });

  test("no answer to a transfer: pressed again it is the same one time, so no second order can come of it", async () => {
    const onTransferred = vi.fn();
    const { a, dialog, onClose } = open({ drafted: requirement(1, {}, "accepted"), onTransferred });
    let times = 0;
    a.on("POST", "/api/factory/requirements/req-1/transfer", () => {
      times += 1;
      if (times === 1) throw new TypeError("Failed to fetch");
      return { orderId: "ord-1" };
    });
    await waitFor(() => expect(dialog.getByRole("button", { name: GIVE })).not.toHaveAttribute("aria-disabled"));
    await press(dialog, GIVE);
    await waitFor(() => expect(sent(a)).toHaveLength(1));
    await waitFor(() => expect(dialog.getByRole("button", { name: GIVE })).not.toHaveAttribute("aria-disabled"));
    await press(dialog, GIVE);
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    const keys = sent(a).map((c) => c.headers["idempotency-key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(onTransferred).toHaveBeenCalledWith({ orderId: "ord-1" });
  });
});
