// SETTINGS → ACTIVITY (0.9.0): whether Orbit does by itself what it was asked to while nobody looks; what stands in the way,
// and where that is put right; what waits for its turn, what of an allowance is used -- and what ran. It is a place to look:
// each thing is switched and settled in a place of its own, and this page leads there. What Orbit gave up on has no such
// place, so that is tried again from here.
import { Badge, Button, Link, Spinner, Text, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import type { ActivityAllowanceView, ActivityFeatureView, ActivityQueueView, ActivityTroubleView, ActivityView } from "@orbit-web/contracts";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { hrefOf, settingsHref } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useAppEvent } from "../../services/events/AppEvents";
import { useOfficeRead } from "../office/api";
import { AsOf, ProblemBar, problemOf, useOfficeStyles, when, type Problem } from "../office/parts";
import { AskAgain } from "../today/AskAgain";
import { useGoesOn, useOpener } from "../today/keyboard";
import { ACTIVITY_AREAS, activity } from "./activityApi";
import { ActivityLog } from "./ActivityLog";
import { Part } from "./Part";
import { ALLOWANCE, FEATURE, FEATURE_STATE, featureNames, openText, placeHref, remedyText, spanText, troubleName, WORK } from "./words";

// What is due, and what is late, changes with the time alone.
const LOOK_AGAIN_MS = 60_000;
const MINUTE = 60_000;

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "26px", minWidth: 0 },
  head: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 },
  // Everything that goes on, one thing a line: what it is, how it goes, and where it is switched.
  features: { display: "flex", flexDirection: "column", listStyleType: "none", marginTop: 0, marginBottom: 0, paddingTop: "2px", paddingRight: "14px", paddingBottom: "2px", paddingLeft: "14px" },
  feature: {
    display: "grid",
    gridTemplateColumns: "minmax(0, 1.25fr) minmax(0, 1fr) minmax(0, 0.9fr)",
    gap: "4px 16px",
    alignItems: "start",
    paddingTop: "12px",
    paddingBottom: "12px",
    ":not(:first-child)": { ...shorthands.borderTop("1px", "solid", tokens.colorNeutralStroke2) },
    "@media (max-width: 760px)": { gridTemplateColumns: "minmax(0, 1fr)" },
  },
  where: { justifySelf: "end", textAlign: "right", "@media (max-width: 760px)": { justifySelf: "start", textAlign: "left" } },
  names: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, overflowWrap: "anywhere" },
  state: { display: "flex", alignItems: "center", gap: "6px", flexWrap: "wrap" },
  deeds: { display: "flex", alignItems: "center", gap: "8px 14px", flexWrap: "wrap" },
  pair: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "10px", "@media (max-width: 639px)": { gridTemplateColumns: "minmax(0, 1fr)" } },
  limits: { display: "flex", flexWrap: "wrap", gap: "2px 16px" },
  used: { color: tokens.colorPaletteDarkOrangeForeground1, fontWeight: tokens.fontWeightSemibold },
});

type T = I18nContextValue["t"];

// ---- in one sentence --------------------------------------------------------------------------------------------------------

const lateText = (f: ActivityFeatureView, t: T): string => t("activity.state.late", { span: spanText(f.lateMinutes * MINUTE, t) });

// What a person has to know first. Of what may not be shown nothing is claimed.
function headText(v: ActivityView, t: T): string {
  const yours = v.troubles.filter((x) => x.remedy !== "wait").length;
  if (yours > 0) return yours === 1 ? t("activity.head.needsOne") : t("activity.head.needsMany", { n: yours });
  const waits = v.troubles.length;
  if (waits > 0) return waits === 1 ? t("activity.head.waitsOne") : t("activity.head.waitsMany", { n: waits });
  const late = v.features.filter((f) => f.lateMinutes > 0);
  const [first] = late;
  if (first !== undefined) return late.length === 1 ? t("activity.head.lateOne", { name: t(FEATURE[first.feature].name) }) : t("activity.head.lateMany", { n: late.length });
  return t(v.features.some((f) => f.state === "on") ? "activity.head.well" : "activity.head.unset");
}

// `said`: what was just tried again, which is not on the page any more.
function Head({ v, said, refreshError }: { v: ActivityView; said: string | null; refreshError: string | null }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <div className={s.head}>
      <div role="status" className={s.names}>
        <Text size={400} weight="semibold">
          {headText(v, t)}
        </Text>
        {said !== null && <Text>{t("activity.again.done", { name: said })}</Text>}
      </div>
      {v.withheld.length > 0 && (
        <Text size={200}>
          {t("activity.head.withheld", { features: featureNames(v.withheld, t) })} <Link href={hrefOf({ view: { view: "governance", page: "policy", item: null }, settings: null })}>{t("activity.head.openPolicy")}</Link>
        </Text>
      )}
      <AsOf at={v.asOf} refreshError={refreshError} />
    </div>
  );
}

// ---- what stands in the way -------------------------------------------------------------------------------------------------

