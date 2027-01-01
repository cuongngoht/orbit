// What every page of the office shares: the network disclosure, what an employee is doing said as text, when the page's data was
// read (or that the live connection is lost), a refusal said as it was -- with "Load the latest" when the record moved
// on since the page read it, never a silent retry -- and the words of a run's state.
import { Badge, Button, MessageBar, MessageBarActions, MessageBarBody, Text, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import type { AssignmentState, EmployeeCard, RunState } from "@orbit-web/contracts";
import { useState, type ReactNode } from "react";
import { IconBadge, type IconTone } from "../../components/SectionIcons";
import { t, useI18n, type I18nContextValue, type MessageKey } from "../../i18n";
import { errorText, isStale } from "../../services/api";
import { useAppStream } from "../../services/events/AppEvents";
import { readFloorPrefs, type AvatarCustomization } from "./floorPrefs";
import { presenceOf, presenceSentence, type Presence } from "./presence";
import { ChibiPortraitAvatar } from "./VirtualDesk";

// The one sentence a person reads wherever an employee's network access matters: Governance, Hire → Review, Assign.
export const NETWORK_DISCLOSURE = t("office.shared.networkDisclosure");

export const useOfficeStyles = makeStyles({
  page: { display: "flex", flexDirection: "column", gap: "12px", maxWidth: "1160px", width: "100%", marginLeft: "auto", marginRight: "auto", boxSizing: "border-box", minWidth: 0 },
  headingReset: { marginTop: 0, marginBottom: 0 },
  heroCard: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    paddingTop: "13px",
    paddingRight: "18px",
    paddingBottom: "13px",
    paddingLeft: "18px",
    "@media (max-width: 639px)": { paddingTop: "12px", paddingRight: "12px", paddingBottom: "12px", paddingLeft: "12px" },
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    borderRadius: "16px",
    backgroundColor: "var(--orbit-card-bg)",
    boxShadow: "var(--orbit-soft-shadow)",
    minWidth: 0,
  },
  card: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    paddingTop: "16px",
    paddingRight: "20px",
    paddingBottom: "16px",
    paddingLeft: "20px",
    "@media (max-width: 639px)": { paddingTop: "14px", paddingRight: "14px", paddingBottom: "14px", paddingLeft: "14px" },
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    borderRadius: "16px",
    backgroundColor: "var(--orbit-card-bg)",
    boxShadow: "var(--orbit-soft-shadow)",
    minWidth: 0,
  },
  cardInteractive: {
    transitionProperty: "box-shadow, border-color, transform",
    transitionDuration: "160ms",
    transitionTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
    ":hover": {
      ...shorthands.borderColor(tokens.colorNeutralStroke1Hover),
      boxShadow: tokens.shadow8,
      transform: "translateY(-1px)",
    },
  },
  grid: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 290px), 1fr))", gap: "14px", minWidth: 0 },
  statGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(6, minmax(0, 1fr))",
    gap: "8px",
    minWidth: 0,
    "@media (min-width: 480px) and (max-width: 900px)": { gridTemplateColumns: "repeat(3, minmax(0, 1fr))" },
    "@media (max-width: 479px)": { gridTemplateColumns: "repeat(2, minmax(0, 1fr))" },
  },
  // What a tile counts sits above its figure, so its word has the tile's whole width: six to a row on a desktop never
  // cut "Executing" or "Decisions" short.
  statCard: {
    display: "flex",
    flexDirection: "column",
    alignItems: "stretch",
    justifyContent: "center",
    gap: "2px",
    minHeight: "38px",
    paddingTop: "6px",
    paddingRight: "10px",
    paddingBottom: "6px",
    paddingLeft: "10px",
    borderRadius: "10px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
    overflow: "hidden",
    textAlign: "left",
  },
  statCardAction: {
    cursor: "pointer",
    fontFamily: "inherit",
    color: "inherit",
    transitionProperty: "background-color, border-color, box-shadow",
    transitionDuration: "140ms",
    ":hover": {
      backgroundColor: tokens.colorNeutralBackground1Hover,
      ...shorthands.borderColor(tokens.colorBrandStroke1),
      boxShadow: tokens.shadow4,
    },
    ":focus-visible": {
      ...shorthands.outline("2px", "solid", tokens.colorStrokeFocus2),
      outlineOffset: "2px",
    },
  },
  dangerMenuItem: { color: tokens.colorPaletteRedForeground1 },
  // The button of an act that destroys, while it may be pressed.
  dangerButton: { backgroundColor: tokens.colorPaletteRedBackground3, color: tokens.colorNeutralForegroundOnBrand, ":hover": { backgroundColor: tokens.colorPaletteRedBorderActive, color: tokens.colorNeutralForegroundOnBrand } },
  row: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  between: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "10px", flexWrap: "wrap", minWidth: 0 },
  stack: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  muted: { color: tokens.colorNeutralForeground3 },
  warn: { color: tokens.colorPaletteDarkOrangeForeground1 },
  danger: { color: tokens.colorPaletteRedForeground1 },
  list: { display: "flex", flexDirection: "column", gap: "10px", listStyleType: "none", marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, paddingLeft: 0, minWidth: 0 },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
  },
  inset: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
  },
  callout: {
    display: "flex",
    alignItems: "flex-start",
    gap: "8px",
    paddingTop: "8px",
    paddingRight: "12px",
    paddingBottom: "8px",
    paddingLeft: "12px",
    borderRadius: "10px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: tokens.lineHeightBase200,
    minWidth: 0,
  },
  calloutInfo: {
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1,
    ...shorthands.border("1px", "solid", tokens.colorBrandStroke2),
  },
  calloutWarn: {
    backgroundColor: tokens.colorPaletteDarkOrangeBackground1,
    color: tokens.colorPaletteDarkOrangeForeground1,
    ...shorthands.border("1px", "solid", tokens.colorPaletteDarkOrangeBorder1),
  },
  calloutDanger: {
    backgroundColor: tokens.colorPaletteRedBackground1,
    color: tokens.colorPaletteRedForeground1,
    ...shorthands.border("1px", "solid", tokens.colorPaletteRedBorder1),
  },
  calloutIcon: { flexShrink: 0, marginTop: "2px", display: "inline-flex" },
  calloutBody: { flexGrow: 1, minWidth: 0, overflowWrap: "anywhere" },
  divider: { height: "1px", width: "100%", backgroundColor: tokens.colorNeutralStroke2, flexShrink: 0 },
  emptyState: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    textAlign: "center",
    gap: "10px",
    paddingTop: "36px",
    paddingRight: "24px",
    paddingBottom: "36px",
    paddingLeft: "24px",
    borderRadius: "16px",
    ...shorthands.border("1px", "dashed", tokens.colorNeutralStroke1),
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
  },
  emptyIcon: {
    width: "44px",
    height: "44px",
    borderRadius: "12px",
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase200, wordBreak: "break-all" },
  wrap: { overflowWrap: "anywhere", minWidth: 0 },
  tableWrap: { width: "100%", overflowX: "auto", minWidth: 0 },
  // A control a finger can hit on a touch screen.
  touch: { "@media (pointer: coarse)": { minHeight: "44px", minWidth: "44px" } },
  form: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  formGrid: { display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: "12px", alignItems: "start", "@media (max-width: 639px)": { gridTemplateColumns: "1fr" } },
  dl: { display: "grid", gridTemplateColumns: "minmax(0, 180px) minmax(0, 1fr)", gap: "6px 14px", marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, "@media (max-width: 479px)": { gridTemplateColumns: "1fr" } },
  dt: { color: tokens.colorNeutralForeground3 },
  dd: { marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, overflowWrap: "anywhere", minWidth: 0 },
  disclosure: { display: "flex", flexDirection: "column", gap: "4px" },
  // Tabs that do not fit a narrow screen scroll sideways inside their own strip, never the page.
  tabStrip: { overflowX: "auto", minWidth: 0, maxWidth: "100%", paddingTop: "2px", paddingRight: "2px", paddingBottom: "2px", paddingLeft: "2px", ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke2) },
  asOfRow: { display: "inline-flex", alignItems: "center", gap: "6px" },
  liveDot: { width: "7px", height: "7px", borderRadius: "9999px", flexShrink: 0, backgroundColor: tokens.colorPaletteGreenForeground1 },
  lostDot: { width: "7px", height: "7px", borderRadius: "9999px", flexShrink: 0, backgroundColor: tokens.colorPaletteDarkOrangeForeground1, animationName: "orbit-pulse", animationDuration: "1.6s", animationIterationCount: "infinite" },
  badgeInner: { display: "inline-flex", alignItems: "center", gap: "5px" },
  tileFigure: { display: "inline-flex", alignItems: "baseline", gap: "4px", flexShrink: 0 },
  tileUnit: { whiteSpace: "nowrap" },
  tileLabelWrap: { display: "flex", alignItems: "center", gap: "6px", minWidth: 0, overflow: "hidden" },
  tileLabel: { whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis", minWidth: 0 },
  tileValue: { fontVariantNumeric: "tabular-nums", lineHeight: "1.15", flexShrink: 0 },
  tileActive: {
    ...shorthands.borderColor(tokens.colorBrandStroke1),
    backgroundColor: tokens.colorSubtleBackgroundSelected,
    boxShadow: `inset 0 0 0 1px ${tokens.colorBrandStroke2}`,
  },
  tileAlert: {
    backgroundColor: tokens.colorPaletteDarkOrangeBackground1,
    ...shorthands.borderColor(tokens.colorPaletteDarkOrangeBorder1),
  },
  tileBrand: { color: tokens.colorBrandForeground1 },
  tileSuccess: { color: tokens.colorPaletteGreenForeground1 },
  tileWarning: { color: tokens.colorPaletteDarkOrangeForeground1 },
  tileDanger: { color: tokens.colorPaletteRedForeground1 },
  presenceStack: { display: "inline-flex", flexDirection: "column", alignItems: "flex-start", gap: "2px", minWidth: 0 },
  presenceInline: { display: "inline-flex", alignItems: "center", flexWrap: "wrap", gap: "6px", minWidth: 0 },
  badgeDot: { width: "6px", height: "6px", borderRadius: "9999px", backgroundColor: "currentColor", flexShrink: 0 },
});

