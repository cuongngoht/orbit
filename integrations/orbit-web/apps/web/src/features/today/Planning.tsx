// WHAT A PERSON PLANS WITH A THING ON THEIR LIST (0.9.0, F4): one menu, wherever the thing is shown -- pin it and say which
// of the pinned comes first, set aside a time for it, put it off, say whom it waits for, and take any of that back. It is
// theirs alone: nothing is said at its source, its due date stays, and what Needs me or Governance asks stays asked there.
//
// A time is named by the person's own clock and sent as they named it: the server makes a moment of it.
import {
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Menu,
  MenuDivider,
  MenuGroup,
  MenuGroupHeader,
  MenuItem,
  MenuList,
  MenuPopover,
  MenuTrigger,
  MessageBar,
  MessageBarBody,
  Text,
  makeStyles,
  mergeClasses,
} from "@fluentui/react-components";
import { ArrowDown16Regular, ArrowUndo16Regular, ArrowUp16Regular, CalendarClock16Regular, CalendarEdit16Regular, Clock16Regular, Pin16Regular, PinOff16Regular } from "@fluentui/react-icons";
import { TODAY_PLAN_LIMITS, type ChangeTodayPlan, type TodayItemView, type TodayPlanChanged } from "@orbit-web/contracts";
import { useRef, useState, type ReactNode } from "react";
import { browserTimeZone } from "../../components/TimeZoneSelect";
import { useI18n } from "../../i18n";
import { ProblemBar, useAction, useOfficeStyles, type Problem } from "../office/parts";
import { useSaid } from "./toasts";
import { today } from "./todayApi";
import { daysLater, localIn, momentText, planTexts, type Moment } from "./words";

const HOUR = 60;
const HALF = 30;
const MORNING = "09:00";

const useStyles = makeStyles({
  form: { display: "flex", flexDirection: "column", gap: "12px" },
  times: { display: "grid", gridTemplateColumns: "minmax(0, 1.4fr) minmax(0, 1fr) minmax(0, 1fr)", gap: "10px", "@media (max-width: 520px)": { gridTemplateColumns: "minmax(0, 1fr) minmax(0, 1fr)" } },
  day: { "@media (max-width: 520px)": { gridColumnStart: "1", gridColumnEnd: "-1" } },
  // A field never sets how wide its column is.
  input: { minWidth: 0, width: "100%" },
});

// ---- a change of the plan ------------------------------------------------------------------------------------------------

export interface PlanChange {
  busy: boolean;
  problem: Problem | null;
  // What the server made of it, or null: it was refused, and `problem` says why.
  change: (c: ChangeTodayPlan) => Promise<TodayPlanChanged | null>;
  order: (keys: string[]) => Promise<boolean>;
}

const nothing = (): Promise<void> => Promise.resolve();

// Changes what is planned with one thing, against the plan that was read, and then has the page read again.
export function usePlan(item: TodayItemView, onChanged: () => Promise<void> = nothing): PlanChange {
  const { busy, problem, run } = useAction();
  const change = async (c: ChangeTodayPlan): Promise<TodayPlanChanged | null> => {
    const done: TodayPlanChanged[] = [];
    const went = await run(async () => {
      done.push(await today.plan(item.key, c, item.plan.version));
      await onChanged();
    });
    return went ? (done[0] ?? null) : null;
  };
  const order = (keys: string[]): Promise<boolean> =>
    run(async () => {
      await today.order(keys);
      await onChanged();
    });
  return { busy, problem, change, order };
}

// ---- the questions that need more than a press ------------------------------------------------------------------------------

// What a dialog is about. Each changes the plan by itself, so what is refused is said in it; and one that moves the thing to
// another group is closed before the list is read again, since the row it belongs to leaves with the thing.
interface Asked {
  item: TodayItemView;
  m: Moment;
  onChanged: () => Promise<void>;
  onClose: () => void;
}

