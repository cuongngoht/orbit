// ONE THING OF ORBIT TODAY (0.9.0), at an address of its own: what it is and why it is the person's, what they plan with
// it, what happened to it since they last looked, each time it was theirs, and what of it Orbit works on. That the page was
// looked at is said to the server once it is shown, up to what was shown; what was new when it was opened stays marked until
// it is left. A reminder of it is read with it. A conversation shows what was written there (Conversation.tsx).
import { Badge, Button, Link, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { TODAY_DONE_DAYS, TODAY_LIST_LIMITS, type TodayHistoryEntry, type TodayItemDetail, type TodayItemView, type TodayLinkView } from "@orbit-web/contracts";
import { useEffect, useState, type ReactNode } from "react";
import { FriendlyErrorText } from "../../components/FriendlyError";
import type { OfficeGo } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue } from "../../i18n";
import { AsOf, EmptyState, ProblemBar, useOfficeStyles } from "../office/parts";
import { Conversation, DoneButton, useConversation, useDone, useVisit } from "./Conversation";
import { DeedButton, OfficeLink, OriginMark, TierBadge } from "./ItemRow";
import { useTodayNotices } from "./Notices";
import { PlanLine, PlanMenu, usePlan } from "./Planning";
import { useMoment, useTodayRead } from "./reads";
import { Section } from "./Section";
import { Denied, NotYet } from "./states";
import { today } from "./todayApi";
import { ago, approvalFor, endedText, eventText, exactly, MISSION_STATE, originName, outside, planTexts, REASON, sinceText, talkText, untilText, whatItIs, type Moment } from "./words";

const SHA = 12;

const useStyles = makeStyles({
  title: { marginTop: 0, marginBottom: 0, overflowWrap: "anywhere", minWidth: 0 },
  titleRow: { display: "flex", alignItems: "flex-start", gap: "10px", minWidth: 0 },
  list: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  event: { display: "flex", flexDirection: "column", gap: "1px", paddingLeft: "12px", borderLeftWidth: "2px", borderLeftStyle: "solid", borderLeftColor: tokens.colorNeutralStroke2, minWidth: 0, overflowWrap: "anywhere" },
  fresh: { borderLeftColor: tokens.colorBrandStroke1 },
});

interface Look {
  // When the person had last looked at it, as this page was opened (null: never), and what happened to it since.
  before: string | null;
  news: ReadonlySet<number>;
}

// What was new as the page was opened, and what came while it is: marked until the page is left.
function useLook(d: TodayItemDetail): Look {
  const [before] = useState(d.lookedAt);
  const [news, setNews] = useState<ReadonlySet<number>>(new Set());
  const fresh = before === null ? [] : d.history.filter((e) => e.unseen && !news.has(e.seq));
  if (fresh.length > 0) setNews(new Set([...news, ...fresh.map((e) => e.seq)]));
  const { look, key } = d.item;
  const owed = look !== null && (!look.seen || look.changes > 0);
  const { upTo } = d;
  useEffect(() => {
    // Not said, it is only new again the next time.
    if (owed) today.seen(key, upTo).catch(() => undefined);
  }, [owed, key, upTo]);
  return { before, news };
}

// What was reminded of it is known to whoever opens it.
function useReminded(key: string): void {
  const { view, got } = useTodayNotices();
  const ids = (view?.reminders ?? []).filter((r) => r.key === key).map((r) => r.id).join(",");
  useEffect(() => {
    // Not said, it is only told again on Orbit Today.
    if (ids !== "") got(ids.split(",")).catch(() => undefined);
  }, [ids, got]);
}

function Fact({ name, children }: { name: string; children: ReactNode }) {
  const o = useOfficeStyles();
  return (
    <>
      <dt className={o.dt}>
        <Text size={200}>{name}</Text>
      </dt>
      <dd className={o.dd}>
        <Text size={300}>{children}</Text>
      </dd>
    </>
  );
}

// ---- what is known of it --------------------------------------------------------------------------------------------------

