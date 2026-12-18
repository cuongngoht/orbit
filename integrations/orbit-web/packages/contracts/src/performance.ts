// EMPLOYEE AND DEPARTMENT PERFORMANCE MEASURES (Orbit Web 0.8.2, P7): derived strictly from real workforce and
// intelligence records inside a single snapshot -- never guessed, never fabricated when no work has finished.
// Every rate is a fraction in [0, 1], or null when its denominator is zero.

export const PERFORMANCE_WINDOWS = ["7d", "30d", "90d", "all"] as const;
export type PerformanceWindow = (typeof PERFORMANCE_WINDOWS)[number];

export const PERFORMANCE_WINDOW_TEXT: Record<PerformanceWindow, string> = {
  "7d": "Last 7 days",
  "30d": "Last 30 days",
  "90d": "Last 90 days",
  all: "All time",
};

export const isPerformanceWindow = (v: unknown): v is PerformanceWindow => typeof v === "string" && (PERFORMANCE_WINDOWS as readonly string[]).includes(v);

export function performanceWindowOf(v: unknown, fallback: PerformanceWindow = "30d"): PerformanceWindow | null {
  if (v === undefined || v === null || v === "") return fallback;
  return isPerformanceWindow(v) ? v : null;
}

export interface AssignmentBreakdown {
  total: number;
  completed: number;
  inProgress: number;
  queued: number;
  blocked: number;
  failed: number;
  cancelled: number;
}

export interface RunBreakdown {
  total: number;
  succeeded: number;
  failed: number;
  interrupted: number;
  totalDurationMs: number;
}

export interface ClarificationBreakdown {
  asked: number;
  answered: number;
}

export interface ExperienceBreakdown {
  taken: number;
  active: number;
  quarantined: number;
  invalid: number;
}

export interface PerformanceMetrics {
  assignments: AssignmentBreakdown;
  resolvedCount: number;
  // Fraction [0, 1] of resolved assignments that were accepted (null when resolvedCount is 0).
  completionRate: number | null;
  // Fraction [0, 1] of completed assignments accepted on their first hand-in with no revision requested (null when completed is 0).
  firstPassAcceptanceRate: number | null;
  // Mean hand-in revisions per completed assignment (null when completed is 0).
  revisionsPerCompleted: number | null;
  onTimeCount: number;
  withDeadlineCount: number;
  // Fraction [0, 1] of completed assignments with a deadline finished on or before their deadline (null when withDeadlineCount is 0).
  onTimeRate: number | null;
  // Median milliseconds from creation to finish across completed assignments (null when completed is 0).
  medianTurnaroundMs: number | null;
  runs: RunBreakdown;
  clarifications: ClarificationBreakdown;
  experiences: ExperienceBreakdown;
  // Plain-English sample basis so low-sample numbers are always read with context.
  basis: string;
}

export interface EmployeePerformance {
  employeeId: string;
  employeeName: string;
  departmentId: string | null;
  departmentName: string | null;
  employment: string;
  window: PerformanceWindow;
  windowStart: string | null;
  asOf: string;
  metrics: PerformanceMetrics;
}

export interface EmployeePerformanceRow {
  employeeId: string;
  employeeName: string;
  employment: string;
  completed: number;
  resolvedCount: number;
  completionRate: number | null;
  firstPassAcceptanceRate: number | null;
  onTimeRate: number | null;
  medianTurnaroundMs: number | null;
  experiencesActive: number;
}

export interface DepartmentPerformance {
  departmentId: string;
  departmentName: string;
  memberCount: number;
  activeMemberCount: number;
  window: PerformanceWindow;
  windowStart: string | null;
  asOf: string;
  metrics: PerformanceMetrics;
  employees: EmployeePerformanceRow[];
}

export interface DepartmentPerformanceSummary {
  departmentId: string;
  departmentName: string;
  memberCount: number;
  activeMemberCount: number;
  completed: number;
  resolvedCount: number;
  completionRate: number | null;
  firstPassAcceptanceRate: number | null;
  onTimeRate: number | null;
  medianTurnaroundMs: number | null;
  experiencesActive: number;
}

export interface OfficePerformance {
  window: PerformanceWindow;
  windowStart: string | null;
  asOf: string;
  employeeCount: number;
  unassignedCount: number;
  company: PerformanceMetrics;
  departments: DepartmentPerformanceSummary[];
}
