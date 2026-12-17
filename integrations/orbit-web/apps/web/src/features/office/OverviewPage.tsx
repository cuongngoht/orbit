// THE OFFICE OVERVIEW (0.8.2): what the owner reads first, from ONE snapshot of the whole company
// (GET /api/office/operations) -- never from the floor, a filtered list or one page of a list. In order: (1) what needs
// the owner -- decisions, notices, employees waiting for them, employees not ready; (2) who executes now and who waits,
// for whom; (3) availability and capacity; (4) the departments; (5) what changed while the page was open; (6) the floor,
// one link away in the Workforce. Every count says its unit and its scope and opens the view that lists it; nothing here
// is inferred from a place on the floor, a timer or a page of employees.
import { Button, Link, MessageBar, MessageBarActions, MessageBarBody, Spinner, Text, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { RESPONSIBLE_KINDS, concurrencyOf, type AuthAccount, type EmployeeCard, type OfficeArea, type OfficeOperations, type OperationsCounts, type ResponsibleKind } from "@orbit-web/contracts";
import { useState } from "react";
import { IconBadge, NotReadyIcon, OfficeIcon, QueuedIcon, ReadyIcon, RosterIcon, WorkMissionIcon, WorkingIcon } from "../../components/SectionIcons";
import { settingsHref, type OfficeGo, type OfficeParams } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useResourceSummary } from "../resources/ComputeStorageSection";
import { ActivateCompany } from "./ActivateCompany";
import { office, useOfficeRead } from "./api";
import { AssignToCompany } from "./AssignDialog";
import { FactoryOfficeCard } from "./FactoryCard";
import { useFloorPrefs } from "./floorPrefs";
import { LiveOfficePulseStrip, useOfficePulse } from "./LiveOfficePulse";
import { AsOf, CountTile, EmptyState, PresenceLine, useOfficeStyles, when } from "./parts";
import { RESPONSIBLE_WORD, needsAttention, presenceOf } from "./presence";

type T = I18nContextValue["t"];

// What the overview is read again for: the roster (employees, their runs and waits), the missions (held and queued work),
// the inbox (decisions and notices) and the connections (an employee's readiness).
const OVERVIEW_AREAS: readonly OfficeArea[] = ["roster", "missions", "inbox", "connections"];
// How many employees a list of the overview names before it links to the Workforce for the rest.
const LIST_MAX = 6;
const NO_EMPLOYEES: EmployeeCard[] = [];

const useStyles = makeStyles({
  header: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", minWidth: 0 },
  headerWords: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flex: "1 1 260px" },
  headerText: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
  headerActions: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" },
  action: { "@media (pointer: coarse)": { minHeight: "44px" } },
  sectionHead: { display: "flex", alignItems: "baseline", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  columns: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 320px), 1fr))", gap: "12px", minWidth: 0 },
  column: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  rows: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", minWidth: 0 },
  row: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "4px 10px",
    flexWrap: "wrap",
    minWidth: 0,
    paddingTop: "8px",
    paddingBottom: "8px",
    ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke3),
  },
  rowWords: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, flex: "1 1 200px" },
  links: { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "6px 16px", minWidth: 0 },
  linkTarget: { "@media (pointer: coarse)": { minHeight: "44px" } },
  breakdown: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "6px 12px" },
  deptGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 250px), 1fr))", gap: "10px", minWidth: 0 },
  deptCard: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: "var(--orbit-card-bg)",
    minWidth: 0,
  },
  num: { fontVariantNumeric: "tabular-nums" },
  srOnly: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" },
});

const employeeWord = (t: T, n: number): string => t(n === 1 ? "office.overview.employeeOne" : "office.overview.employeeMany");

// Who needs the owner first: their own decision or answer, then what failed or cannot start, then who is not ready.
const attentionRank = (e: EmployeeCard): number => {
  const p = presenceOf(e);
  if (p.ownerActs) return 0;
  if (p.tone === "danger" && p.kind === "waiting") return 1;
  return 2;
};

// One employee as a row of the overview: their name (their page), what the records say they do, and their mission.
function PersonRow({ e, go, showWarning = false }: { e: EmployeeCard; go: OfficeGo; showWarning?: boolean }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const p = presenceOf(e);
  return (
    <li className={s.row}>
      <span className={s.rowWords}>
        <Link className={s.linkTarget} onClick={() => go("employee", e.id)}>
          {e.name}
        </Link>
        <PresenceLine employee={e} />
        {p.since !== null && (
          <Text size={200} className={o.muted}>
            {t("office.presence.since", { at: when(p.since) })}
          </Text>
        )}
        {showWarning && e.connectionWarning !== null && (
          <Text size={200} className={o.warn}>
            {e.connectionWarning}
          </Text>
        )}
      </span>
      {e.holding !== null && (
        <Link className={s.linkTarget} onClick={() => go("mission", e.holding!.missionId)} aria-label={t("office.overviewOps.openMission", { title: e.holding.title })}>
          {e.holding.title}
        </Link>
      )}
    </li>
  );
}

