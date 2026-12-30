// ORBIT TODAY (0.9.0, F3 and F4): what a person has to do and why, before anything else is said -- how many things need
// them, what presses, who waits, and how much of it could be read; and then the things themselves, in the five groups of
// whose move they are. What Orbit has to tell them (the briefing of the day, the plan their CEO made of it, the reminders
// whose time has come) and the time they set aside stand beside the groups where there is room for both; on a narrower page a few lines of the first
// come before the groups, and the other after them. Reading it asks no model, and settles nothing: each thing is dealt
// with where it is kept.
//
// What is shown is chosen in the address, so a reload, a link and Back come back to it.
import { Badge, Button, Field, Link, MessageBar, MessageBarBody, Select, Text, makeStyles, mergeClasses } from "@fluentui/react-components";
import { CalendarCheckmark20Regular, PlugConnected20Regular } from "@fluentui/react-icons";
import {
  isWorkforceId,
  NO_TODAY_FILTER,
  TODAY_DONE_DAYS,
  TODAY_ENTRY_KINDS,
  TODAY_GROUPS,
  TODAY_ORIGINS,
  TODAY_TALK_DONE_HOURS,
  type TodayBoard,
  type TodayCoverage,
  type TodayFilter,
  type TodayGroup,
  type TodayItemView,
  type TodayPage as Page,
  type TodayTier,
} from "@orbit-web/contracts";
import { Fragment, useEffect, useId, useRef, useState } from "react";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import { settingsHref, type OfficeGo, type OfficeKeep, type OfficeParams } from "../../hooks/useHashRoute";
import { useViewport } from "../../hooks/useViewport";
import { useI18n, type I18nContextValue } from "../../i18n";
import { usePagedList } from "../office/pagedList";
import { AsOf, EmptyState, useOfficeStyles } from "../office/parts";
import { Agenda } from "./Agenda";
import { BriefingCard } from "./Briefing";
import { CeoDayCard } from "./CeoDay";
import { useVisit } from "./Conversation";
import { Coverage } from "./Coverage";
import { briefingKey } from "./day";
import { ItemRow, OfficeLink } from "./ItemRow";
import { useGoesOn } from "./keyboard";
import { Reminders } from "./Notices";
import type { PinnedAt } from "./Planning";
import { useMoment, useTodayRead } from "./reads";
import { Denied, NotYet } from "./states";
import { today } from "./todayApi";
import { exactly, GROUP, kindName, longDay, originName, TIER, type Moment } from "./words";

const WAITERS = 5;

const useStyles = makeStyles({
  headline: { marginTop: 0, marginBottom: 0 },
  // The choices wrap onto rows of two on a phone, each as wide as its half.
  filters: { display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 200px)) auto", gap: "10px", alignItems: "end", minWidth: 0, "@media (max-width: 899px)": { gridTemplateColumns: "repeat(2, minmax(0, 1fr))" } },
  rows: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, minWidth: 0 },
  section: { gap: "4px" },
  sides: { display: "flex", alignItems: "flex-start", gap: "12px", minWidth: 0 },
  // What holds nothing takes no room.
  stack: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0, ":empty": { display: "none" } },
  things: { flexGrow: 1, flexBasis: 0 },
  beside: { flexGrow: 0, flexShrink: 0, flexBasis: "clamp(300px, 26vw, 380px)" },
});

// ---- the choice, in the address ------------------------------------------------------------------------------------------

const among = <V extends string>(v: string | undefined, of: readonly V[]): V | null => ((of as readonly string[]).includes(v ?? "") ? (v as V) : null);

// An address nobody can have been given is read as naming nothing, not as an error.
export function filterOf(p: OfficeParams | null): TodayFilter {
  const state = p?.state ?? "";
  return { origin: among(p?.origin, TODAY_ORIGINS), source: isWorkforceId(p?.source) ? p.source : null, kind: among(p?.kind, TODAY_ENTRY_KINDS), state: state !== "" && state.length <= 80 ? state : null };
}

