// A PLAN OF THE DAY THAT THE CEO WROTE (0.9.0, F6), wherever it is shown. The CEO's words stand as the CEO's; what each thing
// is, when it is due, who waits for it and which time is still free for it are Orbit's, as they are now. It is ADVICE:
// taking it sets times aside in the person's own day -- all that they take, or none -- and gives, answers and approves
// nothing.
//
// On Orbit Today and in CEO Chat it is a few lines, taken as they stand. On its own page the person changes it first: leaves
// things out, moves the times, or hands one of them to the department the CEO names -- as anything is handed over: they see
// what would be given before it is.
import { Button, Checkbox, Field, Input, Link, Spinner, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { slotMinutes, TODAY_PLAN_LIMITS, type ApplyCeoPlan, type CeoPlanEvidence, type CeoPlanLineView, type CeoPlanView, type TodayDelegationChoices, type TodayItemView, type TodayMessageView } from "@orbit-web/contracts";
import { Fragment, useId, useRef, useState } from "react";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import { hrefOf, officeHref, settingsHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue } from "../../i18n";
import { AsOf, EmptyState, ProblemBar, useAction, useOfficeStyles, type Problem } from "../office/parts";
import { Missing } from "./Briefing";
import { ceoDay } from "./ceoApi";
import { minutesOf, planKey, timeOf } from "./day";
import { DelegateDialog } from "./DelegateDialog";
import { aboutText, OfficeLink, OriginMark, TierBadge, timesText } from "./ItemRow";
import { useGoesOn } from "./keyboard";
import { useMoment, useTodayRead } from "./reads";
import { Section } from "./Section";
import { Denied, NotYet } from "./states";
import { useSaid } from "./toasts";
import { today } from "./todayApi";
import { exactly, hoursText, localIn, longDay, MISSION_STATE, momentIn, momentText, originName, slotText, type Moment } from "./words";

type T = I18nContextValue["t"];

const FIRST = 5;
const HOUR = 60;
const DAY = 24 * HOUR;

const useStyles = makeStyles({
  title: { marginTop: 0, marginBottom: 0 },
  // The CEO's words, wherever they stand beside Orbit's.
  words: { display: "flex", flexDirection: "column", gap: "2px", paddingLeft: "12px", borderLeftWidth: "2px", borderLeftStyle: "solid", borderLeftColor: tokens.colorBrandStroke2, minWidth: 0, overflowWrap: "anywhere" },
  brief: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0, ":focus-visible": { outlineStyle: "none" } },
  short: { display: "flex", flexDirection: "column", gap: "1px", minWidth: 0, overflowWrap: "anywhere" },
  when: { display: "block", fontVariantNumeric: "tabular-nums", "::first-letter": { textTransform: "uppercase" } },
  line: { display: "grid", gridTemplateColumns: "minmax(0, 1fr)", gap: "8px" },
  choice: { gridTemplateColumns: "32px minmax(0, 1fr)", columnGap: "4px" },
  one: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0, gridColumnEnd: "-1", overflowWrap: "anywhere" },
  head: { display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: "8px", rowGap: "4px", minWidth: 0 },
  // Where it comes from stays beside its name, however narrow the page.
  named: { display: "flex", gap: "8px", minWidth: 0 },
  hours: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 150px))", gap: "10px" },
  input: { minWidth: 0, width: "100%" },
  plain: { marginTop: 0, marginBottom: 0, paddingLeft: "18px" },
});

// ---- the times of a plan ---------------------------------------------------------------------------------------------------------

interface Hours {
  from: string;
  until: string;
}
type Hourly = Hours & { key: string; title: string };

const NO_HOURS: Hours = { from: "", until: "" };
const isTime = (h: Hours): boolean => slotMinutes(h) >= TODAY_PLAN_LIMITS.slotMinutesMin && slotMinutes(h) <= TODAY_PLAN_LIMITS.slotMinutesMax;
const canTake = (l: CeoPlanLineView): boolean => l.standing === "free" || l.standing === "no_room";
const takenOf = (p: CeoPlanView, l: CeoPlanLineView, { from, until }: Hours): ApplyCeoPlan["lines"][number] => ({ key: l.key, version: l.item?.plan.version ?? 0, slot: { day: p.period, from, until } });

// Another start keeps how long it is, for as long as the day goes.
function startingAt(h: Hours, from: string): Hours {
  const until = minutesOf(from) + slotMinutes(h);
  return isTime(h) && until < DAY ? { from, until: timeOf(until) } : { ...h, from };
}

