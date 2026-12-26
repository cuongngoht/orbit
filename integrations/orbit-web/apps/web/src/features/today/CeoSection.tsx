// SETTINGS → YOUR CEO (0.9.0, F6): what the owner's CEO is given of their day, and whether it plans that day by itself. Until it
// is saved nothing is given and nothing is planned; what is shown is what Orbit suggests. It is saved whole, against what was
// read.
//
// The CEO runs on an AI, and what waits for the owner is sent to it. So the AI is named, and allowed by name: once the CEO
// runs on another one, that one is given nothing until the owner allows it here.
import { Badge, Button, Checkbox, Field, Input, Label, Link, MessageBar, MessageBarActions, MessageBarBody, Radio, RadioGroup, Select, Spinner, Switch, Text } from "@fluentui/react-components";
import { CEO_DAY_LIMITS, languageTag, RUNTIME_LABELS, type CeoDayReceiver, type CeoDaySettings, type CeoDaySettingsView, type TodayProvider } from "@orbit-web/contracts";
import { useId, useState } from "react";
import { officeHref, settingsHref } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n } from "../../i18n";
import { ProblemBar, useAction, useOfficeStyles } from "../office/parts";
import { ceoDay } from "./ceoApi";
import { settingsOf } from "./day";
import { Amount, Group, useDayStyles, WeekDays } from "./DaySection";
import { PROVIDER_NAME } from "./words";

// The languages that are offered beside the browser's own.
const LANGUAGES = ["ar", "de", "en", "es", "fr", "hi", "id", "it", "ja", "ko", "nl", "pl", "pt", "ru", "th", "tr", "uk", "vi", "zh-Hans", "zh-Hant"];
const LATER = "09:00";

const browsers = (): string[] => navigator.languages.flatMap((x) => languageTag(x) ?? []);
const languageName = (tag: string): string => new Intl.DisplayNames(undefined, { type: "language" }).of(tag) ?? tag;
const languagesWith = (chosen: string): { tag: string; name: string }[] => [...new Set([chosen, ...browsers(), ...LANGUAGES])].map((tag) => ({ tag, name: languageName(tag) })).sort((a, b) => a.name.localeCompare(b.name));

// What the fields hold: a number as it is typed, and a time that is kept while it is not used.
interface Form extends Omit<CeoDaySettings, "runsADay" | "planAt"> {
  runsADay: string;
  later: boolean;
  planAt: string;
}

const formOf = (v: CeoDaySettingsView): Form => {
  const s = settingsOf(v);
  return { ...s, language: v.saved ? s.language : (browsers()[0] ?? s.language), runsADay: String(s.runsADay), later: s.planAt !== null, planAt: s.planAt ?? LATER };
};

// Given nothing, the CEO plans nothing, and no AI is allowed any more.
const settingsIn = ({ later, planAt, runsADay, ...f }: Form): CeoDaySettings => ({ ...f, receiver: f.readsToday ? f.receiver : null, plansDay: f.readsToday && f.plansDay, planAt: later ? planAt : null, runsADay: Number(runsADay) });

const receiverOf = ({ runsOn }: CeoDaySettingsView): CeoDayReceiver | null => (runsOn === null ? null : { runtime: runsOn.runtime, connectionId: runsOn.connectionId });
const isOther = (a: CeoDayReceiver | null, b: CeoDayReceiver | null): boolean => a?.runtime !== b?.runtime || a?.connectionId !== b?.connectionId;

interface PartProps {
  v: CeoDaySettingsView;
  f: Form;
  set: (change: Partial<Form>) => void;
}

// ---- what it is given ------------------------------------------------------------------------------------------------------------------

function Providers({ v, f, set }: PartProps) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const id = useId();
  // One they chose is there to be taken back, also when they are not connected to it any more.
  const all = [...new Set<TodayProvider>([...v.connected, ...f.providers])];
  const choose = (p: TodayProvider, on: boolean): void => set({ providers: on ? [...f.providers, p] : f.providers.filter((x) => x !== p) });
  return (
    <div role="group" aria-labelledby={id} className={o.stack} style={{ gap: "2px" }}>
      <Label id={id}>{t("today.ceo.set.whose")}</Label>
      {all.map((p) => (
        <Checkbox key={p} label={t(p === "microsoft_teams" ? "today.ceo.set.teams" : PROVIDER_NAME[p])} checked={f.providers.includes(p)} onChange={(_, d) => choose(p, d.checked === true)} />
      ))}
      {all.length === 0 && (
        <Text size={200}>
          {t("today.ceo.set.notConnected")} <Link href={settingsHref("connections")}>{t("today.page.openConnections")}</Link>
        </Text>
      )}
      <Text size={200} className={o.muted}>
        {t("today.ceo.set.orbitAlways")}
      </Text>
    </div>
  );
}