// More employees than a list names: a link to the Workforce view that lists every one of them.
function ShowAll({ shown, total, onOpen }: { shown: number; total: number; onOpen: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  if (total <= shown) return null;
  return (
    <Link className={s.linkTarget} onClick={onOpen}>
      {t("office.overviewOps.showAll", { count: total })}
    </Link>
  );
}

// The employees "Needs you" names, most urgent first, from the employees read: Now names every other wait, so each
// waiting employee on the page is named in one place.
function attentionShown(d: OfficeOperations): EmployeeCard[] {
  return d.employees
    .filter(needsAttention)
    .sort((a, b) => attentionRank(a) - attentionRank(b))
    .slice(0, LIST_MAX);
}

// (1) What needs the owner: decisions by kind, notices, and the employees waiting on them or not ready.
function NeedsYou({ d, go }: { d: OfficeOperations; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const c = d.counts;
  const shown = attentionShown(d);
  const inbox = (category: string): void => go("inbox", null, null, { category });
  const workforce = (params: OfficeParams): void => go("workforce", null, null, params);
  const quiet = c.decisions === 0 && c.notices === 0 && c.waitingFor.owner === 0 && c.notReady === 0 && c.attention === 0;
  return (
    <section className={o.card} aria-labelledby="overview-needs-you">
      <div className={s.sectionHead}>
        <Text as="h2" id="overview-needs-you" size={400} weight="semibold" className={o.headingReset}>
          {t("office.overviewOps.needsYouTitle")}
        </Text>
        <Text size={200} className={o.muted}>
          {t("office.overviewOps.decisionsLine", { count: c.decisions, decisionWord: t(c.decisions === 1 ? "office.overviewOps.decisionOne" : "office.overviewOps.decisionMany") })}
        </Text>
      </div>
      {quiet ? (
        <Text className={o.muted}>{t("office.overviewOps.nothingForYou")}</Text>
      ) : (
        <>
          <div className={s.links}>
            {c.reviews > 0 && (
              <Link className={s.linkTarget} onClick={() => inbox("reviews")}>
                {t("office.overviewOps.reviewsLink", { count: c.reviews })}
              </Link>
            )}
            {c.clarifications > 0 && (
              <Link className={s.linkTarget} onClick={() => inbox("clarifications")}>
                {t("office.overviewOps.clarificationsLink", { count: c.clarifications })}
              </Link>
            )}
            {c.otherDecisions > 0 && (
              <Link className={s.linkTarget} onClick={() => inbox("other")}>
                {t("office.overviewOps.otherLink", { count: c.otherDecisions })}
              </Link>
            )}
            {c.notices > 0 && (
              <Link className={s.linkTarget} onClick={() => inbox("notices")}>
                {t("office.overviewOps.noticesLink", { count: c.notices, noticeWord: t(c.notices === 1 ? "office.overviewOps.noticeOne" : "office.overviewOps.noticeMany") })}
              </Link>
            )}
            {c.waitingFor.owner > 0 && (
              <Link className={s.linkTarget} onClick={() => workforce({ status: "waiting", waitingFor: "owner" })}>
                {t("office.overviewOps.waitingForYouLink", { count: c.waitingFor.owner, employeeWord: employeeWord(t, c.waitingFor.owner) })}
              </Link>
            )}
            {c.notReady > 0 && (
              <Link className={s.linkTarget} onClick={() => workforce({ status: "not_ready" })}>
                {t("office.overviewOps.notReadyLink", { count: c.notReady, employeeWord: employeeWord(t, c.notReady) })}
              </Link>
            )}
          </div>
          {shown.length > 0 && (
            <ul className={s.rows} aria-label={t("office.overviewOps.attentionAria")}>
              {shown.map((e) => (
                <PersonRow key={e.id} e={e} go={go} showWarning />
              ))}
            </ul>
          )}
          {c.attention > shown.length && (
            <Text size={200} className={o.muted}>
              {t("office.overviewOps.attentionMore", { shown: shown.length, total: c.attention })}
            </Text>
          )}
        </>
      )}
    </section>
  );
}

// (2) Now: who executes (a live run, nothing else) and who waits, broken down by whom they wait for.
function Now({ d, go }: { d: OfficeOperations; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const c = d.counts;
  const executing = d.employees.filter((e) => e.operational.state === "executing");
  // Every wait "Needs you" does not name is here: a colleague's, a team's, capacity's, Orbit's -- and the owner's own
  // pauses and suspensions, which are not new to act on. "Show all" appears while any waiting employee goes unnamed.
  const waiting = d.employees.filter((e) => e.operational.state === "waiting" && !needsAttention(e));
  const waitingNamedThere = attentionShown(d).filter((e) => e.operational.state === "waiting").length;
  const workforce = (params: OfficeParams): void => go("workforce", null, null, params);
  const waitKinds = RESPONSIBLE_KINDS.filter((k) => c.waitingFor[k] > 0);
  return (
    <section className={o.card} aria-labelledby="overview-now">
      <Text as="h2" id="overview-now" size={400} weight="semibold" className={o.headingReset}>
        {t("office.overviewOps.nowTitle")}
      </Text>
      <div className={s.columns}>
        <div className={s.column}>
          <Text as="h3" weight="semibold" className={o.headingReset}>
            {t("office.overviewOps.executingTitle", { count: c.executing, employeeWord: employeeWord(t, c.executing) })}
          </Text>
          {executing.length === 0 ? (
            <Text size={200} className={o.muted}>
              {t("office.overviewOps.executingEmpty")}
            </Text>
          ) : (
            <ul className={s.rows}>
              {executing.slice(0, LIST_MAX).map((e) => (
                <PersonRow key={e.id} e={e} go={go} />
              ))}
            </ul>
          )}
          <ShowAll shown={Math.min(executing.length, LIST_MAX)} total={c.executing} onOpen={() => workforce({ status: "executing" })} />
        </div>
        <div className={s.column}>
          <Text as="h3" weight="semibold" className={o.headingReset}>
            {t("office.overviewOps.waitingTitle", { count: c.waiting, employeeWord: employeeWord(t, c.waiting) })}
          </Text>
          {c.waiting === 0 ? (
            <Text size={200} className={o.muted}>
              {t("office.overviewOps.waitingEmpty")}
            </Text>
          ) : (
            <ul className={s.breakdown} aria-label={t("office.overviewOps.waitingForAria")}>
              {waitKinds.map((k: ResponsibleKind) => (
                <li key={k}>
                  <Link className={s.linkTarget} onClick={() => workforce({ status: "waiting", waitingFor: k })}>
                    {t("office.overviewOps.waitingForKind", { who: t(RESPONSIBLE_WORD[k]), count: c.waitingFor[k] })}
                  </Link>
                </li>
              ))}
            </ul>
          )}
          {waiting.length > 0 && (
            <ul className={s.rows}>
              {waiting.slice(0, LIST_MAX).map((e) => (
                <PersonRow key={e.id} e={e} go={go} />
              ))}
            </ul>
          )}
          <ShowAll shown={Math.min(waiting.length, LIST_MAX) + waitingNamedThere} total={c.waiting} onOpen={() => workforce({ status: "waiting" })} />
        </div>
      </div>
    </section>
  );
}

// (3) Availability and capacity: each count in its own unit, with how many runs the account's budget allows at once.
function Capacity({ d, go }: { d: OfficeOperations; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const c = d.counts;
  const resources = useResourceSummary();
  const r = resources.data;
  const unit = {
    employees: t("office.overviewOps.unitEmployees"),
    assignments: t("office.overviewOps.unitAssignments"),
    missions: t("office.overviewOps.unitMissions"),
  };
  const toWorkforce = (label: string, count: number, params: OfficeParams) => ({
    label,
    unit: unit.employees,
    value: count,
    aria: t("office.overviewOps.tileFilterAria", { label, count, unit: employeeWord(t, count) }),
    onClick: () => go("workforce", null, null, params),
  });
  const toWork = (label: string, count: number, u: string) => ({
    label,
    unit: u,
    value: count,
    aria: t("office.overviewOps.tileWorkAria", { label, count, unit: u }),
    onClick: () => go("work"),
  });
  return (
    <section className={o.card} aria-labelledby="overview-capacity">
      <div className={s.sectionHead}>
        <Text as="h2" id="overview-capacity" size={400} weight="semibold" className={o.headingReset}>
          {t("office.overviewOps.capacityTitle")}
        </Text>
        <Text size={200} className={o.muted}>
          {t("office.overviewOps.capacityScope")}
        </Text>
      </div>
      <div className={o.statGrid}>
        <CountTile icon={<ReadyIcon size={13} />} tone={c.available > 0 ? "success" : "neutral"} emphasis={c.available > 0 ? "success" : null} {...toWorkforce(t("office.overviewOps.statAvailable"), c.available, { status: "available" })} />
        <CountTile icon={<NotReadyIcon size={13} />} tone={c.notReady > 0 ? "danger" : "neutral"} emphasis={c.notReady > 0 ? "danger" : null} {...toWorkforce(t("office.overviewOps.statNotReady"), c.notReady, { status: "not_ready" })} />
        <CountTile icon={<WorkingIcon size={13} />} tone={c.heldAssignments > 0 ? "brand" : "neutral"} {...toWork(t("office.overviewOps.statHeld"), c.heldAssignments, unit.assignments)} />
        <CountTile icon={<QueuedIcon size={13} />} tone={c.queuedAssignments > 0 ? "warning" : "neutral"} {...toWork(t("office.overviewOps.statQueued"), c.queuedAssignments, unit.assignments)} />
        <CountTile icon={<WorkMissionIcon size={13} />} tone={c.openMissions > 0 ? "teal" : "neutral"} {...toWork(t("office.overviewOps.statMissions"), c.openMissions, unit.missions)} />
      </div>
      {r !== null ? (
        <Text size={200} className={o.muted}>
          {t("office.overviewOps.runsLine", {
            running: concurrencyOf(r).running,
            max: r.budget.maxConcurrent,
            waiting: concurrencyOf(r).waiting,
            unschedulable: r.unschedulable,
          })}{" "}
          <Link href={settingsHref("compute")}>{t("office.overviewOps.openCompute")}</Link>
        </Text>
      ) : resources.error !== null ? (
        <Text size={200} className={o.muted}>
          {t("office.overviewOps.runsUnavailable", { error: resources.error })}
        </Text>
      ) : null}
    </section>
  );
}

// One department's counts, each said in words.
function DepartmentCard({ name, manager, counts, onOpen }: { name: string; manager: string | null; counts: OperationsCounts; onOpen: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <li className={s.deptCard}>
      <Link className={s.linkTarget} onClick={onOpen} aria-label={t("office.overviewOps.openDepartment", { name })}>
        <Text weight="semibold">{name}</Text>
      </Link>
      <Text size={200} className={o.muted}>
        {manager !== null ? t("office.overviewOps.manager", { name: manager }) : t("office.overviewOps.noManager")}
      </Text>
      <Text size={200} className={s.num}>
        {t("office.overviewOps.deptCounts", {
          employees: counts.employees,
          employeeWord: employeeWord(t, counts.employees),
          executing: counts.executing,
          waiting: counts.waiting,
          available: counts.available,
          notReady: counts.notReady,
        })}
      </Text>
      <Text size={200} className={mergeClasses(o.muted, s.num)}>
        {t("office.overviewOps.deptWork", {
          missions: counts.openMissions,
          missionWord: t(counts.openMissions === 1 ? "office.overviewOps.missionOne" : "office.overviewOps.missionMany"),
          queued: counts.queuedAssignments,
        })}
      </Text>
    </li>
  );
}

// (4) The departments, each with its own counts (and the employees with no department).
function Departments({ d, go }: { d: OfficeOperations; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const departments = d.departments.filter((x) => !x.archived);
  const unassigned = d.counts.unassigned;
  return (
    <section className={o.card} aria-labelledby="overview-departments">
      <Text as="h2" id="overview-departments" size={400} weight="semibold" className={o.headingReset}>
        {t("office.overviewOps.departmentsTitle")}
      </Text>
      {departments.length === 0 && unassigned.employees === 0 ? (
        <Text size={200} className={o.muted}>
          {t("office.overviewOps.departmentsEmpty")}
        </Text>
      ) : (
        <ul className={mergeClasses(s.rows, s.deptGrid)}>
          {departments.map((x) => (
            <DepartmentCard key={x.id} name={x.name} manager={x.manager?.name ?? null} counts={x.counts} onOpen={() => go("workforce", null, null, { department: x.id })} />
          ))}
          {unassigned.employees > 0 && <DepartmentCard name={t("office.overviewOps.unassignedTitle")} manager={null} counts={unassigned} onOpen={() => go("workforce", null, null, { department: "none" })} />}
        </ul>
      )}
    </section>
  );
}

export function OverviewPage({ go, account }: { go: OfficeGo; account: AuthAccount | null }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { prefs } = useFloorPrefs();
  const [assigning, setAssigning] = useState(false);
  const ops = useOfficeRead<OfficeOperations>((signal) => office.operations(null, signal), [], OVERVIEW_AREAS, null, { versionOf: (x) => x.version });
  const d = ops.data;
  const pulse = useOfficePulse(d?.employees ?? NO_EMPLOYEES, d?.asOf ?? "", prefs.soundEnabled);

  if (d === null) {
    return (
      <div className={o.page}>
        {ops.error !== null ? (
          <MessageBar intent="error">
            <MessageBarBody>{ops.error}</MessageBarBody>
            <MessageBarActions>
              <Button onClick={() => void ops.reload()}>{t("office.overviewOps.retry")}</Button>
            </MessageBarActions>
          </MessageBar>
        ) : (
          <Spinner label={t("office.overviewOps.reading")} />
        )}
      </div>
    );
  }
  if (d.office === null) return <ActivateCompany account={account} onDone={() => void ops.reload()} />;

  const c = d.counts;
  const announcement = t("office.overviewOps.announce", { executing: c.executing, waiting: c.waiting, decisions: c.decisions });
  return (
    <div className={o.page}>
      <div className={o.heroCard}>
        <div className={s.header}>
          <div className={s.headerWords}>
            <IconBadge icon={<OfficeIcon size={18} active />} tone="brand" size="md" />
            <div className={s.headerText}>
              <Text as="h2" size={500} weight="semibold" className={o.headingReset}>
                {d.office.name}
              </Text>
              <Text size={200} className={o.muted}>
                {t("office.overviewOps.companyLine", {
                  employees: c.employees,
                  employeeWord: employeeWord(t, c.employees),
                  departments: d.departments.filter((x) => !x.archived).length,
                  departmentWord: t(d.departments.filter((x) => !x.archived).length === 1 ? "office.overviewOps.departmentOne" : "office.overviewOps.departmentMany"),
                })}
              </Text>
              <AsOf at={d.asOf} refreshError={ops.refreshError} />
            </div>
          </div>
          <div className={s.headerActions}>
            <Button appearance="primary" className={s.action} disabled={c.employees === 0} onClick={() => setAssigning(true)}>
              {t("office.overviewOps.assignWork")}
            </Button>
            <Button appearance="subtle" className={s.action} icon={<RosterIcon size={16} />} onClick={() => go("workforce")}>
              {t("office.overviewOps.openWorkforce")}
            </Button>
          </div>
        </div>
        {d.nextCursor !== null && (
          <Text size={200} className={o.muted}>
            {t("office.overviewOps.partial", { shown: d.employees.length })}
          </Text>
        )}
      </div>
      {c.employees === 0 ? (
        <>
          <FactoryOfficeCard go={go} onChanged={() => void ops.reload()} />
          <EmptyState
            icon={<RosterIcon size={20} />}
            title={t("office.overviewOps.emptyTitle")}
            body={t("office.overviewOps.emptyBody")}
            action={
              <Button appearance="primary" className={s.action} onClick={() => go("workforce")}>
                {t("office.overviewOps.openWorkforce")}
              </Button>
            }
          />
        </>
      ) : (
        <>
          <NeedsYou d={d} go={go} />
          <FactoryOfficeCard go={go} onChanged={() => void ops.reload()} />
          <Now d={d} go={go} />
          <Capacity d={d} go={go} />
          <Departments d={d} go={go} />
          <section className={o.card} aria-labelledby="overview-activity">
            <div className={s.sectionHead}>
              <Text as="h2" id="overview-activity" size={400} weight="semibold" className={o.headingReset}>
                {t("office.overviewOps.activityTitle")}
              </Text>
              <Text size={200} className={o.muted}>
                {t("office.overviewOps.activityScope")}
              </Text>
            </div>
            <LiveOfficePulseStrip events={pulse} onSelectEmployee={(id) => go("employee", id)} onOpenMission={(id) => go("mission", id)} />
          </section>
          <section className={o.card} aria-labelledby="overview-floor">
            <div className={s.sectionHead}>
              <Text as="h2" id="overview-floor" size={400} weight="semibold" className={o.headingReset}>
                {t("office.overviewOps.floorTitle")}
              </Text>
              <Button appearance="secondary" className={s.action} icon={<OfficeIcon size={16} />} onClick={() => go("workforce", null, null, { view: "floor" })}>
                {t("office.overviewOps.openFloor")}
              </Button>
            </div>
            <Text size={200} className={o.muted}>
              {t("office.overviewOps.floorBody")}
            </Text>
          </section>
        </>
      )}
      <div role="status" className={s.srOnly}>
        {prefs.announce ? announcement : ""}
      </div>
      {assigning && <AssignToCompany onClose={() => setAssigning(false)} onOpenMission={(id) => go("mission", id)} />}
    </div>
  );
}
