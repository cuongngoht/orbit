// A `repository.pull_request` APPROVAL (0.9.0, ADR 0067 F8): the owner reads the pull request as it would be opened -- its
// title, where it goes, why they are asked, which held-apart files it touches, its description and its change in full -- and
// is told before they approve what Orbit Web does with it, and that it does it once.
import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ApprovalView } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { ORDER_ID, PROPOSAL_ID, PULL_APPROVAL_ID } from "../../testing/factoryFixtures";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { approval, authSession } from "../../testing/fixtures";
import { MISSION_ID } from "../../testing/officeFixtures";
import { renderUi } from "../../testing/render";
import { ApprovalCard } from "./ApprovalCard";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const PATCH = "diff --git a/sum.mjs b/sum.mjs\n--- a/sum.mjs\n+++ b/sum.mjs\n@@ -1 +1 @@\n-export const a = 1;\n+export const a = 2;\n";
const asked = (params: Record<string, unknown> = {}, over: Partial<ApprovalView> = {}): ApprovalView =>
  approval({
    id: PULL_APPROVAL_ID,
    action: "repository.pull_request",
    summary: 'Open a pull request on GitHub acme/tools (orbit/totals → main): "Totals agree"',
    params: {
      proposalId: PROPOSAL_ID,
      orderId: ORDER_ID,
      connector: "github",
      repository: "acme/tools",
      baseBranch: "main",
      headBranch: "orbit/totals",
      baseCommit: "a".repeat(40),
      headCommit: "b".repeat(40),
      candidateTree: "c".repeat(40),
      operationDigest: "d".repeat(64),
      title: "Totals agree",
      body: "Totals are summed once.\n\nVerified by Orbit Web.",
      commitMessage: "Sum totals once",
      draft: false,
      verifiedCandidateTree: "c".repeat(40),
      verificationSummary: "PASS (2 passed / 0 failed / 0 skipped)",
      patch: PATCH,
      missionId: MISSION_ID,
      why: "the project Tools does not let one go without a person's approval",
      ...params,
    },
    ...over,
  });
const show = (a: ApprovalView) => {
  const onChanged = vi.fn();
  renderUi(<ApprovalCard approval={a} onChanged={onChanged} />);
  return { onChanged, detail: screen.getByRole("region", { name: "The pull request it would open" }) };
};

