// COMPANY & DEPARTMENT PERFORMANCE PAGE (#/office/performance, 0.8.2, P7): live company-wide measures and
// department drill-down governed by performance.read.
import {
  Button,
  Link,
  Select,
  Spinner,
  Table,
  TableBody,
  TableCell,
  TableHeader,
  TableHeaderCell,
  TableRow,
  Text,
  makeStyles,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { ArrowLeft16Regular } from "@fluentui/react-icons";
import {
  PERFORMANCE_WINDOWS,
  PERFORMANCE_WINDOW_TEXT,
  type DepartmentPerformance,
  type OfficePerformance,
  type PerformanceWindow,
} from "@orbit-web/contracts";
import { useState } from "react";
import type { OfficeGo } from "../../hooks/useHashRoute";
import { useViewport } from "../../hooks/useViewport";
import { useI18n } from "../../i18n";
import { office, useOfficeRead } from "./api";
import { PerformanceMetricsPanel, durationText, pctText } from "./EmployeePerformanceTab";
import { AsOf, Callout, useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  stack: { display: "flex", flexDirection: "column", gap: "16px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" },
  tableWrap: { width: "100%", overflowX: "auto" },
  num: { fontVariantNumeric: "tabular-nums" },
  mobileCards: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  mobileCard: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
  },
  mobileStats: {
    display: "grid",
    gridTemplateColumns: "repeat(3, minmax(0, 1fr))",
    gap: "8px",
  },
  mobileStat: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
});

