// The office's routes, typed: the roster and its departments, employees, missions and the commands on an assignment,
// what needs the owner, the schedules and deliveries, and the company's organization -- its appointments, execution
// defaults and delegation grants. A change names the version it was made against (`If-Match`); a
// mission names the request once (`Idempotency-Key`). Reads follow `office.changed`: an invalidation, never content --
// the page reads what it may read again, and reads everything again when the app stream reopens.
import type {
  AppointRequest,
  AppointmentChangeRequest,
  AppointmentView,
  ArchiveDepartmentRequest,
  CommandResult,
  CompanyAccess,
  CompanyDeletionView,
  CreateMissionRequest,
  CreateScheduleRequest,
  DelegationGrantView,
  Department,
  DepartmentAccess,
  DepartmentPerformance,
  DeliveryDetail,
  DeliveryPage,
  DeliveryState,
  DeliveryView,
  EmployeeDetail,
  EmployeePerformance,
  EmployeeProfile,
  EmployeeRepositories,
  EmployeeTemplate,
  EmploymentRequest,
  ExecutionDefaults,
  ExperienceDetail,
  ExperienceKind,
  ExperiencePage,
  ExperienceState,
  ExperienceSummary,
  GrantDelegationRequest,
  HandOverRequest,
  HireEmployeeRequest,
  Inbox,
  InboxCategory,
  InboxItem,
  MissionAccepted,
  MissionDetail,
  MissionList,
  MissionMessages,
  MissionTarget,
  MissionTargetPreview,
  OccurrenceView,
  PendingReviews,
  Office,
  OfficeArea,
  OfficeChangedData,
  OfficeOperations,
  OfficePerformance,
  PerformanceWindow,
  RegisterRepositoryRequest,
  ReplaceAppointmentRequest,
  RepositoryCatalogEntry,
  ResolveDeliveryRequest,
  ResourcePreset,
  Roster,
  ResponsibleKind,
  RosterStatusFilter,
  ScheduleRule,
  ScheduleRun,
  ScheduleView,
  SetUpOfficeRequest,
  UpdateEmployeeRequest,
  UpdateResourcesRequest,
  UpdateScheduleRequest,
  TeamRoomChange,
} from "@orbit-web/contracts";
import { useEffect, useRef, useState } from "react";
import { useResource, type Loader, type Resource } from "../../hooks/useResource";
import { ApiError, get, idempotent, ifMatch, send } from "../../services/api";
import { useAppEvent, useAppStream } from "../../services/events/AppEvents";

export interface RosterQuery {
  // A department's id, "none" for Unassigned, or null for all.
  department: string | null;
  q: string;
  status: RosterStatusFilter | null;
  // Only employees waiting on this party (owner, employee, team, capacity, orbit): what the Overview's counts link to.
  waitingFor?: ResponsibleKind | null;
  cursor?: string | null;
}

const query = (params: Record<string, string | null | undefined>): string => {
  const q = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) if (v !== null && v !== undefined && v !== "") q.set(k, v);
  const s = q.toString();
  return s ? `?${s}` : "";
};

const id = (v: string): string => encodeURIComponent(v);

// The account's deliveries a page lists: one destination's, in one state, from a cursor (newest first).
export interface DeliveryQuery {
  destinationId?: string | null;
  state?: DeliveryState | null;
  cursor?: string | null;
}

// The command a page asks of an assignment, as its route names it.
export type AssignmentCommand = "accept" | "request-revision" | "cancel" | "pause" | "resume" | "retry" | "answer";

// A revision of an employee's profile, as a restore copies it.
export interface ProfileRevisionContent {
  revision: number;
  profile: EmployeeProfile;
}

// What a person may do to an appointment that has an incumbent, besides replacing it, as its route names it.
export type AppointmentChange = "suspend" | "reinstate" | "revoke";