describe("a pull request's approval", () => {
  test("shows it as it would be opened, why the owner is asked, and leads to its work", async () => {
    const { detail } = show(asked());
    expect(within(detail).getByText("Totals agree")).toBeInTheDocument();
    expect(within(detail).getByText("acme/tools · orbit/totals onto main")).toBeInTheDocument();
    expect(within(detail).getByText("You are asked because the project Tools does not let one go without a person's approval.")).toBeInTheDocument();
    expect(within(detail).getByRole("link", { name: "Open its work" })).toHaveAttribute("href", `#/office/mission/${MISSION_ID}`);
    expect(within(detail).getByText(/never writes over a branch that is there, and never merges/)).toBeInTheDocument();
    expect(within(detail).queryByText("Draft")).toBeNull();
    expect(within(detail).queryByText("It touches files that are held apart:")).toBeNull();

    // Its description and its change in full, for the keyboard too.
    await userEvent.click(within(detail).getByText("Its description (3 lines)"));
    expect(within(detail).getByRole("region", { name: "Its description" })).toHaveTextContent("Totals are summed once. Verified by Orbit Web.");
    await userEvent.click(screen.getByText("The change itself (1 KiB, 6 lines)"));
    const change = screen.getByRole("region", { name: "The change itself" });
    expect(change).toHaveTextContent("+export const a = 2;");
    expect(change).toHaveAttribute("tabindex", "0");
    expect(screen.getByText("Verified by Orbit Web before it was proposed")).toBeInTheDocument();
  });

  test("says what it binds by name, and never twice", () => {
    show(asked());
    const table = screen.getByRole("table", { name: "What exactly is approved" });
    expect(within(table).getAllByRole("row").map((r) => within(r).getAllByRole("cell")[0]?.textContent)).toEqual(["proposal", "work order", "made on", "commit", "tree", "digest of all of it", "commit message", "fingerprint"]);
    for (const shown of ["Totals agree", "orbit/totals", MISSION_ID]) expect(within(table).queryByText(shown)).toBeNull();
  });

  test("names each held-apart file it touches, and that it is a draft", () => {
    const { detail } = show(asked({ draft: true, guardedPaths: "docker/compose.yaml\n.github/workflows/ci.yml", why: "it touches docker/compose.yaml and .github/workflows/ci.yml" }));
    expect(within(detail).getByText("Draft")).toBeInTheDocument();
    expect(within(detail).getByText(/It touches files that are held apart:/)).toBeInTheDocument();
    expect(within(detail).getAllByRole("listitem").map((x) => x.textContent)).toEqual(["docker/compose.yaml", ".github/workflows/ci.yml"]);
  });

  test("the engineer's words are text: nothing of them becomes part of the page", () => {
    const { detail } = show(asked({ title: "<img src=x onerror=alert(1)>", body: "[a link](javascript:alert(1))" }));
    expect(within(detail).getByText("<img src=x onerror=alert(1)>")).toBeInTheDocument();
    expect(detail.querySelector("img")).toBeNull();
    expect(within(detail).getAllByRole("link")).toHaveLength(1);
  });

  test("approving says what is done with it, and binds the fingerprint shown", async () => {
    const api = fakeApi().on("POST", `/api/governance/approvals/${PULL_APPROVAL_ID}/grant`, () => asked({}, { state: "consumed", result: "ok", outcome: "let go: Orbit Web makes its branch next, then opens it" }));
    const { onChanged } = show(asked());
    await userEvent.click(screen.getByRole("button", { name: "Approve…" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog).toHaveTextContent("Orbit Web then makes the branch and opens the pull request itself");
    expect(dialog).toHaveTextContent("otherwise nothing is sent");
    await userEvent.click(within(dialog).getByRole("button", { name: "Approve" }));
    await waitFor(() => expect(onChanged).toHaveBeenCalledTimes(1));
    expect(api.calls.map((c) => c.body)).toEqual([{ fingerprint: approval().fingerprint }]);
  });

  test("one that no longer fits is refused with why, and still waits", async () => {
    fakeApi().on("POST", `/api/governance/approvals/${PULL_APPROVAL_ID}/grant`, () => withStatus(409, { error: { code: "action_not_current", message: "The approved action may no longer run as it stands now: main is at 1234 now, and the change was verified on aaaa." } }));
    const { onChanged } = show(asked());
    await userEvent.click(screen.getByRole("button", { name: "Approve…" }));
    await userEvent.click(within(await screen.findByRole("dialog")).getByRole("button", { name: "Approve" }));
    expect(await screen.findByText(/main is at 1234 now, and the change was verified on aaaa/)).toBeInTheDocument();
    expect(onChanged).not.toHaveBeenCalled();
  });

  test("what the Factory does outside in one step says that it is let go once, and what makes it stale", () => {
    renderUi(<ApprovalCard approval={approval({ action: "deployment.staging", summary: "Deploy Tools to staging", params: { orderId: ORDER_ID, target: "staging:tools" } })} onChanged={vi.fn()} />);
    expect(screen.queryByRole("region", { name: "The pull request it would open" })).toBeNull();
    expect(screen.getByText(/Approving lets this one operation go, once/)).toBeInTheDocument();
  });
});

// A connector's own write (not the Factory's): its proof is shown, and a long change is folded and told of by its size.
test("a connector's pull request says what was verified of it, and folds a long change instead of listing it", () => {
  const patch = "diff --git a/a.ts b/a.ts\n+++ b/a.ts\n+export const x = 1;\n".repeat(40);
  const a = approval({ action: "connector.write", summary: "Open pull request on GitHub acme/shop", params: { connector: "github", operation: "pull_request", target: "github:acme/shop:feat/pricing->main", verifiedCandidateTree: "d729977594745027e8649e3c7cda37aa64adb793", verificationSummary: "PASS (20 passed / 0 failed / 0 skipped)", patch } });
  renderUi(<ApprovalCard approval={a} onChanged={vi.fn()} />);
  expect(screen.getByText("Verified by Orbit Web before it was proposed")).toBeInTheDocument();
  expect(screen.getByText(/d72997759474/)).toBeInTheDocument();
  expect(screen.getByText(/^The change itself \(\d+ KiB, 120 lines\)$/)).toBeInTheDocument();
  expect(screen.queryByRole("cell", { name: "patch" })).toBeNull();
});
