import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ObjectiveListResponse, RecordDetail, RecordList, RecordSummary } from "@orbit-web/contracts";
import { useState } from "react";
import { afterEach, beforeEach, describe, expect, test, vi, type Mock } from "vitest";
import type { DeskPage } from "../../hooks/useHashRoute";
import { rememberSession } from "../../services/account";
import { fakeApi, withStatus } from "../../testing/fakeApi";
import { authSession } from "../../testing/fixtures";
import { AS_OF, DEPT_ACCOUNTING, DEPT_LEGAL, EMP_ANA, EMP_BAO, MISSION_ID, inbox, inboxItem, missionList, missionSummary } from "../../testing/officeFixtures";
import { renderLive } from "../../testing/render";
import { CeoDeskView } from "./CeoDeskView";

beforeEach(() => rememberSession(authSession()));
afterEach(() => rememberSession(null));

const REC_ID = "5ec00000-0000-4000-8000-000000000001";
const REC_OLD = "5ec00000-0000-4000-8000-000000000002";
const FILE_ID = "f11e0000-0000-4000-8000-000000000001";
const ZIP_ID = "f11e0000-0000-4000-8000-000000000002";
const HANDOFF_ID = "4a000000-0000-4000-8000-000000000001";
const OBJ_ID = "0b000000-0000-4000-8000-000000000001";

const summary = (over: Partial<RecordSummary> = {}): RecordSummary => ({
  id: REC_ID,
  scope: "company",
  departmentId: null,
  departmentName: null,
  title: "Q3 market report",
  missionId: MISSION_ID,
  missionTitle: "Q3 market report",
  assignmentId: "b1000000-0000-4000-8000-000000000001",
  unitKey: null,
  handoff: { id: HANDOFF_ID, revision: 2, digest: "ab".repeat(32) },
  producedBy: { employeeId: EMP_ANA, name: "Ana", departmentId: DEPT_ACCOUNTING, departmentName: "Accounting" },
  acceptedBy: { label: "owner:acc", kind: "owner", employeeId: null, name: null },
  acceptedAt: "2026-11-20T10:00:00.000Z",
  origin: { kind: "schedule", templateId: null, scheduleId: "f1000000-0000-4000-8000-000000000001" },
  seriesKey: "schedule:f1000000-0000-4000-8000-000000000001",
  classification: "internal",
  retention: { kind: "permanent", until: null },
  publication: { state: "published", attempts: 1, lastError: null, publishedAt: "2026-11-20T10:00:05.000Z" },
  fileCount: 2,
  size: 4096,
  version: 3,
  ...over,
});

const listOf = (records: RecordSummary[] = [summary()], over: Partial<RecordList> = {}): RecordList => ({
  records,
  nextCursor: null,
  counts: {
    company: 4,
    department: 2,
    pending: 0,
    failed: 1,
    byDepartment: [
      { departmentId: DEPT_ACCOUNTING, departmentName: "Accounting", count: 2, latestAt: "2026-11-19T08:00:00.000Z" },
      { departmentId: DEPT_LEGAL, departmentName: "Legal", count: 0, latestAt: null },
    ],
  },
  ...over,
});

const detailOf = (over: Partial<RecordDetail> = {}): RecordDetail => ({
  ...summary(),
  summary: "The quarter's market report.",
  excerpt: "# report.md\nRevenue grew 12%.",
  files: [
    { id: FILE_ID, artifactId: "a7000000-0000-4000-8000-000000000001", name: "report.md", kind: "deliverable", mediaType: "text/markdown", size: 1024, sha256: "cd".repeat(32), verifiedAt: "2026-11-20T10:00:05.000Z" },
    { id: ZIP_ID, artifactId: "a7000000-0000-4000-8000-000000000002", name: "data.zip", kind: "attachment", mediaType: "application/zip", size: 3072, sha256: "ef".repeat(32), verifiedAt: "2026-11-20T10:00:05.000Z" },
  ],
  versions: [
    { id: REC_ID, acceptedAt: "2026-11-20T10:00:00.000Z", handoffRevision: 2, missionId: MISSION_ID, missionTitle: "Q3 market report", publication: "published" },
    { id: REC_OLD, acceptedAt: "2026-08-20T10:00:00.000Z", handoffRevision: 1, missionId: "a1000000-0000-4000-8000-000000000009", missionTitle: "Q2 market report", publication: "published" },
  ],
  ...over,
});