function AtProvider({ d, m: { now, timezone } }: { d: TodayItemDetail; m: Moment }) {
  const { t } = useI18n();
  const { item: i } = d;
  return (
    <>
      <Fact name={t("today.one.kind")}>
        {whatItIs(i, t)}
        {d.fork && `, ${t("today.one.fork")}`}
      </Fact>
      {i.state !== null && <Fact name={t("today.one.state")}>{i.state}</Fact>}
      <Fact name={t("today.one.place")}>{[...new Set([i.place, ...d.foundIn.map((f) => f.title)])].filter((x) => x !== null).join(", ")}</Fact>
      {i.talk !== null && i.talk.account !== null && <Fact name={t("today.one.to")}>{i.talk.account}</Fact>}
      {i.author !== null && <Fact name={t(i.talk === null ? "today.one.author" : "today.one.lastBy")}>{i.author}</Fact>}
      {i.talk === null && i.kind !== "pull_request" && <Fact name={t("today.one.assignee")}>{i.assignee ?? t("today.one.nobody")}</Fact>}
      {d.baseRef !== null && <Fact name={t("today.one.base")}>{d.baseRef}</Fact>}
      {d.headSha !== null && <Fact name={t("today.one.head")}>{d.headSha.slice(0, SHA)}</Fact>}
      {d.createdAt !== null && <Fact name={t("today.one.created")}>{exactly(d.createdAt, timezone)}</Fact>}
      {i.checkedAt !== null && (
        <Fact name={t("today.one.checked")}>
          {i.unsure ? t("today.row.unsure", { ago: ago(i.checkedAt, now, t) }) : `${ago(i.checkedAt, now, t)} (${exactly(i.checkedAt, timezone)})`}
        </Fact>
      )}
    </>
  );
}

function InOrbit({ item: i, go }: { item: TodayItemView; go: OfficeGo }) {
  const { t } = useI18n();
  const asked = approvalFor(i);
  return (
    <>
      <Fact name={t("today.one.kind")}>{whatItIs(i, t)}</Fact>
      {asked !== null && <Fact name={t("today.one.for")}>{asked}</Fact>}
      {i.done === null && !i.notice && (
        <Fact name={t("today.one.turn")}>
          {i.turn === null ? t("today.one.yours") : i.turn.employeeId === null ? i.turn.name : <OfficeLink to={["employee", i.turn.employeeId]} go={go}>{i.turn.name}</OfficeLink>}
        </Fact>
      )}
      {i.mission !== null && (
        <Fact name={t("office.nav.mission")}>
          <OfficeLink to={["mission", i.mission.id]} go={go}>
            {t("today.one.linkMission", { title: i.mission.title, state: t(MISSION_STATE[i.mission.state]) })}
          </OfficeLink>
        </Fact>
      )}
      {i.needs.length > 0 && (
        <Fact name={t("today.one.needs")}>
          {i.needs.map((n) => (
            <span key={n.key} style={{ display: "block" }}>
              <OfficeLink to={["today", n.key]} go={go}>
                {n.title}
              </OfficeLink>
            </span>
          ))}
        </Fact>
      )}
    </>
  );
}

// Since when it is theirs; or, of a conversation, what waits there.
const sinceOf = (i: TodayItemView, now: string, t: I18nContextValue["t"]): string => (i.talk === null ? sinceText(i.since, i.reason, now, t) : talkText(i.talk, now, t));