const runsInto = (a: Hourly, others: readonly Hourly[]): string[] => others.filter((b) => b.key !== a.key && a.from < b.until && b.from < a.until).map((b) => `“${b.title}”`);

// The times the person set aside already, for what the plan is about and for anything else that day.
const setAside = (p: CeoPlanView): Hourly[] => [
  ...p.lines.flatMap((l) => (l.standing === "planned" && l.slot !== null ? [{ key: l.key, title: l.item?.title ?? "", from: l.slot.from, until: l.slot.until }] : [])),
  ...p.busy.map((b) => ({ key: b.key, title: b.title, from: localIn(b.start, p.timezone).time, until: localIn(b.end, p.timezone).time })),
];

// Whether there is a time for it, and which. Once the plan is settled or its day over, only what the person set aside.
function standingText(l: CeoPlanLineView, m: Moment, t: T): string {
  const theirs = l.item?.plan.slot ?? null;
  if (l.standing === "planned" && theirs !== null) return t("today.ceo.plan.yours", { when: slotText(theirs, m, t) });
  if (l.standing === "no_room") return t("today.ceo.plan.noRoom");
  if (l.standing === "over") return t("today.ceo.plan.over");
  if (l.standing === "hidden") return t("today.ceo.plan.hidden");
  return l.slot === null ? t("today.ceo.plan.noTime") : hoursText(l.slot);
}

// ---- what is done with it ----------------------------------------------------------------------------------------------------------

interface PlanActs {
  busy: boolean;
  problem: Problem | null;
  take: (lines: ApplyCeoPlan["lines"]) => Promise<void>;
  putAway: () => Promise<void>;
}

function usePlanActs(p: CeoPlanView, onDone: () => Promise<void>): PlanActs {
  const { t } = useI18n();
  const said = useSaid();
  const { busy, problem, run } = useAction();
  const act = async (work: () => Promise<unknown>, word: string): Promise<void> => {
    if (!(await run(work))) return;
    said(word);
    await onDone();
  };
  return {
    busy,
    problem,
    take: (lines) => act(() => ceoDay.take(p, lines), t(lines.length === 1 ? "today.ceo.plan.saidTakenOne" : "today.ceo.plan.saidTaken", { n: lines.length })),
    putAway: () => act(() => ceoDay.putAway(p), t("today.ceo.plan.saidAway")),
  };
}

const takeText = (n: number, t: T): string => (n === 0 ? t("today.ceo.plan.takeNone") : t(n === 1 ? "today.ceo.plan.takeOne" : "today.ceo.plan.take", { n }));

// What became of it: null while it is the person's to take.
function settledText({ open, settled }: CeoPlanView, m: Moment, t: T): string | null {
  if (settled !== null) return t(settled.how === "applied" ? "today.ceo.plan.taken" : "today.ceo.plan.away", { when: momentText(settled.at, m, t) });
  return open ? null : t("today.ceo.plan.dayOver");
}

// ---- in a few lines ------------------------------------------------------------------------------------------------------------------