type Tone = "brand" | "danger" | "important" | "informative" | "severe" | "subtle" | "success" | "warning";

// One count of the office: a toggle of a list's filter (`pressed`) or a way to the page that lists it. Its number, what
// it counts (`unit`) and where (`aria`, which also says what pressing it does) are all said in words; the colour of the
// number repeats its tone and never says it alone.
export type CountEmphasis = "brand" | "success" | "warning" | "danger" | null;

export function CountTile({ icon, tone, label, unit, value, emphasis = null, pressed, aria, onClick, alert = false }: { icon: ReactNode; tone: IconTone; label: string; unit: string; value: number; emphasis?: CountEmphasis; pressed?: boolean; aria: string; onClick: () => void; alert?: boolean }) {
  const s = useOfficeStyles();
  const valueClass = emphasis === "brand" ? s.tileBrand : emphasis === "success" ? s.tileSuccess : emphasis === "warning" ? s.tileWarning : emphasis === "danger" ? s.tileDanger : undefined;
  return (
    <button type="button" aria-pressed={pressed} aria-label={aria} className={mergeClasses(s.statCard, s.statCardAction, pressed === true && s.tileActive, alert && s.tileAlert)} onClick={onClick}>
      <span className={s.tileLabelWrap}>
        <IconBadge icon={icon} tone={tone} size="sm" />
        <Text size={200} className={mergeClasses(s.muted, s.tileLabel)}>
          {label}
        </Text>
      </span>{" "}
      {/* Read in the order it is said -- "Available 15 employees", words apart -- so the name a screen reader gives the
          tile starts with what it shows (WCAG 2.5.3). */}
      <span className={s.tileFigure}>
        <Text size={400} weight="semibold" className={mergeClasses(s.tileValue, valueClass)}>
          {value}
        </Text>{" "}
        <Text size={100} className={mergeClasses(s.muted, s.tileUnit)}>
          {unit}
        </Text>
      </span>
    </button>
  );
}