export const office = {
  roster: (r: RosterQuery, signal?: AbortSignal) =>
    get<Roster>(`/api/office/roster${query({ department: r.department, q: r.q.trim(), status: r.status, waitingFor: r.waitingFor ?? null, cursor: r.cursor ?? null })}`, signal),
  // Every employee's operational status with the company's and each department's counts, from one snapshot (0.8.2).
  operations: (cursor: string | null = null, signal?: AbortSignal) => get<OfficeOperations>(`/api/office/operations${query({ cursor })}`, signal),
  setUp: (body: SetUpOfficeRequest) => send<Office>("POST", "/api/office/setup", body),
  // (0.9.1, ADR 0068) The company deleted by its owner: what goes with it, or how far that is; and the ask itself, its name
  // typed back, against the version read.
  companyDeletion: (signal?: AbortSignal) => get<CompanyDeletionView>("/api/office/deletion", signal),
  deleteCompany: (version: number, confirmName: string) => send<CompanyDeletionView>("DELETE", "/api/office", { confirmName }, ifMatch(version)),
  createDepartment: (name: string) => send<Department>("POST", "/api/office/departments", { name }),
  renameDepartment: (d: Department, name: string) => send<Department>("PATCH", `/api/office/departments/${id(d.id)}`, { name }, ifMatch(d.version)),
  archiveDepartment: (d: Department, body: ArchiveDepartmentRequest) => send<Department>("POST", `/api/office/departments/${id(d.id)}/archive`, body, ifMatch(d.version)),
  // Execution defaults, saved whole: the company's against the office's version, a department's against its own.
  setCompanyDefaults: (o: Office, defaults: ExecutionDefaults) => send<Office>("PATCH", "/api/office/defaults", { defaults }, ifMatch(o.version)),
  setDepartmentDefaults: (d: Department, defaults: ExecutionDefaults) => send<Department>("PATCH", `/api/office/departments/${id(d.id)}`, { defaults }, ifMatch(d.version)),
  // (0.8.2) What a department is for, in a person's words: what the CEO routes work by.
  setResponsibilities: (d: Department, responsibilities: string) => send<Department>("PATCH", `/api/office/departments/${id(d.id)}`, { responsibilities }, ifMatch(d.version)),
  // (0.8.2) What the company's employees may use: the company's rules and the repositories it registered, and one
  // department's rules and mailbox grants. Registering a repository opens company read-write access by default.
  companyAccess: (signal?: AbortSignal) => get<CompanyAccess>("/api/company/access", signal),
  registerRepository: (body: RegisterRepositoryRequest) => send<RepositoryCatalogEntry>("POST", "/api/company/repositories", body),
  archiveRepository: (entryId: string) => send<RepositoryCatalogEntry>("DELETE", `/api/company/repositories/${id(entryId)}`),
  departmentAccess: (departmentId: string, signal?: AbortSignal) => get<DepartmentAccess>(`/api/departments/${id(departmentId)}/access`, signal),
  // (0.8.2) An employee's managed repositories: each line of its copies with its state and revisions; one repository
  // synced with its upstream now, or its copy removed from the employee's volume (a person's only). Both answer the
  // employee's repositories as they stand after it.
  employeeRepositories: (employeeId: string, signal?: AbortSignal) => get<EmployeeRepositories>(`/api/employees/${id(employeeId)}/repositories`, signal),
  syncRepository: (employeeId: string, repositoryId: string) => send<EmployeeRepositories>("POST", `/api/employees/${id(employeeId)}/repositories/${id(repositoryId)}/sync`),
  removeRepository: (employeeId: string, repositoryId: string) => send<EmployeeRepositories>("DELETE", `/api/employees/${id(employeeId)}/repositories/${id(repositoryId)}`),
  // The company's authority: an empty slot is appointed to; an incumbent is replaced, suspended, reinstated or revoked
  // against the version of the appointment read.
  appoint: (body: AppointRequest) => send<AppointmentView>("POST", "/api/office/appointments", body),
  replaceAppointment: (appointmentId: string, version: number, body: ReplaceAppointmentRequest) => send<AppointmentView>("POST", `/api/office/appointments/${id(appointmentId)}/replace`, body, ifMatch(version)),
  changeAppointment: (appointmentId: string, version: number, change: AppointmentChange, body: AppointmentChangeRequest) => send<AppointmentView>("POST", `/api/office/appointments/${id(appointmentId)}/${change}`, body, ifMatch(version)),
  // Whom an employee who holds no appointment may give work to.
  grantDelegation: (employeeId: string, body: GrantDelegationRequest) => send<DelegationGrantView>("POST", `/api/employees/${id(employeeId)}/delegation-grants`, body),
  revokeDelegation: (g: DelegationGrantView) => send<{ ok: true }>("POST", `/api/delegation-grants/${id(g.id)}/revoke`, {}, ifMatch(g.version)),
  templates: () => get<EmployeeTemplate[]>("/api/office/templates"),
  presets: () => get<ResourcePreset[]>("/api/office/resource-presets"),
  hire: (body: HireEmployeeRequest) => send<EmployeeDetail>("POST", "/api/employees", body),
  employee: (employeeId: string, signal?: AbortSignal) => get<EmployeeDetail>(`/api/employees/${id(employeeId)}`, signal),
  profileRevision: (employeeId: string, revision: number) => get<ProfileRevisionContent>(`/api/employees/${id(employeeId)}/revisions/${revision}`),
  updateEmployee: (e: EmployeeDetail, body: UpdateEmployeeRequest) => send<EmployeeDetail>("PATCH", `/api/employees/${id(e.id)}`, body, ifMatch(e.version)),
  updateResources: (e: EmployeeDetail, body: UpdateResourcesRequest) => send<EmployeeDetail>("PATCH", `/api/employees/${id(e.id)}/resources`, body, ifMatch(e.version)),
  retrySandbox: (e: EmployeeDetail) => send<EmployeeDetail>("POST", `/api/employees/${id(e.id)}/sandbox/retry`, {}, ifMatch(e.version)),
  moveEmployee: (e: EmployeeDetail, departmentId: string | null) => send<EmployeeDetail>("POST", `/api/employees/${id(e.id)}/department`, { departmentId }, ifMatch(e.version)),
  employment: (e: EmployeeDetail, body: EmploymentRequest) => send<EmployeeDetail>("POST", `/api/employees/${id(e.id)}/employment`, body, ifMatch(e.version)),
  // Who a target would go to now -- an employee, a department's manager in office, the CEO -- or why nobody would: what a
  // new mission then names as its `expectedAssignee`.
  targetPreview: (target: MissionTarget) =>
    get<MissionTargetPreview>(`/api/missions/target${query({ kind: target.kind, employeeId: target.kind === "employee" ? target.employeeId : null, departmentId: target.kind === "department" ? target.departmentId : null })}`),
  createMission: (body: CreateMissionRequest, key: string) => send<MissionAccepted>("POST", "/api/missions", body, idempotent(key)),
  missions: (state: "open" | "closed", cursor: string | null = null, signal?: AbortSignal) => get<MissionList>(`/api/missions${query({ state, cursor })}`, signal),
  mission: (missionId: string, signal?: AbortSignal) => get<MissionDetail>(`/api/missions/${id(missionId)}`, signal),
  teamRoom: (missionId: string) => get<TeamRoomChange[]>(`/api/missions/${id(missionId)}/team-room`),
  // The mission's exchanges as one thread: work given, questions and answers, hand-ins with their files, reviews.
  messages: (missionId: string) => get<MissionMessages>(`/api/missions/${id(missionId)}/messages`),
  command: (assignmentId: string, version: number, command: AssignmentCommand, body?: unknown) => send<CommandResult>("POST", `/api/assignments/${id(assignmentId)}/${command}`, body ?? {}, ifMatch(version)),
  // Open work handed to another employee, and blocked or paused work continued on its employee's profile in effect now --
  // each against the version of the assignment read.
  handOver: (assignmentId: string, version: number, body: HandOverRequest) => send<CommandResult>("POST", `/api/assignments/${id(assignmentId)}/hand-over`, body, ifMatch(version)),
  repin: (assignmentId: string, version: number) => send<CommandResult>("POST", `/api/assignments/${id(assignmentId)}/repin`, {}, ifMatch(version)),
  // What a lead shared with a part of its team, taken back: every attempt that holds it is stopped.
  revokeShare: (shareId: string) => send<{ id: string; revokedAt: string }>("POST", `/api/data-shares/${id(shareId)}/revoke`, {}),
  // (0.8.2) Every hand-in that waits for a review, across missions: who reviews it, which revision, since when, and why
  // its review has not started -- with the new work held back so that reviews start first.
  pendingReviews: (signal?: AbortSignal) => get<PendingReviews>("/api/reviews/pending", signal),
  inbox: (state: "open" | "history", cursor: string | null = null, category: InboxCategory = "all", signal?: AbortSignal) =>
    get<Inbox>(`/api/inbox${query({ state, cursor, category: state === "open" && category !== "all" ? category : null })}`, signal),
  // A notice (a report delivered to Needs me) read: it leaves the open items; nothing is decided.
  acknowledge: (itemId: string) => send<InboxItem>("POST", `/api/inbox/${id(itemId)}/acknowledge`, {}),
  schedules: () => get<ScheduleView[]>("/api/schedules"),
  createSchedule: (body: CreateScheduleRequest) => send<ScheduleView>("POST", "/api/schedules", body),
  previewSchedule: (rule: ScheduleRule) => send<ScheduleRun[]>("POST", "/api/schedules/preview", { rule }),
  updateSchedule: (s: ScheduleView, body: UpdateScheduleRequest) => send<ScheduleView>("PATCH", `/api/schedules/${id(s.id)}`, body, ifMatch(s.version)),
  occurrences: (scheduleId: string) => get<OccurrenceView[]>(`/api/schedules/${id(scheduleId)}/occurrences`),
  // The account's deliveries, a page at a time; one delivery with its tries and exactly what it sends.
  deliveries: (q: DeliveryQuery, signal?: AbortSignal) => get<DeliveryPage>(`/api/deliveries${query({ destinationId: q.destinationId, state: q.state, cursor: q.cursor })}`, signal),
  delivery: (deliveryId: string, signal?: AbortSignal) => get<DeliveryDetail>(`/api/deliveries/${id(deliveryId)}`, signal),
  // A person's word on a delivery, against the version of it they read.
  resolveDelivery: (d: DeliveryView, body: ResolveDeliveryRequest) => send<DeliveryView>("POST", `/api/deliveries/${id(d.id)}/resolve`, body, ifMatch(d.version)),
  // An employee's experience notes (P6-4): list, inspect detail & history, quarantine, restore, retire.
  experiences: (employeeId: string, q: { state?: ExperienceState | null; kind?: ExperienceKind | null; q?: string; cursor?: string | null }, signal?: AbortSignal) =>
    get<ExperiencePage>(`/api/employees/${id(employeeId)}/experiences${query({ state: q.state, kind: q.kind, q: q.q?.trim(), cursor: q.cursor })}`, signal),
  experience: (experienceId: string, signal?: AbortSignal) => get<ExperienceDetail>(`/api/experiences/${id(experienceId)}`, signal),
  quarantineExperience: (e: Pick<ExperienceSummary, "id" | "version">, reason: string) =>
    send<ExperienceDetail>("POST", `/api/experiences/${id(e.id)}/quarantine`, { reason }, ifMatch(e.version)),
  retireExperience: (e: Pick<ExperienceSummary, "id" | "version">, reason: string) =>
    send<ExperienceDetail>("POST", `/api/experiences/${id(e.id)}/retire`, { reason }, ifMatch(e.version)),
  restoreExperience: (e: Pick<ExperienceSummary, "id" | "version">, reason: string) =>
    send<ExperienceDetail>("POST", `/api/experiences/${id(e.id)}/restore`, { reason }, ifMatch(e.version)),
  // Performance measures (0.8.2, P7): company, department, and employee views governed by performance.read.
  performance: (window: PerformanceWindow, signal?: AbortSignal) => get<OfficePerformance>(`/api/performance${query({ window })}`, signal),
  departmentPerformance: (departmentId: string, window: PerformanceWindow, signal?: AbortSignal) =>
    get<DepartmentPerformance>(`/api/performance/departments/${id(departmentId)}${query({ window })}`, signal),
  employeePerformance: (employeeId: string, window: PerformanceWindow, signal?: AbortSignal) =>
    get<EmployeePerformance>(`/api/performance/employees/${id(employeeId)}${query({ window })}`, signal),
  artifactHref: (artifactId: string) => `/api/artifacts/${id(artifactId)}/content`,
};

