import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ObjectiveDetail, ObjectiveListResponse, ObjectiveSummary } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { EMP_ANA } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { ObjectivesView } from "./ObjectivesView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const OBJ_ID = "10000000-0000-4000-8000-000000000001";
const KR_ID = "20000000-0000-4000-8000-000000000001";
const PROP_ID = "30000000-0000-4000-8000-000000000001";
const MISSION_ID = "40000000-0000-4000-8000-000000000001";

const summary = (overrides: Partial<ObjectiveSummary> = {}): ObjectiveSummary => ({
  id: OBJ_ID,
  title: "Improve first-pass delivery quality",
  description: "Reduce handoff rework across all teams.",
  scope: "company",
  departmentId: null,
  departmentName: null,
  ownerEmployeeId: EMP_ANA,
  ownerEmployeeName: "Ana",
  state: "active",
  cadence: "weekly",
  targetAt: "2027-01-31T23:59:59.000Z",
  nextEvalAt: "2026-12-16T00:00:00.000Z",
  lastEvalAt: "2026-12-09T00:00:00.000Z",
  lastStatus: "on_track",
  progressPct: 60,
  keyResultCount: 1,
  pendingProposalCount: 1,
  linkedMissionCount: 0,
  createdBy: "owner:acc",
  createdAt: "2026-12-01T00:00:00.000Z",
  updatedAt: "2026-12-09T00:00:00.000Z",
  version: 2,
  ...overrides,
});

const listOf = (items: ObjectiveSummary[] = [summary()]): ObjectiveListResponse => ({
  items,
  counts: {
    total: items.length,
    draft: 0,
    active: items.filter((i) => i.state === "active").length,
    achieved: 0,
    missed: 0,
    cancelled: 0,
  },
  asOf: "2026-12-09T12:00:00.000Z",
});

const detailOf = (accepted = false): ObjectiveDetail => ({
  objective: summary({ linkedMissionCount: accepted ? 1 : 0, pendingProposalCount: accepted ? 0 : 1 }),
  keyResults: [
    {
      id: KR_ID,
      objectiveId: OBJ_ID,
      title: "Playbooks documented",
      metricKind: "manual",
      metricWindow: "30d",
      departmentId: null,
      employeeId: null,
      unit: "docs",
      direction: "increase",
      startValue: 0,
      targetValue: 10,
      currentValue: 6,
      progressPct: 60,
      weight: 1,
      lastMeasuredAt: "2026-12-09T00:00:00.000Z",
      createdAt: "2026-12-01T00:00:00.000Z",
      updatedAt: "2026-12-09T00:00:00.000Z",
      version: 1,
    },
  ],
  evaluations: [
    {
      id: "50000000-0000-4000-8000-000000000001",
      objectiveId: OBJ_ID,
      trigger: "manual",
      status: "on_track",
      progressPct: 60,
      summary: "60% overall (on track) across 1 of 1 key results.",
      measurements: [],
      decisionId: "dec-1",
      actor: "owner:acc",
      evaluatedAt: "2026-12-09T00:00:00.000Z",
    },
  ],
  proposals: [
    {
      id: PROP_ID,
      objectiveId: OBJ_ID,
      title: "Publish review checklist",
      goal: "Create a standard checklist for deliverables.",
      deliverables: [{ name: "checklist.md", required: true }],
      acceptanceCriteria: [],
      target: { kind: "employee", employeeId: EMP_ANA },
      rationale: "Cuts rework on recurring missions.",
      priority: 5,
      deadline: null,
      state: accepted ? "accepted" : "pending",
      proposedBy: "owner:acc",
      decisionId: accepted ? "dec-2" : null,
      decidedBy: accepted ? "owner:acc" : null,
      decidedAt: accepted ? "2026-12-09T12:00:00.000Z" : null,
      decisionReason: null,
      missionId: accepted ? MISSION_ID : null,
      createdAt: "2026-12-08T00:00:00.000Z",
      updatedAt: "2026-12-09T12:00:00.000Z",
      version: accepted ? 2 : 1,
    },
  ],
  missions: accepted
    ? [{ id: MISSION_ID, title: "Publish review checklist", state: "open", proposalId: PROP_ID, createdAt: "2026-12-09T12:00:00.000Z", updatedAt: "2026-12-09T12:00:00.000Z" }]
    : [],
  asOf: "2026-12-09T12:00:00.000Z",
});

const stubOffice = (api: ReturnType<typeof fakeApi>) =>
  api.on("GET", "/api/office", () => ({ office: { name: "Acme" }, departments: [], employees: [{ id: EMP_ANA, name: "Ana" }] }));

describe("ObjectivesView (#/objectives)", () => {
  test("lists objectives, filters by scope, and opens an objective", async () => {
    const go = vi.fn();
    const api = stubOffice(fakeApi()).on("GET", "/api/objectives", () => listOf());
    renderLive(<ObjectivesView item={null} go={go} goMission={vi.fn()} />);

    const card = await screen.findByRole("button", { name: /Improve first-pass delivery quality/ });
    expect(card).toBeInTheDocument();

    await userEvent.selectOptions(screen.getByLabelText("Scope"), "company");
    await waitFor(() => {
      expect(api.calls.some((c) => c.path === "/api/objectives?scope=company")).toBe(true);
    });

    await userEvent.click(await screen.findByRole("button", { name: /Improve first-pass delivery quality/ }));
    expect(go).toHaveBeenCalledWith(OBJ_ID);
  });

  test("renders detail, evaluates objective, accepts work proposal, and links to created mission", async () => {
    const goMission = vi.fn();
    const api = stubOffice(fakeApi())
      .on("GET", `/api/objectives/${OBJ_ID}`, () => detailOf(false))
      .on("POST", `/api/objectives/${OBJ_ID}/evaluate`, () => ({ evaluation: detailOf(false).evaluations[0], detail: detailOf(false) }))
      .on("POST", `/api/objectives/${OBJ_ID}/proposals/${PROP_ID}/decide`, () => detailOf(true));

    renderLive(<ObjectivesView item={OBJ_ID} go={vi.fn()} goMission={goMission} />);
    expect(await screen.findByText("Playbooks documented")).toBeInTheDocument();
    expect(screen.getByText("60% overall (on track) across 1 of 1 key results.")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Evaluate now" }));
    await waitFor(() => {
      expect(api.calls.some((c) => c.method === "POST" && c.path === `/api/objectives/${OBJ_ID}/evaluate`)).toBe(true);
    });

    await userEvent.click(screen.getByRole("button", { name: "Accept & create mission" }));
    await waitFor(() => {
      const call = api.calls.find((c) => c.method === "POST" && c.path === `/api/objectives/${OBJ_ID}/proposals/${PROP_ID}/decide`);
      expect(call?.body).toEqual({ decision: "accept" });
      expect(call?.headers["If-Match"] ?? call?.headers["if-match"]).toBe('"1"');
    });

    const missionLink = await screen.findByRole("button", { name: "Open mission" });
    await userEvent.click(missionLink);
    expect(goMission).toHaveBeenCalledWith(MISSION_ID);
    expect(authAccount()).toBeTruthy();
  });
});
