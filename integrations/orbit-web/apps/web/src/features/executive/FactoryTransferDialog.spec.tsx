// A software requirement on its way to the Factory: drafted once, whatever is refused after it; said in other words as a new
// revision; accepted by one press and transferred by another; and gone on with where it was left.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DeliveryTarget, FactoryClosedTarget, FactoryReadinessView, FactoryRequirementView, FactoryTargetClosedBy } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { BINDING_ID, REPOSITORY_ID, projectBinding, requiredWorkflow } from "../../testing/factoryFixtures";
import { fakeApi, withStatus, type FakeApi } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { renderLive } from "../../testing/render";
import { FactoryTransferDialog, type FactoryTransferDialogProps } from "./FactoryTransferDialog";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const READY = { status: "READY", departmentId: "d-sf", employeeId: "e-sf", employeeName: "Factory Engineer", appointmentId: "a-sf", slotRevision: 2, suspended: false, resourceStrategy: "MAX_AUTHORIZED", supportedTargets: ["LOCAL_VERIFIED"], closedTargets: [], blockers: [], activeOrderId: null } as unknown as FactoryReadinessView;

// The requirement as the server keeps it: each revision with a digest of its own.
function requirement(n: number, over: Partial<FactoryRequirementView["current"]> = {}, state: FactoryRequirementView["state"] = "draft"): FactoryRequirementView {
  const digest = String(n).repeat(64);
  const current = { id: `rev-${n}`, requirementId: "req-1", revisionNo: n, digest, state, sourceKind: "direct", conversationId: null, proposalId: null, sourceMissionIds: [], sourceRecordIds: [], handoffHashes: [], fileHashes: [], objective: "Keep the session over a redirect", functionalRequirements: ["The cookie is kept"], nonFunctionalRequirements: [], acceptanceCriteria: [{ id: "AC-1", description: "The session survives" }, { id: "AC-2", description: "A test shows it" }], constraints: ["No new dependency"], exclusions: ["No schema change"], risks: ["Old browsers", "Two tabs"], deliverables: [{ name: "delivery-report.md", required: true }], projectBindingId: null, ...over };
  return { id: "req-1", state, version: n + (state === "accepted" ? 1 : 0), revisionId: current.id, revisionNo: n, digest, current, createdAt: "", updatedAt: "" } as unknown as FactoryRequirementView;
}

// (`has`: what is there to be read when it opens.)
function open(over: Partial<FactoryTransferDialogProps> = {}, has: { readiness?: unknown; bindings?: unknown } = {}) {
  const onClose = vi.fn();
  const a = fakeApi().on("GET", "/api/factory/readiness", () => has.readiness ?? READY).on("GET", "/api/factory/bindings", () => has.bindings ?? []);
  renderLive(<FactoryTransferDialog open initialObjective="Keep the session over a redirect" onClose={onClose} {...over} />);
  return { a, onClose, dialog: within(screen.getByRole("dialog")) };
}
const sent = (a: FakeApi) => a.calls.filter((c) => c.method === "POST");
const press = (dialog: ReturnType<typeof within>, name: string) => userEvent.click(dialog.getByRole("button", { name }));
const box = (dialog: ReturnType<typeof within>, name: RegExp) => dialog.getByRole("textbox", { name });