function Title({ l, go }: { l: CeoPlanLineView; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (l.item === null) return <Text className={o.muted}>{t(l.standing === "over" ? "today.ceo.plan.overUnnamed" : "today.briefing.unnamed")}</Text>;
  return (
    <OfficeLink to={["today", l.key]} go={go}>
      {l.item.label !== null && <span className={o.muted}>{l.item.label}</span>} {l.item.title}
    </OfficeLink>
  );
}

const summaryText = (p: CeoPlanView, t: T): string => p.summary ?? t("today.ceo.plan.wordsGone", { name: p.author.name });

export interface PlanProps {
  plan: CeoPlanView;
  m: Moment;
  go: OfficeGo;
  // It was taken, or put away: what shows it is to be read again.
  onChanged: () => Promise<void>;
}

// What it comes to, thing by thing, and what is done with all of it at once. What would be set aside is all in sight before
// it can be.
export function PlanBrief({ plan: p, m, go, onChanged }: PlanProps) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const box = useRef<HTMLDivElement>(null);
  const goesOn = useGoesOn(() => box.current);
  const acts = usePlanActs(p, async () => {
    await onChanged();
    goesOn();
  });
  const [more, setMore] = useState(false);
  const all = more || p.lines.length <= FIRST;
  const free = p.lines.filter((l) => l.standing === "free");
  const settled = settledText(p, m, t);
  return (
    <div ref={box} tabIndex={-1} className={s.brief}>
      <Text className={p.summary === null ? o.muted : s.words}>{summaryText(p, t)}</Text>
      <ol className={o.list} aria-label={t("today.ceo.plan.lines")}>
        {(all ? p.lines : p.lines.slice(0, FIRST)).map((l) => (
          <li key={l.key} className={s.short}>
            <Text size={200} weight="semibold" className={s.when}>
              {standingText(l, m, t)}
            </Text>
            <Title l={l} go={go} />
          </li>
        ))}
      </ol>
      {p.sources.updated < p.sources.watched && (
        <Text size={200} className={o.warn}>
          {t("today.briefing.missing", { updated: p.sources.updated, n: p.sources.watched })}
        </Text>
      )}
      <Text size={200} className={o.muted}>
        {settled ?? t("today.ceo.plan.advice")}
      </Text>
      <div className={o.row}>
        {p.open && !all && (
          <Button
            appearance="primary"
            className={o.touch}
            onClick={() => {
              setMore(true);
              goesOn();
            }}
          >
            {t("today.ceo.plan.showAll", { n: p.lines.length })}
          </Button>
        )}
        {p.open && all && free.length > 0 && (
          <Button appearance="primary" className={o.touch} disabledFocusable={acts.busy} onClick={() => void acts.take(free.map((l) => takenOf(p, l, l.slot ?? NO_HOURS)))}>
            {takeText(free.length, t)}
          </Button>
        )}
        <Button className={o.touch} disabledFocusable={acts.busy} onClick={() => go("today", planKey(p.id))}>
          {t(p.open ? "today.ceo.plan.change" : "today.ceo.plan.look")}
        </Button>
        {p.open && (
          <Button appearance="subtle" className={o.touch} disabledFocusable={acts.busy} onClick={() => void acts.putAway()}>
            {t("today.ceo.plan.putAway")}
          </Button>
        )}
      </div>
      <ProblemBar problem={acts.problem} onLoadLatest={() => void onChanged()} />
    </div>
  );
}

// One that is not theirs to take any more, in a line: what was set aside of it is in their day.
export function PlanOver({ plan: p, m, go }: Omit<PlanProps, "onChanged">) {
  const { t } = useI18n();
  return (
    <Text>
      {settledText(p, m, t)}{" "}
      <OfficeLink to={["today", planKey(p.id)]} go={go}>
        {t("today.ceo.plan.look")}
      </OfficeLink>
    </Text>
  );
}

const inAddress: OfficeGo = (...to) => {
  window.location.hash = officeHref(...to);
};