const header = (call: { headers: Record<string, string> } | undefined): string | undefined => call?.headers["If-Match"] ?? call?.headers["if-match"];

// The Desk as the app holds it: its page and record in the address, the person moving between them.
function Desk({ start, spies }: { start: { page: DeskPage; item: string | null }; spies: { go: Mock; goMission: Mock; goObjective: Mock } }) {
  const [at, setAt] = useState(start);
  return (
    <CeoDeskView
      page={at.page}
      item={at.item}
      go={(page, item = null) => {
        spies.go(page, item);
        setAt({ page, item });
      }}
      goMission={spies.goMission}
      goObjective={spies.goObjective}
    />
  );
}

const desk = (page: DeskPage, item: string | null = null) => {
  const spies = { go: vi.fn(), goMission: vi.fn(), goObjective: vi.fn() };
  renderLive(<Desk start={{ page, item }} spies={spies} />);
  return spies;
};

const view = (over: Partial<Parameters<typeof CeoDeskView>[0]> = {}) => {
  const props = { page: "records" as const, item: null, go: vi.fn(), goMission: vi.fn(), goObjective: vi.fn(), ...over };
  return { props, ...renderLive(<CeoDeskView {...props} />) };
};

describe("CEO Desk (#/ceo/desk)", () => {
  test("lists the company's records with their counts, searches and filters them, and opens one", async () => {
    const api = fakeApi().on("GET", "/api/records", () => listOf());
    const { props } = view();
    const card = await screen.findByRole("button", { name: /Q3 market report/ });
    expect(within(card).getByText("Published")).toBeInTheDocument();
    expect(within(card).getByText("Accepted by Owner · " + new Date("2026-11-20T10:00:00.000Z").toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }))).toBeInTheDocument();
    expect(within(card).getByText("Produced by Ana")).toBeInTheDocument();
    expect(within(card).getByText("Schedule")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Publication failed: 1 records. Show these records" })).toBeInTheDocument();
    // Each tile's name starts with the words it shows, in their order, so a voice user can say what they see (WCAG 2.5.3).
    for (const label of ["Company records", "Department records", "Publishing", "Publication failed"]) {
      const tile = screen.getByRole("button", { name: new RegExp(`^${label}: \\d+ records\\. Show these records$`) });
      const shown = (tile.textContent ?? "").replace(/\s+/g, " ").trim();
      expect(shown).toMatch(new RegExp(`^${label} \\d+ records$`));
      expect(tile).toHaveAccessibleName(`${shown.replace(label, `${label}:`)}. Show these records`);
    }

    await userEvent.type(screen.getByRole("searchbox", { name: "Search records" }), "market growth");
    await userEvent.click(screen.getByRole("button", { name: "Search records" }));
    await waitFor(() => expect(api.calls.some((c) => c.path === "/api/records?q=market+growth")).toBe(true));

    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Scope" }), "department");
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Department" }), DEPT_ACCOUNTING);
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Origin" }), "objective");
    await waitFor(() => expect(api.calls.some((c) => c.path === `/api/records?scope=department&departmentId=${DEPT_ACCOUNTING}&origin=objective&q=market+growth`)).toBe(true));

    // A tile filters to what it counts.
    await userEvent.click(screen.getByRole("button", { name: "Publication failed: 1 records. Show these records" }));
    await waitFor(() => expect(api.calls.at(-1)?.path).toBe("/api/records?publication=failed"));

    await userEvent.click(await screen.findByRole("button", { name: /Q3 market report/ }));
    expect(props.go).toHaveBeenCalledWith("records", REC_ID);
  });

  test("says when nothing is kept yet, and when nothing matches the filters", async () => {
    fakeApi().on("GET", "/api/records", (_, url) => listOf([], url.search === "" ? { counts: { company: 0, department: 0, pending: 0, failed: 0, byDepartment: [] } } : {}));
    view();
    expect(await screen.findByText("No records yet")).toBeInTheDocument();
    await userEvent.selectOptions(screen.getByRole("combobox", { name: "Publication" }), "pending");
    expect(await screen.findByText("No record matches")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Clear filters" }));
    expect(await screen.findByText("No records yet")).toBeInTheDocument();
  });

  test("one record: provenance, acceptance, files to preview or download, text, and its other versions", async () => {
    fakeApi().on("GET", `/api/records/${REC_ID}`, () => detailOf());
    const { props } = view({ item: REC_ID });
    expect(await screen.findByRole("heading", { name: "Q3 market report" })).toBeInTheDocument();
    expect(screen.getByText(/every file was read back and matched its hash/)).toBeInTheDocument();
    expect(screen.getByText(`${HANDOFF_ID} · revision 2`)).toBeInTheDocument();
    expect(screen.getByText("Ana · Accounting")).toBeInTheDocument();
    expect(screen.getByText("Kept permanently")).toBeInTheDocument();
    expect(screen.getByText(/Revenue grew 12%/)).toBeInTheDocument();
    // A type a browser may show is previewed (sandboxed by the API); every file downloads.
    const preview = screen.getByRole("link", { name: "Preview report.md" });
    expect(preview).toHaveAttribute("href", `/api/records/${REC_ID}/files/${FILE_ID}/content`);
    expect(preview).toHaveAttribute("rel", "noopener noreferrer");
    expect(screen.queryByRole("link", { name: "Preview data.zip" })).toBeNull();
    expect(screen.getByRole("link", { name: "Download data.zip" })).toHaveAttribute("download", "data.zip");
    expect(screen.getByText(`SHA-256 ${"ef".repeat(32)}`)).toBeInTheDocument();

    await userEvent.click(screen.getByText(/Revision 1 · Q2 market report/));
    expect(props.go).toHaveBeenCalledWith("records", REC_OLD);
    await userEvent.click(screen.getByRole("button", { name: "Open mission" }));
    expect(props.goMission).toHaveBeenCalledWith(MISSION_ID);
  });

  test("a failed publication is published again against the version read; a stale one says so", async () => {
    const failed = detailOf({ publication: { state: "failed", attempts: 6, lastError: "a file is missing from the artifact store", publishedAt: null } });
    let answer: unknown = detailOf({ version: 4 });
    const api = fakeApi()
      .on("GET", `/api/records/${REC_ID}`, () => failed)
      .on("POST", `/api/records/${REC_ID}/publish`, () => answer);
    view({ item: REC_ID });
    expect(await screen.findByText(/Publication failed after 6 attempts: a file is missing from the artifact store/)).toBeInTheDocument();
    answer = withStatus(412, { error: { code: "stale_version", message: "The record changed since it was read." } });
    await userEvent.click(screen.getByRole("button", { name: "Publish again" }));
    expect(await screen.findByRole("button", { name: "Load the latest" })).toBeInTheDocument();
    answer = detailOf({ version: 4 });
    await userEvent.click(screen.getByRole("button", { name: "Publish again" }));
    expect(await screen.findByText(/every file was read back and matched its hash/)).toBeInTheDocument();
    const calls = api.calls.filter((c) => c.method === "POST" && c.path === `/api/records/${REC_ID}/publish`);
    expect(calls).toHaveLength(2);
    expect(header(calls[1])).toBe('"3"');
  });

  test("classification and retention are changed against the version read, never to a date already past", async () => {
    const api = fakeApi()
      .on("GET", `/api/records/${REC_ID}`, () => detailOf())
      .on("PATCH", `/api/records/${REC_ID}`, () => detailOf({ classification: "restricted", retention: { kind: "until", until: "2030-06-30T23:59:59.999Z" }, version: 4 }));
    view({ item: REC_ID });
    await userEvent.click(await screen.findByRole("button", { name: "Classification and retention" }));
    const dialog = await screen.findByRole("dialog");
    await userEvent.selectOptions(within(dialog).getByRole("combobox", { name: /Classification/ }), "restricted");
    await userEvent.click(within(dialog).getByRole("radio", { name: "Keep until a date" }));
    const save = within(dialog).getByRole("button", { name: "Save" });
    expect(save).toBeDisabled();
    await userEvent.type(within(dialog).getByLabelText("Review date"), "2030-06-30");
    await userEvent.click(save);
    await waitFor(() => expect(api.calls.some((c) => c.method === "PATCH")).toBe(true));
    const call = api.calls.find((c) => c.method === "PATCH");
    expect(header(call)).toBe('"3"');
    expect(call?.body).toEqual({ classification: "restricted", retention: { kind: "until", until: new Date("2030-06-30T23:59:59.999").toISOString() } });
    expect(await screen.findByText(/Kept until/)).toBeInTheDocument();
    expect(screen.getAllByText("Restricted").length).toBeGreaterThan(0);
  });

  test("department reports open the department's records", async () => {
    const api = fakeApi().on("GET", "/api/records", () => listOf());
    const spies = desk("departments");
    const legal = await screen.findByRole("button", { name: "Show Legal's records" });
    expect(within(legal).getByText("No record yet")).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Show Accounting's records" }));
    expect(spies.go).toHaveBeenCalledWith("records", null);
    await waitFor(() => expect(api.calls.some((c) => c.path === `/api/records?scope=department&departmentId=${DEPT_ACCOUNTING}`)).toBe(true));
    expect(screen.getByRole("combobox", { name: "Department" })).toHaveValue(DEPT_ACCOUNTING);
  });

  test("mission history, objectives and decisions are the office's own reads", async () => {
    const done = missionSummary({ title: "Close the books", state: "completed", updatedAt: AS_OF });
    const objectives: ObjectiveListResponse = {
      items: [
        {
          id: OBJ_ID,
          title: "Faster month-end close",
          description: "",
          scope: "company",
          departmentId: null,
          departmentName: null,
          ownerEmployeeId: EMP_BAO,
          ownerEmployeeName: "Bao",
          state: "active",
          cadence: "weekly",
          targetAt: null,
          nextEvalAt: null,
          lastEvalAt: null,
          lastStatus: "on_track",
          progressPct: 40,
          keyResultCount: 1,
          pendingProposalCount: 0,
          linkedMissionCount: 0,
          createdBy: "owner:acc",
          createdAt: AS_OF,
          updatedAt: AS_OF,
          version: 1,
        },
      ],
      counts: { total: 1, draft: 0, active: 1, achieved: 0, missed: 0, cancelled: 0 },
      asOf: AS_OF,
    };
    const api = fakeApi()
      .on("GET", "/api/missions", () => missionList([done]))
      .on("GET", "/api/objectives", () => objectives)
      .on("GET", "/api/inbox", () => inbox([inboxItem({ kind: "acceptance", state: "resolved", title: "Review Close the books", resolution: "accepted", resolvedAt: AS_OF })]))
      .on("GET", "/api/records", () => listOf());
    const spies = desk("missions");
    expect(await screen.findByText("Close the books")).toBeInTheDocument();
    expect(api.calls.some((c) => c.path === "/api/missions?state=closed")).toBe(true);
    await userEvent.click(screen.getByRole("button", { name: "Show the records of Close the books" }));
    expect(spies.go).toHaveBeenCalledWith("records", null);
    await waitFor(() => expect(api.calls.some((c) => c.path === `/api/records?missionId=${MISSION_ID}`)).toBe(true));

    await userEvent.click(screen.getByRole("tab", { name: "Objectives" }));
    await userEvent.click(await screen.findByRole("button", { name: /Faster month-end close/ }));
    expect(spies.goObjective).toHaveBeenCalledWith(OBJ_ID);

    await userEvent.click(screen.getByRole("tab", { name: "Decisions" }));
    await userEvent.click(await screen.findByRole("button", { name: /Review Close the books/ }));
    expect(spies.goMission).toHaveBeenCalledWith(MISSION_ID);
    expect(api.calls.some((c) => c.path === "/api/inbox?state=history")).toBe(true);
  });

  test("the Desk's pages are tabs", async () => {
    fakeApi().on("GET", "/api/records", () => listOf());
    const { props } = view();
    await userEvent.click(await screen.findByRole("tab", { name: "Decisions" }));
    expect(props.go).toHaveBeenCalledWith("decisions", null);
  });
});
