// SETTINGS → TODAY (0.9.0, F4): how the person's day runs -- where they are, which days they work, when their briefing is
// made, what they are reminded of and when they are left alone, and how often what they watch is read. Until it is saved it
// is what Orbit suggests, and nothing is made or told by itself. It is saved whole, against what was read.
import { Badge, Button, Checkbox, Field, Input, Label, MessageBar, MessageBarActions, MessageBarBody, Spinner, Switch, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { Dismiss16Regular } from "@fluentui/react-icons";
import { TODAY_LIMITS, type TodayPreferences, type TodayPreferencesView } from "@orbit-web/contracts";
import { useId, useState, type ReactNode } from "react";
import { TimeZoneSelect } from "../../components/TimeZoneSelect";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { ProblemBar, useAction, useOfficeStyles } from "../office/parts";
import { likelyZone } from "./day";
import { today } from "./todayApi";
import { calendarDay, localIn, momentIn, momentText, weekday } from "./words";

const WEEK = [1, 2, 3, 4, 5, 6, 7];
const QUIET = { from: "19:00", until: "07:30" };

// (Settings → Your CEO is laid out as this is.)
export const useDayStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "26px", maxWidth: "640px", minWidth: 0 },
  group: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  // Two beside each other where they fit, one under the other on a phone.
  pair: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "12px", alignItems: "start", "@media (max-width: 520px)": { gridTemplateColumns: "minmax(0, 1fr)" } },
  week: { display: "flex", flexWrap: "wrap", columnGap: "4px" },
  input: { minWidth: 0, width: "100%" },
  add: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0 },
  days: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexWrap: "wrap", gap: "6px" },
  day: { display: "inline-flex", alignItems: "center", gap: "2px", paddingLeft: "10px", borderRadius: "9999px", backgroundColor: tokens.colorNeutralBackground3 },
  save: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "12px" },
});

// What the fields hold: a number as it is typed, and hours that are kept while they are off.
type Amounts = "syncMinutes" | "reviewWaitHours" | "staleDays" | "dueSoonHours";
interface Form extends Omit<TodayPreferences, Amounts | "quietHours">, Record<Amounts, string> {
  quietOn: boolean;
  quiet: { from: string; until: string };
}

// A day off that is over is of no use to anybody: it is not shown, and not saved again.
function formOf(p: TodayPreferencesView): Form {
  const timezone = likelyZone(p);
  const { day } = localIn(new Date().toISOString(), timezone);
  return {
    timezone,
    workDays: p.workDays,
    daysOff: p.daysOff.filter((d) => d >= day),
    discoveryOn: p.discoveryOn,
    syncMinutes: String(p.syncMinutes),
    briefingOn: p.briefingOn,
    briefingAt: p.briefingAt,
    remindersOn: p.remindersOn,
    quietOn: p.quietHours !== null,
    quiet: p.quietHours ?? QUIET,
    reviewWaitHours: String(p.reviewWaitHours),
    staleDays: String(p.staleDays),
    dueSoonHours: String(p.dueSoonHours),
  };
}

function preferencesIn({ quietOn, quiet, ...f }: Form): TodayPreferences {
  return { ...f, quietHours: quietOn ? quiet : null, syncMinutes: Number(f.syncMinutes), reviewWaitHours: Number(f.reviewWaitHours), staleDays: Number(f.staleDays), dueSoonHours: Number(f.dueSoonHours) };
}

interface PartProps {
  f: Form;
  set: (change: Partial<Form>) => void;
}

