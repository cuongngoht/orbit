// EMPLOYEE PERFORMANCE TAB (0.8.2, P7): displays an employee's real performance measures for the selected window,
// governed by performance.read. Rates with zero denominator render as "—" rather than fabricated percentages.
import { Select, Spinner, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import {
  PERFORMANCE_WINDOWS,
  PERFORMANCE_WINDOW_TEXT,
  type EmployeePerformance,
  type PerformanceMetrics,
  type PerformanceWindow,
} from "@orbit-web/contracts";
import { useState } from "react";
import { useI18n } from "../../i18n";
import { office, useOfficeRead } from "./api";
import { AsOf, Callout, useOfficeStyles } from "./parts";

const useStyles = makeStyles({
  stack: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap" },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(150px, 1fr))", gap: "10px", minWidth: 0 },
  tile: {
    display: "flex",
    flexDirection: "column",
    gap: "4px",
    paddingTop: "10px",
    paddingRight: "12px",
    paddingBottom: "10px",
    paddingLeft: "12px",
    borderRadius: "10px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
  },
  val: { fontSize: tokens.fontSizeBase500, fontWeight: tokens.fontWeightSemibold, fontVariantNumeric: "tabular-nums" },
  subGrid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(140px, 1fr))", gap: "8px", minWidth: 0 },
  row: { display: "flex", justifyContent: "space-between", gap: "8px", paddingTop: "4px", paddingBottom: "4px", ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke3) },
});

export function pctText(v: number | null, empty = "—"): string {
  if (v === null) return empty;
  return `${Math.round(v * 100)}%`;
}

export function durationText(ms: number | null, empty = "—"): string {
  if (ms === null) return empty;
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.round(s / 60);
  if (m < 60) return `${m}m`;
  const h = Math.floor(m / 60);
  const remM = m % 60;
  if (h < 24) return remM > 0 ? `${h}h ${remM}m` : `${h}h`;
  const d = Math.floor(h / 24);
  const remH = h % 24;
  return remH > 0 ? `${d}d ${remH}h` : `${d}d`;
}

export function PerformanceMetricsPanel({ metrics }: { metrics: PerformanceMetrics }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const empty = t("office.performance.noData");

  return (
    <div className={s.stack}>
      <Text size={200} className={o.muted}>
        {metrics.basis}
      </Text>
      <div className={s.grid}>
        <div className={s.tile}>
          <Text size={200} className={o.muted}>{t("office.performance.completed")}</Text>
          <span className={s.val}>{metrics.assignments.completed}</span>
        </div>
        <div className={s.tile}>
          <Text size={200} className={o.muted}>{t("office.performance.completionRate")}</Text>
          <span className={s.val}>{pctText(metrics.completionRate, empty)}</span>
        </div>
        <div className={s.tile}>
          <Text size={200} className={o.muted}>{t("office.performance.firstPassRate")}</Text>
          <span className={s.val}>{pctText(metrics.firstPassAcceptanceRate, empty)}</span>
        </div>
        <div className={s.tile}>
          <Text size={200} className={o.muted}>{t("office.performance.onTimeRate")}</Text>
          <span className={s.val}>{pctText(metrics.onTimeRate, empty)}</span>
        </div>
        <div className={s.tile}>
          <Text size={200} className={o.muted}>{t("office.performance.medianTurnaround")}</Text>
          <span className={s.val}>{durationText(metrics.medianTurnaroundMs, empty)}</span>
        </div>
        <div className={s.tile}>
          <Text size={200} className={o.muted}>{t("office.performance.activeNotes")}</Text>
          <span className={s.val}>{metrics.experiences.active}</span>
        </div>
      </div>

      <section className={o.card}>
        <div className={s.stack}>
          <Text weight="semibold">{t("office.performance.breakdownTitle")}</Text>
          <div className={s.subGrid}>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.inProgress")}</Text><Text size={200} weight="semibold">{metrics.assignments.inProgress}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.queued")}</Text><Text size={200} weight="semibold">{metrics.assignments.queued}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.blocked")}</Text><Text size={200} weight="semibold">{metrics.assignments.blocked}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.failed")}</Text><Text size={200} weight="semibold">{metrics.assignments.failed}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.cancelled")}</Text><Text size={200} weight="semibold">{metrics.assignments.cancelled}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.revisionsAvg")}</Text><Text size={200} weight="semibold">{metrics.revisionsPerCompleted ?? empty}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.runsTotal")}</Text><Text size={200} weight="semibold">{metrics.runs.total}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.runsSucceeded")}</Text><Text size={200} weight="semibold">{metrics.runs.succeeded}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.runsFailed")}</Text><Text size={200} weight="semibold">{metrics.runs.failed}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.clarifications")}</Text><Text size={200} weight="semibold">{metrics.clarifications.answered}/{metrics.clarifications.asked}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.notesTaken")}</Text><Text size={200} weight="semibold">{metrics.experiences.taken}</Text></div>
            <div className={s.row}><Text size={200} className={o.muted}>{t("office.performance.notesQuarantined")}</Text><Text size={200} weight="semibold">{metrics.experiences.quarantined}</Text></div>
          </div>
        </div>
      </section>
    </div>
  );
}

export function EmployeePerformanceTab({ employeeId }: { employeeId: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [window, setWindow] = useState<PerformanceWindow>("30d");

  const perf = useOfficeRead<EmployeePerformance>(
    (sig) => office.employeePerformance(employeeId, window, sig),
    [employeeId, window],
    ["missions", "roster", "intelligence"],
  );

  return (
    <div className={s.stack}>
      <section className={o.card}>
        <div className={s.stack}>
          <div className={s.head}>
            <div>
              <Text size={400} weight="semibold">{t("office.performance.title")}</Text>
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
          {perf.loading && perf.data === null ? (
            <Spinner label={t("office.performance.loading")} />
          ) : perf.error && perf.data === null ? (
            <Callout tone="danger">{perf.error}</Callout>
          ) : perf.data !== null ? (
            <>
              <PerformanceMetricsPanel metrics={perf.data.metrics} />
              <AsOf at={perf.data.asOf} refreshError={perf.refreshError} />
            </>
          ) : null}
        </div>
      </section>
    </div>
  );
}
