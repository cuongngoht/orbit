// ORBIT TODAY (0.9.0, F3): what a person has to do and why, before anything else is said -- how many things need them,
// what presses, who waits, and how much of it could be read -- and then the things themselves, in the five groups of whose
// move they are. Reading it asks no model, and settles nothing: each thing is dealt with where it is kept.
//
// What is shown is chosen in the address, so a reload, a link and Back come back to it.
import { Badge, Button, Field, MessageBar, MessageBarActions, MessageBarBody, Select, Spinner, Text, makeStyles, mergeClasses } from "@fluentui/react-components";
import { CalendarCheckmark20Regular, LockClosed20Regular, PlugConnected20Regular } from "@fluentui/react-icons";
import {
  isWorkforceId,
  NO_TODAY_FILTER,
  TODAY_DONE_DAYS,
  TODAY_ENTRY_KINDS,
  TODAY_GROUPS,
  TODAY_ORIGINS,
  type TodayBoard,
  type TodayFilter,
  type TodayGroup,
  type TodayItemView,
  type TodayPage as Page,
  type TodayTier,
} from "@orbit-web/contracts";
import { Fragment, useEffect, useId, useState, type ReactNode } from "react";
import { hrefOf, settingsHref, type OfficeGo, type OfficeKeep, type OfficeParams } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue } from "../../i18n";
import { usePagedList } from "../office/pagedList";
import { AsOf, EmptyState, useOfficeStyles } from "../office/parts";
import { Coverage } from "./Coverage";
import { ItemRow, OfficeLink } from "./ItemRow";
import { useMoment, useTodayRead } from "./reads";
import { today } from "./todayApi";
import { GROUP, kindName, longDay, originName, TIER } from "./words";

const WAITERS = 5;

const useStyles = makeStyles({
  headline: { marginTop: 0, marginBottom: 0 },
  // The choices wrap onto rows of two on a phone, each as wide as its half.
  filters: { display: "grid", gridTemplateColumns: "repeat(4, minmax(0, 200px)) auto", gap: "10px", alignItems: "end", minWidth: 0, "@media (max-width: 899px)": { gridTemplateColumns: "repeat(2, minmax(0, 1fr))" } },
  rows: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, minWidth: 0 },
  section: { gap: "4px" },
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

const PRESSES: readonly Exclude<TodayTier, "follow_up">[] = ["blocking", "overdue", "due_today", "review", "new"];

function headline(b: TodayBoard, t: I18nContextValue["t"]): string {
  if (b.needsYou === 1) return t("today.page.needOne");
  if (b.needsYou > 1) return t("today.page.need", { n: b.needsYou });
  return t(b.coverage.complete || b.coverage.sources === 0 ? "today.page.needNone" : "today.page.needNoneYet");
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

function Waiting({ board, go }: { board: TodayBoard; go: OfficeGo }) {
  const { t } = useI18n();
  const who = board.waitingForYou.slice(0, WAITERS);
  if (who.length === 0) return null;
  const more = board.waitingForYou.length - who.length;
  return (
    <Text size={300}>
      {t("today.page.waitForYou")}{" "}
      {who.map((w, i) => {
        const name = w.items === 1 ? w.name : t("today.page.waitsWith", { name: w.name, n: w.items });
        return (
          <Fragment key={w.employeeId ?? w.name}>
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
  const here = new Intl.DateTimeFormat().resolvedOptions().timeZone;
  return (
    <section className={o.heroCard} aria-labelledby={id}>
      <div className={o.between}>
        <Text size={300} className={o.muted}>
          {board.timezone === here ? day : t("today.page.inTimeZone", { day, timezone: board.timezone })}
        </Text>
        <AsOf at={board.asOf} refreshError={refreshError} />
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
  return t(board.coverage.complete || board.coverage.sources === 0 ? "today.group.todayNone" : "today.group.todayNoneYet");
}

function Group({ group, board, filter, now, go }: { group: TodayGroup; board: TodayBoard; filter: TodayFilter; now: string; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  const first = board.groups[group];
  const list = usePagedList<Page, TodayItemView>(first, { itemsOf: (p) => p.items, cursorOf: (p) => p.nextCursor, fetchPage: (cursor, signal) => today.more(group, filter, cursor, signal), idOf: (i) => i.key });
  const all = board.counts[group];
  return (
    <section className={mergeClasses(o.card, s.section)} aria-labelledby={id}>
      <div className={o.row}>
        <Text as="h2" id={id} size={400} weight="semibold" className={o.headingReset}>
          {t(GROUP[group].title)}
        </Text>
        <Badge appearance="tint" color={group === "decide" && all > 0 ? "danger" : "informative"} style={{ borderRadius: "9999px" }}>
          {first.total === all ? t("today.group.count", { n: all }) : t("today.group.countOf", { n: first.total, all })}
        </Badge>
      </div>
      <Text size={200} className={o.muted}>
        {t(GROUP[group].about, { n: TODAY_DONE_DAYS })}
      </Text>
      {list.items.length === 0 ? (
        <Text size={300} className={o.muted}>
          {noneOf(group, board, t)}
        </Text>
      ) : (
        <ul className={s.rows} aria-labelledby={id}>
          {list.items.map((i) => (
            <ItemRow key={i.key} item={i} today={board.day} now={now} go={go} />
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
          <Button size="small" className={o.touch} disabled={list.loadingMore} aria-label={t("today.group.moreAria", { group: t(GROUP[group].title) })} onClick={list.loadMore}>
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

function Groups({ board, filter, now, go }: { board: TodayBoard; filter: TodayFilter; now: string; go: OfficeGo }) {
  // The two that are the person's to do are always there; the others, once they hold something.
  const groups = TODAY_GROUPS.filter((g) => g === "decide" || g === "today" || board.counts[g] > 0);
  if (TODAY_GROUPS.every((g) => board.counts[g] === 0)) return <Nothing board={board} />;
  return groups.map((g) => <Group key={g} group={g} board={board} filter={filter} now={now} go={go} />);
}

function Shown({ board, filter, onFilter, refreshError, busy, reload, go }: { board: TodayBoard; filter: TodayFilter; onFilter: (f: TodayFilter) => void; refreshError: string | null; busy: boolean; reload: () => Promise<void>; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const now = useMoment(board.asOf, reload);
  return (
    <div className={o.page} aria-busy={busy}>
      <Head board={board} now={now} refreshError={refreshError} onRead={() => void reload()} go={go} />
      <Filters board={board} filter={filter} onFilter={onFilter} />
      <Groups board={board} filter={filter} now={now} go={go} />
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
}

// ---- before it can be shown ------------------------------------------------------------------------------------------------------

// The account's own rules say no: that is said, with where they are changed.
export function Denied({ why }: { why: string }) {
  const { t } = useI18n();
  const policy = hrefOf({ view: { view: "governance", page: "policy", item: null }, settings: null });
  return (
    <EmptyState
      icon={<LockClosed20Regular />}
      tone="warning"
      title={t("today.page.deniedTitle")}
      body={why}
      action={
        <Button as="a" href={policy}>
          {t("today.page.deniedOpen")}
        </Button>
      }
    />
  );
}

export function NotYet({ error, reading, onAgain }: { error: string | null; reading: string; onAgain: () => void }): ReactNode {
  const { t } = useI18n();
  if (error === null) return <Spinner label={reading} />;
  return (
    <MessageBar intent="error" layout="multiline">
      <MessageBarBody>{error}</MessageBarBody>
      <MessageBarActions>
        <Button size="small" onClick={onAgain}>
          {t("today.page.tryAgain")}
        </Button>
      </MessageBarActions>
    </MessageBar>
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