// What of all that goes on it is of -- one that names nothing is called by that already --, since when, and how it goes on.
const factsOf = (x: ActivityTroubleView, t: T): string[] => [
  ...(x.features.length === 0 || x.names.length === 0 ? [] : [featureNames(x.features, t)]),
  ...(x.since === null ? [] : [t("activity.trouble.since", { when: when(x.since) })]),
  ...(x.tries === 0 ? [] : [x.tries === 1 ? t("activity.trouble.triedOnce") : t("activity.trouble.tried", { n: x.tries })]),
  ...(x.nextAt === null ? [] : [t("activity.trouble.next", { when: when(x.nextAt) })]),
];

// Tried again, right here, beside where it leads (`children`): what leaves Orbit by it is asked for once more.
function Again({ x, onDone, children }: { x: ActivityTroubleView & { again: NonNullable<ActivityTroubleView["again"]> }; onDone: () => Promise<void>; children: ReactNode }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const [asked, setAsked] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const button = useOpener(asked);
  const name = troubleName(x, t);
  const work = x.work === null ? null : WORK[x.work];
  const go = async (): Promise<void> => {
    setBusy(true);
    setProblem(null);
    try {
      await activity.again(x.again);
      setAsked(false);
      await onDone();
    } catch (err) {
      setProblem(problemOf(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <div className={s.deeds}>
        <Button ref={button} size="small" className={o.touch} disabledFocusable={busy} aria-label={t("activity.again.goAria", { name })} data-again onClick={() => (work?.goesOut === true ? setAsked(true) : void go())}>
          {t("activity.again.go")}
        </Button>
        {children}
      </div>
      {!asked && <ProblemBar problem={problem} />}
      {asked && work !== null && <AskAgain title={t("activity.again.sendTitle")} what={`${name}. ${t(work.does)}`} go={t("activity.again.sendGo")} keep={t("activity.again.sendNot")} busy={busy} problem={problem} onGo={() => void go()} onKeep={() => setAsked(false)} />}
    </>
  );
}

function Trouble({ x, onAgain }: { x: ActivityTroubleView; onAgain: (name: string) => Promise<void> }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { again, place } = x;
  const name = troubleName(x, t);
  const facts = factsOf(x, t);
  const remedy = remedyText(x, t);
  const leads = place !== null && (
    <Link href={placeHref(place)} aria-label={t("activity.log.openAria", { open: openText(place, t), name })}>
      {openText(place, t)}
    </Link>
  );
  return (
    <li className={o.item} aria-label={name}>
      <div className={s.names}>
        <Text weight="semibold">{name}</Text>
        {x.work !== null && <Text>{t(WORK[x.work].gaveUp)}</Text>}
        <Text>{x.work === null ? x.why : t("activity.trouble.lastError", { why: x.why })}</Text>
        {facts.length > 0 && (
          <Text size={200} className={o.muted}>
            {facts.join(" · ")}
          </Text>
        )}
        {remedy !== null && <Text>{remedy}</Text>}
        {again !== null && x.work !== null && <Text>{t(WORK[x.work].does)}</Text>}
      </div>
      {again === null ? (
        leads
      ) : (
        <Again x={{ ...x, again }} onDone={() => onAgain(name)}>
          {leads}
        </Again>
      )}
    </li>
  );
}

function Troubles({ title, list, onAgain }: { title: string; list: readonly ActivityTroubleView[]; onAgain: (name: string) => Promise<void> }) {
  const o = useOfficeStyles();
  if (list.length === 0) return null;
  return (
    <Part title={title}>
      <ul className={o.list}>
        {list.map((x) => (
          <Trouble key={x.key} x={x} onAgain={onAgain} />
        ))}
      </ul>
    </Part>
  );
}

// ---- each thing that goes on -----------------------------------------------------------------------------------------------------

function Feature({ f }: { f: ActivityFeatureView }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { name, about, watched } = FEATURE[f.feature];
  const state = FEATURE_STATE[f.state];
  const times = [
    ...(watched === null || f.watched === null || f.state === "unset" ? [] : [t(watched, { n: f.watched })]),
    ...(f.lastAt !== null ? [t("activity.last", { when: when(f.lastAt) })] : f.state === "unset" ? [] : [t("activity.never")]),
    ...(f.nextAt === null ? [] : [t("activity.next", { when: when(f.nextAt) })]),
  ];
  return (
    <li className={s.feature} aria-label={t(name)}>
      <div className={s.names}>
        <Text weight="semibold">{t(name)}</Text>
        <Text size={200} className={o.muted}>
          {t(about)}
        </Text>
      </div>
      <div className={s.names}>
        <div className={s.state}>
          <Badge appearance="tint" color={state.color}>
            {t(state.key)}
          </Badge>
          {f.atWork && (
            <Badge appearance="tint" color="brand">
              {t("activity.state.atWork")}
            </Badge>
          )}
          {f.lateMinutes > 0 && (
            <Badge appearance="tint" color="warning">
              {lateText(f, t)}
            </Badge>
          )}
        </div>
        {times.map((x) => (
          <Text key={x} size={200}>
            {x}
          </Text>
        ))}
      </div>
      <Link href={placeHref(f.place)} className={s.where} aria-label={t("activity.log.openAria", { open: openText(f.place, t), name: t(name) })}>
        {openText(f.place, t)}
      </Link>
    </li>
  );
}

// ---- what waits, and what an AI may be set to ------------------------------------------------------------------------------------------

function Queue({ q }: { q: ActivityQueueView }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const waiting = (n: number, since: string | null): string[] => (n === 0 ? [] : [since === null ? t("activity.queue.waiting", { n }) : t("activity.queue.waitingSince", { n, when: when(since) })]);
  const own = [...waiting(q.waiting, q.oldestAt), ...(q.running === 0 ? [] : [t("activity.queue.running", { n: q.running })]), ...(q.retrying === 0 ? [] : [t("activity.queue.retrying", { n: q.retrying })]), ...(q.later === 0 ? [] : [t("activity.queue.later", { n: q.later })])];
  const ai = [...(q.ai.atOnce === null ? [t("activity.queue.aiNever")] : [t("activity.queue.aiRunning", { n: q.ai.running, all: q.ai.atOnce })]), ...waiting(q.ai.waiting, q.ai.oldestAt)];
  const card = (title: string, lines: string[], more: ReactNode = null): ReactNode => (
    <div className={o.inset} role="group" aria-label={title}>
      <Text weight="semibold">{title}</Text>
      {(lines.length === 0 ? [t("activity.queue.none")] : lines).map((x) => (
        <Text key={x} size={200}>
          {x}
        </Text>
      ))}
      {more}
    </div>
  );
  return (
    <Part title={t("activity.queue.title")}>
      <div className={s.pair}>
        {card(t("activity.queue.own"), own)}
        {card(t("activity.queue.ai"), ai, <Link href={settingsHref("compute")}>{t("activity.queue.compute")}</Link>)}
      </div>
    </Part>
  );
}

function Allowance({ a }: { a: ActivityAllowanceView }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const name = a.grant ?? t("activity.allow.ceo");
  return (
    <li className={o.item} aria-label={name}>
      <div className={o.between}>
        <Text weight="semibold" className={o.wrap}>
          {name}
        </Text>
        <Link href={placeHref(a.place)} aria-label={t("activity.log.openAria", { open: openText(a.place, t), name })}>
          {openText(a.place, t)}
        </Link>
      </div>
      <div className={s.limits}>
        {a.limits.map(({ of, used, allowed }) => {
          const up = allowed !== null && used >= allowed;
          return (
            <Text key={of} size={200} className={up ? s.used : undefined}>
              {t(ALLOWANCE[of])}: {allowed === null ? t("activity.allow.noLimit", { used }) : t(up ? "activity.allow.usedUp" : "activity.allow.used", { used, allowed })}
            </Text>
          );
        })}
      </div>
    </li>
  );
}

// ---- the page ----------------------------------------------------------------------------------------------------------------------------

function useStanding() {
  const read = useOfficeRead<ActivityView>((signal) => activity.standing(signal), [], ACTIVITY_AREAS);
  const { reload } = read;
  useAppEvent("governance.changed", (e) => e.data.area === "policy" && void reload());
  useEffect(() => {
    const timer = setInterval(() => void (document.hidden ? undefined : reload()), LOOK_AGAIN_MS);
    return () => clearInterval(timer);
  }, [reload]);
  return read;
}

export function ActivitySection() {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const [said, setSaid] = useState<string | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const { data: v, error, refreshError, reload } = useStanding();
  // What was tried again is gone from the page, and its button with it: the keyboard goes on at the next one, or at the first heading.
  const goesOn = useGoesOn(() => root.current?.querySelector<HTMLElement>("[data-again]") ?? root.current?.querySelector("h3"));
  const again = async (name: string): Promise<void> => {
    await reload();
    setSaid(name);
    goesOn();
  };
  if (v === null) return error === null ? <Spinner size="tiny" label={t("activity.loading")} /> : <ProblemBar problem={{ text: error, stale: false }} />;
  return (
    <div className={s.root} ref={root}>
      <Head v={v} said={said} refreshError={refreshError} />
      <Troubles title={t("activity.trouble.yours")} list={v.troubles.filter((x) => x.remedy !== "wait")} onAgain={again} />
      <Troubles title={t("activity.trouble.its")} list={v.troubles.filter((x) => x.remedy === "wait")} onAgain={again} />
      <Part title={t("activity.feature.title")} about={t("activity.feature.about")}>
        <ul className={mergeClasses(o.inset, s.features)}>
          {v.features.map((f) => (
            <Feature key={f.feature} f={f} />
          ))}
        </ul>
      </Part>
      <Queue q={v.queue} />
      {v.allowances.length > 0 && (
        <Part title={t("activity.allow.title")} about={t("activity.allow.about")}>
          <ul className={o.list}>
            {v.allowances.map((a) => (
              <Allowance key={`${a.place.page}:${a.place.id ?? ""}`} a={a} />
            ))}
          </ul>
        </Part>
      )}
      <ActivityLog />
    </div>
  );
}
