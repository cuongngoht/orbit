// THE BRIEFING OF A WORKING DAY (0.9.0, F4), on its page: what came first and why, where things stood, what happened since
// the one before, and what could not be read. It was made at the hour the person chose and says how things were then; what
// each thing is called, and what became of it, is as it is now -- and what the person may not see now is not named.
//
// On Orbit Today it is one line until it is read; before the person said how their day runs, what it would be is offered.
import { Badge, Button, MessageBar, MessageBarBody, Text, makeStyles } from "@fluentui/react-components";
import type { TodayBoard, TodayBriefingLine, TodayBriefingPage as Page, TodayBriefingPart, TodayBriefingSummary, TodayBriefingView, TodayPreferencesView } from "@orbit-web/contracts";
import { useEffect, useId, type ReactNode } from "react";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import { settingsHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useOfficeRead } from "../office/api";
import { usePagedList } from "../office/pagedList";
import { AsOf, EmptyState, ProblemBar, useAction, useOfficeStyles } from "../office/parts";
import { briefingKey, likelyZone, preferencesOf } from "./day";
import { OfficeLink, OriginMark } from "./ItemRow";
import { useTodayRead } from "./reads";
import { Denied, NotYet } from "./states";
import { useSaid } from "./toasts";
import { today } from "./todayApi";
import { BRIEFING_SECTION, dueText, endedText, eventText, exactly, longDay, momentIn, momentText, TIER, whatItIs, type Moment } from "./words";

type T = I18nContextValue["t"];

const useStyles = makeStyles({
  title: { marginTop: 0, marginBottom: 0 },
  one: { display: "grid", gridTemplateColumns: "20px minmax(0, 1fr)", columnGap: "10px", alignItems: "start" },
  what: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, overflowWrap: "anywhere" },
  // A line of its own begins as one.
  line: { display: "block", "::first-letter": { textTransform: "uppercase" } },
  behind: { marginTop: "4px", marginBottom: 0, paddingLeft: "18px" },
});

// ---- on Orbit Today -----------------------------------------------------------------------------------------------------------

function newsText(b: TodayBriefingSummary, m: Moment, t: T): string {
  if (b.since === null) return t("today.briefing.first");
  const { new: fresh, changed, done } = b.news;
  const when = momentText(b.since, m, t);
  return fresh + changed + done === 0 ? t("today.briefing.newsNone", { when }) : t("today.briefing.news", { when, new: fresh, changed, done });
}