function DepartmentPerformanceView({
  departmentId,
  window,
  go,
  onBack,
}: {
  departmentId: string;
  window: PerformanceWindow;
  go: OfficeGo;
  onBack: () => void;
}) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const { isMobile } = useViewport();
  const empty = t("office.performance.noData");

  const dept = useOfficeRead<DepartmentPerformance>(
    (sig) => office.departmentPerformance(departmentId, window, sig),
    [departmentId, window],
    ["missions", "roster", "intelligence"],
  );

  if (dept.loading && dept.data === null) return <Spinner label={t("office.performance.loading")} />;
  if (dept.error && dept.data === null) return <Callout tone="danger">{dept.error}</Callout>;
  if (dept.data === null) return null;

  const d = dept.data;
  return (
    <div className={s.stack}>
      <div className={o.between}>
        <Button appearance="subtle" icon={<ArrowLeft16Regular />} onClick={onBack}>
          {t("office.performance.departmentBack")}
        </Button>
        <Text size={200} className={o.muted}>
          {t("office.performance.members", { active: d.activeMemberCount, total: d.memberCount })}
        </Text>
      </div>

      <section className={o.card}>
        <div className={s.stack}>
          <Text size={500} weight="semibold">{d.departmentName}</Text>
          <PerformanceMetricsPanel metrics={d.metrics} />
          <AsOf at={d.asOf} refreshError={dept.refreshError} />
        </div>
      </section>

      <section className={o.card}>
        <div className={s.stack}>
          <Text weight="semibold">{t("office.performance.employeesTitle")}</Text>
          {d.employees.length === 0 ? (
            <Text size={200} className={o.muted}>{t("office.performance.noEmployees")}</Text>
          ) : isMobile ? (
            <div className={s.mobileCards}>
              {d.employees.map((e) => (
                <div key={e.employeeId} className={s.mobileCard}>
                  <Link onClick={() => go("employee", e.employeeId, "performance")}>{e.employeeName}</Link>
                  <div className={s.mobileStats}>
                    <div className={s.mobileStat}>
                      <Text size={100} className={o.muted}>{t("office.performance.colCompleted")}</Text>
                      <Text size={200} weight="semibold" className={s.num}>{e.completed}</Text>
                    </div>
                    <div className={s.mobileStat}>
                      <Text size={100} className={o.muted}>{t("office.performance.colCompletion")}</Text>
                      <Text size={200} weight="semibold" className={s.num}>{pctText(e.completionRate, empty)}</Text>
                    </div>
                    <div className={s.mobileStat}>
                      <Text size={100} className={o.muted}>{t("office.performance.colFirstPass")}</Text>
                      <Text size={200} weight="semibold" className={s.num}>{pctText(e.firstPassAcceptanceRate, empty)}</Text>
                    </div>
                    <div className={s.mobileStat}>
                      <Text size={100} className={o.muted}>{t("office.performance.colOnTime")}</Text>
                      <Text size={200} weight="semibold" className={s.num}>{pctText(e.onTimeRate, empty)}</Text>
                    </div>
                    <div className={s.mobileStat}>
                      <Text size={100} className={o.muted}>{t("office.performance.colTurnaround")}</Text>
                      <Text size={200} weight="semibold" className={s.num}>{durationText(e.medianTurnaroundMs, empty)}</Text>
                    </div>
                    <div className={s.mobileStat}>
                      <Text size={100} className={o.muted}>{t("office.performance.colNotes")}</Text>
                      <Text size={200} weight="semibold" className={s.num}>{e.experiencesActive}</Text>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className={s.tableWrap}>
              <Table aria-label={t("office.performance.employeesTitle")}>
                <TableHeader>
                  <TableRow>
                    <TableHeaderCell>{t("office.performance.colName")}</TableHeaderCell>
                    <TableHeaderCell>{t("office.performance.colCompleted")}</TableHeaderCell>
                    <TableHeaderCell>{t("office.performance.colCompletion")}</TableHeaderCell>
                    <TableHeaderCell>{t("office.performance.colFirstPass")}</TableHeaderCell>
                    <TableHeaderCell>{t("office.performance.colOnTime")}</TableHeaderCell>
                    <TableHeaderCell>{t("office.performance.colTurnaround")}</TableHeaderCell>
                    <TableHeaderCell>{t("office.performance.colNotes")}</TableHeaderCell>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {d.employees.map((e) => (
                    <TableRow key={e.employeeId}>
                      <TableCell>
                        <Link onClick={() => go("employee", e.employeeId, "performance")}>{e.employeeName}</Link>
                      </TableCell>
                      <TableCell className={s.num}>{e.completed}</TableCell>
                      <TableCell className={s.num}>{pctText(e.completionRate, empty)}</TableCell>
                      <TableCell className={s.num}>{pctText(e.firstPassAcceptanceRate, empty)}</TableCell>
                      <TableCell className={s.num}>{pctText(e.onTimeRate, empty)}</TableCell>
                      <TableCell className={s.num}>{durationText(e.medianTurnaroundMs, empty)}</TableCell>
                      <TableCell className={s.num}>{e.experiencesActive}</TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      </section>
    </div>
  );
}

export function PerformancePage({ go }: { go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const { isMobile } = useViewport();
  const [window, setWindow] = useState<PerformanceWindow>("30d");
  const [departmentId, setDepartmentId] = useState<string | null>(null);
  const empty = t("office.performance.noData");

  const summary = useOfficeRead<OfficePerformance>(
    (sig) => office.performance(window, sig),
    [window],
    ["missions", "roster", "intelligence"],
  );

  return (
    <div className={s.stack}>
      <div className={s.head}>
        <div>
          <Text size={500} weight="semibold">{t("office.performance.title")}</Text>
          <Text block size={200} className={o.muted}>{t("office.performance.intro")}</Text>
        </div>
        <Select
          aria-label={t("office.performance.windowLabel")}
          value={window}
          onChange={(_, d) => setWindow(d.value as PerformanceWindow)}
        >
          {PERFORMANCE_WINDOWS.map((w) => (
            <option key={w} value={w}>
              {PERFORMANCE_WINDOW_TEXT[w]}
            </option>
          ))}
        </Select>
      </div>

      {departmentId !== null ? (
        <DepartmentPerformanceView departmentId={departmentId} window={window} go={go} onBack={() => setDepartmentId(null)} />
      ) : summary.loading && summary.data === null ? (
        <Spinner label={t("office.performance.loading")} />
      ) : summary.error && summary.data === null ? (
        <Callout tone="danger">{summary.error}</Callout>
      ) : summary.data !== null ? (
        <>
          <section className={o.card}>
            <div className={s.stack}>
              <PerformanceMetricsPanel metrics={summary.data.company} />
              <AsOf at={summary.data.asOf} refreshError={summary.refreshError} />
            </div>
          </section>

          <section className={o.card}>
            <div className={s.stack}>
              <Text weight="semibold">{t("office.performance.departmentsTitle")}</Text>
              {summary.data.departments.length === 0 ? (
                <Text size={200} className={o.muted}>{t("office.performance.noDepartments")}</Text>
              ) : isMobile ? (
                <div className={s.mobileCards}>
                  {summary.data.departments.map((d) => (
                    <div key={d.departmentId} className={s.mobileCard}>
                      <div>
                        <Link onClick={() => setDepartmentId(d.departmentId)}>{d.departmentName}</Link>
                        <Text block size={100} className={o.muted}>
                          {t("office.performance.members", { active: d.activeMemberCount, total: d.memberCount })}
                        </Text>
                      </div>
                      <div className={s.mobileStats}>
                        <div className={s.mobileStat}>
                          <Text size={100} className={o.muted}>{t("office.performance.colCompleted")}</Text>
                          <Text size={200} weight="semibold" className={s.num}>{d.completed}</Text>
                        </div>
                        <div className={s.mobileStat}>
                          <Text size={100} className={o.muted}>{t("office.performance.colCompletion")}</Text>
                          <Text size={200} weight="semibold" className={s.num}>{pctText(d.completionRate, empty)}</Text>
                        </div>
                        <div className={s.mobileStat}>
                          <Text size={100} className={o.muted}>{t("office.performance.colFirstPass")}</Text>
                          <Text size={200} weight="semibold" className={s.num}>{pctText(d.firstPassAcceptanceRate, empty)}</Text>
                        </div>
                        <div className={s.mobileStat}>
                          <Text size={100} className={o.muted}>{t("office.performance.colOnTime")}</Text>
                          <Text size={200} weight="semibold" className={s.num}>{pctText(d.onTimeRate, empty)}</Text>
                        </div>
                        <div className={s.mobileStat}>
                          <Text size={100} className={o.muted}>{t("office.performance.colTurnaround")}</Text>
                          <Text size={200} weight="semibold" className={s.num}>{durationText(d.medianTurnaroundMs, empty)}</Text>
                        </div>
                        <div className={s.mobileStat}>
                          <Text size={100} className={o.muted}>{t("office.performance.colNotes")}</Text>
                          <Text size={200} weight="semibold" className={s.num}>{d.experiencesActive}</Text>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              ) : (
                <div className={s.tableWrap}>
                  <Table aria-label={t("office.performance.departmentsTitle")}>
                    <TableHeader>
                      <TableRow>
                        <TableHeaderCell>{t("office.performance.colName")}</TableHeaderCell>
                        <TableHeaderCell>{t("office.performance.colCompleted")}</TableHeaderCell>
                        <TableHeaderCell>{t("office.performance.colCompletion")}</TableHeaderCell>
                        <TableHeaderCell>{t("office.performance.colFirstPass")}</TableHeaderCell>
                        <TableHeaderCell>{t("office.performance.colOnTime")}</TableHeaderCell>
                        <TableHeaderCell>{t("office.performance.colTurnaround")}</TableHeaderCell>
                        <TableHeaderCell>{t("office.performance.colNotes")}</TableHeaderCell>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {summary.data.departments.map((d) => (
                        <TableRow key={d.departmentId}>
                          <TableCell>
                            <Link onClick={() => setDepartmentId(d.departmentId)}>{d.departmentName}</Link>
                            <Text block size={100} className={o.muted}>
                              {t("office.performance.members", { active: d.activeMemberCount, total: d.memberCount })}
                            </Text>
                          </TableCell>
                          <TableCell className={s.num}>{d.completed}</TableCell>
                          <TableCell className={s.num}>{pctText(d.completionRate, empty)}</TableCell>
                          <TableCell className={s.num}>{pctText(d.firstPassAcceptanceRate, empty)}</TableCell>
                          <TableCell className={s.num}>{pctText(d.onTimeRate, empty)}</TableCell>
                          <TableCell className={s.num}>{durationText(d.medianTurnaroundMs, empty)}</TableCell>
                          <TableCell className={s.num}>{d.experiencesActive}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </div>
          </section>
        </>
      ) : null}
    </div>
  );
}
