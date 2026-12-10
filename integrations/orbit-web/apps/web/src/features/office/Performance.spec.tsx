import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { DepartmentPerformance, EmployeePerformance, OfficePerformance, PerformanceMetrics } from "@orbit-web/contracts";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { rememberSession } from "../../services/account";
import { fakeApi } from "../../testing/fakeApi";
import { authAccount, authSession } from "../../testing/fixtures";
import { EMP_ANA, employeeDetail } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { OfficeView } from "./OfficeView";

const DEPT_ENG = "d1000000-0000-4000-8000-000000000001";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const metricsOf = (overrides: Partial<PerformanceMetrics> = {}): PerformanceMetrics => ({
  assignments: { total: 6, completed: 4, inProgress: 1, queued: 0, blocked: 0, failed: 0, cancelled: 1 },
  resolvedCount: 5,
  completionRate: 0.8,
  firstPassAcceptanceRate: 0.75,
  revisionsPerCompleted: 1.25,
  onTimeCount: 4,
  withDeadlineCount: 4,
  onTimeRate: 1,
  medianTurnaroundMs: 900_000,
  runs: { total: 5, succeeded: 5, failed: 0, interrupted: 0, totalDurationMs: 600_000 },
  clarifications: { asked: 2, answered: 2 },
  experiences: { taken: 2, active: 3, quarantined: 0, invalid: 0 },
  basis: "Based on 5 resolved assignments (4 completed).",
  ...overrides,
});

const emptyMetrics = (): PerformanceMetrics =>
  metricsOf({
    assignments: { total: 0, completed: 0, inProgress: 0, queued: 0, blocked: 0, failed: 0, cancelled: 0 },
    resolvedCount: 0,
    completionRate: null,
    firstPassAcceptanceRate: null,
    revisionsPerCompleted: null,
    onTimeCount: 0,
    withDeadlineCount: 0,
    onTimeRate: null,
    medianTurnaroundMs: null,
    runs: { total: 0, succeeded: 0, failed: 0, interrupted: 0, totalDurationMs: 0 },
    clarifications: { asked: 0, answered: 0 },
    experiences: { taken: 0, active: 0, quarantined: 0, invalid: 0 },
    basis: "No resolved assignments in this window.",
  });

const officePerf = (window: "7d" | "30d" | "90d" | "all" = "30d"): OfficePerformance => ({
  window,
  windowStart: window === "all" ? null : "2026-11-09T12:00:00.000Z",
  asOf: "2026-12-09T12:00:00.000Z",
  employeeCount: 2,
  unassignedCount: 0,
  company: metricsOf(),
  departments: [
    {
      departmentId: DEPT_ENG,
      departmentName: "Engineering",
      memberCount: 2,
      activeMemberCount: 2,
      completed: 4,
      resolvedCount: 5,
      completionRate: 0.8,
      firstPassAcceptanceRate: 0.75,
      onTimeRate: 1,
      medianTurnaroundMs: 900_000,
      experiencesActive: 3,
    },
  ],
});

const deptPerf = (): DepartmentPerformance => ({
  departmentId: DEPT_ENG,
  departmentName: "Engineering",
  memberCount: 2,
  activeMemberCount: 2,
  window: "30d",
  windowStart: "2026-11-09T12:00:00.000Z",
  asOf: "2026-12-09T12:00:00.000Z",
  metrics: metricsOf(),
  employees: [
    {
      employeeId: EMP_ANA,
      employeeName: "Ana",
      employment: "active",
      completed: 4,
      resolvedCount: 5,
      completionRate: 0.8,
      firstPassAcceptanceRate: 0.75,
      onTimeRate: 1,
      medianTurnaroundMs: 900_000,
      experiencesActive: 3,
    },
  ],
});

const empPerf = (empty = false): EmployeePerformance => ({
  employeeId: EMP_ANA,
  employeeName: "Ana",
  departmentId: DEPT_ENG,
  departmentName: "Engineering",
  employment: "active",
  window: "30d",
  windowStart: "2026-11-09T12:00:00.000Z",
  asOf: "2026-12-09T12:00:00.000Z",
  metrics: empty ? emptyMetrics() : metricsOf(),
});

describe("performance page and employee performance tab", () => {
  test("renders company metrics, drills into a department, and switches window", async () => {
    const go = vi.fn();
    const api = fakeApi()
      .on("GET", "/api/performance", (_, url) => officePerf((url.searchParams.get("window") as "7d" | "30d" | "90d" | "all") ?? "30d"))
      .on("GET", `/api/performance/departments/${DEPT_ENG}`, () => deptPerf());

    renderLive(<OfficeView page="performance" item={null} tab={null} go={go} account={authAccount()} />);

    expect(await screen.findByText("By department")).toBeInTheDocument();
    expect(screen.getAllByText("80%").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("75%").length).toBeGreaterThanOrEqual(1);
    expect(screen.getAllByText("15m").length).toBeGreaterThanOrEqual(1);

    await userEvent.selectOptions(screen.getByLabelText("Window"), "90d");
    await waitFor(() => {
      expect(api.calls.some((c) => c.path === "/api/performance?window=90d")).toBe(true);
    });

    await userEvent.click(screen.getByRole("button", { name: "Engineering" }));
    expect(await screen.findByRole("button", { name: "All departments" })).toBeInTheDocument();
    await userEvent.click(await screen.findByRole("button", { name: "Ana" }));
    expect(go).toHaveBeenCalledWith("employee", EMP_ANA, "performance");
  });

  test("renders honest empty dashes on an employee with no resolved work", async () => {
    fakeApi()
      .on("GET", `/api/employees/${EMP_ANA}`, () => employeeDetail())
      .on("GET", `/api/performance/employees/${EMP_ANA}`, () => empPerf(true));

    renderLive(<OfficeView page="employee" item={EMP_ANA} tab="performance" go={vi.fn()} account={authAccount()} />);
    expect(await screen.findByText("No resolved assignments in this window.")).toBeInTheDocument();
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(4);
  });
});