export function BriefingReady({ b, m, go }: { b: TodayBriefingSummary; m: Moment; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const id = useId();
  return (
    <section className={o.card} aria-labelledby={id}>
      <div className={o.between}>
        <div className={o.stack}>
          <Text as="h2" id={id} size={400} weight="semibold" className={o.headingReset}>
            {t("today.briefing.ready", { day: longDay(b.period) })}
          </Text>
          <Text size={300}>{newsText(b, m, t)}</Text>
        </div>
        <Button appearance="primary" className={o.touch} onClick={() => go("today", briefingKey(b.period))}>
          {t("today.briefing.read")}
        </Button>
      </div>
    </section>
  );
}

// What Orbit suggests, turned on with one press; or chosen, or refused, in Settings.
export function BriefingOffer({ m, onChanged }: { m: Moment; onChanged: () => Promise<void> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const id = useId();
  const said = useSaid();
  const act = useAction();
  const p = useOfficeRead<TodayPreferencesView>((signal) => today.preferences(signal), [], ["today"]).data;
  if (p === null || p.saved) return null;
  const timezone = likelyZone(p);
  const turnOn = () =>
    void act.run(async () => {
      const { nextBriefing } = await today.savePreferences({ ...preferencesOf(p), timezone }, p.version);
      if (nextBriefing !== null) said(t("today.briefing.firstAt", { when: momentText(nextBriefing.at, momentIn(m.now, timezone), t) }));
      await onChanged();
    });
  return (
    <section className={o.card} aria-labelledby={id}>
      <div className={o.stack}>
        <Text as="h2" id={id} size={400} weight="semibold" className={o.headingReset}>
          {t("today.briefing.offer")}
        </Text>
        <Text size={300}>{t("today.briefing.offerWhat")}</Text>
      </div>
      <div className={o.row}>
        <Button appearance="primary" className={o.touch} disabledFocusable={act.busy} onClick={turnOn}>
          {t("today.briefing.offerTurnOn", { time: p.briefingAt, timezone })}
        </Button>
        <Button as="a" appearance="subtle" className={o.touch} href={settingsHref("today")}>
          {t("today.briefing.offerChoose")}
        </Button>
      </div>
      <ProblemBar problem={act.problem} onLoadLatest={() => void onChanged()} />
    </section>
  );
}

// Whichever of the two the board calls for, if any: with nothing connected and no company there is nothing to brief on yet.
export function BriefingCard({ board: { briefing, setup }, m, go, onChanged }: { board: TodayBoard; m: Moment; go: OfficeGo; onChanged: () => Promise<void> }) {
  if (briefing !== null && briefing.readAt === null) return <BriefingReady b={briefing} m={m} go={go} />;
  if (setup.day || (setup.connections === 0 && !setup.company)) return null;
  return <BriefingOffer m={m} onChanged={onChanged} />;
}

// ---- its page ---------------------------------------------------------------------------------------------------------------------

// The briefing speaks from the moment it was made; what became of a thing since is said from now.
interface Clocks {
  then: Moment;
  now: Moment;
}

// Why it came first, in words of its own: a date says by itself that it is due or over; what is only next in line has none.
function whyFirst(l: TodayBriefingLine, m: Moment, t: T): string[] {
  const dated = l.due !== null && (l.tier === "overdue" || l.tier === "due_today");
  const tier = dated ? undefined : TIER[l.tier];
  return [l.pinned ? t("today.briefing.pinned") : null, tier === undefined ? null : t(tier.key), l.due === null ? null : dueText(l.due, m, t)].filter((x) => x !== null);
}

// What the briefing had to say of it: what happened, how it ended, since when it stands still, until when it is.
function whatOf(l: TodayBriefingLine, m: Moment, t: T): string[] {
  const out = l.changes.map((c) => eventText(c, t));
  if (l.ended !== null) out.push(t("today.briefing.ended", { how: endedText(l.ended.how, l.ended.said, t), when: momentText(l.ended.at, m, t) }));
  if (l.stillSince !== null) out.push(t("today.briefing.still", { when: momentText(l.stillSince, m, t) }));
  if (l.due !== null && l.ended === null && l.changes.length === 0) out.push(dueText(l.due, m, t));
  return out;
}

function Line({ l, said, now, go }: { l: TodayBriefingLine; said: string[]; now: Moment; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { item: i } = l;
  if (i === null)
    return (
      <li>
        <Text className={l.title === null ? o.muted : undefined}>{l.title ?? t("today.briefing.unnamed")}</Text>
        {said.length > 0 && l.title !== null && <Text size={200}> {said.join(" · ")}</Text>}
      </li>
    );
  // What became of it since the briefing was made, if it is over now and was not then.
  const since = i.done !== null && l.ended === null ? t("today.briefing.since", { how: endedText(i.done.how, i.done.said, t), when: momentText(i.done.at, now, t) }) : null;
  return (
    <li className={s.one}>
      <OriginMark item={i} />
      <span className={s.what}>
        <OfficeLink to={["today", l.key]} go={go}>
          {i.label !== null && <span className={o.muted}>{i.label}</span>} {i.title}
        </OfficeLink>
        <Text size={200} className={o.muted}>
          {[i.place, whatItIs(i, t), i.origin === "orbit" ? (i.mission?.title ?? null) : null].filter((x) => x !== null).join(" · ")}
        </Text>
        {said.length > 0 && (
          <Text size={200} className={s.line}>
            {said.join(" · ")}
          </Text>
        )}
        {since !== null && (
          <Text size={200} className={o.muted}>
            {since}
          </Text>
        )}
      </span>
    </li>
  );
}

function Section({ title, count, about, children }: { title: string; count?: number; about?: string; children: ReactNode }) {
  const o = useOfficeStyles();
  const id = useId();
  return (
    <section className={o.card} aria-labelledby={id}>
      <div className={o.stack}>
        <span className={o.row}>
          <Text as="h2" id={id} size={400} weight="semibold" className={o.headingReset}>
            {title}
          </Text>
          {count !== undefined && (
            <Badge appearance="tint" color="informative" style={{ borderRadius: "9999px" }}>
              {count}
            </Badge>
          )}
        </span>
        {about !== undefined && (
          <Text size={200} className={o.muted}>
            {about}
          </Text>
        )}
      </div>
      {children}
    </section>
  );
}

function Part({ part, clocks: { then, now }, go }: { part: TodayBriefingPart; clocks: Clocks; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const more = part.total - part.lines.length;
  return (
    <Section title={t(BRIEFING_SECTION[part.section])} count={part.total}>
      <ul className={o.list}>
        {part.lines.map((l) => (
          <Line key={l.key} l={l} said={whatOf(l, then, t)} now={now} go={go} />
        ))}
      </ul>
      {more > 0 && (
        <Text size={200} className={o.muted}>
          {t("today.briefing.more", { n: more })}
        </Text>
      )}
    </Section>
  );
}

// What it could not know.
function Missing({ b, m }: { b: TodayBriefingView; m: Moment }) {
  const { t } = useI18n();
  const s = useStyles();
  const { watched, updated, paused, hidden, behind } = b.sources;
  if (b.complete || (updated === watched && paused === 0 && hidden === 0)) return null;
  const said: string[] = [];
  if (watched > 0) said.push(t("today.briefing.missing", { updated, n: watched }));
  if (paused > 0) said.push(t(paused === 1 ? "today.briefing.missingOnePaused" : "today.briefing.missingPaused", { n: paused }));
  if (hidden > 0) said.push(t(hidden === 1 ? "today.briefing.missingOneHidden" : "today.briefing.missingHidden", { n: hidden }));
  return (
    <MessageBar intent="warning" layout="multiline">
      <MessageBarBody>
        {said.join(" ")}
        {behind.length > 0 && (
          <ul className={s.behind}>
            {behind.map((x) => (
              <li key={x.sourceId}>
                {t("today.briefing.behind", { source: x.title ?? t("today.briefing.sourceGone"), standing: t(`today.coverage.standing.${x.standing}`) })}
                {x.lastSuccessAt !== null && ` ${t("today.briefing.behindSince", { when: momentText(x.lastSuccessAt, m, t) })}`}
              </li>
            ))}
          </ul>
        )}
      </MessageBarBody>
    </MessageBar>
  );
}

function Earlier({ first, but, go }: { first: Page; but: string; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const list = usePagedList<Page, TodayBriefingSummary>(first, { itemsOf: (p) => p.briefings, cursorOf: (p) => p.nextCursor, fetchPage: (cursor, signal) => today.briefings(cursor, signal), idOf: (b) => b.id });
  const others = list.items.filter((b) => b.period !== but);
  if (others.length === 0) return null;
  return (
    <Section title={t("today.briefing.others")}>
      <ul className={o.list}>
        {others.map((b) => (
          <li key={b.id} className={o.row}>
            <OfficeLink to={["today", briefingKey(b.period)]} go={go}>
              {longDay(b.period)}
            </OfficeLink>
            <Text size={200} className={o.muted}>
              {t(b.readAt === null ? "today.briefing.otherUnread" : "today.briefing.other", { n: b.needsYou })}
            </Text>
          </li>
        ))}
      </ul>
      {list.error !== null && (
        <MessageBar intent="error">
          <MessageBarBody>{list.error}</MessageBarBody>
        </MessageBar>
      )}
      {list.hasMore && (
        <div>
          <Button size="small" className={o.touch} disabledFocusable={list.loadingMore} onClick={list.loadMore}>
            {t(list.loadingMore ? "today.group.loading" : "today.briefing.moreOthers")}
          </Button>
        </div>
      )}
    </Section>
  );
}

function needText(b: TodayBriefingView, t: T): string {
  if (b.needsYou === 0) return t(b.complete ? "today.briefing.needNone" : "today.briefing.needNoneYet");
  return b.needsYou === 1 ? t("today.briefing.needOne") : t("today.briefing.need", { n: b.needsYou });
}

function Shown({ b, refreshError, go }: { b: TodayBriefingView; refreshError: string | null; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const id = useId();
  const then: Moment = { day: b.period, timezone: b.timezone, now: b.madeAt };
  const clocks: Clocks = { then, now: momentIn(b.asOf, b.timezone) };
  const { readAt, period } = b;
  useEffect(() => {
    // Not said, it is only announced again.
    if (readAt === null) today.readBriefing(period).catch(() => undefined);
  }, [readAt, period]);
  const others = useOfficeRead<Page>((signal) => today.briefings(null, signal), [], ["today"]).data;
  return (
    <div className={o.page}>
      <section className={o.heroCard} aria-labelledby={id}>
        <div className={o.between}>
          <Text size={300} className={o.muted}>
            {t(b.timezone === browserTimeZone() ? "today.briefing.made" : "today.briefing.madeIn", { when: exactly(b.madeAt, b.timezone), timezone: b.timezone })}
          </Text>
          <AsOf at={b.asOf} refreshError={refreshError} say={(at) => exactly(at, b.timezone)} />
        </div>
        <Text as="h2" id={id} size={600} weight="semibold" className={s.title}>
          {t("today.briefing.title", { day: longDay(b.period) })}
        </Text>
        <Text size={400}>{needText(b, t)}</Text>
        <Text size={300}>{newsText(b, then, t)}</Text>
      </section>
      <Missing b={b} m={then} />
      {b.top.length > 0 && (
        <Section title={t("today.briefing.top")} about={t("today.briefing.topAbout")}>
          <ol className={o.list}>
            {b.top.map((l) => (
              <Line key={l.key} l={l} said={whyFirst(l, then, t)} now={clocks.now} go={go} />
            ))}
          </ol>
        </Section>
      )}
      {b.parts.map((p) => (
        <Part key={p.section} part={p} clocks={clocks} go={go} />
      ))}
      <div className={o.row}>
        <Button onClick={() => go("today")}>{t("today.briefing.toList")}</Button>
      </div>
      {others !== null && <Earlier first={others} but={b.period} go={go} />}
    </div>
  );
}

export function TodayBriefingPage({ period, go }: { period: string; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const read = useTodayRead<TodayBriefingView>((signal) => today.briefing(period, signal), [period]);
  if (read.data !== null) return <Shown b={read.data} refreshError={read.refreshError} go={go} />;
  if (read.gone)
    return (
      <div className={o.page}>
        <EmptyState
          title={t("today.briefing.goneTitle")}
          body={t("today.briefing.goneBody")}
          action={
            <Button appearance="primary" onClick={() => go("today")}>
              {t("today.briefing.toList")}
            </Button>
          }
        />
      </div>
    );
  return <div className={o.page}>{read.denied && read.error !== null ? <Denied why={read.error} /> : <NotYet error={read.error} reading={t("today.briefing.reading")} onAgain={() => void read.reload()} />}</div>;
}
