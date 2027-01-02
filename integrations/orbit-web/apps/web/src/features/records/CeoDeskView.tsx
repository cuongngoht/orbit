// THE CEO DESK (#/ceo/desk[/<page>[/<id>]], 0.8.2, P10): what the company accepted and decided, for the person who runs
// it. Its RECORDS are the accepted hand-ins the company keeps (its own and each department's) -- searched, filtered, each
// opened with where it came from, who accepted it, its files (previewed or downloaded, verified against their hashes) and
// the other versions of its series; its DEPARTMENT REPORTS count each department's records; its MISSION HISTORY, its
// OBJECTIVES and its DECISIONS are the office's own reads, shown here beside them. Every state shown is what the API
// said; every read of a record is the owner's and is audited by the API.
import { Badge, Button, Input, Select, Spinner, Tab, TabList, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import {
  ArrowLeft20Regular,
  ArrowSync16Regular,
  Building20Regular,
  CheckmarkCircle16Regular,
  Desk20Regular,
  DocumentText20Regular,
  ErrorCircle16Regular,
  History20Regular,
  LockClosed16Regular,
  Navigation20Regular,
  People20Regular,
  Search20Regular,
} from "@fluentui/react-icons";
import {
  INBOX_KIND_TEXT,
  MISSION_ORIGIN_KINDS,
  OBJECTIVE_STATE_TEXT,
  OBJECTIVE_STATUS_TEXT,
  RECORD_PUBLICATION_STATES,
  RECORD_SCOPES,
  type Inbox,
  type InboxItem,
  type MissionList,
  type MissionOriginKind,
  type MissionSummary,
  type ObjectiveListResponse,
  type RecordList,
  type RecordPublicationState,
  type RecordScope,
  type RecordSummary,
} from "@orbit-web/contracts";
import { useState, type FormEvent } from "react";
import { IconBadge } from "../../components/SectionIcons";
import { MobileSectionSelect } from "../../components/MobileSectionSelect";
import type { DeskPage } from "../../hooks/useHashRoute";
import { DESK_PAGES } from "../../hooks/useHashRoute";
import { useViewport } from "../../hooks/useViewport";
import { useI18n, type MessageKey } from "../../i18n";
import { statusColor } from "../objectives/ObjectiveDetailPanel";
import { objectivesApi, useObjectivesRead } from "../objectives/api";
import { office, useOfficeRead } from "../office/api";
import { LoadMore } from "../office/AutomationParts";
import { usePagedList } from "../office/pagedList";
import { AsOf, Callout, CountTile, EmptyState, useOfficeStyles, when } from "../office/parts";
import { RecordDetailPanel } from "./RecordDetailPanel";
import { records, sizeText, useRecordsRead, type RecordFilters } from "./api";
import { acceptorText, keptInText, originText, producerText, publicationColor, publicationText } from "./words";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, minWidth: 0, backgroundColor: tokens.colorNeutralBackground1 },
  top: {
    backgroundColor: "var(--orbit-header-bg)",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke2),
    paddingTop: "max(10px, env(safe-area-inset-top))",
    paddingBottom: "10px",
    paddingLeft: "20px",
    paddingRight: "20px",
    "@media (max-width: 639px)": { paddingLeft: "12px", paddingRight: "12px" },
    flexShrink: 0,
  },
  topInner: { maxWidth: "1160px", width: "100%", marginLeft: "auto", marginRight: "auto", display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  left: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flexGrow: 1 },
  // The Desk's pages that do not fit a phone scroll sideways inside their own strip, never the page (the padding keeps
  // a tab's focus ring inside what the strip shows).
  tabs: { overflowX: "auto", minWidth: 0, maxWidth: "100%", paddingTop: "2px", paddingRight: "2px", paddingBottom: "2px", paddingLeft: "2px" },
  content: {
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    overflowY: "auto",
    paddingTop: "16px",
    paddingBottom: "max(32px, env(safe-area-inset-bottom))",
    paddingLeft: "20px",
    paddingRight: "20px",
    "@media (max-width: 639px)": { paddingTop: "12px", paddingLeft: "12px", paddingRight: "12px" },
  },
  inner: { maxWidth: "1160px", width: "100%", marginLeft: "auto", marginRight: "auto", display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  tiles: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))",
    gap: "10px",
    "@media (max-width: 639px)": { gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "8px" },
  },
  filters: { display: "flex", alignItems: "flex-end", gap: "10px", flexWrap: "wrap" },
  field: { display: "flex", flexDirection: "column", gap: "4px", minWidth: "140px", "@media (max-width: 639px)": { flexGrow: 1, flexBasis: "140px" } },
  search: { display: "flex", alignItems: "center", gap: "8px", flexGrow: 1, minWidth: 0, maxWidth: "520px", width: "100%" },
  // The words box gives up width before the button is pushed past a phone's edge.
  searchInput: { flexGrow: 1, minWidth: 0 },
  list: { display: "flex", flexDirection: "column", gap: "10px", listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0 },
  cardBtn: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    textAlign: "left",
    cursor: "pointer",
    width: "100%",
    paddingTop: "12px",
    paddingRight: "16px",
    paddingBottom: "12px",
    paddingLeft: "16px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: "var(--orbit-card-bg)",
    color: tokens.colorNeutralForeground1,
    ":hover": { ...shorthands.borderColor(tokens.colorBrandStroke1) },
  },
  row: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", minWidth: 0 },
  badges: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
  touch: { minWidth: "44px", minHeight: "44px", flexShrink: 0 },
  line: { display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap", minWidth: 0 },
});

