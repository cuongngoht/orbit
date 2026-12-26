// WHAT TODAY WATCHES WITH ONE CONNECTION (0.9.0): each repository, project or channel -- and the chats of a Teams account --
// with whether it is read, when it last was, and what went wrong, with when Orbit tries again by itself, and a way to try
// now; paused, resumed, paced or removed against the version shown. Microsoft Teams has no pace: it says itself when
// something was written. Scopes the identity before this one had chosen wait here, unread, until a person confirms each --
// or all of them -- for the one connected now.
import { Badge, Button, Link, MessageBar, MessageBarActions, MessageBarBody, Select, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { TODAY_LIMITS, type TodayConnectionView, type TodaySourceReading, type TodaySourceView } from "@orbit-web/contracts";
import { useI18n, type I18nContextValue } from "../../i18n";
import { ProblemBar, useAction, when } from "../office/parts";
import { today, type SourceMove } from "./todayApi";
import { SOURCE_KIND, SOURCE_STATE } from "./words";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "8px" },
  item: { display: "flex", flexDirection: "column", gap: "6px", paddingTop: "10px", paddingRight: "12px", paddingBottom: "10px", paddingLeft: "12px", borderRadius: "10px", ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2), minWidth: 0 },
  head: { display: "flex", alignItems: "flex-start", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  grow: { flexGrow: 1, flexBasis: "200px", minWidth: 0, display: "flex", flexDirection: "column", gap: "2px", overflowWrap: "anywhere" },
  buttons: { display: "flex", gap: "8px", flexWrap: "wrap", alignItems: "center" },
  muted: { color: tokens.colorNeutralForeground3 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

const PACES = [5, 15, 30, 60, 120, 240, 720, 1440].filter((m) => m >= TODAY_LIMITS.syncMinutesMin && m <= TODAY_LIMITS.syncMinutesMax);

// Where a source is, as its provider writes it: owner/name, organization/project, organization/project/repository,
// team/channel.
export const placeOf = (s: { organization: string | null; project: string | null; name: string }): string => [s.organization, s.project, s.name].filter((x) => x !== null).join("/");

// The chats of a Teams account are no place there: they are named with the account they are of.
const nameOf = (s: TodaySourceView): string => (s.kind === "teams_chats" ? `${s.name} · ${s.organization}` : placeOf(s));

// `usual`: the account's own pace, which a source with none of its own is read at (null: not known here).
function Pace({ s, usual, busy, onPace }: { s: TodaySourceView; usual: number | null; busy: boolean; onPace: (minutes: number | null) => void }) {
  const { t } = useI18n();
  const own = s.syncMinutes === null || PACES.includes(s.syncMinutes) ? PACES : [...PACES, s.syncMinutes].sort((a, b) => a - b);
  const said = (m: number): string => (m % 60 === 0 ? t(m === 60 ? "today.sources.everyHour" : "today.sources.everyHours", { n: m / 60 }) : t("today.sources.everyMinutes", { n: m }));
  return (
    <Select size="small" aria-label={t("today.sources.paceAria", { source: nameOf(s) })} value={s.syncMinutes === null ? "" : String(s.syncMinutes)} onChange={(_, d) => !busy && onPace(d.value === "" ? null : Number(d.value))}>
      <option value="">{usual === null ? t("today.sources.everyDefault") : t("today.sources.everyDefaultIs", { pace: said(usual) })}</option>
      {own.map((m) => (
        <option key={m} value={m}>
          {said(m)}
        </option>
      ))}
    </Select>
  );
}

// Where its reading is, or when it was last read.
function readingOf(s: TodaySourceView, reading: TodaySourceReading | undefined, t: I18nContextValue["t"]): string | null {
  if (reading === "running") return t("today.sources.readingNow");
  if (reading === "queued") return t("today.sources.readingSoon");
  if (s.state !== "active") return null;
  if (s.lastSuccessAt === null) return t("today.sources.notReadYet");
  return t(s.complete || s.trouble !== null ? "today.sources.lastRead" : "today.sources.lastReadPart", { when: when(s.lastSuccessAt) });
}

// Trying again now is for one whose last reading failed: any other is read by "Read now", with the rest.
const failed = (s: TodaySourceView): boolean => s.state === "access_lost" || (s.state === "active" && s.trouble !== null);

function SourceRow({ s, usual, reading, readable, onChanged }: { s: TodaySourceView; usual: number | null; reading: TodaySourceReading | undefined; readable: boolean; onChanged: () => void }) {
  const { t } = useI18n();
  const c = useStyles();
  const { busy, problem, setProblem, run } = useAction();
  const state = SOURCE_STATE[s.state];
  const act = async (work: () => Promise<unknown>): Promise<void> => {
    if (await run(work)) onChanged();
  };
  const move = (what: SourceMove) => void act(() => today.move(s, what));
  const button = (what: SourceMove, primary = false) => (
    <Button key={what} size="small" className={c.touch} appearance={primary ? "primary" : "secondary"} disabledFocusable={busy} aria-label={t(`today.sources.${what}Aria`, { source: nameOf(s) })} onClick={() => move(what)}>
      {t(`today.sources.${what}`)}
    </Button>
  );
  return (
    <li className={c.item}>
      <div className={c.head}>
        <div className={c.grow}>
          <Link href={s.url} target="_blank" rel="noopener noreferrer">
            {s.kind === "teams_chats" ? s.name : placeOf(s)}
          </Link>
          <Text size={200} className={c.muted}>
            {[t(SOURCE_KIND[s.kind]), readingOf(s, reading, t)].filter((x) => x !== null).join(" · ")}
          </Text>
          {s.trouble !== null && (
            <Text size={200}>
              {s.trouble.message}
              {readable && reading === undefined && s.state === "active" && s.nextSyncAt !== null && ` ${t("today.sources.triesAgain", { when: when(s.nextSyncAt) })}`}
            </Text>
          )}
        </div>
        <Badge appearance="tint" color={state.color}>
          {t(state.key)}
        </Badge>
      </div>
      <div className={c.buttons}>
        {readable && failed(s) && (
          <Button size="small" className={c.touch} disabledFocusable={busy || reading !== undefined} aria-label={t("today.sources.retryAria", { source: nameOf(s) })} onClick={() => void act(() => today.retry(s))}>
            {t("today.sources.retry")}
          </Button>
        )}
        {s.state === "active" && s.provider !== "microsoft_teams" && <Pace s={s} usual={usual} busy={busy} onPace={(m) => void act(() => today.pace(s, m))} />}
        {s.state === "active" && button("pause")}
        {s.state === "paused" && button("resume")}
        {s.state === "unconfirmed" && button("confirm", true)}
        {/* The chats of an account go with the account. */}
        {s.kind !== "teams_chats" && button("remove")}
      </div>
      <ProblemBar
        problem={problem}
        onLoadLatest={() => {
          setProblem(null);
          onChanged();
        }}
      />
    </li>
  );
}

// `reading`: where each source is in the reading under way.
export function SourceList({ connection, sources, usual, reading, onChanged }: { connection: TodayConnectionView; sources: readonly TodaySourceView[]; usual: number | null; reading: ReadonlyMap<string, TodaySourceReading>; onChanged: () => void }) {
  const { t } = useI18n();
  const c = useStyles();
  const { busy, problem, run } = useAction();
  const waiting = sources.filter((s) => s.state === "unconfirmed");
  // One after the other: each is read at the provider first, and one refused leaves the rest as they were.
  const confirmAll = async (): Promise<void> => {
    await run(async () => {
      for (const s of waiting) await today.move(s, "confirm");
    });
    onChanged();
  };
  if (sources.length === 0)
    return (
      <Text size={200} className={c.muted}>
        {t("today.sources.none")}
      </Text>
    );
  return (
    <div className={c.root}>
      {waiting.length > 0 && connection.state === "connected" && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>{t("today.sources.unconfirmedWhat", { login: connection.login })}</MessageBarBody>
          {waiting.length > 1 && (
            <MessageBarActions>
              <Button size="small" disabledFocusable={busy} onClick={() => void confirmAll()}>
                {t("today.sources.confirmAll", { n: waiting.length })}
              </Button>
            </MessageBarActions>
          )}
        </MessageBar>
      )}
      <ProblemBar problem={problem} />
      <ul className={c.list} aria-label={t("today.sources.aria", { login: connection.login })}>
        {sources.map((s) => (
          <SourceRow key={s.id} s={s} usual={usual} reading={reading.get(s.id) === "queued" || reading.get(s.id) === "running" ? reading.get(s.id) : undefined} readable={connection.state === "connected"} onChanged={onChanged} />
        ))}
      </ul>
    </div>
  );
}
