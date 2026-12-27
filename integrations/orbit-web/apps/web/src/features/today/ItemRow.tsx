// ONE THING ON A PERSON'S LIST (0.9.0): where it is from, what it is, why it stands where it does, whose move it is, until
// when, how fresh that is, what the person plans with it -- and the one place it is dealt with. A thing at a provider is
// dealt with there; a decision inside Orbit where Orbit has always decided it: nothing is settled from this list, so
// nothing can be settled twice. Only that they are done with a conversation is said here: it is the person's own word, and
// changes nothing in Teams.
import { Badge, Button, Link, Text, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { Pin16Filled } from "@fluentui/react-icons";
import type { TodayItemView, TodayProvider } from "@orbit-web/contracts";
import type { MouseEvent, ReactNode } from "react";
import { FriendlyErrorText } from "../../components/FriendlyError";
import { SourceMark } from "../../components/SourceMark";
import { hrefOf, officeHref, settingsHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useI18n, type I18nContextValue, type MessageKey } from "../../i18n";
import { ProblemBar, useOfficeStyles } from "../office/parts";
import { PREPARED } from "../reviews/words";
import { DoneButton, useDone } from "./Conversation";
import { PlanLine, PlanMenu, usePlan, type PinnedAt } from "./Planning";
import { ago, endedText, exactly, MENTION, MISSION_STATE, originName, outside, PROVIDER_MARK, REASON, sinceText, talkText, TIER, untilText, whatItIs, type Moment } from "./words";

type T = I18nContextValue["t"];

const useStyles = makeStyles({
  row: {
    display: "grid",
    gridTemplateColumns: "20px minmax(0, 1fr) auto",
    columnGap: "10px",
    rowGap: "8px",
    alignItems: "start",
    paddingTop: "12px",
    paddingBottom: "12px",
    minWidth: 0,
    ":not(:first-child)": { ...shorthands.borderTop("1px", "solid", tokens.colorNeutralStroke2) },
    // On a phone what is done with it goes under it, not beside it.
    "@media (max-width: 639px)": { gridTemplateColumns: "20px minmax(0, 1fr)" },
  },
  mark: { display: "inline-flex", alignItems: "center", justifyContent: "center", width: "20px", height: "20px", marginTop: "1px" },
  orbit: { width: "18px", height: "18px" },
  body: { display: "flex", flexDirection: "column", gap: "3px", minWidth: 0, overflowWrap: "anywhere" },
  head: { display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: "8px", rowGap: "4px", minWidth: 0 },
  title: { minWidth: 0, textAlign: "left", overflowWrap: "anywhere" },
  unopened: { fontWeight: tokens.fontWeightSemibold },
  label: { color: tokens.colorNeutralForeground3, fontWeight: tokens.fontWeightRegular, fontVariantNumeric: "tabular-nums" },
  dot: { width: "7px", height: "7px", borderRadius: "9999px", backgroundColor: tokens.colorBrandForeground1, flexShrink: 0 },
  said: { display: "-webkit-box", WebkitLineClamp: "2", WebkitBoxOrient: "vertical", overflow: "hidden" },
  act: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px", flexShrink: 0, "@media (max-width: 639px)": { gridColumnStart: "2", justifySelf: "start" } },
  news: { color: tokens.colorBrandForeground1 },
  pin: { display: "inline-flex", color: tokens.colorBrandForeground1, flexShrink: 0 },
  problem: { gridColumnStart: "2", gridColumnEnd: "-1" },
});

export function OriginMark({ item }: { item: Pick<TodayItemView, "origin"> }) {
  const s = useStyles();
  return <span className={s.mark}>{item.origin === "orbit" ? <img src="/orbit.svg" alt="" className={s.orbit} /> : <SourceMark source={PROVIDER_MARK[item.origin]} />}</span>;
}

// ---- where it is dealt with --------------------------------------------------------------------------------------------

type OfficePlace = Parameters<OfficeGo>;

interface Deed {
  key: MessageKey;
  // A place of the office is gone to in the page, and its Back comes back here; any other is a link.
  office?: OfficePlace;
  href: string;
  outside: boolean;
}

const inOffice = (key: MessageKey, ...office: OfficePlace): Deed => ({ key, office, href: officeHref(...office), outside: false });

function decisionDeed(i: TodayItemView): Deed {
  if (i.type === "acceptance" && i.mission !== null) return inOffice("today.do.review", "mission", i.mission.id, "handoffs");
  if (i.type === "information") return inOffice("today.do.answer", "inbox", null, null, { category: "clarifications" });
  if (i.notice) return inOffice("today.do.read", "inbox", null, null, { category: "notices" });
  if (i.type === "reconciliation" && i.mission !== null) return inOffice("today.do.settle", "mission", i.mission.id);
  return inOffice("today.do.decide", "inbox", null, null, { category: "other" });
}

const OPEN: Readonly<Record<TodayProvider, MessageKey>> = { github: "today.do.openGithub", azure_devops: "today.do.openAzure", microsoft_teams: "today.do.openTeams" };

export function deedOf(i: TodayItemView): Deed | null {
  if (i.origin !== "orbit") {
    const href = outside(i);
    return href === null ? null : { key: OPEN[i.origin], href, outside: true };
  }
  if (i.kind === "approval") return { key: i.done === null ? "today.do.decide" : "today.do.approvals", href: hrefOf({ view: { view: "governance", page: "approvals", item: null }, settings: null }), outside: false };
  if (i.done !== null) return i.mission === null ? null : inOffice("today.do.mission", "mission", i.mission.id);
  if (i.kind === "review") return inOffice("today.do.reviews", "work", "reviews");
  if (i.kind === "email") return { key: "today.do.email", href: settingsHref("connectors"), outside: false };
  if (i.kind === "message") return { key: "today.do.message", href: settingsHref("connections"), outside: false };
  return decisionDeed(i);
}

// A press that a browser would not open somewhere else (another tab, a window, a download).
export const isPlain = (e: MouseEvent): boolean => e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;

// A link to a place of the office: an address of its own, and gone to in the page.
export function OfficeLink({ to, go, className, children }: { to: OfficePlace; go: OfficeGo; className?: string; children: ReactNode }) {
  return (
    <Link
      className={className}
      href={officeHref(...to)}
      onClick={(e: MouseEvent) => {
        if (!isPlain(e)) return;
        e.preventDefault();
        go(...to);
      }}
    >
      {children}
    </Link>
  );
}

export function DeedButton({ item, go, primary = false, deed = deedOf(item) }: { item: TodayItemView; go: OfficeGo; primary?: boolean; deed?: Deed | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (deed === null) return null;
  const { office } = deed;
  return (
    <Button
      as="a"
      size="small"
      className={o.touch}
      appearance={primary ? "primary" : "secondary"}
      href={deed.href}
      aria-label={t("today.do.aria", { do: t(deed.key), title: item.title })}
      {...(deed.outside ? { target: "_blank", rel: "noopener noreferrer" } : {})}
      onClick={(e: MouseEvent) => {
        if (office === undefined || !isPlain(e)) return;
        e.preventDefault();
        go(...office);
      }}
    >
      {t(deed.key)}
    </Button>
  );
}

// ---- what is said of it --------------------------------------------------------------------------------------------------

const line = (...parts: (string | null)[]): string => parts.filter((p) => p !== null && p !== "").join(" · ");

// What it is and where, in one line.
export function aboutText(i: TodayItemView, t: T): string {
  if (i.origin === "orbit") return line(whatItIs(i, t), i.mission === null || i.mission.title === i.title ? null : t("today.row.mission", { title: i.mission.title }));
  if (i.talk !== null) return line(i.place, whatItIs(i, t), i.talk.account === null ? null : t("today.talk.to", { account: i.talk.account }));
  return line(i.place, whatItIs(i, t), i.state, i.reason === null || i.done !== null ? null : t(REASON[i.reason]), i.author === null ? null : t("today.item.by", { author: i.author }));
}

// Until when, since when and for whom.
export function timesText(i: TodayItemView, m: Moment, t: T): string {
  const { now } = m;
  const due = untilText(i, m, t);
  if (i.done !== null) return line(t("today.ended.when", { how: endedText(i.done.how, i.done.said, t), ago: ago(i.done.at, now, t) }), due);
  // A chat of two is called by who waits in it.
  const waits = i.waiting === null || (i.talk !== null && i.waiting.name === i.title) ? null : t("today.row.waits", { name: i.waiting.name });
  return line(due, waits, i.turn === null ? null : t("today.row.turn", { name: i.turn.name }), i.talk === null ? sinceText(i.since, i.reason, now, t) : talkText(i.talk, now, t));
}

// How fresh what is said of a provider's is; one that could not be read since is said as that.
export function freshness(i: TodayItemView, now: string, t: T): string | null {
  if (i.checkedAt === null) return null;
  return i.unsure ? t("today.row.unsure", { ago: ago(i.checkedAt, now, t) }) : t("today.row.checked", { provider: originName(i.origin, t), ago: ago(i.checkedAt, now, t) });
}

export function TierBadge({ item }: { item: TodayItemView }) {
  const { t } = useI18n();
  const tier = item.done !== null ? undefined : item.tier === "message" && item.talk?.mention === true ? MENTION : TIER[item.tier];
  if (tier === undefined || item.notice) return null;
  return (
    <Badge appearance="tint" color={tier.color} style={{ borderRadius: "9999px", whiteSpace: "nowrap", flexShrink: 0 }}>
      {t(tier.key)}
    </Badge>
  );
}

function Pinned() {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <span className={s.pin} role="img" aria-label={t("today.plan.pinned")} title={t("today.plan.pinned")}>
      <Pin16Filled aria-hidden />
    </span>
  );
}

// Whether the person has opened it, and what happened to it since.
function News({ item }: { item: TodayItemView }) {
  const { t } = useI18n();
  const s = useStyles();
  const { look } = item;
  if (look === null || item.done !== null) return null;
  if (!look.seen) return <span className={s.dot} role="img" aria-label={t("today.row.unopened")} title={t("today.row.unopened")} />;
  if (look.changes === 0) return null;
  return (
    <Text size={200} weight="semibold" className={s.news}>
      {t(look.changes === 1 ? "today.row.oneChange" : "today.row.changes", { n: look.changes })}
    </Text>
  );
}

export interface ItemRowProps {
  item: TodayItemView;
  m: Moment;
  // Where it stands among the pinned that are shown with it.
  pinnedAt: PinnedAt;
  go: OfficeGo;
  // What is planned with it was changed: the list is to be read again.
  onChanged: () => Promise<void>;
}

export function ItemRow({ item, m, pinnedAt, go, onChanged }: ItemRowProps) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const plan = usePlan(item, onChanged);
  const done = useDone(item, item.talk?.lastAt ?? null, onChanged);
  const problem = plan.problem ?? done.problem;
  const excerpt = item.talk?.excerpt ?? null;
  const fresh = freshness(item, m.now, t);
  const mission = item.origin === "orbit" ? null : item.mission;
  // Work was made of it, and it changed since: whether that goes on as it is is said on its own page.
  const asks = mission !== null && mission.asks;
  return (
    <li className={s.row} data-key={item.key}>
      <OriginMark item={item} />
      <div className={s.body}>
        <div className={s.head}>
          <News item={item} />
          {item.plan.pinned && item.done === null && <Pinned />}
          <OfficeLink to={["today", item.key]} go={go} className={mergeClasses(s.title, item.look?.seen === false && item.done === null && s.unopened)}>
            {item.label !== null && <span className={s.label}>{item.label}</span>} {item.title}
          </OfficeLink>
          <TierBadge item={item} />
        </div>
        <Text size={200} className={o.muted}>
          {aboutText(item, t)}
        </Text>
        {item.said !== null && item.said !== "" && (
          <div className={s.said}>
            <FriendlyErrorText raw={item.said} />
          </div>
        )}
        {excerpt !== null && <Text className={s.said}>{t("today.talk.excerpt", { text: excerpt })}</Text>}
        <Text size={200} title={exactly(item.done?.at ?? item.talk?.lastAt ?? item.since.at, m.timezone)}>
          {timesText(item, m, t)}
        </Text>
        {item.done === null && <PlanLine item={item} m={m} />}
        {item.needs.map((n) => (
          <Text key={n.key} size={200}>
            <OfficeLink to={["today", n.key]} go={go}>
              {t("today.row.needs", { title: n.title })}
            </OfficeLink>
          </Text>
        ))}
        {item.prepared !== null && (
          <Text size={200} weight={item.prepared === "ready" ? "semibold" : "regular"}>
            {t(PREPARED[item.prepared])}
          </Text>
        )}
        {mission !== null && (
          <Text size={200}>
            <OfficeLink to={["mission", mission.id]} go={go}>
              {t("today.row.missionState", { title: mission.title, state: t(MISSION_STATE[mission.state]) })}
            </OfficeLink>
          </Text>
        )}
        {asks && (
          <Text size={200} className={o.warn}>
            {t(item.talk === null ? "today.row.asks" : "today.row.wroteSince")}
          </Text>
        )}
        {fresh !== null && (
          <Text size={100} className={item.unsure ? o.warn : o.muted}>
            {fresh}
          </Text>
        )}
      </div>
      <div className={s.act}>
        {asks && item.talk === null && <DeedButton item={item} go={go} primary deed={inOffice("today.do.look", "today", item.key)} />}
        <DeedButton item={item} go={go} primary={item.group === "decide" && !asks} />
        <DoneButton item={item} done={done} />
        {item.done === null && <PlanMenu item={item} m={m} plan={plan} pinnedAt={pinnedAt} onChanged={onChanged} />}
      </div>
      {problem !== null && (
        <div className={s.problem}>
          <ProblemBar problem={problem} onLoadLatest={() => void onChanged()} />
        </div>
      )}
    </li>
  );
}