// An employee's state in one word, as a badge (a colour never says it alone).
export function PresenceBadge({ presence }: { presence: Presence }) {
  const s = useOfficeStyles();
  return (
    <Badge appearance="tint" color={presence.tone} style={{ borderRadius: "9999px", whiteSpace: "nowrap", flexShrink: 0 }}>
      <span className={s.badgeInner}>
        <span className={s.badgeDot} aria-hidden />
        <span>{presence.word}</span>
      </span>
    </Badge>
  );
}

// The state and what the employee does, or why it waits and for whom, in words: "Waiting · Waiting for its lead's
// review (Minh)". `inline` keeps both on one line (a card's corner); otherwise the sentence goes under the badge.
export function PresenceLine({ employee, inline = false }: { employee: EmployeeCard; inline?: boolean }) {
  const s = useOfficeStyles();
  const p = presenceOf(employee);
  const sentence = presenceSentence(p);
  return (
    <span className={inline ? s.presenceInline : s.presenceStack}>
      <PresenceBadge presence={p} />
      {sentence !== p.word && (
        <Text size={100} className={s.muted}>
          {sentence}
        </Text>
      )}
    </span>
  );
}

const STATE_TONE: Partial<Record<AssignmentState, Tone>> = {
  QUEUED: "subtle",
  RUNNING: "brand",
  BLOCKED: "danger",
  PAUSED: "subtle",
  AWAITING_ACCEPTANCE: "important",
  COMPLETED: "success",
  CANCELLED: "subtle",
  FAILED_FINAL: "danger",
  RECOVERING: "warning",
};