const paramsOf = (f: TodayFilter): OfficeParams => ({ origin: f.origin ?? undefined, source: f.source ?? undefined, kind: f.kind ?? undefined, state: f.state ?? undefined });
const isAny = (f: TodayFilter): boolean => f.origin === null && f.source === null && f.kind === null && f.state === null;

// ---- what is to be done, in a few lines ------------------------------------------------------------------------------------

const PRESSES: readonly Exclude<TodayTier, "follow_up">[] = ["blocking", "overdue", "due_today", "review", "message", "new"];

// What "nothing" can be said of: of everything, once all that is watched is up to date; of Orbit's own, with nothing
// watched; or of what was found so far, while something was not read, is paused or is not shown.
type Known = "all" | "inOrbit" | "soFar";
const knownOf = (c: TodayCoverage): Known => (c.complete ? "all" : c.sources + c.paused + c.hidden === 0 ? "inOrbit" : "soFar");
const NEEDS_NONE = { all: "today.page.needNone", inOrbit: "today.page.needNoneInOrbit", soFar: "today.page.needNoneYet" } as const;
const TODAY_NONE = { all: "today.group.todayNone", inOrbit: "today.group.todayNoneInOrbit", soFar: "today.group.todayNoneYet" } as const;

function headline(b: TodayBoard, t: I18nContextValue["t"]): string {
  if (b.needsYou === 1) return t("today.page.needOne");
  return b.needsYou > 1 ? t("today.page.need", { n: b.needsYou }) : t(NEEDS_NONE[knownOf(b.coverage)]);
}

