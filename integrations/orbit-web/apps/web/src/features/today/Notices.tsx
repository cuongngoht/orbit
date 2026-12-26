// WHAT ORBIT HAS TO TELL THE PERSON (0.9.0, F4), wherever in Orbit Web they are: the reminders that were told and not read,
// and a briefing that was made. The server tells them, whether a page is open or not; a page that is open shows one as it
// comes, the entry of Today says how many there are, and Orbit Today lists them until the person says they know.
import { Badge, Button, Link, MessageBar, MessageBarBody, Text, Toast, ToastBody, Toaster, ToastTitle, makeStyles, mergeClasses, useToastController } from "@fluentui/react-components";
import type { OfficeArea, TodayNotices, TodayReminderView } from "@orbit-web/contracts";
import { createContext, useCallback, useContext, useEffect, useId, useMemo, useRef, useState, type ReactElement, type ReactNode } from "react";
import { officeHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { useAppEvent } from "../../services/events/AppEvents";
import { useOfficeRead } from "../office/api";
import { ProblemBar, useAction, useOfficeStyles } from "../office/parts";
import { briefingKey } from "./day";
import { OfficeLink, OriginMark } from "./ItemRow";
import { TOAST_MS, TOASTER } from "./toasts";
import { today } from "./todayApi";
import { longDay, REMINDER, reminderText, type Moment } from "./words";

// Reminders are told and read, and are over with what they are about.
const AREAS: readonly OfficeArea[] = ["today", "inbox"];
// More of them at once are said in one.
const AT_ONCE = 3;
// And no more than these stand before the list itself, until the person asks for all of them.
const FIRST = 3;

interface Notices {
  view: TodayNotices | null;
  // How many there are to be read.
  count: number;
  // The person knows these. It throws what the server refuses.
  got: (ids: string[]) => Promise<void>;
}

const Context = createContext<Notices>({ view: null, count: 0, got: () => Promise.resolve() });

export const useTodayNotices = (): Notices => useContext(Context);

// What was told of one thing belongs together: it is one thing to go to, and one to say that one knows.
function byThing(reminders: readonly TodayReminderView[]): TodayReminderView[][] {
  const things = new Map<string, TodayReminderView[]>();
  for (const r of reminders) things.set(r.key, [...(things.get(r.key) ?? []), r]);
  return [...things.values()];
}

// ---- as one comes ----------------------------------------------------------------------------------------------------------

function Told({ to, title, children }: { to: string | null; title: string; children?: ReactNode }): ReactElement {
  const { t } = useI18n();
  return (
    <Toast>
      <ToastTitle action={<Link href={officeHref("today", to)}>{t("today.notices.open")}</Link>}>{title}</ToastTitle>
      {children !== undefined && <ToastBody>{children}</ToastBody>}
    </Toast>
  );
}

// What there was when the page was opened is on Orbit Today; only what comes after is said as it comes.
function useToldAsItComes(view: TodayNotices | null): void {
  const { t } = useI18n();
  const { dispatchToast } = useToastController(TOASTER);
  const known = useRef<ReadonlySet<string> | null>(null);
  useEffect(() => {
    if (view === null) return;
    const m: Moment = { day: view.day, timezone: view.timezone, now: view.asOf };
    const before = known.current;
    const briefing = view.briefing === null ? [] : [view.briefing.id];
    known.current = new Set([...(before ?? []), ...view.reminders.map((r) => r.id), ...briefing]);
    if (before === null) return;
    const say = (toast: ReactElement): void => dispatchToast(toast, { intent: "info", timeout: TOAST_MS });
    const news = byThing(view.reminders.filter((r) => !before.has(r.id)));
    if (news.length > AT_ONCE) say(<Told to={null} title={t("today.notices.several", { n: news.length })} />);
    else
      for (const of of news)
        say(
          <Told to={of[0]!.key} title={t("today.notices.toast", { kind: of.map((r) => t(REMINDER[r.kind].key)).join(", "), title: of[0]!.title ?? "" })}>
            {of.map((r) => reminderText(r, m, t)).join(" · ")}
          </Told>,
        );
    if (view.briefing !== null && !before.has(view.briefing.id)) say(<Told to={briefingKey(view.briefing.period)} title={t("today.briefing.ready", { day: longDay(view.briefing.period) })} />);
  }, [view, dispatchToast, t]);
}

export function TodayNoticesProvider({ children }: { children: ReactNode }) {
  // Read anew under each change of the account's own rules. What they refuse is not asked for again until they change:
  // every refusal is recorded.
  const [rules, setRules] = useState(0);
  const [refusedBy, setRefusedBy] = useState<number | null>(null);
  const refused = refusedBy === rules;
  const read = useOfficeRead<TodayNotices>(refused ? null : (signal) => today.notices(signal), [rules, refused], AREAS);
  if (read.errorCode === "policy_denied" && !refused) setRefusedBy(rules);
  useAppEvent("governance.changed", (e) => e.data.area === "policy" && setRules((n) => n + 1));
  const { data: view, set } = read;
  useToldAsItComes(view);
  const got = useCallback(async (ids: string[]) => set(await today.gotReminders(ids)), [set]);
  const value = useMemo<Notices>(() => ({ view, count: view === null ? 0 : view.unread + (view.briefing === null ? 0 : 1), got }), [view, got]);
  return (
    <Context.Provider value={value}>
      {children}
      <Toaster toasterId={TOASTER} position="top-end" offset={{ horizontal: 16, vertical: 64 }} pauseOnHover pauseOnWindowBlur />
    </Context.Provider>
  );
}

// ---- until they are read ------------------------------------------------------------------------------------------------------

const useStyles = makeStyles({
  one: { display: "flex", alignItems: "flex-start", gap: "10px", minWidth: 0 },
  what: { display: "flex", flexDirection: "column", gap: "2px", flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  why: { display: "block" },
  got: { flexShrink: 0 },
  unknown: { listStyleType: "none", marginTop: "6px", marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "6px" },
});

function Thing({ of, m, go, onGot }: { of: readonly TodayReminderView[]; m: Moment; go: OfficeGo; onGot: (ids: string[]) => Promise<void> }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const act = useAction();
  const [first] = of as [TodayReminderView];
  const title = first.title ?? "";
  return (
    <li>
      <div className={s.one}>
        <OriginMark item={first} />
        <div className={s.what}>
          <OfficeLink to={["today", first.key]} go={go}>
            {first.label !== null && <span className={o.muted}>{first.label}</span>} {title}
          </OfficeLink>
          {of.map((r) => (
            <Text key={r.id} size={200} className={s.why}>
              <Badge appearance="tint" color={REMINDER[r.kind].color} style={{ borderRadius: "9999px", whiteSpace: "nowrap" }}>
                {t(REMINDER[r.kind].key)}
              </Badge>{" "}
              {reminderText(r, m, t)}
            </Text>
          ))}
        </div>
        <Button data-got size="small" className={mergeClasses(o.touch, s.got)} disabledFocusable={act.busy} aria-label={t("today.notices.gotAria", { title })} onClick={() => void act.run(() => onGot(of.map((r) => r.id)))}>
          {t("today.notices.got")}
        </Button>
      </div>
      <ProblemBar problem={act.problem} />
    </li>
  );
}

// Their time has come, and nobody can say whether they still hold: that is said, and not that they do.
function Unchecked({ reminders, m, go }: { reminders: readonly TodayReminderView[]; m: Moment; go: OfficeGo }) {
  const { t } = useI18n();
  const s = useStyles();
  if (reminders.length === 0) return null;
  return (
    <MessageBar intent="warning" layout="multiline">
      <MessageBarBody>
        <Text weight="semibold">{t("today.notices.uncheckedTitle")}</Text> {t("today.notices.uncheckedAbout")}
        <ul className={s.unknown}>
          {reminders.map((r) => (
            <li key={r.id}>
              {r.title === null ? (
                t("today.notices.somethingIn", { place: r.place ?? "" })
              ) : (
                <OfficeLink to={["today", r.key]} go={go}>
                  {[r.label, r.title].filter((x) => x !== null).join(" ")}
                </OfficeLink>
              )}
              : {reminderText(r, m, t)}.{r.behind !== null && ` ${t("today.notices.behind", { source: r.behind.title, standing: t(`today.coverage.standing.${r.behind.standing}`) })}`}
            </li>
          ))}
        </ul>
      </MessageBarBody>
    </MessageBar>
  );
}

export function Reminders({ m, go }: { m: Moment; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const id = useId();
  const act = useAction();
  const { view, got } = useTodayNotices();
  const section = useRef<HTMLElement>(null);
  const [all, setAll] = useState(false);
  if (view === null || (view.reminders.length === 0 && view.unchecked.length === 0)) return null;
  const { reminders, unread } = view;
  const things = byThing(reminders);
  // The keyboard goes on to the next of them, once the one it was on is gone.
  const onGot = async (ids: string[]): Promise<void> => {
    await got(ids);
    window.requestAnimationFrame(() => {
      if (document.activeElement === document.body) section.current?.querySelector<HTMLElement>("[data-got]")?.focus();
    });
  };
  return (
    <section ref={section} className={o.card} aria-labelledby={id}>
      <div className={o.between}>
        <Text as="h2" id={id} size={400} weight="semibold" className={o.headingReset}>
          {t("today.notices.title")}
        </Text>
        {things.length > 1 && (
          <Button size="small" appearance="subtle" className={o.touch} disabledFocusable={act.busy} onClick={() => void act.run(() => got(reminders.map((r) => r.id)))}>
            {t("today.notices.gotAll")}
          </Button>
        )}
      </div>
      <ProblemBar problem={act.problem} />
      {things.length > 0 && (
        <ul className={o.list} aria-labelledby={id}>
          {(all ? things : things.slice(0, FIRST)).map((of) => (
            <Thing key={of[0]!.key} of={of} m={m} go={go} onGot={onGot} />
          ))}
        </ul>
      )}
      {!all && things.length > FIRST && (
        <div>
          <Button size="small" appearance="subtle" className={o.touch} onClick={() => setAll(true)}>
            {t("today.notices.showAll", { n: things.length })}
          </Button>
        </div>
      )}
      {unread > things.length && (
        <Text size={200} className={o.muted}>
          {t("today.notices.more", { n: unread - things.length })}
        </Text>
      )}
      <Unchecked reminders={view.unchecked} m={m} go={go} />
    </section>
  );
}
