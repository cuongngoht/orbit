// HOW MUCH OF IT WAS READ (0.9.0): how many of the sources are up to date, which are behind and why, what is not shown for
// want of a proof that the person may see it, and a way to read again now. A list that is short because something could
// not be read never looks like a day that is done.
import { Button, MessageBar, MessageBarBody, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { ArrowSync16Regular, CheckmarkCircle16Filled, Warning16Filled } from "@fluentui/react-icons";
import { TODAY_SYNC_LIVE, type TodayCoverage, type TodaySourceBehind, type TodaySyncAccepted, type TodaySyncRunPage } from "@orbit-web/contracts";
import { useEffect, useState } from "react";
import { SourceMark } from "../../components/SourceMark";
import { settingsHref } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useOfficeRead } from "../office/api";
import { ProblemBar, useAction, useOfficeStyles, when } from "../office/parts";
import { today } from "./todayApi";
import { ago, PROVIDER_MARK, PROVIDER_NAME } from "./words";

const FOLLOW_MS = 2_000;
// The last readings of an account: one at a time for each of its connections.
const RUNS = 5;
const FIRST = 3;

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  said: { display: "flex", alignItems: "flex-start", gap: "8px", flexGrow: 1, flexBasis: "280px", minWidth: 0 },
  icon: { display: "inline-flex", flexShrink: 0, marginTop: "2px" },
  ok: { color: tokens.colorPaletteGreenForeground1 },
  behind: { listStyleType: "none", paddingLeft: "24px", marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "4px", "@media (max-width: 639px)": { paddingLeft: 0 } },
  source: { display: "flex", alignItems: "flex-start", gap: "8px", minWidth: 0, overflowWrap: "anywhere" },
});

function saidOf(c: TodayCoverage, now: string, t: I18nContextValue["t"]): string {
  const out: string[] = [];
  if (c.sources === 0) out.push(t(c.paused > 0 ? "today.coverage.allPaused" : "today.coverage.none"));
  else if (c.updated === c.sources) out.push(t(c.sources === 1 ? "today.coverage.one" : "today.coverage.all", { n: c.sources }));
  else out.push(t("today.coverage.some", { updated: c.updated, n: c.sources }));
  if (c.lastReadAt !== null) out.push(t("today.coverage.lastRead", { ago: ago(c.lastReadAt, now, t) }));
  if (c.sources > 0 && c.paused > 0) out.push(t(c.paused === 1 ? "today.coverage.onePaused" : "today.coverage.paused", { n: c.paused }));
  if (c.hidden > 0) out.push(t(c.hidden === 1 ? "today.coverage.oneHidden" : "today.coverage.hidden", { n: c.hidden }));
  if (!c.readingOn && c.sources > 0) out.push(t("today.coverage.off"));
  return out.join(" ");
}

function Behind({ source, now }: { source: TodaySourceBehind; now: string }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <li className={s.source}>
      <SourceMark source={PROVIDER_MARK[source.provider]} />
      <Text size={200}>
        <strong>{source.title}</strong>: {t(`today.coverage.standing.${source.standing}`)}.{source.trouble !== null && ` ${source.trouble.message}`}
        {source.lastSuccessAt !== null && (
          <span className={o.muted} title={when(source.lastSuccessAt)}>
            {" "}
            {t("today.coverage.seenAt", { ago: ago(source.lastSuccessAt, now, t) })}
          </span>
        )}
      </Text>
    </li>
  );
}

// Whether anything is being read now, asked for again while it is.
function useLiveReading(): { live: boolean; reload: () => Promise<void> } {
  const { data, reload } = useOfficeRead<TodaySyncRunPage>((signal) => today.runs({ limit: RUNS }, signal), [], ["today"]);
  const live = data !== null && data.runs.some((r) => TODAY_SYNC_LIVE.includes(r.state));
  useEffect(() => {
    if (!live) return;
    const timer = setInterval(() => void reload(), FOLLOW_MS);
    return () => clearInterval(timer);
  }, [live, reload]);
  return { live, reload };
}

export function Coverage({ coverage, now, onRead }: { coverage: TodayCoverage; now: string; onRead: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const act = useAction();
  const reading = useLiveReading();
  const [refused, setRefused] = useState<TodaySyncAccepted["refused"]>([]);
  const [all, setAll] = useState(false);
  const good = coverage.sources > 0 && coverage.updated === coverage.sources && coverage.hidden === 0;
  const shown = all ? coverage.behind : coverage.behind.slice(0, FIRST);
  const readNow = () =>
    void act.run(async () => {
      setRefused((await today.read({})).refused);
      await reading.reload();
      onRead();
    });
  return (
    <div className={s.root}>
      <div className={o.between}>
        <div className={s.said}>
          <span className={mergeClasses(s.icon, good ? s.ok : o.warn)} aria-hidden>
            {good ? <CheckmarkCircle16Filled /> : <Warning16Filled />}
          </span>
          <Text size={200} role="status">
            {saidOf(coverage, now, t)}
          </Text>
        </div>
        <div className={o.row}>
          {coverage.sources > 0 && (
            <Button size="small" className={o.touch} icon={<ArrowSync16Regular />} disabledFocusable={act.busy || reading.live} onClick={readNow}>
              {t(reading.live ? "today.coverage.readingNow" : "today.coverage.readNow")}
            </Button>
          )}
          <Button as="a" size="small" appearance="subtle" className={o.touch} href={settingsHref("connections")}>
            {t("today.coverage.manage")}
          </Button>
        </div>
      </div>
      {shown.length > 0 && (
        <ul className={s.behind} aria-label={t("today.coverage.behindAria")}>
          {shown.map((b) => (
            <Behind key={b.sourceId} source={b} now={now} />
          ))}
        </ul>
      )}
      {!all && coverage.behind.length > FIRST && (
        <div>
          <Button size="small" appearance="subtle" className={o.touch} onClick={() => setAll(true)}>
            {t("today.coverage.showAll", { n: coverage.behind.length })}
          </Button>
        </div>
      )}
      <ProblemBar problem={act.problem} />
      {refused.length > 0 && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>{refused.map((r) => t("today.coverage.refused", { provider: t(PROVIDER_NAME[r.provider]), why: r.message })).join(" ")}</MessageBarBody>
        </MessageBar>
      )}
    </div>
  );
}
