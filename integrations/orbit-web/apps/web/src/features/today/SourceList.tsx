// WHAT TODAY WATCHES WITH ONE CONNECTION (0.9.0): each repository or project with whether it is read, when it last was,
// and what went wrong; paused, resumed, paced or removed against the version shown. Scopes the identity before this one
// had chosen wait here, unread, until a person confirms each -- or all of them -- for the one connected now.
import { Badge, Button, Link, MessageBar, MessageBarActions, MessageBarBody, Select, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import { TODAY_LIMITS, type TodayConnectionView, type TodaySourceView } from "@orbit-web/contracts";
import { useI18n } from "../../i18n";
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

// Where a source is, as its provider writes it: owner/name, organization/project, organization/project/repository.
export const placeOf = (s: { organization: string | null; project: string | null; name: string }): string => [s.organization, s.project, s.name].filter((x) => x !== null).join("/");

// `usual`: the account's own pace, which a source with none of its own is read at (null: not known here).
function Pace({ s, usual, busy, onPace }: { s: TodaySourceView; usual: number | null; busy: boolean; onPace: (minutes: number | null) => void }) {
  const { t } = useI18n();
  const own = s.syncMinutes === null || PACES.includes(s.syncMinutes) ? PACES : [...PACES, s.syncMinutes].sort((a, b) => a - b);
  const said = (m: number): string => (m % 60 === 0 ? t(m === 60 ? "today.sources.everyHour" : "today.sources.everyHours", { n: m / 60 }) : t("today.sources.everyMinutes", { n: m }));
  return (
    <Select size="small" disabled={busy} aria-label={t("today.sources.paceAria", { source: placeOf(s) })} value={s.syncMinutes === null ? "" : String(s.syncMinutes)} onChange={(_, d) => onPace(d.value === "" ? null : Number(d.value))}>
      <option value="">{usual === null ? t("today.sources.everyDefault") : t("today.sources.everyDefaultIs", { pace: said(usual) })}</option>
      {own.map((m) => (
        <option key={m} value={m}>
          {said(m)}
        </option>
      ))}
    </Select>
  );
}

function SourceRow({ s, usual, onChanged }: { s: TodaySourceView; usual: number | null; onChanged: () => void }) {
  const { t } = useI18n();
  const c = useStyles();
  const { busy, problem, setProblem, run } = useAction();
  const state = SOURCE_STATE[s.state];
  const act = async (work: () => Promise<unknown>): Promise<void> => {
    if (await run(work)) onChanged();
  };
  const move = (what: SourceMove) => void act(() => today.move(s, what));
  const button = (what: SourceMove, primary = false) => (
    <Button key={what} size="small" className={c.touch} appearance={primary ? "primary" : "secondary"} disabled={busy} aria-label={t(`today.sources.${what}Aria`, { source: placeOf(s) })} onClick={() => move(what)}>
      {t(`today.sources.${what}`)}
    </Button>
  );
  return (
    <li className={c.item}>
      <div className={c.head}>
        <div className={c.grow}>
          <Link href={s.url} target="_blank" rel="noopener noreferrer">
            {placeOf(s)}
          </Link>
          <Text size={200} className={c.muted}>
            {[t(SOURCE_KIND[s.kind]), s.state === "active" ? (s.lastSuccessAt === null ? t("today.sources.notReadYet") : t("today.sources.lastRead", { when: when(s.lastSuccessAt) })) : null].filter((x) => x !== null).join(" · ")}
          </Text>
          {s.trouble !== null && <Text size={200}>{s.trouble.message}</Text>}
        </div>
        <Badge appearance="tint" color={state.color}>
          {t(state.key)}
        </Badge>
      </div>
      <div className={c.buttons}>
        {s.state === "active" && <Pace s={s} usual={usual} busy={busy} onPace={(m) => void act(() => today.pace(s, m))} />}
        {s.state === "active" && button("pause")}
        {s.state === "paused" && button("resume")}
        {s.state === "unconfirmed" && button("confirm", true)}
        {button("remove")}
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

export function SourceList({ connection, sources, usual, onChanged }: { connection: TodayConnectionView; sources: readonly TodaySourceView[]; usual: number | null; onChanged: () => void }) {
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
              <Button size="small" disabled={busy} onClick={() => void confirmAll()}>
                {t("today.sources.confirmAll", { n: waiting.length })}
              </Button>
            </MessageBarActions>
          )}
        </MessageBar>
      )}
      <ProblemBar problem={problem} />
      <ul className={c.list} aria-label={t("today.sources.aria", { login: connection.login })}>
        {sources.map((s) => (
          <SourceRow key={s.id} s={s} usual={usual} onChanged={onChanged} />
        ))}
      </ul>
    </div>
  );
}