describe("a software requirement", () => {
  test("refused at its acceptance, it stays the one that was drafted: the next press accepts it, and drafts no second one", async () => {
    const { a, dialog } = open();
    let times = 0;
    a.on("POST", "/api/factory/requirements", (body) => requirement(1, body as Partial<FactoryRequirementView["current"]>)).on("POST", "/api/factory/requirements/req-1/accept", () => ((times += 1) === 1 ? withStatus(403, { error: { code: "policy_denied", message: "The policy does not allow it now." } }) : requirement(1, {}, "accepted")));
    await press(dialog, "Accept Requirement");
    expect(await dialog.findByText("The policy does not allow it now.")).toBeInTheDocument();
    await press(dialog, "Accept Requirement");
    expect(await dialog.findByRole("heading", { name: "Preview & Authorize Transfer" })).toHaveFocus();
    expect(sent(a).map((c) => c.path)).toEqual(["/api/factory/requirements", "/api/factory/requirements/req-1/accept", "/api/factory/requirements/req-1/accept"]);
  });

  test("left as a draft where it can be: nothing is accepted, and it is drafted by who asked for it, under one key", async () => {
    const draftWith = vi.fn(async () => requirement(1));
    const { a, dialog, onClose } = open({ draftWith });
    await press(dialog, "Save as a draft");
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    expect(draftWith).toHaveBeenCalledWith(expect.objectContaining({ sourceKind: "direct", objective: "Keep the session over a redirect", acceptanceCriteria: [{ id: "AC-1", description: "Independently verified against pinned acceptance criteria" }] }), expect.stringMatching(/.{8,}/));
    expect(sent(a)).toEqual([]);
  });

  test("on its own it is not left as a draft: nobody would find it again", () => {
    expect(open().dialog.queryByRole("button", { name: "Save as a draft" })).toBeNull();
  });

  test("gone on with, it says what it said; in other words it is a new revision, which keeps what this dialog has no field for", async () => {
    const drafted = requirement(1);
    const { a, dialog } = open({ drafted });
    expect(box(dialog, /^Requirement objective/)).toHaveValue("Keep the session over a redirect");
    expect(box(dialog, /^Acceptance criteria/)).toHaveValue("The session survives\nA test shows it");
    expect(box(dialog, /^Risks/)).toHaveValue("Old browsers\nTwo tabs");
    a.on("POST", "/api/factory/requirements/req-1/revisions", (body) => requirement(2, body as Partial<FactoryRequirementView["current"]>)).on("POST", "/api/factory/requirements/req-1/accept", () => requirement(2, {}, "accepted"));
    await userEvent.clear(box(dialog, /^Acceptance criteria/));
    await userEvent.type(box(dialog, /^Acceptance criteria/), "A test shows it{enter}It holds in two tabs");
    await press(dialog, "Accept Requirement");
    await dialog.findByRole("heading", { name: "Preview & Authorize Transfer" });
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
    await press(dialog, "Accept Requirement");
    await dialog.findByRole("heading", { name: "Preview & Authorize Transfer" });
    expect(sent(a).map((c) => c.path)).toEqual(["/api/factory/requirements/req-1/accept"]);
  });

  test("an accepted one opens at its transfer; it can be changed, and is then to be accepted again", async () => {
    const { a, dialog } = open({ drafted: requirement(1, {}, "accepted") });
    expect(dialog.getByRole("heading", { name: "Preview & Authorize Transfer" })).toBeInTheDocument();
    await press(dialog, "Change it");
    expect(dialog.getByRole("heading", { name: "Freeze & Accept Requirement" })).toHaveFocus();
    // Changed back to what was accepted, it is accepted as it is.
    await press(dialog, "Accept Requirement");
    await dialog.findByRole("heading", { name: "Preview & Authorize Transfer" });
    expect(sent(a)).toEqual([]);
    await press(dialog, "Change it");
    a.on("POST", "/api/factory/requirements/req-1/revisions", (body) => requirement(2, body as Partial<FactoryRequirementView["current"]>)).on("POST", "/api/factory/requirements/req-1/accept", () => requirement(2, {}, "accepted"));
    await userEvent.type(box(dialog, /^Requirement objective/), ", in every browser");
    await press(dialog, "Accept Requirement");
    expect(await dialog.findByText(/^Requirement accepted \(rev 2\)/)).toBeInTheDocument();
    expect(sent(a).map((c) => c.path)).toEqual(["/api/factory/requirements/req-1/revisions", "/api/factory/requirements/req-1/accept"]);
  });

  // ---- what goes to a repository's provider ---------------------------------------------------------------------------------

  const PULLS = { ...READY, supportedTargets: ["LOCAL_VERIFIED", "PR_VERIFIED"] };
  const CONFIRM = "Confirm Transfer to Software Factory";

  const closed = (target: DeliveryTarget, by: FactoryTargetClosedBy): FactoryClosedTarget => ({ target, by });
  test("a target nothing on the installation can bring work to is closed, and it is said that it is this installation's", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: { ...PULLS, closedTargets: [closed("STAGING_VERIFIED", "installation"), closed("PRODUCTION_VERIFIED", "installation")] } });
    expect(await dialog.findByText("Nothing on this installation deploys, so no work can be brought to Staging Verified or Production Verified.")).toBeInTheDocument();
    for (const name of ["Staging Verified (STAGING_VERIFIED) — Not on this installation", "Production Verified (PRODUCTION_VERIFIED) — Not on this installation"]) expect(dialog.getByRole("radio", { name })).toBeDisabled();
    expect(dialog.queryByRole("link", { name: "Review Company Governance Policies" })).toBeNull();
  });

  test("one the account's policy closes leads to that policy", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: { ...PULLS, supportedTargets: ["LOCAL_VERIFIED", "PR_VERIFIED", "STAGING_VERIFIED"], closedTargets: [closed("PRODUCTION_VERIFIED", "policy")] } });
    expect(await dialog.findByText(/^This account's policy denies deployments to production, so no work can be brought to Production Verified\./)).toBeInTheDocument();
    expect(dialog.getByRole("radio", { name: "Production Verified (PRODUCTION_VERIFIED) — Policy closed" })).toBeDisabled();
    expect(dialog.getByRole("radio", { name: "Staging Verified (STAGING_VERIFIED)" })).toBeEnabled();
    expect(dialog.getByRole("link", { name: "Review Company Governance Policies" })).toHaveAttribute("href", "#/office/company/policies");
  });

  test("a target beyond this machine needs a project: without one it is said, and nothing can be transferred", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: PULLS });
    const local = await dialog.findByRole("radio", { name: /^Local Verified/ });
    await waitFor(() => expect(dialog.getByRole("radio", { name: /^PR & CI Verified/ })).toBeEnabled());
    await userEvent.click(dialog.getByRole("radio", { name: /^PR & CI Verified/ }));
    expect(dialog.getByText(/^PR & CI Verified needs a project: it says which repositories and branches the work goes to, and which checks have to pass\./)).toBeInTheDocument();
    expect(dialog.getByText("Needs a project")).toBeInTheDocument();
    expect(dialog.getByRole("link", { name: "Open the projects" })).toHaveAttribute("href", "#/office/company/integrations");
    expect(dialog.getByRole("button", { name: CONFIRM })).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(local);
    expect(dialog.queryByText(/needs a project/i)).toBeNull();
    expect(dialog.getByRole("button", { name: CONFIRM })).not.toHaveAttribute("aria-disabled");
  });

  test("the projects could not be read: that is said, and not that one is missing", async () => {
    const { dialog } = open({ drafted: requirement(1, {}, "accepted") }, { readiness: PULLS, bindings: withStatus(503, { error: { code: "unavailable", message: "The database is restarting." } }) });
    await waitFor(() => expect(dialog.getByRole("radio", { name: /^PR & CI Verified/ })).toBeEnabled());
    await userEvent.click(dialog.getByRole("radio", { name: /^PR & CI Verified/ }));
    expect(await dialog.findByText("The project bindings could not be read: The database is restarting.")).toBeInTheDocument();
    expect(dialog.getByRole("button", { name: CONFIRM })).toHaveAttribute("aria-disabled", "true");
  });

  const SITE = "f0000000-0000-4000-8000-000000000007";
  test.each<[string, Parameters<typeof projectBinding>[0], RegExp]>([
    ["names them", { requiredWorkflows: [requiredWorkflow(), requiredWorkflow({ workflowId: "502", name: "Lint" })] }, /They are: CI, Lint\.$/],
    ["names them for one of its repositories", { allowedRepositoryIds: [REPOSITORY_ID, SITE], requiredWorkflows: [requiredWorkflow()] }, /They are: CI\. In 1 of its repositories Tools names none: a pull request there cannot be accepted until it does\.$/],
    ["names none", {}, /Tools names no check yet: its pull request cannot be accepted until it does\.$/],
  ])("which checks have to pass is said before the transfer: the project %s", async (_, config, says) => {
    const { dialog } = open({ drafted: requirement(1, { projectBindingId: BINDING_ID }, "accepted") }, { readiness: PULLS, bindings: [projectBinding(config)] });
    expect(await dialog.findByText(says)).toBeInTheDocument();
    await waitFor(() => expect(dialog.getByRole("button", { name: CONFIRM })).not.toHaveAttribute("aria-disabled"));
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
    await waitFor(() => expect(dialog.getByRole("button", { name: "Confirm Transfer to Software Factory" })).not.toHaveAttribute("aria-disabled"));
    await press(dialog, "Confirm Transfer to Software Factory");
    await waitFor(() => expect(sent(a)).toHaveLength(1));
    await waitFor(() => expect(dialog.getByRole("button", { name: "Confirm Transfer to Software Factory" })).not.toHaveAttribute("aria-disabled"));
    await press(dialog, "Confirm Transfer to Software Factory");
    await waitFor(() => expect(onClose).toHaveBeenCalledTimes(1));
    const keys = sent(a).map((c) => c.headers["idempotency-key"]);
    expect(keys).toHaveLength(2);
    expect(keys[0]).toBe(keys[1]);
    expect(onTransferred).toHaveBeenCalledWith({ orderId: "ord-1" });
  });
});