export function StateBadge({ text, state }: { text: string; state?: AssignmentState }) {
  const s = useOfficeStyles();
  return (
    <Badge appearance="tint" color={(state && STATE_TONE[state]) ?? "informative"} style={{ borderRadius: "9999px", whiteSpace: "nowrap", flexShrink: 0 }}>
      <span className={s.badgeInner}>
        <span className={s.badgeDot} aria-hidden />
        <span>{text}</span>
      </span>
    </Badge>
  );
}

export function EmployeeAvatar({
  name,
  size = "md",
  employeeId,
  avatarStyle,
  executive = false,
}: {
  name: string;
  size?: "xs" | "sm" | "md" | "lg";
  employeeId?: string;
  avatarStyle?: AvatarCustomization;
  executive?: boolean;
}) {
  const px = size === "xs" ? 24 : size === "sm" ? 32 : size === "lg" ? 48 : 38;
  const resolvedStyle = avatarStyle ?? (employeeId ? readFloorPrefs().avatarStyles[employeeId] : undefined);
  return <ChibiPortraitAvatar name={name} size={px} seed={employeeId} avatarStyle={resolvedStyle} executive={executive} />;
}

export function Callout({ tone, icon, children, role }: { tone: "info" | "warn" | "danger"; icon?: ReactNode; children: ReactNode; role?: "status" }) {
  const s = useOfficeStyles();
  const toneClass = tone === "danger" ? s.calloutDanger : tone === "warn" ? s.calloutWarn : s.calloutInfo;
  return (
    <div className={mergeClasses(s.callout, toneClass)} role={role}>
      {icon && (
        <span className={s.calloutIcon} aria-hidden>
          {icon}
        </span>
      )}
      <div className={s.calloutBody}>{children}</div>
    </div>
  );
}

export function EmptyState({ icon, tone = "brand", title, body, action }: { icon?: ReactNode; tone?: IconTone; title: string; body?: string; action?: ReactNode }) {
  const s = useOfficeStyles();
  return (
    <div className={s.emptyState}>
      {icon && <IconBadge icon={icon} tone={tone} size="lg" />}
      <Text weight="semibold" size={300} style={{ textAlign: "center" }}>
        {title}
      </Text>
      {body && (
        <Text size={200} className={s.muted} style={{ maxWidth: "420px", textAlign: "center" }}>
          {body}
        </Text>
      )}
      {action}
    </div>
  );
}

export const RUN_STATE_TEXT: Record<RunState, string> = {
  requested: t("office.shared.runState.requested"),
  waiting_for_resources: t("office.shared.runState.waiting_for_resources"),
  unschedulable: t("office.shared.runState.unschedulable"),
  starting: t("office.shared.runState.starting"),
  running: t("office.shared.runState.running"),
  succeeded: t("office.shared.runState.succeeded"),
  failed: t("office.shared.runState.failed"),
  interrupted: t("office.shared.runState.interrupted"),
  cancelled: t("office.shared.runState.cancelled"),
  unknown: t("office.shared.runState.unknown"),
};

export const RUN_STATE_KEYS: Record<RunState, MessageKey> = {
  requested: "office.shared.runState.requested",
  waiting_for_resources: "office.shared.runState.waiting_for_resources",
  unschedulable: "office.shared.runState.unschedulable",
  starting: "office.shared.runState.starting",
  running: "office.shared.runState.running",
  succeeded: "office.shared.runState.succeeded",
  failed: "office.shared.runState.failed",
  interrupted: "office.shared.runState.interrupted",
  cancelled: "office.shared.runState.cancelled",
  unknown: "office.shared.runState.unknown",
};

export const when = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" }) : "—");

export const whenSeconds = (iso: string | null | undefined): string => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" }) : "—");

export const short = (hex: string | null | undefined, n = 12): string => (hex ? hex.slice(0, n) : "—");

