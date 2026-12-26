// HOW THE LAST READING OF A CONNECTION WENT (0.9.0), or how far the one under way has come: one line, with what it found.
// What went wrong at one repository or project is said beside that one, and what is the sign-in's own trouble on the
// connection.
import { Spinner, Text, makeStyles, tokens } from "@fluentui/react-components";
import { TODAY_SYNC_LIVE, type TodaySourceReading, type TodaySyncRunPage, type TodaySyncRunView } from "@orbit-web/contracts";
import { useEffect } from "react";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useOfficeRead } from "../office/api";
import { when } from "../office/parts";
import { today } from "./todayApi";

const FOLLOW_MS = 2_000;

const useStyles = makeStyles({
  line: { justifyContent: "flex-start" },
  lineText: { fontSize: tokens.fontSizeBase200, lineHeight: tokens.lineHeightBase200 },
  muted: { color: tokens.colorNeutralForeground3 },
});

export interface LastReading {
  run: TodaySyncRunView | null;
  live: boolean;
  // Where each source is in the reading under way.
  at: ReadonlyMap<string, TodaySourceReading>;
  reload: () => Promise<void>;
}

// The connection's last reading, asked for again while it is under way.
export function useLastReading(connectionId: string): LastReading {
  const { data, reload } = useOfficeRead<TodaySyncRunPage>((signal) => today.runs({ connectionId, limit: 1 }, signal), [connectionId], ["today"]);
  const run = data?.runs[0] ?? null;
  const live = run !== null && TODAY_SYNC_LIVE.includes(run.state);
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void reload(), FOLLOW_MS);
    return () => clearInterval(timer);
  }, [live, reload]);
  return { run, live, at: new Map(live ? run.sources.map((s) => [s.sourceId, s.state]) : []), reload };
}

function saidOf(run: TodaySyncRunView, t: I18nContextValue["t"]): string {
  const how = (state: TodaySourceReading): number => run.sources.filter((s) => s.state === state).length;
  if (run.state === "queued") return t("today.readings.queued");
  if (run.state === "running") return t("today.readings.running", { done: how("completed") + how("failed") });
  const at = when(run.finishedAt);
  if (run.state === "cancelled") return t("today.readings.cancelled", { when: at });
  if (run.trouble !== null) return t("today.readings.stopped", { when: at, why: run.trouble.message });
  const failed = how("failed") + how("skipped");
  const changed = run.sources.reduce((n, s) => n + s.changed, 0);
  const news = changed === 0 ? t("today.readings.nothingNew") : t(changed === 1 ? "today.readings.oneNew" : "today.readings.someNew", { n: changed });
  if (failed === 0) return t("today.readings.done", { when: at, news });
  return t(failed === 1 ? "today.readings.donePartOne" : "today.readings.donePart", { when: at, n: failed, all: run.sources.length, news });
}

export function ReadingLine({ run, live }: { run: TodaySyncRunView | null; live: boolean }) {
  const { t } = useI18n();
  const s = useStyles();
  if (run === null) return null;
  if (live) return <Spinner className={s.line} size="extra-tiny" label={{ children: saidOf(run, t), className: s.lineText }} role="status" />;
  return (
    <Text size={200} className={s.muted} role="status">
      {saidOf(run, t)}
    </Text>
  );
}