// How many pages of the roster a choice among every employee reads at most (a page holds 100 of them).
const MAX_ROSTER_PAGES = 20;

// The roster unfiltered -- one department's, or the whole office's -- with every page of its employees: whom to appoint,
// or to give work to, is chosen among all of them, never among the first page or what the overview's filters show.
export async function wholeRoster(department: string | null = null): Promise<Roster> {
  const first = await office.roster({ department, q: "", status: null });
  const employees = [...first.employees];
  let cursor = first.nextCursor;
  for (let pages = 1; cursor !== null && pages < MAX_ROSTER_PAGES; pages++) {
    const next = await office.roster({ department, q: "", status: null, cursor });
    employees.push(...next.employees);
    cursor = next.nextCursor;
  }
  return { ...first, employees, nextCursor: cursor };
}

// How many pages of the operations snapshot a choice among every employee reads at most (a page holds OPERATIONS_PAGE).
const MAX_OPERATIONS_PAGES = 20;

// The whole company's operations, every page of its employees: an account-level action (assigning work, changing models)
// chooses among all of them, never among the first page.
export async function wholeOperations(signal?: AbortSignal): Promise<OfficeOperations> {
  const first = await office.operations(null, signal);
  const employees = [...first.employees];
  let cursor = first.nextCursor;
  for (let pages = 1; cursor !== null && pages < MAX_OPERATIONS_PAGES; pages++) {
    const next = await office.operations(cursor, signal);
    employees.push(...next.employees);
    cursor = next.nextCursor;
  }
  return { ...first, employees, nextCursor: cursor };
}