export function humanizeActor(
  actor: string | null | undefined,
  assignments: readonly { employeeId: string; employeeName: string }[],
  tr: I18nContextValue["t"],
): { label: string; raw: string | null } {
  if (!actor) return { label: "—", raw: null };
  if (actor.startsWith("owner:")) return { label: tr("office.mission.actorOwner"), raw: actor };
  if (actor.startsWith("agent:employee:") || actor.startsWith("employee:")) {
    const empId = actor.startsWith("agent:employee:") ? actor.slice("agent:employee:".length) : actor.slice("employee:".length);
    const match = assignments.find((a) => a.employeeId === empId);
    return { label: match?.employeeName ?? empId.slice(0, 8), raw: actor };
  }
  if (actor === "system:admission") return { label: tr("office.mission.actorAdmission"), raw: actor };
  if (actor === "system:execution-worker") return { label: tr("office.mission.actorWorker"), raw: actor };
  if (actor === "system:scheduler") return { label: tr("office.mission.actorScheduler"), raw: actor };
  return { label: actor, raw: null };
}

export function humanizeWaitingOn(raw: string, tr: I18nContextValue["t"]): string {
  if (raw === "owner_review") return tr("office.mission.waitingOnReadable.owner_review");
  if (raw === "information") return tr("office.mission.waitingOnReadable.information");
  if (raw === "team") return tr("office.mission.waitingOnReadable.team");
  if (raw === "owner") return tr("office.mission.waitingOnReadable.owner");
  return raw;
}

// When the page's data was read -- or, once the live connection was open and is not now, since when it is lost and that
// it is reconnecting (the data shown may be behind until it is back) -- and, when a re-read failed, that what is shown is
// the last good read (`refreshError`): kept, never replaced by an error or by nothing.
// `say`: how a time is written, for a page that has a clock of its own.
export function AsOf({ at, refreshError = null, say = when }: { at: string | null; refreshError?: string | null; say?: (at: string) => string }) {
  const { t: tr } = useI18n();
  const s = useOfficeStyles();
  const { connected, generation, lostAt } = useAppStream();
  if (generation > 0 && !connected)
    return (
      <span className={s.asOfRow}>
        <span className={s.lostDot} aria-hidden />
        <Text size={200} className={s.warn} role="status">
          {lostAt !== null && at !== null ? tr("office.shared.connectionLostSince", { since: say(lostAt), at: say(at) }) : tr("office.shared.connectionLost")}
        </Text>
      </span>
    );
  if (refreshError !== null && at !== null)
    return (
      <span className={s.asOfRow}>
        <span className={s.lostDot} aria-hidden />
        <Text size={200} className={s.warn} role="status">
          {tr("office.shared.refreshFailed", { at: say(at), error: refreshError })}
        </Text>
      </span>
    );
  return (
    <span className={s.asOfRow}>
      <span className={s.liveDot} aria-hidden />
      <Text size={200} className={s.muted}>
        {at ? tr("office.shared.dataAsOf", { at: say(at) }) : tr("office.shared.reading")}
      </Text>
    </span>
  );
}

// A refusal as the API said it; when the record moved on since the page read it, the way to read it again.
export interface Problem {
  text: string;
  stale: boolean;
}

export const problemOf = (err: unknown, staleText = t("office.shared.staleDefault")): Problem => ({ text: isStale(err) ? staleText : errorText(err), stale: isStale(err) });

export function ProblemBar({ problem, onLoadLatest }: { problem: Problem | null; onLoadLatest?: () => void }) {
  const { t: tr } = useI18n();
  if (problem === null) return null;
  return (
    <MessageBar intent={problem.stale ? "warning" : "error"} layout="multiline">
      <MessageBarBody>{problem.text}</MessageBarBody>
      {problem.stale && onLoadLatest && (
        <MessageBarActions>
          <Button size="small" onClick={onLoadLatest}>
            {tr("office.shared.loadLatest")}
          </Button>
        </MessageBarActions>
      )}
    </MessageBar>
  );
}

// One action at a time, with its refusal kept: `run` resolves true when the action went through.
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const run = async (work: () => Promise<unknown>): Promise<boolean> => {
    setBusy(true);
    setProblem(null);
    try {
      await work();
      return true;
    } catch (err) {
      setProblem(problemOf(err));
      return false;
    } finally {
      setBusy(false);
    }
  };
  return { busy, problem, setProblem, run };
}

export function Disclosure() {
  const { t: tr } = useI18n();
  const s = useOfficeStyles();
  return (
    <MessageBar intent="warning" layout="multiline">
      <MessageBarBody>
        <span className={s.disclosure}>
          <Text weight="semibold" size={200}>
            {tr("office.shared.networkAccessTitle")}
          </Text>
          <Text size={200}>{tr("office.shared.networkDisclosure")}</Text>
        </span>
      </MessageBarBody>
    </MessageBar>
  );
}
