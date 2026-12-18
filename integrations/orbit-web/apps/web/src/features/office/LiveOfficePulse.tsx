// LIVE OFFICE PULSE: what changed in the office while the page was open -- an employee that started executing, one that
// now waits for the owner, one waiting on a colleague or capacity, one available again or no longer ready -- read off
// two successive snapshots of the same office, never off a timer, a walker or a notification with nothing in it. Clicking
// an event focuses the employee or opens their mission; an optional chime sounds only when an employee newly waits for
// the owner. It says only what it saw: events from before the page opened are not in it.
import { Link, Text, makeStyles, shorthands, tokens } from "@fluentui/react-components";
import type { EmployeeCard } from "@orbit-web/contracts";
import { useEffect, useRef, useState } from "react";
import { useI18n, type I18nContextValue } from "../../i18n";
import { playNotificationChime } from "./floorPrefs";
import { presenceColor, presenceOf, presenceSentence, type Presence } from "./presence";

export interface PulseEvent {
  id: string;
  at: string;
  text: string;
  presence: Presence;
  employeeId?: string;
  missionId?: string;
}

const MAX_EVENTS = 8;

const timeText = (iso: string): string => {
  try {
    return new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
};

// What moved between two snapshots: a new state, or a new reason or party to wait for.
const sameMoment = (a: Presence, b: Presence): boolean => a.kind === b.kind && a.label === b.label && a.who === b.who;

// An event as seen, before the pulse numbers it (`id`): the same change seen again later is another event.
type SeenEvent = Omit<PulseEvent, "id">;

function eventOf(e: EmployeeCard, p: Presence, asOf: string, t: I18nContextValue["t"]): SeenEvent {
  const at = p.since ?? asOf;
  const missionId = e.holding?.missionId;
  if (p.kind === "executing") return { at, presence: p, employeeId: e.id, missionId, text: e.holding && e.operational.activity?.kind === "work" ? t("office.floor.pulseStartedWork", { name: e.name, title: e.holding.title }) : t("office.floor.pulseNow", { name: e.name, what: p.label }) };
  if (p.kind === "available") return { at, presence: p, employeeId: e.id, text: t("office.floor.pulseReady", { name: e.name }) };
  if (p.ownerActs) return { at, presence: p, employeeId: e.id, missionId, text: t("office.floor.pulseWaitsForYou", { name: e.name, what: p.label }) };
  return { at, presence: p, employeeId: e.id, missionId, text: t("office.floor.pulseNow", { name: e.name, what: presenceSentence(p) }) };
}

function diffEmployees(prev: Map<string, EmployeeCard>, next: EmployeeCard[], asOf: string, t: I18nContextValue["t"]): { added: SeenEvent[]; shouldChime: boolean } {
  const added: SeenEvent[] = [];
  let shouldChime = false;
  for (const e of next) {
    const old = prev.get(e.id);
    if (!old) continue;
    const before = presenceOf(old);
    const now = presenceOf(e);
    if (sameMoment(before, now)) continue;
    added.push(eventOf(e, now, asOf, t));
    if (now.ownerActs && !before.ownerActs && now.tone !== "subtle") shouldChime = true;
  }
  return { added, shouldChime };
}

// The events seen since the page opened, newest first, from successive snapshots (`employees` read at `asOf`).
export function useOfficePulse(employees: EmployeeCard[], asOf: string, soundEnabled: boolean) {
  const { t } = useI18n();
  const [prevEmployees, setPrevEmployees] = useState(employees);
  const [events, setEvents] = useState<PulseEvent[]>([]);
  // How many events this page has seen: each new one is numbered after them, so no two ever share an id.
  const [seen, setSeen] = useState(0);
  const [chimeSeq, setChimeSeq] = useState(0);
  const lastChimedRef = useRef(0);

  if (prevEmployees !== employees) {
    const prevMap = new Map(prevEmployees.map((e) => [e.id, e]));
    const { added, shouldChime } = diffEmployees(prevMap, employees, asOf, t);
    setPrevEmployees(employees);
    if (added.length > 0) {
      const numbered = added.map((ev, i) => ({ ...ev, id: `pulse-${seen + added.length - i}` }));
      setSeen(seen + added.length);
      setEvents((cur) => [...numbered, ...cur].slice(0, MAX_EVENTS));
      if (shouldChime) setChimeSeq((n) => n + 1);
    }
  }

  useEffect(() => {
    if (chimeSeq > lastChimedRef.current) {
      lastChimedRef.current = chimeSeq;
      if (soundEnabled) playNotificationChime();
    }
  }, [chimeSeq, soundEnabled]);

  return events;
}

const useStyles = makeStyles({
  strip: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingTop: "8px",
    paddingRight: "12px",
    paddingBottom: "8px",
    paddingLeft: "12px",
    borderRadius: "12px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  list: {
    listStyleType: "none",
    margin: 0,
    padding: 0,
    display: "flex",
    flexWrap: "wrap",
    gap: "6px",
  },
  chip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    paddingTop: "3px",
    paddingRight: "9px",
    paddingBottom: "3px",
    paddingLeft: "8px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    fontSize: "11px",
    maxWidth: "100%",
  },
  dot: { width: "6px", height: "6px", borderRadius: "9999px", flexShrink: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
});

export function LiveOfficePulseStrip({
  events,
  onSelectEmployee,
  onOpenMission,
}: {
  events: PulseEvent[];
  onSelectEmployee: (employeeId: string) => void;
  onOpenMission: (missionId: string) => void;
}) {
  const { t } = useI18n();
  const s = useStyles();

  return (
    <div className={s.strip} role="region" aria-label={t("office.floor.pulseTitle")}>
      {events.length === 0 ? (
        <Text size={100} className={s.muted}>
          {t("office.floor.pulseEmpty")}
        </Text>
      ) : (
        <ul className={s.list}>
          {events.map((ev) => (
            <li key={ev.id} className={s.chip}>
              <span className={s.dot} style={{ backgroundColor: presenceColor(ev.presence) }} aria-hidden />
              {ev.missionId ? (
                <Link as="button" style={{ fontSize: "11px" }} onClick={() => onOpenMission(ev.missionId!)}>
                  {ev.text}
                </Link>
              ) : ev.employeeId ? (
                <Link as="button" style={{ fontSize: "11px" }} onClick={() => onSelectEmployee(ev.employeeId!)}>
                  {ev.text}
                </Link>
              ) : (
                <span>{ev.text}</span>
              )}
              <Text size={100} className={s.muted}>
                {timeText(ev.at)}
              </Text>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