function PlanDialog({ asked: { m, onChanged, onClose }, title, about, timed = true, plan, save, onSave, children }: { asked: Asked; title: string; about: string; timed?: boolean; plan: PlanChange; save: string; onSave: () => void; children: ReactNode }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !plan.busy && onClose()}>
      <DialogSurface>
        <form
          onSubmit={(e) => {
            e.preventDefault();
            onSave();
          }}
        >
          <DialogBody>
            <DialogTitle>{title}</DialogTitle>
            <DialogContent className={s.form}>
              <Text>{about}</Text>
              {children}
              {timed && m.timezone !== browserTimeZone() && (
                <Text size={200} className={o.muted}>
                  {t("today.page.times", { timezone: m.timezone })}
                </Text>
              )}
              <ProblemBar
                problem={plan.problem}
                onLoadLatest={() => {
                  onClose();
                  void onChanged();
                }}
              />
            </DialogContent>
            {/* Pressed, a button keeps the keyboard while it saves: with nothing in it focused, an open dialog is hidden from a
                screen reader. */}
            <DialogActions>
              <Button type="submit" appearance="primary" disabledFocusable={plan.busy}>
                {save}
              </Button>
              <Button disabledFocusable={plan.busy} onClick={onClose}>
                {t("today.plan.cancel")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

interface SlotFields {
  day: string;
  from: string;
  until: string;
}

const minutesOf = (time: string): number => Number(time.slice(0, 2)) * HOUR + Number(time.slice(3, 5));
const timeOf = (minutes: number): string => `${String(Math.floor(minutes / HOUR)).padStart(2, "0")}:${String(minutes % HOUR).padStart(2, "0")}`;

// The next half hour that begins in the person's day, or the next morning once the day is nearly over.
function nextSlot(m: Moment): SlotFields {
  const now = localIn(m.now, m.timezone);
  const from = (Math.floor(minutesOf(now.time) / HALF) + 1) * HALF;
  if (from + HALF >= 24 * HOUR) return { day: daysLater(now.day, 1), from: MORNING, until: timeOf(minutesOf(MORNING) + HALF) };
  return { day: now.day, from: timeOf(from), until: timeOf(from + HALF) };
}

function slotFields({ item: { plan }, m }: Asked): SlotFields {
  if (plan.slot === null) return nextSlot(m);
  const start = localIn(plan.slot.start, m.timezone);
  return { day: start.day, from: start.time, until: localIn(plan.slot.end, m.timezone).time };
}

function isSlot({ from, until }: SlotFields): boolean {
  const long = minutesOf(until) - minutesOf(from);
  return long >= TODAY_PLAN_LIMITS.slotMinutesMin && long <= TODAY_PLAN_LIMITS.slotMinutesMax;
}

// A time set aside. One that runs into another is kept, and said: which of the two moves is the person's to say.
function SlotDialog(p: Asked) {
  const { t } = useI18n();
  const s = useStyles();
  const plan = usePlan(p.item, p.onChanged);
  const [f, setF] = useState(() => slotFields(p));
  const [wrong, setWrong] = useState(false);
  const [clash, setClash] = useState<string | null>(null);
  const save = async (): Promise<void> => {
    setClash(null);
    setWrong(!isSlot(f));
    if (!isSlot(f)) return;
    const done = await plan.change({ slot: f });
    if (done === null) return;
    if (done.overlaps.length === 0) return p.onClose();
    setClash(done.overlaps.map((o) => `“${o.title}”`).join(", "));
  };
  return (
    <PlanDialog asked={p} title={t("today.plan.slotTitle")} about={t("today.plan.slotAbout", { title: p.item.title })} plan={plan} save={t("today.plan.save")} onSave={() => void save()}>
      <div className={s.times}>
        <Field label={t("today.plan.day")} required className={s.day}>
          <Input type="date" className={s.input} min={localIn(p.m.now, p.m.timezone).day} value={f.day} onChange={(_, d) => setF({ ...f, day: d.value })} />
        </Field>
        <Field label={t("today.plan.from")} required>
          <Input type="time" className={s.input} value={f.from} onChange={(_, d) => setF({ ...f, from: d.value })} />
        </Field>
        <Field label={t("today.plan.until")} required validationState={wrong ? "error" : "none"} validationMessage={wrong ? t("today.plan.slotWrong", { minutes: TODAY_PLAN_LIMITS.slotMinutesMin, hours: TODAY_PLAN_LIMITS.slotMinutesMax / HOUR }) : undefined}>
          <Input type="time" className={s.input} value={f.until} onChange={(_, d) => setF({ ...f, until: d.value })} />
        </Field>
      </div>
      {clash !== null && (
        <MessageBar intent="warning" layout="multiline">
          <MessageBarBody>{t("today.plan.overlap", { others: clash })}</MessageBarBody>
        </MessageBar>
      )}
    </PlanDialog>
  );
}

function UntilDialog(p: Asked & { onPutOff: (done: TodayPlanChanged) => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const plan = usePlan(p.item);
  const { snoozedUntil } = p.item.plan;
  const { day } = localIn(p.m.now, p.m.timezone);
  const [f, setF] = useState(() => (snoozedUntil === null ? { day: daysLater(day, 1), time: MORNING } : localIn(snoozedUntil, p.m.timezone)));
  const save = async (): Promise<void> => {
    const done = await plan.change({ snooze: f });
    if (done === null) return;
    p.onClose();
    p.onPutOff(done);
    await p.onChanged();
  };
  return (
    <PlanDialog asked={p} title={t("today.plan.putOffTitle")} about={t("today.plan.putOffAbout", { title: p.item.title })} plan={plan} save={t("today.plan.putOff")} onSave={() => void save()}>
      <div className={s.times}>
        <Field label={t("today.plan.day")} required className={s.day}>
          <Input type="date" className={s.input} min={day} value={f.day} onChange={(_, d) => setF({ ...f, day: d.value })} />
        </Field>
        <Field label={t("today.plan.time")} required>
          <Input type="time" className={s.input} value={f.time} onChange={(_, d) => setF({ ...f, time: d.value })} />
        </Field>
      </div>
    </PlanDialog>
  );
}

function WhoDialog(p: Asked & { onWaits: (who: string) => void }) {
  const { t } = useI18n();
  const plan = usePlan(p.item);
  const [who, setWho] = useState(p.item.plan.waitingOn?.who ?? "");
  const save = async (): Promise<void> => {
    const done = await plan.change({ waitingOn: who });
    if (done === null) return;
    p.onClose();
    p.onWaits(done.plan.waitingOn?.who ?? who);
    await p.onChanged();
  };
  return (
    <PlanDialog asked={p} title={t("today.plan.whoTitle")} about={t("today.plan.whoAbout", { title: p.item.title })} timed={false} plan={plan} save={t("today.plan.save")} onSave={() => void save()}>
      <Field label={t("today.plan.who")} required>
        <Input value={who} maxLength={TODAY_PLAN_LIMITS.who} onChange={(_, d) => setWho(d.value)} />
      </Field>
    </PlanDialog>
  );
}

// ---- the menu ------------------------------------------------------------------------------------------------------------------

// Where a pinned thing stands in the list it is shown in: all that is pinned, in order, and the pinned right above and
// below it there.
export interface PinnedAt {
  pins: readonly string[];
  above: string | null;
  below: string | null;
}

function movedBy(at: PinnedAt, key: string, up: boolean): string[] {
  const rest = at.pins.filter((k) => k !== key);
  const i = up ? rest.indexOf(at.above ?? "") : rest.indexOf(at.below ?? "") + 1;
  return [...rest.slice(0, i), key, ...rest.slice(i)];
}

// `plan`: what a press of the menu changes. Its problem is said where the menu stands, by whoever shows it there.
export function PlanMenu({ item, m, plan, pinnedAt = null, onChanged }: { item: TodayItemView; m: Moment; plan: PlanChange; pinnedAt?: PinnedAt | null; onChanged: () => Promise<void> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const said = useSaid();
  const trigger = useRef<HTMLButtonElement>(null);
  const [asked, setAsked] = useState<"slot" | "until" | "who" | null>(null);
  const { pinned, slot, snoozedUntil, waitingOn } = item.plan;
  // The entry of the menu that opened a dialog is gone when it closes: the keyboard goes back to the menu's button.
  const close = (): void => {
    setAsked(null);
    window.requestAnimationFrame(() => trigger.current?.focus());
  };
  // Where it went is said: it is not where it was any more.
  const putOff = (done: TodayPlanChanged | null): void => {
    const until = done?.plan.snoozedUntil ?? null;
    if (until !== null) said(t("today.plan.saidPutOff", { title: item.title, when: momentText(until, m, t) }));
  };
  const dialog: Asked = { item, m, onChanged, onClose: close };
  return (
    <>
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <Button ref={trigger} data-plan size="small" appearance="subtle" className={o.touch} icon={<CalendarEdit16Regular />} disabledFocusable={plan.busy} aria-label={t("today.plan.aria", { title: item.title })}>
            {t("today.plan.menu")}
          </Button>
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            <MenuItem icon={pinned ? <PinOff16Regular /> : <Pin16Regular />} onClick={() => void plan.change({ pinned: !pinned })}>
              {t(pinned ? "today.plan.unpin" : "today.plan.pin")}
            </MenuItem>
            {pinned && pinnedAt !== null && (
              <>
                <MenuItem icon={<ArrowUp16Regular />} disabled={pinnedAt.above === null} onClick={() => void plan.order(movedBy(pinnedAt, item.key, true))}>
                  {t("today.plan.moveUp")}
                </MenuItem>
                <MenuItem icon={<ArrowDown16Regular />} disabled={pinnedAt.below === null} onClick={() => void plan.order(movedBy(pinnedAt, item.key, false))}>
                  {t("today.plan.moveDown")}
                </MenuItem>
              </>
            )}
            <MenuItem icon={<CalendarClock16Regular />} onClick={() => setAsked("slot")}>
              {t(slot === null ? "today.plan.slot" : "today.plan.slotChange")}
            </MenuItem>
            {slot !== null && (
              <MenuItem icon={<ArrowUndo16Regular />} onClick={() => void plan.change({ slot: null })}>
                {t("today.plan.slotDrop")}
              </MenuItem>
            )}
            <MenuDivider />
            <MenuGroup>
              <MenuGroupHeader>{t("today.plan.putOff")}</MenuGroupHeader>
              <MenuItem icon={<Clock16Regular />} onClick={() => void plan.change({ snooze: { minutes: HOUR } }).then(putOff)}>
                {t("today.plan.forAnHour")}
              </MenuItem>
              <MenuItem icon={<Clock16Regular />} onClick={() => void plan.change({ snooze: { next: "work_day" } }).then(putOff)}>
                {t("today.plan.nextWorkDay")}
              </MenuItem>
              <MenuItem icon={<Clock16Regular />} onClick={() => setAsked("until")}>
                {t("today.plan.untilDay")}
              </MenuItem>
              <MenuItem icon={<Clock16Regular />} onClick={() => setAsked("who")}>
                {t(waitingOn === null ? "today.plan.waiting" : "today.plan.waitingOther")}
              </MenuItem>
              {snoozedUntil !== null && (
                <MenuItem icon={<ArrowUndo16Regular />} onClick={() => void plan.change({ snooze: null })}>
                  {t("today.plan.back")}
                </MenuItem>
              )}
              {waitingOn !== null && (
                <MenuItem icon={<ArrowUndo16Regular />} onClick={() => void plan.change({ waitingOn: null })}>
                  {t("today.plan.waitingDrop")}
                </MenuItem>
              )}
            </MenuGroup>
          </MenuList>
        </MenuPopover>
      </Menu>
      {asked === "slot" && <SlotDialog {...dialog} />}
      {asked === "until" && <UntilDialog {...dialog} onPutOff={putOff} />}
      {asked === "who" && <WhoDialog {...dialog} onWaits={(who) => said(t("today.plan.saidWaiting", { title: item.title, who }))} />}
    </>
  );
}

// What is planned with it, in a line of its own. Nothing, when nothing is.
export function PlanLine({ item, m, className }: { item: TodayItemView; m: Moment; className?: string }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const said = planTexts(item.plan, m, t);
  if (said.length === 0) return null;
  return (
    <span className={mergeClasses(o.row, className)}>
      <CalendarClock16Regular aria-hidden />
      <Text size={200}>{said.join(" · ")}</Text>
    </span>
  );
}