// A route this Orbit Web does not serve (yet): schedules and deliveries come after the rest of the office, and until then
// their routes answer 404 -- said as such by the page, never a crash and never "nothing scheduled".
export const NOT_SERVED = "not_served" as const;
export const isNotServed = (err: unknown): boolean => err instanceof ApiError && err.status === 404;
export const unlessNotServed = (err: unknown): typeof NOT_SERVED => {
  if (isNotServed(err)) return NOT_SERVED;
  throw err;
};

// A read of the office, read again when the office says one of `areas` changed (or the mission it shows), and whenever
// the app stream reopens -- nothing is replayed, so a page that was away reads again. `deps` name WHAT is read (its
// query); a notification is a re-read of the same thing, never a new query: what is shown stays until the new answer
// lands, and a failed re-read keeps it (`refreshError`). Notifications are coalesced (one re-read per burst, `COALESCE_MS`),
// one about a version the data shown already includes is not read again (`versionOf`), and a hidden page defers its
// re-read until it is shown again.
export const COALESCE_MS = 300;

export interface OfficeReadOptions<T> {
  keepPrevious?: boolean;
  // The office version the data was read at (a roster's, the operations snapshot's): a notification for a version not
  // newer than it is already in what is shown.
  versionOf?: (data: T) => number;
  // Whether a notification about its areas is followed, given what is shown and what the notification says: for a read
  // that is itself recorded (a desk's), only one that can move what it shows. Unset: every one.
  followWhile?: (data: T, change: OfficeChangedData) => boolean;
}