// Which AI is given it: said before it is allowed, and asked for again when the CEO runs on another.
function Receiver({ v: { runsOn }, f, onAllow }: { v: CeoDaySettingsView; f: Form; onAllow: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  if (runsOn === null) return null;
  const ai = { name: runsOn.name, ai: RUNTIME_LABELS[runsOn.runtime], connection: runsOn.connectionName ?? "—" };
  if (f.readsToday && isOther(f.receiver, runsOn))
    return (
      <MessageBar intent="warning" layout="multiline">
        <MessageBarBody>{t("today.ceo.set.moved", ai)}</MessageBarBody>
        <MessageBarActions>
          <Button size="small" className={o.touch} onClick={onAllow}>
            {t("today.ceo.set.allowThis")}
          </Button>
        </MessageBarActions>
      </MessageBar>
    );
  return <Text>{t("today.ceo.set.goesTo", ai)}</Text>;
}

function Given({ v, f, set }: PartProps) {
  const { t } = useI18n();
  const name = v.runsOn?.name ?? t("today.ceo.yourCeo");
  // Allowing it is allowing the AI the CEO runs on now, which is the one that is named.
  const allow = (on: boolean): void => set({ readsToday: on, receiver: on ? receiverOf(v) : null });
  return (
    <Group title={t("today.ceo.set.given", { name })} about={t("today.ceo.set.givenAbout")}>
      <Switch label={t("today.ceo.set.reads", { name })} checked={f.readsToday} disabled={!f.readsToday && v.runsOn === null} onChange={(_, d) => allow(d.checked)} />
      <Receiver v={v} f={f} onAllow={() => allow(true)} />
      {f.readsToday && <Providers v={v} f={f} set={set} />}
    </Group>
  );
}

// ---- the plan it makes by itself ----------------------------------------------------------------------------------------------------------

function Plans({ v, f, set }: PartProps) {
  const { t } = useI18n();
  const s = useDayStyles();
  const o = useOfficeStyles();
  const name = v.runsOn?.name ?? t("today.ceo.yourCeo");
  return (
    <Group title={t("today.ceo.set.plans")} about={t("today.ceo.set.plansAbout", { name })}>
      <Switch label={t("today.ceo.set.plansOn")} checked={f.plansDay} onChange={(_, d) => set({ plansDay: d.checked })} />
      {f.plansDay && (
        <>
          {!v.briefing.on && (
            <Text className={o.warn}>
              {t("today.ceo.set.noBriefing")} <Link href={settingsHref("today")}>{t("today.ceo.openDay")}</Link>
            </Text>
          )}
          <WeekDays label={t("today.ceo.set.days")} days={f.planDays} onChange={(planDays) => set({ planDays })} />
          <Field label={t("today.ceo.set.when")}>
            <RadioGroup value={f.later ? "later" : "briefing"} onChange={(_, d) => set({ later: d.value === "later" })}>
              <Radio value="briefing" label={t("today.ceo.set.withBriefing", { time: v.briefing.at })} />
              <Radio value="later" label={t("today.ceo.set.later")} />
            </RadioGroup>
          </Field>
          {f.later && (
            <div className={s.pair}>
              <Field label={t("today.ceo.set.notBefore")} required>
                <Input type="time" className={s.input} value={f.planAt} onChange={(_, d) => set({ planAt: d.value })} />
              </Field>
            </div>
          )}
        </>
      )}
      <div className={s.pair}>
        <Amount label={t("today.ceo.set.runs")} unit={t("today.ceo.set.aDay")} value={f.runsADay} max={CEO_DAY_LIMITS.runsMax} onChange={(runsADay) => set({ runsADay })} />
        <Field label={t("today.ceo.set.language")}>
          <Select value={f.language} onChange={(_, d) => set({ language: d.value })}>
            {languagesWith(f.language).map((x) => (
              <option key={x.tag} value={x.tag}>
                {x.name}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Text size={200} className={o.muted}>
        {t("today.ceo.set.runsAbout")}
      </Text>
    </Group>
  );
}

// ---- the whole of it ------------------------------------------------------------------------------------------------------------------------

function CeoForm({ v, onRead }: { v: CeoDaySettingsView; onRead: (v: CeoDaySettingsView) => void }) {
  const { t } = useI18n();
  const s = useDayStyles();
  const o = useOfficeStyles();
  const act = useAction();
  const [f, setF] = useState(() => formOf(v));
  const [saved, setSaved] = useState(false);
  const set = (change: Partial<Form>): void => {
    setSaved(false);
    setF({ ...f, ...change });
  };
  const take = (latest: CeoDaySettingsView): void => {
    onRead(latest);
    setF(formOf(latest));
  };
  const save = async (): Promise<void> => {
    setSaved(false);
    setSaved(await act.run(async () => take(await ceoDay.save(settingsIn(f), v.version))));
  };
  const loadLatest = () => void act.run(async () => take(await ceoDay.settings()));
  return (
    <form
      className={s.root}
      onSubmit={(e) => {
        e.preventDefault();
        void save();
      }}
    >
      {v.noneRuns !== null && (
        <MessageBar intent={f.readsToday ? "warning" : "info"} layout="multiline">
          <MessageBarBody>
            {v.noneRuns.message} <Link href={officeHref("overview")}>{t("today.ceo.openOffice")}</Link>
          </MessageBarBody>
        </MessageBar>
      )}
      <Given v={v} f={f} set={set} />
      {f.readsToday && <Plans v={v} f={f} set={set} />}
      <ProblemBar problem={act.problem} onLoadLatest={loadLatest} />
      <div className={s.save}>
        <Button type="submit" appearance="primary" className={o.touch} disabled={f.readsToday && f.plansDay && f.planDays.length === 0} disabledFocusable={act.busy}>
          {t("today.day.save")}
        </Button>
        <span role="status">{saved && <Badge appearance="tint" color="success">{t("today.day.saved")}</Badge>}</span>
        <Text size={200} className={o.muted}>
          {t("today.ceo.set.stays")}
        </Text>
      </div>
    </form>
  );
}

export function CeoSection() {
  const { t } = useI18n();
  const read = useResource<CeoDaySettingsView>((signal) => ceoDay.settings(signal), []);
  if (read.data !== null) return <CeoForm v={read.data} onRead={read.set} />;
  if (read.error === null) return <Spinner size="tiny" label={t("today.ceo.set.loading")} />;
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
