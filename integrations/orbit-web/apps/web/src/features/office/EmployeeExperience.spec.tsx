import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ExperienceDetail, ExperiencePage } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { EMP_ANA, employeeDetail } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const EXP_ID = "11111111-2222-4333-8444-555555555555";
const MISSION_ID = "aaaaaaaa-bbbb-4ccc-8ddd-eeeeeeeeeeee";

const summary = (state: "active" | "quarantined" | "retired" = "active", version = 4) => ({
  id: EXP_ID,
  employeeId: EMP_ANA,
  missionId: MISSION_ID,
  assignmentId: "bbbbbbbb-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  runId: "cccccccc-bbbb-4ccc-8ddd-eeeeeeeeeeee",
  revision: 1,
  name: "csv-export",
  kind: "lesson" as const,
  title: "Export spreadsheets as CSV",
  summary: "CSV opens cleanly across tools.",
  tags: ["reports"],
  dependencies: ["connector:github"],
  size: 180,
  digest: "a".repeat(64),
  state,
  reason: state === "active" ? "Kept: its employee recalls it from now on." : "Quarantined by a person of the account: Needs check",
  createdAt: "2026-12-05T00:00:00.000Z",
  updatedAt: "2026-12-05T00:05:00.000Z",
  version,
});

const pageOf = (items = [summary()]): ExperiencePage => ({
  items,
  counts: {
    total: items.length,
    active: items.filter((i) => i.state === "active").length,
    accepted: 0,
    quarantined: items.filter((i) => i.state === "quarantined").length,
    retired: items.filter((i) => i.state === "retired").length,
    invalid: 0,
    discarded: 0,
    waiting: 0,
  },
  nextCursor: null,
});

const detailOf = (state: "active" | "quarantined" | "retired" = "active", version = 4, ungranted: string[] = []): ExperienceDetail => ({
  experience: summary(state, version),
  content: '{"kind":"lesson"}\n---\nAlways export tabular reports as CSV.',
  body: "Always export tabular reports as CSV.",
  evidence: [{ ref: "input:request.json", record: { kind: "input" } }],
  ungrantedDependencies: ungranted,
  history: [
    { seq: 1, state: "candidate", reason: "Taken with hand-in 1.", actor: "system:intelligence", decisionId: null, at: "2026-12-05T00:00:00.000Z" },
    { seq: 4, state, reason: state === "active" ? "Kept." : "Quarantined by owner.", actor: state === "active" ? "system:intelligence" : "owner:acc", decisionId: null, at: "2026-12-05T00:05:00.000Z" },
  ],
});

describe("employee experience tab", () => {
  test("shows an honest empty state when the employee has no experience notes", async () => {
    fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", `/api/employees/${EMP_ANA}/experiences`, () => pageOf([]));
    renderLive(<OfficeView page="employee" item={EMP_ANA} tab="experience" go={vi.fn()} account={authAccount()} />);
    expect(await screen.findByText("No experience notes yet")).toBeInTheDocument();
  });

  test("lists notes, opens detail with evidence/dependencies/history, and quarantines with a reason", async () => {
    const api = fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", `/api/employees/${EMP_ANA}/experiences`, () => pageOf())
      .on("GET", `/api/experiences/${EXP_ID}`, () => detailOf("active", 4, ["connector:github"]))
      .on("POST", `/api/experiences/${EXP_ID}/quarantine`, () => detailOf("quarantined", 5, ["connector:github"]));

    renderLive(<OfficeView page="employee" item={EMP_ANA} tab="experience" go={vi.fn()} account={authAccount()} />);
    const itemBtn = await screen.findByRole("button", { name: /Export spreadsheets as CSV/ });
    await userEvent.click(itemBtn);

    expect(await screen.findByText("Always export tabular reports as CSV.")).toBeInTheDocument();
    expect(screen.getByText("input:request.json")).toBeInTheDocument();
    expect(screen.getByText(/connector:github · Not currently held/)).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Quarantine" }));
    const reasonInput = await screen.findByPlaceholderText("Explain why you are taking this action");
    await userEvent.type(reasonInput, "Needs review");
    await userEvent.click(screen.getByRole("button", { name: "Confirm" }));

    await waitFor(() => {
      const call = api.calls.find((c) => c.method === "POST" && c.path === `/api/experiences/${EXP_ID}/quarantine`);
      expect(call?.body).toEqual({ reason: "Needs review" });
      expect(call?.headers["if-match"]).toBe('"4"');
    });
    expect(await screen.findByRole("button", { name: "Restore" })).toBeInTheDocument();
  });
});