export function Group({ title, about, children }: { title: string; about?: string; children: ReactNode }) {
  const s = useDayStyles();
  const o = useOfficeStyles();
  const id = useId();
  return (
    <section className={s.group} aria-labelledby={id}>
      <div className={o.stack}>
        <Text as="h3" id={id} size={400} weight="semibold" className={o.headingReset}>
          {title}
        </Text>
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

export function Amount({ label, unit, value, min = 1, max, onChange }: { label: string; unit: string; value: string; min?: number; max: number; onChange: (v: string) => void }) {
  const s = useDayStyles();
  const o = useOfficeStyles();
  return (
    <Field label={label} required>
      <Input
        type="number"
        className={s.input}
        min={min}
        max={max}
        step={1}
        value={value}
        contentAfter={
          <Text size={200} className={o.muted}>
            {unit}
          </Text>
        }
        onChange={(_, d) => onChange(d.value)}
      />
    </Field>
  );
}

// Some days of the week, at least one.
export function WeekDays({ label, days, onChange }: { label: string; days: readonly number[]; onChange: (days: number[]) => void }) {
  const { t } = useI18n();
  const s = useDayStyles();
  const o = useOfficeStyles();
  const id = useId();
  const none = days.length === 0;
  return (
    // Not a Field: that would give each of the seven its own label in place of the day's name.
    <div role="group" aria-labelledby={`${id}-label`} aria-describedby={none ? `${id}-none` : undefined}>
      <Label id={`${id}-label`}>{label}</Label>
      <div className={s.week}>
        {WEEK.map((n) => (
          <Checkbox key={n} label={weekday(n)} checked={days.includes(n)} onChange={(_, d) => onChange(d.checked === true ? [...days, n].sort((a, b) => a - b) : days.filter((x) => x !== n))} />
        ))}
      </div>
      {none && (
        <Text id={`${id}-none`} role="alert" size={200} className={o.danger}>
          {t("today.day.workDaysNone")}
        </Text>
      )}
    </div>
  );
}

// ---- which days, and where ---------------------------------------------------------------------------------------------------

function DaysOff({ f, set }: PartProps) {
  const { t } = useI18n();
  const s = useDayStyles();
  const o = useOfficeStyles();
  const [day, setDay] = useState("");
  const full = f.daysOff.length >= TODAY_LIMITS.daysOff;
  const add = (): void => {
    if (!f.daysOff.includes(day)) set({ daysOff: [...f.daysOff, day].sort() });
    setDay("");
  };
  return (
    <div className={s.group}>
      <Field label={t("today.day.daysOff")} hint={t(full ? "today.day.daysOffFull" : "today.day.daysOffHint", { n: TODAY_LIMITS.daysOff })}>
        {(control) => (
          <div className={s.add}>
            <Input {...control} type="date" className={s.input} value={day} onChange={(_, d) => setDay(d.value)} />
            <Button className={o.touch} disabled={day === "" || full} onClick={add}>
              {t("today.day.daysOffAdd")}
            </Button>
          </div>
        )}
      </Field>
      {f.daysOff.length > 0 && (
        <ul className={s.days} aria-label={t("today.day.daysOff")}>
          {f.daysOff.map((d) => (
            <li key={d} className={s.day}>
              <Text size={200}>{calendarDay(d)}</Text>
              <Button size="small" appearance="transparent" className={o.touch} icon={<Dismiss16Regular />} aria-label={t("today.day.daysOffRemove", { day: calendarDay(d) })} onClick={() => set({ daysOff: f.daysOff.filter((x) => x !== d) })} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

function Days({ f, set }: PartProps) {
  const { t } = useI18n();
  return (
    <Group title={t("today.day.days")}>
      <Field label={t("today.day.timezone")}>
        <TimeZoneSelect value={f.timezone} onChange={(timezone) => set({ timezone })} />
      </Field>
      <WeekDays label={t("today.day.workDays")} days={f.workDays} onChange={(workDays) => set({ workDays })} />
      <DaysOff f={f} set={set} />
    </Group>
  );
}

// ---- what is said, and when --------------------------------------------------------------------------------------------------

function Briefing({ f, set }: PartProps) {
  const { t } = useI18n();
  const s = useDayStyles();
  return (
    <Group title={t("today.day.briefing")} about={t("today.day.briefingAbout")}>
      <Switch label={t("today.day.briefingOn")} checked={f.briefingOn} onChange={(_, d) => set({ briefingOn: d.checked })} />
      <div className={s.pair}>
        <Field label={t("today.day.briefingAt")} hint={t("today.day.briefingAtHint")} required>
          <Input type="time" className={s.input} value={f.briefingAt} onChange={(_, d) => set({ briefingAt: d.value })} />
        </Field>
        <Amount label={t("today.day.stale")} unit={t("today.day.inDays")} value={f.staleDays} max={TODAY_LIMITS.staleDaysMax} onChange={(staleDays) => set({ staleDays })} />
      </div>
    </Group>
  );
}

const isQuietNever = (f: Form): boolean => f.quietOn && f.quiet.from === f.quiet.until;

function Reminders({ f, set }: PartProps) {
  const { t } = useI18n();
  const s = useDayStyles();
  const wrong = isQuietNever(f);
  return (
    <Group title={t("today.day.reminders")} about={t("today.day.remindersAbout")}>
      <Switch label={t("today.day.remindersOn")} checked={f.remindersOn} onChange={(_, d) => set({ remindersOn: d.checked })} />
      {f.remindersOn && (
        <>
          <div className={s.pair}>
            <Amount label={t("today.day.dueSoon")} unit={t("today.day.inHours")} value={f.dueSoonHours} max={TODAY_LIMITS.dueSoonHoursMax} onChange={(dueSoonHours) => set({ dueSoonHours })} />
            <Amount label={t("today.day.reviewWait")} unit={t("today.day.inHours")} value={f.reviewWaitHours} max={TODAY_LIMITS.reviewWaitHoursMax} onChange={(reviewWaitHours) => set({ reviewWaitHours })} />
          </div>
          <Switch label={t("today.day.quietOn")} checked={f.quietOn} onChange={(_, d) => set({ quietOn: d.checked })} />
          {f.quietOn && (
            <div className={s.pair}>
              <Field label={t("today.day.quietFrom")} required>
                <Input type="time" className={s.input} value={f.quiet.from} onChange={(_, d) => set({ quiet: { ...f.quiet, from: d.value } })} />
              </Field>
              <Field label={t("today.day.quietUntil")} required validationState={wrong ? "error" : "none"} validationMessage={wrong ? t("today.day.quietSame") : undefined}>
                <Input type="time" className={s.input} value={f.quiet.until} onChange={(_, d) => set({ quiet: { ...f.quiet, until: d.value } })} />
              </Field>
            </div>
          )}
        </>
      )}
    </Group>
  );
}

function Reading({ f, set }: PartProps) {
  const { t } = useI18n();
  const s = useDayStyles();
  return (
    <Group title={t("today.day.reading")} about={t("today.day.readingAbout")}>
      <Switch label={t("today.day.readingOn")} checked={f.discoveryOn} onChange={(_, d) => set({ discoveryOn: d.checked })} />
      {f.discoveryOn && (
        <div className={s.pair}>
          <Amount label={t("today.day.readingEvery")} unit={t("today.day.inMinutes")} value={f.syncMinutes} min={TODAY_LIMITS.syncMinutesMin} max={TODAY_LIMITS.syncMinutesMax} onChange={(syncMinutes) => set({ syncMinutes })} />
        </div>
      )}
    </Group>
  );
}

// ---- the whole of it --------------------------------------------------------------------------------------------------------

// What is in effect now, whatever the fields say.
function Standing({ p }: { p: TodayPreferencesView }) {
  const { t } = useI18n();
  if (!p.saved)
    return (
      <MessageBar layout="multiline">
        <MessageBarBody>{t("today.day.suggested")}</MessageBarBody>
      </MessageBar>
    );
  if (p.nextBriefing === null) return <Text>{t("today.day.nextNone")}</Text>;
  return <Text>{t("today.day.next", { when: momentText(p.nextBriefing.at, momentIn(new Date().toISOString(), p.timezone), t) })}</Text>;
}

function DayForm({ p, onRead }: { p: TodayPreferencesView; onRead: (p: TodayPreferencesView) => void }) {
  const { t } = useI18n();
  const s = useDayStyles();
  const o = useOfficeStyles();
  const act = useAction();
  const [f, setF] = useState(() => formOf(p));
  const [saved, setSaved] = useState(false);
  const set = (change: Partial<Form>): void => {
    setSaved(false);
    setF({ ...f, ...change });
  };
  const take = (latest: TodayPreferencesView): void => {
    onRead(latest);
    setF(formOf(latest));
  };
  const save = async (): Promise<void> => {
    setSaved(false);
    setSaved(await act.run(async () => take(await today.savePreferences(preferencesIn(f), p.version))));
  };
  const loadLatest = () => void act.run(async () => take(await today.preferences()));
  return (
    <form
      className={s.root}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      <Standing p={p} />
      <Days f={f} set={set} />
      <Briefing f={f} set={set} />
      <Reminders f={f} set={set} />
      <Reading f={f} set={set} />
      <ProblemBar problem={act.problem} onLoadLatest={loadLatest} />
      <div className={s.save}>
        <Button type="submit" appearance="primary" className={o.touch} disabled={f.workDays.length === 0 || isQuietNever(f)} disabledFocusable={act.busy}>
          {t("today.day.save")}
        </Button>
        <span role="status">{saved && <Badge appearance="tint" color="success">{t("today.day.saved")}</Badge>}</span>
        <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
          {t("today.day.stays")}
        </Text>
      </div>
    </form>
  );
}

export function DaySection() {
  const { t } = useI18n();
  const read = useResource<TodayPreferencesView>((signal) => today.preferences(signal), []);
  if (read.data !== null) return <DayForm p={read.data} onRead={read.set} />;
  if (read.error === null) return <Spinner size="tiny" label={t("today.day.loading")} />;
  return (
    <MessageBar intent="error" layout="multiline">
      <MessageBarBody>{read.error}</MessageBarBody>
      <MessageBarActions>
        <Button size="small" onClick={() => void read.reload()}>
          {t("today.page.tryAgain")}
        </Button>
      </MessageBarActions>
    </MessageBar>
  );
}