export function useOfficeRead<T>(load: Loader<T> | null, deps: unknown[], areas: readonly OfficeArea[], missionId: string | null = null, options: OfficeReadOptions<T> = {}): Resource<T> {
  const { generation } = useAppStream();
  const [tick, setTick] = useState(0);
  const res = useResource<T>(load, deps, { refreshKey: `${generation}:${tick}`, keepPrevious: options.keepPrevious ?? false });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const deferred = useRef(false);
  const versionOf = options.versionOf;
  const followWhile = options.followWhile;
  const bump = (): void => {
    timer.current = null;
    if (typeof document !== "undefined" && document.hidden) {
      deferred.current = true;
      return;
    }
    setTick((n) => n + 1);
  };
  useAppEvent("office.changed", (e) => {
    if (!(e.data.areas.some((a) => areas.includes(a)) || (missionId !== null && e.data.missionId === missionId))) return;
    if (followWhile !== undefined && (res.data === null || !followWhile(res.data, e.data))) return;
    if (versionOf !== undefined && res.current && res.data !== null && versionOf(res.data) >= e.data.version) return;
    if (timer.current === null) timer.current = setTimeout(bump, COALESCE_MS);
  });
  useEffect(() => {
    const shown = (): void => {
      if (document.hidden || !deferred.current) return;
      deferred.current = false;
      setTick((n) => n + 1);
    };
    document.addEventListener("visibilitychange", shown);
    return () => {
      document.removeEventListener("visibilitychange", shown);
      if (timer.current !== null) clearTimeout(timer.current);
      timer.current = null;
    };
  }, []);
  return res;
}

// What deleting the company takes, or how far that is: read again at each of its steps, and once it is gone.
export const useCompanyDeletion = (): Resource<CompanyDeletionView> => useOfficeRead((signal) => office.companyDeletion(signal), [], ["roster"]);