function About({ d, m, go }: { d: TodayItemDetail; m: Moment; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const { item: i } = d;
  const { now, timezone } = m;
  return (
    <dl className={o.dl} aria-label={t("today.one.about")}>
      {i.done !== null && <Fact name={t("today.one.ended")}>{`${t("today.ended.when", { how: endedText(i.done.how, i.done.said, t), ago: ago(i.done.at, now, t) })} (${exactly(i.done.at, timezone)})`}</Fact>}
      {i.done === null && i.reason !== null && <Fact name={t("today.one.why")}>{t(REASON[i.talk?.mention === true ? "mentioned" : i.reason])}</Fact>}
      {i.done === null && <Fact name={t("today.one.since")}>{`${sinceOf(i, now, t)} (${exactly(i.talk?.lastAt ?? i.since.at, timezone)})`}</Fact>}
      {i.talk === null && <Fact name={t("today.one.due")}>{untilText(i, null, t) ?? t("today.one.noDue")}</Fact>}
      {i.waiting !== null && (
        <Fact name={t("today.one.waiting")}>{i.waiting.employeeId === null ? i.waiting.name : <OfficeLink to={["employee", i.waiting.employeeId]} go={go}>{i.waiting.name}</OfficeLink>}</Fact>
      )}
      {i.origin === "orbit" ? <InOrbit item={i} go={go} /> : <AtProvider d={d} m={m} />}
    </dl>
  );
}

// ---- what is planned with it --------------------------------------------------------------------------------------------------

function Plan({ item, m, reload }: { item: TodayItemView; m: Moment; reload: () => Promise<void> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const plan = usePlan(item, reload);
  const none = !item.plan.pinned && planTexts(item.plan, m, t).length === 0;
  return (
    <Section title={t("today.plan.title")} about={t("today.plan.about")}>
      <div className={o.between}>
        <div className={o.stack}>
          {item.plan.pinned && <Text size={300}>{t("today.plan.pinnedIs")}</Text>}
          <PlanLine item={item} m={m} />
          {none && <Text size={300}>{t("today.plan.none")}</Text>}
        </div>
        <PlanMenu item={item} m={m} plan={plan} onChanged={reload} />
      </div>
      <ProblemBar problem={plan.problem} onLoadLatest={() => void reload()} />
    </Section>
  );
}

// ---- what happened to it ---------------------------------------------------------------------------------------------------

function newsText({ before, news }: Look, now: string, t: I18nContextValue["t"]): string {
  if (before === null) return t("today.one.firstLook");
  const at = ago(before, now, t);
  if (news.size === 0) return t("today.one.noNews", { ago: at });
  return t(news.size === 1 ? "today.one.newsOne" : "today.one.newsMany", { n: news.size, ago: at });
}

function Event({ e, isNew, m: { now, timezone } }: { e: TodayHistoryEntry; isNew: boolean; m: Moment }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <li className={mergeClasses(s.event, isNew && s.fresh)}>
      <span className={o.row}>
        <Text size={300} weight={isNew ? "semibold" : "regular"}>
          {eventText(e, t)}
        </Text>
        {isNew && (
          <Badge appearance="tint" color="brand" style={{ borderRadius: "9999px" }}>
            {t("today.one.historyMark")}
          </Badge>
        )}
      </span>
      <Text size={200} className={o.muted} title={exactly(e.at, timezone)}>
        {ago(e.at, now, t)}
      </Text>
    </li>
  );
}

function Rounds({ d, now }: { d: TodayItemDetail; now: string }) {
  const { t } = useI18n();
  const s = useStyles();
  // One time, and still theirs: that is what the page says already.
  if (d.rounds.length < 2) return null;
  return (
    <Section title={t("today.one.rounds")}>
      <ol className={s.list} reversed>
        {d.rounds.map((r) => {
          const said = { why: t(REASON[r.reason]), since: sinceText(r.since, r.reason, now, t) };
          return (
            <li key={r.number}>
              <Text size={300}>{r.ended === null || r.endedAt === null ? t("today.one.roundOpen", said) : t("today.one.roundOver", { ...said, how: endedText(r.ended, null, t), ago: ago(r.endedAt, now, t) })}</Text>
            </li>
          );
        })}
      </ol>
    </Section>
  );
}

function Linked({ link, timezone, go }: { link: TodayLinkView; timezone: string; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  return (
    <li className={o.stack}>
      <span className={o.row}>
        {link.mission === null ? (
          <Text>{t("today.one.linkRequirement")}</Text>
        ) : (
          <OfficeLink to={["mission", link.mission.id]} go={go}>
            {t("today.one.linkMission", { title: link.mission.title, state: t(MISSION_STATE[link.mission.state]) })}
          </OfficeLink>
        )}
        <Text size={200} className={o.muted}>
          {t(`today.one.purpose.${link.purpose}`)} · {exactly(link.linkedAt, timezone)}
        </Text>
      </span>
      {link.changedSince && (
        <Text size={200} className={o.warn}>
          {t("today.one.linkChanged")}
        </Text>
      )}
    </li>
  );
}

function Detail({ d, refreshError, reload, go }: { d: TodayItemDetail; refreshError: string | null; reload: () => Promise<void>; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const look = useLook(d);
  const now = useMoment(d.asOf, reload);
  const { item: i, day, timezone } = d;
  const m: Moment = { day, timezone, now };
  useReminded(i.key);
  useVisit(i.talk !== null);
  const conversation = useConversation(i);
  const done = useDone(i, conversation.data?.upTo ?? i.talk?.lastAt ?? null, async () => {
    await Promise.all([reload(), i.talk === null ? undefined : conversation.reload()]);
  });
  const href = outside(i);
  return (
    <div className={o.page}>
      <article className={o.heroCard} aria-label={i.title}>
        <div className={o.between}>
          <span className={o.row}>
            <OriginMark item={i} />
            <Text size={200} className={o.muted}>
              {originName(i.origin, t)}
            </Text>
            <TierBadge item={i} />
          </span>
          <AsOf at={d.asOf} refreshError={refreshError} say={(at) => exactly(at, d.timezone)} />
        </div>
        <Text as="h2" size={500} weight="semibold" className={s.title}>
          {i.label !== null && <span className={o.muted}>{i.label}</span>} {i.title}
        </Text>
        {i.said !== null && i.said !== "" && <FriendlyErrorText raw={i.said} />}
        <div className={o.row}>
          <DeedButton item={i} go={go} primary />
          <DoneButton item={i} done={done} />
          {href !== null && i.talk === null && (
            <Link href={href} target="_blank" rel="noopener noreferrer" style={{ overflowWrap: "anywhere" }}>
              {href.replace("https://", "")}
            </Link>
          )}
        </div>
        <ProblemBar problem={done.problem} />
      </article>
      {i.talk !== null && <Conversation read={conversation} m={m} />}
      <section className={o.card}>
        <About d={d} m={m} go={go} />
      </section>
      {i.done === null && <Plan item={i} m={m} reload={reload} />}
      {i.look !== null && (
        <Section title={t("today.one.history")} about={newsText(look, now, t)}>
          <ul className={s.list}>
            {d.history.map((e) => (
              <Event key={e.seq} e={e} isNew={look.news.has(e.seq)} m={m} />
            ))}
          </ul>
          {d.history.length === TODAY_LIST_LIMITS.history && (
            <Text size={200} className={o.muted}>
              {t("today.one.historyCut", { n: TODAY_LIST_LIMITS.history })}
            </Text>
          )}
        </Section>
      )}
      <Rounds d={d} now={now} />
      {d.links.length > 0 && (
        <Section title={t("today.one.linked")} about={t("today.one.twoStates")}>
          <ul className={s.list}>
            {d.links.map((l) => (
              <Linked key={l.id} link={l} timezone={timezone} go={go} />
            ))}
          </ul>
        </Section>
      )}
    </div>
  );
}

export function TodayItemPage({ itemKey, go }: { itemKey: string; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const read = useTodayRead<TodayItemDetail>((signal) => today.item(itemKey, signal), [itemKey]);
  if (read.data !== null) return <Detail d={read.data} refreshError={read.refreshError} reload={read.reload} go={go} />;
  if (read.gone)
    return (
      <div className={o.page}>
        <EmptyState
          title={t("today.one.goneTitle")}
          body={t("today.one.goneBody", { n: TODAY_DONE_DAYS })}
          action={
            <Button appearance="primary" onClick={() => go("today")}>
              {t("today.one.toList")}
            </Button>
          }
        />
      </div>
    );
  return <div className={o.page}>{read.denied && read.error !== null ? <Denied why={read.error} /> : <NotYet error={read.error} reading={t("today.one.reading")} onAgain={() => void read.reload()} />}</div>;
}