const PAGE_KEYS: Record<DeskPage, MessageKey> = {
  records: "records.page.records",
  departments: "records.page.departments",
  missions: "records.page.missions",
  objectives: "records.page.objectives",
  decisions: "records.page.decisions",
};

const MISSION_STATE_KEYS: Record<MissionSummary["state"], MessageKey> = {
  open: "records.missions.state.open",
  completed: "records.missions.state.completed",
  cancelled: "records.missions.state.cancelled",
  failed: "records.missions.state.failed",
};

// A local calendar day as the instant it starts (from) or ends (to): "accepted until" a day includes that day.
const dayStart = (day: string): string | null => (day === "" ? null : new Date(`${day}T00:00:00`).toISOString());
const dayEnd = (day: string): string | null => (day === "" ? null : new Date(`${day}T23:59:59.999`).toISOString());

export function CeoDeskView({
  page,
  item,
  go,
  goMission,
  goObjective,
  onOpenNav,
}: {
  page: DeskPage;
  item: string | null;
  go: (page: DeskPage, item?: string | null) => void;
  goMission: (missionId: string) => void;
  goObjective: (objectiveId: string) => void;
  onOpenNav?: () => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const { isMobile } = useViewport();
  // The records' filters, kept while the person moves between the Desk's pages: a department report or a mission opens
  // the records already filtered to it.
  const [filters, setFilters] = useState<RecordFilters>({});
  const showRecords = (next: RecordFilters): void => {
    setFilters(next);
    go("records", null);
  };

  return (
    <div className={`${s.root} orbit-touch`}>
      <header className={s.top}>
        <div className={s.topInner}>
          <div className={s.left}>
            {onOpenNav && <Button className={s.touch} appearance="subtle" icon={<Navigation20Regular />} aria-label={t("records.openNav")} onClick={onOpenNav} />}
            {item !== null ? (
              <Button className={s.touch} appearance="subtle" icon={<ArrowLeft20Regular />} onClick={() => go("records", null)}>
                {t("records.back")}
              </Button>
            ) : (
              !isMobile && <IconBadge icon={<Desk20Regular />} tone="brand" size="md" />
            )}
            <Text as="h1" weight="semibold" size={isMobile ? 400 : 500}>
              {t("records.title")}
            </Text>
          </div>
          {item === null &&
            (isMobile ? (
              <MobileSectionSelect
                value={page}
                ariaLabel={t("records.pagesAria")}
                options={DESK_PAGES.map((p) => ({ value: p, label: t(PAGE_KEYS[p]) }))}
                onChange={(p) => go(p, null)}
              />
            ) : (
              <div className={`${s.tabs} orbit-hscroll`}>
                <TabList selectedValue={page} onTabSelect={(_, d) => go(d.value as DeskPage, null)} aria-label={t("records.pagesAria")}>
                  {DESK_PAGES.map((p) => (
                    <Tab key={p} value={p}>
                      {t(PAGE_KEYS[p])}
                    </Tab>
                  ))}
                </TabList>
              </div>
            ))}
        </div>
      </header>
      <div className={s.content}>
        <div className={s.inner}>
          {item !== null ? (
            <RecordDetailPanel recordId={item} open={(recordId) => go("records", recordId)} goMission={goMission} />
          ) : page === "departments" ? (
            <DepartmentReports onOpen={(departmentId) => showRecords({ scope: "department", departmentId })} />
          ) : page === "missions" ? (
            <MissionHistory goMission={goMission} onRecords={(missionId) => showRecords({ missionId })} />
          ) : page === "objectives" ? (
            <DeskObjectives goObjective={goObjective} />
          ) : page === "decisions" ? (
            <DeskDecisions goMission={goMission} />
          ) : (
            <RecordsPage filters={filters} setFilters={setFilters} open={(recordId) => go("records", recordId)} />
          )}
        </div>
      </div>
    </div>
  );
}

// ---- the records ------------------------------------------------------------------------------------------------------

function RecordsPage({ filters, setFilters, open }: { filters: RecordFilters; setFilters: (f: RecordFilters) => void; open: (recordId: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { isMobile } = useViewport();
  const [words, setWords] = useState(filters.q ?? "");
  const [fromDay, setFromDay] = useState("");
  const [toDay, setToDay] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const key = JSON.stringify(filters);
  const list = useRecordsRead<RecordList>((sig) => records.list(filters, null, sig), [key]);
  const set = (patch: RecordFilters): void => setFilters({ ...filters, ...patch });
  const filtered = Object.values(filters).some((v) => v !== undefined && v !== null && v !== "");
  const search = (e: FormEvent): void => {
    e.preventDefault();
    set({ q: words.trim() === "" ? null : words.trim() });
  };
  const clear = (): void => {
    setWords("");
    setFromDay("");
    setToDay("");
    setFilters({});
  };
  const counts = list.data?.counts ?? null;
  // A tile's name says the words it shows, in the order shown ("Company records: 2 records. Show these records"), so a
  // voice user can say what they see (WCAG 2.5.3), then what pressing it does.
  const unit = t("records.count.unit");
  const tile = (label: string, value: number, patch: RecordFilters, pressed: boolean) => ({
    label,
    value,
    unit,
    pressed,
    aria: t("records.count.aria", { label, count: value, unit }),
    onClick: () => setFilters(pressed ? {} : patch),
  });

  return (
    <>
      <Text size={200} className={o.muted}>
        {t("records.subtitle")}
      </Text>
      {counts !== null && (
        <div className={s.tiles}>
          <CountTile icon={<Building20Regular />} tone="brand" {...tile(t("records.count.company"), counts.company, { scope: "company" }, filters.scope === "company" && !filters.publication)} />
          <CountTile icon={<People20Regular />} tone="teal" {...tile(t("records.count.department"), counts.department, { scope: "department" }, filters.scope === "department" && !filters.departmentId && !filters.publication)} />
          <CountTile
            icon={<ArrowSync16Regular />}
            tone={counts.pending > 0 ? "warning" : "neutral"}
            emphasis={counts.pending > 0 ? "warning" : null}
            {...tile(t("records.count.pending"), counts.pending, { publication: "pending" }, filters.publication === "pending" && !filters.scope)}
          />
          <CountTile
            icon={<ErrorCircle16Regular />}
            tone={counts.failed > 0 ? "danger" : "neutral"}
            emphasis={counts.failed > 0 ? "danger" : null}
            alert={counts.failed > 0}
            {...tile(t("records.count.failed"), counts.failed, { publication: "failed" }, filters.publication === "failed" && !filters.scope)}
          />
        </div>
      )}
      <form className={s.search} role="search" onSubmit={search}>
        <Input
          className={s.searchInput}
          type="search"
          value={words}
          maxLength={200}
          contentBefore={<Search20Regular />}
          placeholder={t("records.searchPlaceholder")}
          aria-label={t("records.search")}
          onChange={(_, d) => setWords(d.value)}
        />
        <Button type="submit">{t("records.search")}</Button>
        {isMobile && (
          <Button type="button" appearance={filtersOpen || filtered ? "secondary" : "subtle"} aria-expanded={filtersOpen} onClick={() => setFiltersOpen((v) => !v)}>
            {filtersOpen ? "Hide filters" : filtered ? "Filters •" : "Filters"}
          </Button>
        )}
      </form>
      {(!isMobile || filtersOpen) && (
        <div className={s.filters}>
        <label className={s.field}>
          <Text size={200}>{t("records.filter.scope")}</Text>
          <Select value={filters.scope ?? ""} onChange={(_, d) => set({ scope: d.value === "" ? null : (d.value as RecordScope), ...(d.value === "company" ? { departmentId: null } : {}) })}>
            <option value="">{t("records.filter.allScopes")}</option>
            {RECORD_SCOPES.map((sc) => (
              <option key={sc} value={sc}>
                {sc === "company" ? t("records.scope.company") : t("records.scope.department")}
              </option>
            ))}
          </Select>
        </label>
        <label className={s.field}>
          <Text size={200}>{t("records.filter.department")}</Text>
          <Select value={filters.departmentId ?? ""} onChange={(_, d) => set({ departmentId: d.value === "" ? null : d.value })}>
            <option value="">{t("records.filter.allDepartments")}</option>
            {(counts?.byDepartment ?? []).map((dep) => (
              <option key={dep.departmentId} value={dep.departmentId}>
                {dep.departmentName}
              </option>
            ))}
          </Select>
        </label>
        <label className={s.field}>
          <Text size={200}>{t("records.filter.origin")}</Text>
          <Select value={filters.origin ?? ""} onChange={(_, d) => set({ origin: d.value === "" ? null : (d.value as MissionOriginKind) })}>
            <option value="">{t("records.filter.allOrigins")}</option>
            {/* (A colleague's check of a result leaves no record of its own.) */}
            {MISSION_ORIGIN_KINDS.filter((k) => k !== "check").map((k) => (
              <option key={k} value={k}>
                {originText(t, k)}
              </option>
            ))}
          </Select>
        </label>
        <label className={s.field}>
          <Text size={200}>{t("records.filter.publication")}</Text>
          <Select value={filters.publication ?? ""} onChange={(_, d) => set({ publication: d.value === "" ? null : (d.value as RecordPublicationState) })}>
            <option value="">{t("records.filter.allPublication")}</option>
            {RECORD_PUBLICATION_STATES.map((p) => (
              <option key={p} value={p}>
                {publicationText(t, p)}
              </option>
            ))}
          </Select>
        </label>
        <label className={s.field}>
          <Text size={200}>{t("records.filter.from")}</Text>
          <Input
            type="date"
            value={fromDay}
            onChange={(_, d) => {
              setFromDay(d.value);
              set({ from: dayStart(d.value) });
            }}
          />
        </label>
        <label className={s.field}>
          <Text size={200}>{t("records.filter.to")}</Text>
          <Input
            type="date"
            value={toDay}
            onChange={(_, d) => {
              setToDay(d.value);
              set({ to: dayEnd(d.value) });
            }}
          />
        </label>
          {filtered && (
            <Button appearance="subtle" onClick={clear}>
              {t("records.clearFilters")}
            </Button>
          )}
        </div>
      )}
      {list.data !== null && <AsOf at={list.loadedAt} refreshError={list.refreshError} />}
      {list.loading && list.data === null ? (
        <Spinner label={t("records.loading")} />
      ) : list.error !== null && list.data === null ? (
        <Callout tone="danger">{list.error}</Callout>
      ) : list.data !== null && list.data.records.length === 0 ? (
        filtered ? (
          <EmptyState icon={<Search20Regular />} title={t("records.noMatchTitle")} body={t("records.noMatchBody")} />
        ) : (
          <EmptyState icon={<DocumentText20Regular />} title={t("records.emptyTitle")} body={t("records.emptyBody")} />
        )
      ) : list.data !== null ? (
        <RecordRows key={key} first={list.data} filters={filters} open={open} />
      ) : null}
    </>
  );
}

function RecordRows({ first, filters, open }: { first: RecordList; filters: RecordFilters; open: (recordId: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const paged = usePagedList(first, {
    itemsOf: (p: RecordList) => p.records,
    cursorOf: (p: RecordList) => p.nextCursor,
    fetchPage: (cursor, signal) => records.list(filters, cursor, signal),
    idOf: (r: RecordSummary) => r.id,
  });
  return (
    <>
      <ul className={s.list} aria-label={t("records.listAria")}>
        {paged.items.map((r) => (
          <li key={r.id}>
            <RecordCard r={r} onOpen={() => open(r.id)} />
          </li>
        ))}
      </ul>
      <LoadMore paged={paged} label={t("records.loadMore")} />
    </>
  );
}

function RecordCard({ r, onOpen }: { r: RecordSummary; onOpen: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <button type="button" className={s.cardBtn} onClick={onOpen}>
      <div className={s.row}>
        <Text weight="semibold" size={400} className={o.wrap}>
          {r.title}
        </Text>
        <div className={s.badges}>
          <Badge appearance="tint" color={r.scope === "company" ? "brand" : "informative"} icon={r.scope === "company" ? <Building20Regular /> : <People20Regular />}>
            {keptInText(t, r)}
          </Badge>
          <Badge appearance="tint" color={publicationColor(r.publication.state)} icon={r.publication.state === "published" ? <CheckmarkCircle16Regular /> : r.publication.state === "failed" ? <ErrorCircle16Regular /> : <ArrowSync16Regular />}>
            {publicationText(t, r.publication.state)}
          </Badge>
          {r.classification === "restricted" && (
            <Badge appearance="tint" color="severe" icon={<LockClosed16Regular />}>
              {t("records.classification.restricted")}
            </Badge>
          )}
        </div>
      </div>
      <div className={s.line}>
        <Text size={200} className={o.muted}>
          {t("records.card.accepted", { who: acceptorText(t, r), when: when(r.acceptedAt) })}
        </Text>
        <Text size={200} className={o.muted}>
          {t("records.card.produced", { who: producerText(t, r) })}
        </Text>
      </div>
      <div className={s.line}>
        <Badge appearance="outline" color="informative">
          {originText(t, r.origin.kind)}
        </Badge>
        <Text size={200} className={o.muted}>
          {t("records.card.files", { count: r.fileCount, size: sizeText(r.size) })}
        </Text>
      </div>
    </button>
  );
}

// ---- the departments' reports -----------------------------------------------------------------------------------------

function DepartmentReports({ onOpen }: { onOpen: (departmentId: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const list = useRecordsRead<RecordList>((sig) => records.list({ scope: "department" }, null, sig), []);
  const departments = list.data?.counts.byDepartment ?? [];
  return (
    <>
      <Text size={200} className={o.muted}>
        {t("records.departments.body")}
      </Text>
      {list.data !== null && <AsOf at={list.loadedAt} refreshError={list.refreshError} />}
      {list.loading && list.data === null ? (
        <Spinner label={t("records.loading")} />
      ) : list.error !== null && list.data === null ? (
        <Callout tone="danger">{list.error}</Callout>
      ) : departments.length === 0 ? (
        <EmptyState icon={<People20Regular />} title={t("records.departments.empty")} />
      ) : (
        <ul className={s.list} aria-label={t("records.departments.title")}>
          {departments.map((d) => (
            <li key={d.departmentId}>
              <button type="button" className={s.cardBtn} aria-label={t("records.departments.open", { name: d.departmentName })} onClick={() => onOpen(d.departmentId)}>
                <div className={s.row}>
                  <Text weight="semibold" size={400}>
                    {d.departmentName}
                  </Text>
                  <Badge appearance="tint" color={d.count > 0 ? "informative" : "subtle"}>
                    {t("records.departments.count", { count: d.count })}
                  </Badge>
                </div>
                <Text size={200} className={o.muted}>
                  {d.latestAt === null ? t("records.departments.none") : t("records.departments.latest", { when: when(d.latestAt) })}
                </Text>
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

// ---- the missions done ------------------------------------------------------------------------------------------------

function MissionHistory({ goMission, onRecords }: { goMission: (missionId: string) => void; onRecords: (missionId: string) => void }) {
  const { t } = useI18n();
  const list = useOfficeRead<MissionList>((sig) => office.missions("closed", null, sig), [], ["missions"], null, { keepPrevious: false, versionOf: (l) => l.version });
  return list.loading && list.data === null ? (
    <Spinner label={t("records.missions.loading")} />
  ) : list.error !== null && list.data === null ? (
    <Callout tone="danger">{list.error}</Callout>
  ) : list.data !== null && list.data.missions.length === 0 ? (
    <EmptyState icon={<History20Regular />} title={t("records.missions.empty")} />
  ) : list.data !== null ? (
    <>
      <AsOf at={list.data.asOf} refreshError={list.refreshError} />
      <MissionRows first={list.data} goMission={goMission} onRecords={onRecords} />
    </>
  ) : null;
}

function MissionRows({ first, goMission, onRecords }: { first: MissionList; goMission: (missionId: string) => void; onRecords: (missionId: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const paged = usePagedList(first, {
    itemsOf: (p: MissionList) => p.missions,
    cursorOf: (p: MissionList) => p.nextCursor,
    fetchPage: (cursor, signal) => office.missions("closed", cursor, signal),
    idOf: (m: MissionSummary) => m.id,
  });
  return (
    <>
      <ul className={s.list} aria-label={t("records.missions.title")}>
        {paged.items.map((m) => (
          <li key={m.id} className={o.card}>
            <div className={s.row}>
              <Button appearance="transparent" onClick={() => goMission(m.id)}>
                <Text weight="semibold" size={400} className={o.wrap}>
                  {m.title}
                </Text>
              </Button>
              <Badge appearance="tint" color={m.state === "completed" ? "success" : m.state === "failed" ? "danger" : "subtle"}>
                {t(MISSION_STATE_KEYS[m.state])}
              </Badge>
            </div>
            <div className={s.row}>
              <Text size={200} className={o.muted}>
                {t("records.missions.line", { holder: m.assignment.employeeName, when: when(m.updatedAt) })}
              </Text>
              {m.state === "completed" && (
                <Button size="small" icon={<DocumentText20Regular />} aria-label={t("records.missions.recordsAria", { title: m.title })} onClick={() => onRecords(m.id)}>
                  {t("records.missions.records")}
                </Button>
              )}
            </div>
          </li>
        ))}
      </ul>
      <LoadMore paged={paged} label={t("records.loadMore")} />
    </>
  );
}

// ---- the objectives ---------------------------------------------------------------------------------------------------

function DeskObjectives({ goObjective }: { goObjective: (objectiveId: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const list = useObjectivesRead<ObjectiveListResponse>((sig) => objectivesApi.list({}, sig), []);
  return list.loading && list.data === null ? (
    <Spinner label={t("records.objectives.loading")} />
  ) : list.error !== null && list.data === null ? (
    <Callout tone="danger">{list.error}</Callout>
  ) : list.data !== null && list.data.items.length === 0 ? (
    <EmptyState icon={<DocumentText20Regular />} title={t("records.objectives.empty")} />
  ) : list.data !== null ? (
    <>
      <AsOf at={list.data.asOf} refreshError={list.refreshError} />
      <ul className={s.list} aria-label={t("records.objectives.title")}>
        {list.data.items.map((obj) => (
          <li key={obj.id}>
            <button type="button" className={s.cardBtn} onClick={() => goObjective(obj.id)}>
              <div className={s.row}>
                <Text weight="semibold" size={400} className={o.wrap}>
                  {obj.title}
                </Text>
                <div className={s.badges}>
                  <Badge appearance="tint" color="subtle">
                    {obj.scope === "department" && obj.departmentName ? obj.departmentName : t("records.scope.company")}
                  </Badge>
                  <Badge appearance="tint" color={statusColor(obj.lastStatus)}>
                    {obj.lastStatus ? OBJECTIVE_STATUS_TEXT[obj.lastStatus] : OBJECTIVE_STATUS_TEXT.not_measured}
                  </Badge>
                </div>
              </div>
              <Text size={200} className={o.muted}>
                {t("records.objectives.progress", {
                  progress: obj.progressPct === null ? t("records.objectives.unmeasured") : `${Math.round(obj.progressPct)}%`,
                  status: OBJECTIVE_STATE_TEXT[obj.state],
                })}
              </Text>
            </button>
          </li>
        ))}
      </ul>
    </>
  ) : null;
}

// ---- the decisions taken ----------------------------------------------------------------------------------------------

function DeskDecisions({ goMission }: { goMission: (missionId: string) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const list = useOfficeRead<Inbox>((sig) => office.inbox("history", null, "all", sig), [], ["inbox", "missions"], null, { keepPrevious: false, versionOf: (i) => i.version });
  return (
    <>
      <Text size={200} className={o.muted}>
        {t("records.decisions.body")}
      </Text>
      {list.loading && list.data === null ? (
        <Spinner label={t("records.decisions.loading")} />
      ) : list.error !== null && list.data === null ? (
        <Callout tone="danger">{list.error}</Callout>
      ) : list.data !== null && list.data.items.length === 0 ? (
        <EmptyState icon={<DocumentText20Regular />} title={t("records.decisions.empty")} />
      ) : list.data !== null ? (
        <>
          <AsOf at={list.data.asOf} refreshError={list.refreshError} />
          <DecisionRows first={list.data} goMission={goMission} />
        </>
      ) : null}
    </>
  );
}

function DecisionRows({ first, goMission }: { first: Inbox; goMission: (missionId: string) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const paged = usePagedList(first, {
    itemsOf: (p: Inbox) => p.items,
    cursorOf: (p: Inbox) => p.nextCursor,
    fetchPage: (cursor, signal) => office.inbox("history", cursor, "all", signal),
    idOf: (i: InboxItem) => i.id,
  });
  return (
    <>
      <ul className={s.list} aria-label={t("records.decisions.title")}>
        {paged.items.map((d) => (
          <li key={d.id}>
            <button type="button" className={s.cardBtn} onClick={() => goMission(d.missionId)}>
              <div className={s.row}>
                <Text weight="semibold" size={300} className={o.wrap}>
                  {d.title}
                </Text>
                <Badge appearance="tint" color="subtle">
                  {INBOX_KIND_TEXT[d.kind]}
                </Badge>
              </div>
              <Text size={200} className={o.muted}>
                {t("records.decisions.resolved", { resolution: d.resolution ?? "—", when: when(d.resolvedAt) })}
              </Text>
            </button>
          </li>
        ))}
      </ul>
      <LoadMore paged={paged} label={t("records.loadMore")} />
    </>
  );
}