// The plan an answer in CEO Chat wrote, as it stands now.
export function PlanInChat({ id }: { id: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const title = useId();
  const read = useTodayRead<CeoPlanView>((signal) => ceoDay.plan(id, signal), [id]);
  const p = read.data;
  if (p === null) return read.error === null ? <Spinner size="tiny" label={t("today.ceo.plan.reading")} /> : <Text className={o.muted}>{read.gone ? t("today.ceo.plan.goneBody") : read.error}</Text>;
  return (
    <section className={o.inset} aria-labelledby={title}>
      <Text as="h3" id={title} size={300} weight="semibold" className={o.headingReset}>
        {t("today.ceo.plan.title", { name: p.author.name, day: longDay(p.period) })}
      </Text>
      <PlanBrief plan={p} m={momentIn(p.asOf, p.timezone)} go={inAddress} onChanged={read.reload} />
    </section>
  );
}

// ---- its page: line by line ------------------------------------------------------------------------------------------------------------

function EvidenceLink({ e, go }: { e: CeoPlanEvidence; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (e.title === null) return <span className={o.muted}>{t("today.ceo.plan.unnamed")}</span>;
  if (e.kind === "record") return <Link href={hrefOf({ view: { view: "desk", page: "records", item: e.id }, settings: null })}>{e.title}</Link>;
  return (
    <OfficeLink to={[e.kind === "work" ? "today" : "mission", e.id]} go={go}>
      {e.title}
    </OfficeLink>
  );
}

// What the CEO said of it: why it stands here, how long it may take, who could do it, and what that rests on.
function Reason({ l, name, go }: { l: CeoPlanLineView; name: string; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <div className={s.words}>
      {l.why !== null && <Text>{t("today.ceo.plan.why", { name, why: l.why })}</Text>}
      <Text size={200} className={o.muted}>
        {[t("today.ceo.plan.minutes", { n: l.minutes }), l.department === null ? null : t("today.ceo.plan.couldGo", { department: l.department.name })].filter((x) => x !== null).join(" ")}
      </Text>
      {l.evidence.length > 0 && (
        <Text size={200}>
          {t("today.ceo.plan.standsOn")}{" "}
          {l.evidence.map((e, i) => (
            <Fragment key={`${e.kind} ${e.id}`}>
              {i > 0 && ", "}
              <EvidenceLink e={e} go={go} />
            </Fragment>
          ))}
        </Text>
      )}
    </div>
  );
}

// `wrong`: the person went on with a time that is none.
function HoursOf({ title, h, wrong, into, onChange }: { title: string; h: Hours; wrong: boolean; into: readonly string[]; onChange: (h: Hours) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const bad = wrong && !isTime(h);
  return (
    <div role="group" aria-label={t("today.ceo.plan.timeOf", { title })} className={o.stack}>
      <div className={s.hours}>
        <Field label={t("today.plan.from")} size="small">
          <Input type="time" className={s.input} value={h.from} onChange={(_, d) => onChange(startingAt(h, d.value))} />
        </Field>
        <Field label={t("today.plan.until")} size="small" validationState={bad ? "error" : "none"}>
          <Input type="time" className={s.input} value={h.until} onChange={(_, d) => onChange({ ...h, until: d.value })} />
        </Field>
      </div>
      {bad && (
        <Text role="alert" size={200} className={o.danger}>
          {t("today.plan.slotWrong", { minutes: TODAY_PLAN_LIMITS.slotMinutesMin, hours: TODAY_PLAN_LIMITS.slotMinutesMax / HOUR })}
        </Text>
      )}
      {into.length > 0 && (
        <Text size={200} className={o.warn}>
          {t("today.agenda.overlaps", { others: into.join(", ") })}
        </Text>
      )}
    </div>
  );
}

// Handing it to the department the CEO names; or the mission that is about it already.
function Handing({ l, busy, onGive, go }: { l: CeoPlanLineView; busy: boolean; onGive: (item: TodayItemView, to: string) => void; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const { item: i, department: d } = l;
  if (i === null || i.origin === "orbit") return null;
  if (i.mission !== null)
    return (
      <Text size={200}>
        <OfficeLink to={["mission", i.mission.id]} go={go}>
          {t("today.row.missionState", { title: i.mission.title, state: t(MISSION_STATE[i.mission.state]) })}
        </OfficeLink>
      </Text>
    );
  if (d === null || i.done !== null) return null;
  return (
    <span>
      <Button data-give size="small" className={o.touch} disabledFocusable={busy} aria-label={t("today.ceo.plan.giveAria", { department: d.name, title: i.title })} onClick={() => onGive(i, d.id)}>
        {t("today.ceo.plan.giveTo", { department: d.name })}
      </Button>
    </span>
  );
}

interface LineProps {
  l: CeoPlanLineView;
  p: CeoPlanView;
  m: Moment;
  taken: boolean;
  h: Hours;
  wrong: boolean;
  into: readonly string[];
  busy: boolean;
  onTake: (on: boolean) => void;
  onHours: (h: Hours) => void;
  onGive: (item: TodayItemView, to: string) => void;
  go: OfficeGo;
}

function Line({ l, p, m, taken, h, wrong, into, busy, onTake, onHours, onGive, go }: LineProps) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { item: i } = l;
  const choice = p.open && canTake(l);
  const title = i?.title ?? "";
  return (
    <li data-key={l.key} className={mergeClasses(o.item, s.line, p.open && s.choice)}>
      {choice && <Checkbox checked={taken} disabled={busy} aria-label={t("today.ceo.plan.takeAria", { title })} onChange={(_, d) => onTake(d.checked === true)} />}
      <div className={s.one}>
        <div className={s.head}>
          <span className={s.named}>
            {i !== null && <OriginMark item={i} />}
            <Title l={l} go={go} />
          </span>
          {i !== null && <TierBadge item={i} />}
        </div>
        {i !== null && (
          <span className={o.stack} style={{ gap: "2px" }}>
            <Text size={200} className={o.muted}>
              {aboutText(i, t)}
            </Text>
            <Text size={200}>{timesText(i, m, t)}</Text>
          </span>
        )}
        <Reason l={l} name={p.author.name} go={go} />
        {(!choice || l.standing === "no_room") && (
          <Text size={200} weight="semibold" className={s.when}>
            {standingText(l, m, t)}
          </Text>
        )}
        {taken && <HoursOf title={title} h={h} wrong={wrong} into={into} onChange={onHours} />}
        <Handing l={l} busy={busy} onGive={onGive} go={go} />
      </div>
    </li>
  );
}

// ---- its page: all of it -----------------------------------------------------------------------------------------------------------------

// How many of the things that waited it was given. That these were all, is said only where everything watched was read.
function givenText({ given: n, waited: all, complete }: CeoPlanView, t: T): string {
  const how = n < all ? "Some" : n === 1 ? "One" : "All";
  return t(`today.ceo.plan.given${how}${complete ? "" : "Yet"}`, { n, all });
}

// How much of the day the CEO was given, and what Orbit left out of its answer: what the plan is worth.
function Had({ p }: { p: CeoPlanView }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <Section title={t("today.ceo.plan.had", { name: p.author.name })}>
      <Text>{givenText(p, t)}</Text>
      {p.withheld.length > 0 && (
        <Text>
          {t("today.ceo.plan.kept", { providers: p.withheld.map((x) => originName(x, t)).join(", ") })} <Link href={settingsHref("ceo")}>{t("today.ceo.openSettings")}</Link>
        </Text>
      )}
      {p.notes.length > 0 && (
        <div className={o.stack}>
          <Text weight="semibold">{t("today.ceo.plan.leftOut")}</Text>
          <ul className={s.plain}>
            {p.notes.map((n) => (
              <li key={n}>{n}</li>
            ))}
          </ul>
        </div>
      )}
    </Section>
  );
}

interface Giving {
  item: TodayItemView;
  to: string;
  choices: TodayDelegationChoices;
  messages: readonly TodayMessageView[];
}

function Shown({ p, refreshError, reload, go }: { p: CeoPlanView; refreshError: string | null; reload: () => Promise<void>; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  const said = useSaid();
  const page = useRef<HTMLDivElement>(null);
  const m = momentIn(useMoment(p.asOf, reload), p.timezone);
  // What the person changed of it; anything else goes with the day, as it is read again.
  const [takes, setTakes] = useState<Readonly<Record<string, boolean>>>({});
  const [typed, setTyped] = useState<Readonly<Record<string, Hours>>>({});
  const [wrong, setWrong] = useState(false);
  const [giving, setGiving] = useState<Giving | null>(null);
  const open = useAction();
  const lineAt = (key: string): HTMLElement | null | undefined => page.current?.querySelector<HTMLElement>(`[data-key="${key}"]`);
  const goesOn = useGoesOn((key) => (key === "" ? page.current?.querySelector<HTMLElement>("h2") : (lineAt(key)?.querySelector<HTMLElement>("[data-give]") ?? lineAt(key)?.querySelector<HTMLElement>("a"))));
  const acts = usePlanActs(p, async () => {
    await reload();
    goesOn();
  });
  const hoursOf = (l: CeoPlanLineView): Hours => typed[l.key] ?? (l.slot === null ? NO_HOURS : { from: l.slot.from, until: l.slot.until });
  const isTaken = (l: CeoPlanLineView): boolean => p.open && canTake(l) && (takes[l.key] ?? l.standing === "free");
  const taken = p.lines.filter(isTaken);
  const hourly = (l: CeoPlanLineView): Hourly => ({ key: l.key, title: l.item?.title ?? "", ...hoursOf(l) });
  const times = [...taken.map(hourly).filter(isTime), ...setAside(p)];
  const take = (): void => {
    const none = taken.find((l) => !isTime(hoursOf(l)));
    setWrong(none !== undefined);
    if (none === undefined) return void acts.take(taken.map((l) => takenOf(p, l, hoursOf(l))));
    lineAt(none.key)?.querySelector<HTMLElement>("input[type='time']")?.focus();
  };
  const give = (item: TodayItemView, to: string): void =>
    void open.run(async () => {
      const [choices, talk] = await Promise.all([today.delegation(item.key), item.talk === null ? null : today.messages(item.key)]);
      setGiving({ item, to, choices, messages: talk?.messages ?? [] });
    });
  const given = async (word: string | null): Promise<void> => {
    const key = giving?.item.key ?? "";
    setGiving(null);
    if (word !== null) {
      said(word);
      await reload();
    }
    goesOn(key);
  };
  const name = p.author.name;
  const busy = acts.busy || open.busy;
  const settled = settledText(p, m, t);
  return (
    <div ref={page} className={o.page}>
      <section className={o.heroCard} aria-labelledby={id}>
        <div className={o.between}>
          <Text size={300} className={o.muted}>
            {t(p.timezone === browserTimeZone() ? "today.ceo.plan.made" : "today.ceo.plan.madeIn", { when: exactly(p.madeAt, p.timezone), timezone: p.timezone })}
            {p.conversationId !== null && (
              <>
                {" · "}
                <Link href={hrefOf({ view: { view: "ceo", conversationId: p.conversationId }, settings: null })}>{t("today.ceo.plan.inChat")}</Link>
              </>
            )}
          </Text>
          <AsOf at={p.asOf} refreshError={refreshError} say={(at) => exactly(at, p.timezone)} />
        </div>
        <Text as="h2" id={id} tabIndex={-1} size={600} weight="semibold" className={s.title}>
          {t("today.ceo.plan.title", { name, day: longDay(p.period) })}
        </Text>
        <Text size={400} className={p.summary === null ? o.muted : s.words}>
          {summaryText(p, t)}
        </Text>
        <Text size={300} className={settled === null ? o.muted : undefined}>
          {settled ?? t("today.ceo.plan.adviceLong", { name })}
        </Text>
      </section>
      <Missing of={p} m={m} />
      <Section title={t("today.ceo.plan.lines")} count={p.lines.length} about={t("today.ceo.plan.linesAbout", { name })}>
        <ol className={o.list}>
          {p.lines.map((l) => (
            <Line
              key={l.key}
              l={l}
              p={p}
              m={m}
              taken={isTaken(l)}
              h={hoursOf(l)}
              wrong={wrong}
              into={isTaken(l) && isTime(hoursOf(l)) ? runsInto(hourly(l), times) : []}
              busy={busy}
              onTake={(on) => setTakes({ ...takes, [l.key]: on })}
              onHours={(h) => setTyped({ ...typed, [l.key]: h })}
              onGive={give}
              go={go}
            />
          ))}
        </ol>
      </Section>
      {p.unclear.length > 0 && (
        <Section title={t("today.ceo.plan.unclear", { name })}>
          <ul className={s.plain}>
            {p.unclear.map((x) => (
              <li key={x}>{x}</li>
            ))}
          </ul>
        </Section>
      )}
      <Had p={p} />
      <ProblemBar problem={acts.problem ?? open.problem} onLoadLatest={() => void reload()} />
      <div className={o.row}>
        {p.open && (
          <Button appearance="primary" className={o.touch} disabled={taken.length === 0} disabledFocusable={busy} onClick={take}>
            {takeText(taken.length, t)}
          </Button>
        )}
        {p.open && (
          <Button className={o.touch} disabledFocusable={busy} onClick={() => void acts.putAway()}>
            {t("today.ceo.plan.putAway")}
          </Button>
        )}
        <Button appearance={p.open ? "subtle" : "secondary"} className={o.touch} onClick={() => go("today")}>
          {t("today.briefing.toList")}
        </Button>
      </div>
      {giving !== null && <DelegateDialog item={giving.item} choices={giving.choices} meant={giving.to} messages={giving.messages} m={m} go={go} onClose={() => void given(null)} onDone={(word) => void given(word)} />}
    </div>
  );
}

export function CeoPlanPage({ id, go }: { id: string; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const read = useTodayRead<CeoPlanView>((signal) => ceoDay.plan(id, signal), [id]);
  if (read.data !== null) return <Shown p={read.data} refreshError={read.refreshError} reload={read.reload} go={go} />;
  if (read.gone)
    return (
      <div className={o.page}>
        <EmptyState
          title={t("today.ceo.plan.goneTitle")}
          body={t("today.ceo.plan.goneBody")}
          action={
            <Button appearance="primary" onClick={() => go("today")}>
              {t("today.briefing.toList")}
            </Button>
          }
        />
      </div>
    );
  return <div className={o.page}>{read.denied && read.error !== null ? <Denied why={read.error} /> : <NotYet error={read.error} reading={t("today.ceo.plan.reading")} onAgain={() => void read.reload()} />}</div>;
}