function Pressing({ board }: { board: TodayBoard }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const said = PRESSES.filter((x) => board.pressing[x] > 0);
  if (said.length === 0) return null;
  return (
    <ul className={mergeClasses(s.rows, o.row)} aria-label={t("today.page.pressing")}>
      {said.map((x) => (
        <li key={x}>
          <Badge appearance="tint" color={TIER[x]?.color} style={{ borderRadius: "9999px", whiteSpace: "nowrap" }}>
            {board.pressing[x] === 1 ? t(`today.page.pressingOne.${x}`) : t(`today.page.pressing.${x}`, { n: board.pressing[x] })}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

// Somebody of a name that is there more than once is said with where they wait: nobody knows that it is one person.
function waiterText(w: TodayBoard["waitingForYou"][number], all: TodayBoard["waitingForYou"], t: I18nContextValue["t"]): string {
  const alone = w.employeeId !== null || all.filter((x) => x.name === w.name).length === 1;
  const name = alone ? w.name : t("today.page.waitsAt", { name: w.name, place: originName(w.origin, t) });
  return w.items === 1 ? name : t("today.page.waitsWith", { name, n: w.items });
}

function Waiting({ board, go }: { board: TodayBoard; go: OfficeGo }) {
  const { t } = useI18n();
  const who = board.waitingForYou.slice(0, WAITERS);
  if (who.length === 0) return null;
  const more = board.waitingForYou.length - who.length;
  return (
    <Text size={300}>
      {t("today.page.waitForYou")}{" "}
      {who.map((w, i) => {
        const name = waiterText(w, board.waitingForYou, t);
        return (
          <Fragment key={w.employeeId ?? `${w.origin}:${w.name}`}>
            {i > 0 && ", "}
            {w.employeeId === null ? (
              name
            ) : (
              <OfficeLink to={["employee", w.employeeId]} go={go}>
                {name}
              </OfficeLink>
            )}
          </Fragment>
        );
      })}
      {more > 0 && ` ${t("today.page.waitMore", { n: more })}`}
    </Text>
  );
}

function Head({ board, now, refreshError, onRead, go }: { board: TodayBoard; now: string; refreshError: string | null; onRead: () => void; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  const day = longDay(board.day);
  const { briefing } = board;
  return (
    <section className={o.heroCard} aria-labelledby={id}>
      <div className={o.between}>
        <Text size={300} className={o.muted}>
          {board.timezone === browserTimeZone() ? day : t("today.page.inTimeZone", { day, timezone: board.timezone })}
          {briefing !== null && briefing.readAt !== null && (
            <>
              {" · "}
              <OfficeLink to={["today", briefingKey(briefing.period)]} go={go}>
                {briefing.period === board.day ? t("today.briefing.ofToday") : t("today.briefing.of", { day: longDay(briefing.period) })}
              </OfficeLink>
            </>
          )}
        </Text>
        <AsOf at={board.asOf} refreshError={refreshError} say={(at) => exactly(at, board.timezone)} />
      </div>
      <Text as="h2" id={id} size={600} weight="semibold" className={s.headline}>
        {headline(board, t)}
      </Text>
      <Pressing board={board} />
      <Waiting board={board} go={go} />
      {(board.setup.connections > 0 || board.coverage.sources > 0) && (
        <>
          <div className={o.divider} />
          <Coverage coverage={board.coverage} now={now} onRead={onRead} />
        </>
      )}
    </section>
  );
}

// ---- what is shown of it ------------------------------------------------------------------------------------------------------

function Choice<V extends string>({ label, value, options, onChange }: { label: string; value: V | null; options: readonly { value: V; text: string }[]; onChange: (v: V | null) => void }) {
  const { t } = useI18n();
  // What was chosen stays there to be seen, although nothing leads to it any more.
  const all = value === null || options.some((o) => o.value === value) ? options : [...options, { value, text: value }];
  return (
    <Field label={label} size="small">
      <Select size="small" value={value ?? ""} onChange={(_, d) => onChange(d.value === "" ? null : (d.value as V))}>
        <option value="">{t("today.filter.any")}</option>
        {all.map((x) => (
          <option key={x.value} value={x.value}>
            {x.text}
          </option>
        ))}
      </Select>
    </Field>
  );
}

function Filters({ board, filter, onFilter }: { board: TodayBoard; filter: TodayFilter; onFilter: (f: TodayFilter) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const c = board.choices;
  if (isAny(filter) && c.origins.length === 0) return null;
  const set = (change: Partial<TodayFilter>) => onFilter({ ...filter, ...change });
  return (
    <div className={s.filters} role="group" aria-label={t("today.filter.aria")}>
      <Choice label={t("today.filter.origin")} value={filter.origin} options={c.origins.map((v) => ({ value: v, text: originName(v, t) }))} onChange={(origin) => set({ origin })} />
      <Choice label={t("today.filter.source")} value={filter.source} options={c.sources.map((x) => ({ value: x.id, text: x.title }))} onChange={(source) => set({ source })} />
      <Choice label={t("today.filter.kind")} value={filter.kind} options={c.kinds.map((v) => ({ value: v, text: kindName(v, t) }))} onChange={(kind) => set({ kind })} />
      <Choice label={t("today.filter.state")} value={filter.state} options={c.states.map((v) => ({ value: v, text: v }))} onChange={(state) => set({ state })} />
      {!isAny(filter) && (
        <div>
          <Button size="small" appearance="subtle" className={o.touch} onClick={() => onFilter(NO_TODAY_FILTER)}>
            {t("today.filter.clear")}
          </Button>
        </div>
      )}
    </div>
  );
}

// ---- the groups ----------------------------------------------------------------------------------------------------------------

function noneOf(group: TodayGroup, board: TodayBoard, t: I18nContextValue["t"]): string {
  if (board.counts[group] > 0) return t("today.group.noMatch");
  if (group === "decide") return t("today.group.decideNone");
  return t(TODAY_NONE[knownOf(board.coverage)]);
}

// The things of a group that are pinned, each between the pinned it is shown among: a move changes places with one of them.
function pinnedAmong(items: readonly TodayItemView[], pins: readonly string[]): (key: string) => PinnedAt {
  const shown = items.filter((i) => i.plan.pinned).map((i) => i.key);
  return (key) => {
    const at = shown.indexOf(key);
    return { pins, above: at > 0 ? shown[at - 1]! : null, below: at >= 0 ? (shown[at + 1] ?? null) : null };
  };
}

interface GroupsProps {
  board: TodayBoard;
  filter: TodayFilter;
  m: Moment;
  go: OfficeGo;
  onChanged: () => Promise<void>;
}

function Group({ group, board, filter, m, go, onChanged }: GroupsProps & { group: TodayGroup }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  const first = board.groups[group];
  const list = usePagedList<Page, TodayItemView>(first, { itemsOf: (p) => p.items, cursorOf: (p) => p.nextCursor, fetchPage: (cursor, signal) => today.more(group, filter, cursor, signal), idOf: (i) => i.key });
  const all = board.counts[group];
  const talks = board.choices.origins.includes("microsoft_teams");
  const pinnedAt = pinnedAmong(list.items, board.pins);
  const section = useRef<HTMLElement>(null);
  // From the thing that was planned, in its new place; or from its group, once it has left that.
  const goesOn = useGoesOn((key) => section.current?.querySelector<HTMLElement>(`[data-key="${key}"] [data-plan]`) ?? section.current);
  const changed = async (key: string): Promise<void> => {
    await onChanged();
    goesOn(key);
  };
  return (
    <section ref={section} tabIndex={-1} className={mergeClasses(o.card, s.section)} aria-labelledby={id}>
      <div className={o.row}>
        <Text as="h2" id={id} size={400} weight="semibold" className={o.headingReset}>
          {t(GROUP[group].title)}
        </Text>
        <Badge appearance="tint" color={group === "decide" && all > 0 ? "danger" : "informative"} style={{ borderRadius: "9999px" }}>
          {first.total === all ? t("today.group.count", { n: all }) : t("today.group.countOf", { n: first.total, all })}
        </Badge>
      </div>
      <Text size={200} className={o.muted}>
        {t(group === "done" && talks ? "today.group.doneAboutTalks" : GROUP[group].about, { n: TODAY_DONE_DAYS, hours: TODAY_TALK_DONE_HOURS })}
      </Text>
      {list.items.length === 0 ? (
        <Text size={300} className={o.muted}>
          {noneOf(group, board, t)}
        </Text>
      ) : (
        <ul className={s.rows} aria-labelledby={id}>
          {list.items.map((i) => (
            <ItemRow key={i.key} item={i} m={m} pinnedAt={pinnedAt(i.key)} go={go} onChanged={() => changed(i.key)} />
          ))}
        </ul>
      )}
      {list.error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{list.error}</MessageBarBody>
        </MessageBar>
      )}
      {list.hasMore && (
        <div>
          <Button size="small" className={o.touch} disabledFocusable={list.loadingMore} aria-label={t("today.group.moreAria", { group: t(GROUP[group].title) })} onClick={list.loadMore}>
            {t(list.loadingMore ? "today.group.loading" : "today.group.more")}
          </Button>
        </div>
      )}
    </section>
  );
}

// ---- when there is nothing ---------------------------------------------------------------------------------------------------

function Nothing({ board }: { board: TodayBoard }) {
  const { t } = useI18n();
  const { setup, coverage } = board;
  const connect = (
    <Button as="a" appearance="primary" href={settingsHref("connections")}>
      {t("today.page.openConnections")}
    </Button>
  );
  const plug = <PlugConnected20Regular />;
  if (setup.connections === 0) return <EmptyState icon={plug} title={t("today.page.emptyNewTitle")} body={t("today.page.emptyNewBody")} action={connect} />;
  if (coverage.sources === 0 && coverage.paused === 0) return <EmptyState icon={plug} title={t("today.page.emptyNoSourceTitle")} body={t("today.page.emptyNoSourceBody")} action={connect} />;
  const done = coverage.complete;
  return <EmptyState icon={<CalendarCheckmark20Regular />} tone={done ? "success" : "neutral"} title={t(done ? "today.page.emptyTitle" : "today.page.emptyPartTitle")} body={t(done ? "today.page.emptyBody" : "today.page.emptyPartBody")} />;
}

function Groups(p: GroupsProps) {
  const { counts } = p.board;
  // The two that are the person's to do are always there; the others, once they hold something.
  const groups = TODAY_GROUPS.filter((g) => g === "decide" || g === "today" || counts[g] > 0);
  if (TODAY_GROUPS.every((g) => counts[g] === 0)) return <Nothing board={p.board} />;
  return groups.map((g) => <Group key={g} group={g} {...p} />);
}

// What everything of Microsoft's here is done with runs out: said to whoever sees to it, while there is time.
function CertificateRunsOut({ at, m }: { at: string | null; m: Moment }) {
  const { t } = useI18n();
  if (at === null) return null;
  return (
    <MessageBar intent="warning" layout="multiline">
      <MessageBarBody>
        {t(at > m.now ? "today.page.certificateRunsOut" : "today.page.certificateRanOut", { when: exactly(at, m.timezone) })} <Link href={settingsHref("connections")}>{t("today.page.openConnections")}</Link>
      </MessageBarBody>
    </MessageBar>
  );
}

function Shown({ board, filter, onFilter, refreshError, busy, reload, go }: { board: TodayBoard; filter: TodayFilter; onFilter: (f: TodayFilter) => void; refreshError: string | null; busy: boolean; reload: () => Promise<void>; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { isNarrowDesktop: narrow } = useViewport();
  const now = useMoment(board.asOf, reload);
  // Whatever is chosen to be shown: a filter hides a conversation, and does not end it.
  useVisit(board.choices.origins.includes("microsoft_teams"));
  const m: Moment = { day: board.day, timezone: board.timezone, now };
  const agenda = <Agenda key="agenda" agenda={board.agenda} m={m} go={go} />;
  const told = (
    <div key="told" className={mergeClasses(s.stack, !narrow && s.beside)}>
      <BriefingCard board={board} m={m} go={go} onChanged={reload} />
      {board.setup.company && <CeoDayCard m={m} go={go} onChanged={reload} />}
      <Reminders m={m} go={go} />
      {!narrow && agenda}
    </div>
  );
  const things = (
    <div key="things" className={mergeClasses(s.stack, s.things)}>
      <Filters board={board} filter={filter} onFilter={onFilter} />
      <Groups board={board} filter={filter} m={m} go={go} onChanged={reload} />
      {!board.setup.company && (
        <Text size={200} className={o.muted}>
          {t("today.page.noCompany")}{" "}
          <OfficeLink to={["overview"]} go={go}>
            {t("today.page.createCompany")}
          </OfficeLink>
        </Text>
      )}
    </div>
  );
  // In the order they are seen, whichever that is: the keyboard and a reader go the same way.
  return (
    <div className={o.page} aria-busy={busy}>
      <CertificateRunsOut at={board.setup.certificateRunsOutAt} m={m} />
      <Head board={board} now={now} refreshError={refreshError} onRead={() => void reload()} go={go} />
      <div className={narrow ? s.stack : s.sides}>{narrow ? [told, things, agenda] : [things, told]}</div>
    </div>
  );
}

export function TodayPage({ params, go, keep }: { params: OfficeParams | null; go: OfficeGo; keep: OfficeKeep }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [filter, setFilter] = useState(() => filterOf(params));
  useEffect(() => {
    keep(paramsOf(filter));
  }, [filter, keep]);
  const read = useTodayRead<TodayBoard>((signal) => today.board(filter, signal), [filter.origin, filter.source, filter.kind, filter.state], true);
  if (read.data === null) return <div className={o.page}>{read.denied && read.error !== null ? <Denied why={read.error} /> : <NotYet error={read.error} reading={t("today.page.reading")} onAgain={() => void read.reload()} />}</div>;
  return <Shown board={read.data} filter={filter} onFilter={setFilter} refreshError={read.refreshError} busy={!read.current} reload={read.reload} go={go} />;
}
