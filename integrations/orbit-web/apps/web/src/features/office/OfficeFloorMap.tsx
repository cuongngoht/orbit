// THE COMPANY FLOOR (0.8.2): every employee at a desk in its department's room, the CEO's in the Director's Office, and
// one figure per employee standing where the RECORDS put it -- at its desk whatever it executes or waits for, and at the
// Director's Office only while its work waits for the owner or the CEO. Every number on the floor is a count of the
// employees it shows by their operational state, never of where a figure stands. Nothing moves unless a record moved;
// the illustrated floor, a person's choice and said as one, lets available employees stroll to the Pantry and back.
// Motion is drawn outside React (one transform per figure per frame) and stops when nothing moves, when a person asks
// their system to reduce motion, pauses the animation, or cannot see the page. Each department's room says who manages
// it (or that nobody does); its menu appoints, replaces, suspends, reinstates or revokes that manager -- the company's
// authority, as Leadership changes it -- beside renaming and archiving the room.
import {
  Badge,
  Button,
  Link,
  MenuItem,
  Popover,
  PopoverSurface,
  PopoverTrigger,
  Switch,
  Text,
  makeStyles,
  mergeClasses,
  shorthands,
  tokens,
  useRestoreFocusTarget,
} from "@fluentui/react-components";
import {
  Add16Regular,
  Alert16Regular,
  ChevronDown12Regular,
  ChevronDown16Regular,
  ChevronUp16Regular,
  Clock16Regular,
  Color16Regular,
  ErrorCircle16Regular,
  Eye16Regular,
  Flash16Regular,
  Grid16Regular,
  Keyboard16Regular,
  PaintBrush16Regular,
  Pause16Regular,
  Play16Regular,
  Pulse20Regular,
  Sparkle16Regular,
  Speaker216Regular,
  SpeakerOff16Regular,
  Warning16Regular,
} from "@fluentui/react-icons";
import { RUNTIME_LABELS, concurrencyOf, type AppointmentSummary, type AuthAccount, type Department, type EmployeeCard, type ResourceSummary } from "@orbit-web/contracts";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { IconBadge, OfficeIcon } from "../../components/SectionIcons";
import { settingsHref } from "../../hooks/useHashRoute";
import { useI18n } from "../../i18n";
import { sizeText } from "../resources/format";
import { AppointmentDialog, AppointmentHolder, AppointmentMenu, type AppointmentEdit } from "./AppointmentDialogs";
import type { DepartmentEdit } from "./DepartmentDialogs";
import { DEFAULT_FLOOR_PREFS, accentForDepartment, formatElapsed, type AvatarCustomization, type FloorDensity, type FloorPrefs } from "./floorPrefs";
import { useFloorEngine, usePageVisible, useReducedMotion, type FloorLayout } from "./floorMotion";
import { LiveOfficePulseStrip, useOfficePulse } from "./LiveOfficePulse";
import {
  createWalker,
  resnapIdleWalkers,
  settleWalkers,
  stepWalkers,
  waitsAtDirector,
  walkerFrameKey,
  walkersMoving,
  type SimEmployee,
  type SimOptions,
  type WalkerState,
} from "./officeSim";
import { Callout, PresenceBadge, useOfficeStyles, when } from "./parts";
import {
  GatherNamePill,
  PixelBookshelfSvg,
  PixelChibiSvg,
  PixelDirectorDeskSvg,
  PixelEmptyDeskClusterSvg,
  PixelHuddleTableSvg,
  PixelModernDeskSvg,
  PixelPantryLoungeSvg,
  PixelPlantSvg,
  PixelQuestBubble,
  type ChibiActivity,
} from "./PixelOfficeArt";
import { deskPoseOf, needsAttention, presenceColor, presenceOf, presenceSentence, type Presence } from "./presence";
import { TeammateSpotlight } from "./TeammateSpotlight";

interface FloorGroup {
  department: Department | null;
  employees: EmployeeCard[];
}

// The Director's Office's own colour (its accent line, its tag, its jump chip): the brand's.
const DIRECTOR_ACCENT = tokens.colorBrandForeground1;
// The Pantry's: an illustration's, never a state's.
const PANTRY_ACCENT = tokens.colorPaletteGreenForeground1;

function runtimeSummaryOf(e: EmployeeCard, defaultWord: string): string {
  const runtime = RUNTIME_LABELS[e.execution.runtime];
  const model = e.execution.model?.trim();
  if (e.execution.inherit?.includes("model")) return `${runtime} · ${defaultWord}`;
  return model ? `${runtime} · ${model}` : runtime;
}

// What a figure does where it stands, from its employee's records: typing while a run executes, asking while it waits
// for the owner or the CEO, a pen spun while available, still otherwise.
function activityOf(p: Presence, atDirector: boolean): ChibiActivity {
  if (p.kind === "executing") return "typing";
  if (atDirector) return "asking";
  return p.kind === "available" ? "pen-spin" : "default";
}

interface Offset {
  dx: number;
  dy: number;
}

const SPREAD_PER_ROW = 4;

// Figures standing at one place (a visitor slot, a Pantry corner) are spread so each stays visible: in rows of four,
// each row a step up. One pass over the walkers, however many there are.
function spreadOf(walkers: readonly WalkerState[]): Map<string, Offset> {
  const groups = new Map<string, WalkerState[]>();
  for (const w of walkers) {
    if (w.walking || w.path.length > 0 || w.zone === "desk") continue;
    const group = groups.get(w.targetWp);
    if (group) group.push(w);
    else groups.set(w.targetWp, [w]);
  }
  const out = new Map<string, Offset>();
  for (const group of groups.values()) {
    if (group.length < 2) continue;
    group.forEach((w, pos) => {
      const row = Math.floor(pos / SPREAD_PER_ROW);
      const inRow = Math.min(SPREAD_PER_ROW, group.length - row * SPREAD_PER_ROW);
      const col = pos % SPREAD_PER_ROW;
      out.set(w.id, { dx: (col - (inRow - 1) / 2) * 56, dy: -row * 22 + (col % 2 === 0 ? -6 : 6) });
    });
  }
  return out;
}

const seatedAtDesk = (w: WalkerState): boolean => w.zone === "desk" && !w.walking && w.path.length === 0;

// Where a figure is drawn: its walker's place, spread among those beside it, kept inside the floor.
function transformOf(w: WalkerState, offset: Offset | undefined, width: number): string {
  const seated = seatedAtDesk(w);
  const rawX = w.x + (offset?.dx ?? 0);
  const x = !seated && width > 140 ? Math.min(width - 68, Math.max(68, rawX)) : rawX;
  const y = w.y + (offset?.dy ?? 0);
  return `translate3d(${Math.round(x)}px, ${Math.round(y)}px, 0) translate(-50%, ${seated ? "-100%" : "-94%"})`;
}

const frameKeysOf = (walkers: readonly WalkerState[]): string => walkers.map(walkerFrameKey).join("|");

// A figure re-rendered (its pose, facing, stride) at most this often while walking; its place moves every frame.
const RENDER_EVERY_MS = 120;

const useStyles = makeStyles({
  building: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    paddingTop: "14px",
    paddingRight: "16px",
    paddingBottom: "16px",
    paddingLeft: "16px",
    borderRadius: "22px",
    ...shorthands.border("1.5px", "solid", "var(--orbit-wall-outer)"),
    backgroundColor: "var(--orbit-floor-wood)",
    backgroundImage:
      "radial-gradient(circle at 20% 0%, var(--orbit-floor-sheen) 0%, transparent 52%), repeating-linear-gradient(180deg, transparent 0px, transparent 31px, var(--orbit-floor-plank) 31px, var(--orbit-floor-plank) 32px), repeating-linear-gradient(90deg, transparent 0px, transparent 95px, var(--orbit-floor-plank) 95px, var(--orbit-floor-plank) 96px)",
    boxShadow: "var(--orbit-soft-shadow)",
    minWidth: 0,
    "@media (max-width: 639px)": {
      paddingTop: "10px",
      paddingRight: "10px",
      paddingBottom: "12px",
      paddingLeft: "10px",
      borderRadius: "18px",
    },
  },
  topHud: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    flexWrap: "wrap",
    paddingTop: "7px",
    paddingRight: "12px",
    paddingBottom: "7px",
    paddingLeft: "12px",
    borderRadius: "14px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    boxShadow: "0 1px 2px rgba(28, 25, 23, 0.03)",
    minWidth: 0,
  },
  hudLeft: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  hudRight: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  liveChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    paddingTop: "2px",
    paddingRight: "8px",
    paddingBottom: "2px",
    paddingLeft: "7px",
    borderRadius: "9999px",
    fontSize: "11px",
    fontWeight: 600,
    lineHeight: 1.3,
  },
  liveChipPaused: {
    backgroundColor: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground2,
  },
  chipIllustrated: {
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground2,
  },
  srOnly: { position: "absolute", width: "1px", height: "1px", overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" },
  roomAlert: { display: "inline-flex", alignItems: "center", color: tokens.colorPaletteDarkOrangeForeground1 },
  hudPillGroup: {
    display: "inline-flex",
    alignItems: "center",
    gap: "9px",
    flexWrap: "wrap",
    paddingTop: "3px",
    paddingRight: "10px",
    paddingBottom: "3px",
    paddingLeft: "10px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground2,
  },
  capacityPill: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    paddingTop: "3px",
    paddingRight: "9px",
    paddingBottom: "3px",
    paddingLeft: "8px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground2,
    textDecorationLine: "none",
    whiteSpace: "nowrap",
    ":hover": {
      ...shorthands.borderColor(tokens.colorBrandStroke2),
      color: tokens.colorNeutralForeground1,
    },
  },
  hudStat: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    whiteSpace: "nowrap",
  },
  hudToggleOn: {
    backgroundColor: tokens.colorBrandBackground2,
    color: tokens.colorBrandForeground1,
    ...shorthands.border("1px", "solid", tokens.colorBrandStroke2),
  },
  hudAttentionOn: {
    backgroundColor: tokens.colorPaletteDarkOrangeBackground1,
    color: tokens.colorPaletteDarkOrangeForeground1,
    ...shorthands.border("1px", "solid", tokens.colorPaletteDarkOrangeBorder1),
  },
  roomJumpBar: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    overflowX: "auto",
    paddingTop: "2px",
    paddingBottom: "2px",
    minWidth: 0,
  },
  roomJumpChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    paddingTop: "4px",
    paddingRight: "10px",
    paddingBottom: "4px",
    paddingLeft: "9px",
    borderRadius: "9999px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    fontSize: "11.5px",
    fontWeight: 500,
    color: tokens.colorNeutralForeground1,
    cursor: "pointer",
    fontFamily: "inherit",
    whiteSpace: "nowrap",
    flexShrink: 0,
    transitionProperty: "border-color, background-color",
    transitionDuration: "120ms",
    ":hover": {
      ...shorthands.borderColor(tokens.colorBrandStroke2),
      backgroundColor: tokens.colorNeutralBackground1Hover,
    },
    ":focus-visible": { ...shorthands.outline("2px", "solid", tokens.colorStrokeFocus2), outlineOffset: "2px" },
  },
  huddleBanner: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "12px",
    flexWrap: "wrap",
    paddingTop: "8px",
    paddingRight: "14px",
    paddingBottom: "8px",
    paddingLeft: "14px",
    borderRadius: "14px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorBrandStroke2),
    boxShadow: "var(--orbit-floor-room-shadow)",
  },
  dot: { width: "7px", height: "7px", borderRadius: "9999px", flexShrink: 0 },
  topWing: {
    position: "relative",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1.2fr) minmax(0, 1fr)",
    alignItems: "stretch",
    gap: "12px",
    minWidth: 0,
    "@media (max-width: 760px)": { gridTemplateColumns: "1fr" },
  },
  topWingEmptyPantry: {
    gridTemplateColumns: "minmax(0, 1.35fr) minmax(0, 1fr)",
    "@media (max-width: 760px)": { gridTemplateColumns: "1fr" },
  },
  execRoom: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    height: "100%",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "14px",
    paddingLeft: "14px",
    borderRadius: "16px",
    ...shorthands.border("1.5px", "solid", "var(--orbit-wall-outer)"),
    backgroundColor: "var(--orbit-card-bg)",
    boxShadow: "var(--orbit-floor-room-shadow)",
    minWidth: 0,
  },
  roomAccentLine: {
    position: "absolute",
    top: 0,
    left: "18px",
    right: "18px",
    height: "3px",
    borderBottomLeftRadius: "9999px",
    borderBottomRightRadius: "9999px",
    opacity: 0.72,
    pointerEvents: "none",
  },
  execCarpet: {
    display: "grid",
    gridTemplateColumns: "minmax(208px, 1.25fr) minmax(136px, 1fr)",
    flexGrow: 1,
    alignItems: "stretch",
    columnGap: "12px",
    rowGap: "12px",
    paddingTop: "12px",
    paddingRight: "12px",
    paddingBottom: "12px",
    paddingLeft: "12px",
    borderRadius: "12px",
    backgroundColor: "var(--orbit-rug-exec)",
    ...shorthands.border("1px", "solid", "var(--orbit-rug-exec-border)"),
    minHeight: "108px",
    minWidth: 0,
    "@media (max-width: 600px)": { gridTemplateColumns: "1fr" },
  },
  directorRight: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
  },
  pantryCarpet: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "10px",
    paddingLeft: "14px",
    borderRadius: "12px",
    backgroundColor: "var(--orbit-rug-pantry)",
    ...shorthands.border("1px", "solid", "var(--orbit-rug-pantry-border)"),
    minHeight: "108px",
    minWidth: 0,
  },
  pantryAnchorsZone: {
    position: "relative",
    width: "100%",
    minHeight: "48px",
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "center",
    paddingTop: "14px",
  },
  visitorsCluster: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    minWidth: 0,
    minHeight: "96px",
    paddingTop: "10px",
    paddingRight: "10px",
    paddingBottom: "10px",
    paddingLeft: "10px",
    borderRadius: "10px",
    ...shorthands.border("1px", "dashed", "var(--orbit-rug-exec-border)"),
    backgroundColor: "var(--orbit-lounge-panel)",
  },
  visitorsClusterActive: {
    ...shorthands.borderColor(tokens.colorPaletteDarkOrangeBorder2),
    boxShadow: `inset 0 0 0 1px ${tokens.colorPaletteDarkOrangeBorder1}`,
  },
  visitorHeaderRow: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "6px",
    width: "100%",
  },
  visitorWaypointsRow: {
    display: "flex",
    alignItems: "flex-end",
    justifyContent: "space-around",
    width: "100%",
    flexGrow: 1,
    minHeight: "44px",
  },
  visitorZoneTag: {
    fontSize: "10px",
    fontWeight: 600,
    letterSpacing: "0.03em",
    textTransform: "uppercase",
    color: tokens.colorNeutralForeground3,
    alignSelf: "flex-start",
  },
  roomTitleBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  deptTitleBar: { marginBottom: "2px", alignItems: "flex-start" },
  roomHead: { display: "flex", alignItems: "center", flexWrap: "wrap", columnGap: "10px", rowGap: "2px", flexGrow: 1, flexBasis: 0, minWidth: "min(100%, 160px)" },
  deptHead: { display: "flex", flexDirection: "column", alignItems: "flex-start", gap: "3px", flexGrow: 1, flexBasis: 0, minWidth: "min(100%, 160px)" },
  deptNameRow: { display: "flex", alignItems: "center", gap: "8px", minWidth: 0, maxWidth: "100%", flexWrap: "nowrap" },
  deptNameText: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  deptControls: { display: "inline-flex", alignItems: "center", gap: "4px", flexShrink: 0 },
  colorDotBtn: {
    width: "22px",
    height: "22px",
    borderRadius: "9999px",
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    color: tokens.colorNeutralForeground2,
    cursor: "pointer",
    ":hover": { ...shorthands.borderColor(tokens.colorBrandStroke2), color: tokens.colorNeutralForeground1 },
    ":focus-visible": { ...shorthands.outline("2px", "solid", tokens.colorStrokeFocus2), outlineOffset: "2px" },
  },
  roomTag: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    paddingTop: "2px",
    paddingRight: "9px",
    paddingBottom: "2px",
    paddingLeft: "8px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    fontSize: tokens.fontSizeBase200,
    fontWeight: 600,
    color: tokens.colorNeutralForeground1,
  },
  doorwayBottom: {
    position: "absolute",
    bottom: "-3px",
    left: "50%",
    transform: "translateX(-50%)",
    width: "52px",
    height: "6px",
    borderRadius: "2px",
    backgroundColor: "var(--orbit-floor-wood)",
    borderLeftWidth: "2px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--orbit-wall-outer)",
    borderRightWidth: "2px",
    borderRightStyle: "solid",
    borderRightColor: "var(--orbit-wall-outer)",
    pointerEvents: "none",
  },
  doorwayTop: {
    position: "absolute",
    top: "-3px",
    left: "50%",
    transform: "translateX(-50%)",
    width: "52px",
    height: "6px",
    borderRadius: "2px",
    backgroundColor: "var(--orbit-floor-wood)",
    borderLeftWidth: "2px",
    borderLeftStyle: "solid",
    borderLeftColor: "var(--orbit-wall-outer)",
    borderRightWidth: "2px",
    borderRightStyle: "solid",
    borderRightColor: "var(--orbit-wall-outer)",
    pointerEvents: "none",
  },
  execDeskCluster: {
    display: "flex",
    alignItems: "flex-end",
    gap: "12px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  bookshelfSlot: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-end",
    paddingBottom: "4px",
    "@media (max-width: 480px)": { display: "none" },
  },
  directorSeat: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "4px",
  },
  hallway: {
    position: "relative",
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    flexWrap: "wrap",
    paddingTop: "5px",
    paddingRight: "14px",
    paddingBottom: "5px",
    paddingLeft: "14px",
    borderRadius: "12px",
    backgroundColor: "var(--orbit-hallway-bg)",
    ...shorthands.border("1px", "solid", "var(--orbit-wall-inner)"),
    fontSize: "11px",
    color: tokens.colorNeutralForeground2,
    minWidth: 0,
  },
  wayfindCluster: {
    display: "inline-flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
  },
  wayfindPill: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    paddingTop: "2px",
    paddingRight: "8px",
    paddingBottom: "2px",
    paddingLeft: "8px",
    borderRadius: "9999px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    fontSize: "10.5px",
    fontWeight: 500,
    color: tokens.colorNeutralForeground2,
  },
  anchorDot: {
    position: "relative",
    width: "2px",
    height: "2px",
    pointerEvents: "none",
  },
  departmentsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    rowGap: "18px",
    columnGap: "14px",
    minWidth: 0,
    "@media (max-width: 760px)": { gridTemplateColumns: "1fr" },
  },
  departmentsGridSingle: {
    gridTemplateColumns: "1fr",
  },
  deptRoom: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    paddingTop: "13px",
    paddingRight: "14px",
    paddingBottom: "14px",
    paddingLeft: "14px",
    borderRadius: "16px",
    ...shorthands.border("1.5px", "solid", "var(--orbit-wall-outer)"),
    backgroundColor: "var(--orbit-card-bg)",
    boxShadow: "var(--orbit-floor-room-shadow)",
    minWidth: 0,
  },
  countPill: {
    paddingTop: "1px",
    paddingRight: "8px",
    paddingBottom: "1px",
    paddingLeft: "8px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    fontSize: "11px",
  },
  emptyFloor: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "14px",
    flexWrap: "wrap",
    paddingTop: "14px",
    paddingRight: "14px",
    paddingBottom: "14px",
    paddingLeft: "14px",
    borderRadius: "12px",
    minWidth: 0,
  },
  desksGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(204px, 240px))",
    rowGap: "18px",
    columnGap: "14px",
    justifyContent: "flex-start",
    paddingTop: "14px",
    paddingRight: "14px",
    paddingBottom: "14px",
    paddingLeft: "14px",
    borderRadius: "12px",
    minWidth: 0,
    "@media (max-width: 520px)": { gridTemplateColumns: "repeat(auto-fill, minmax(168px, 1fr))" },
  },
  desksGridCompact: {
    gridTemplateColumns: "repeat(auto-fill, minmax(176px, 206px))",
    rowGap: "10px",
    columnGap: "10px",
    paddingTop: "10px",
    paddingRight: "10px",
    paddingBottom: "10px",
    paddingLeft: "10px",
  },
  deskArticle: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "10px",
    paddingRight: "11px",
    paddingBottom: "10px",
    paddingLeft: "11px",
    borderRadius: "14px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    boxShadow: "0 1px 2px rgba(28, 25, 23, 0.04), 0 4px 10px -4px rgba(28, 25, 23, 0.06)",
    transitionProperty: "border-color, box-shadow, opacity, transform",
    transitionDuration: "160ms",
    transitionTimingFunction: "cubic-bezier(0.2, 0.8, 0.2, 1)",
    minWidth: 0,
    ":hover": {
      ...shorthands.borderColor(tokens.colorNeutralStroke1Hover),
      boxShadow: "0 4px 14px -4px rgba(28, 25, 23, 0.12)",
    },
  },
  deskArticleCompact: {
    gap: "5px",
    paddingTop: "8px",
    paddingRight: "9px",
    paddingBottom: "8px",
    paddingLeft: "9px",
    borderRadius: "12px",
  },
  deskArticleDimmed: {
    opacity: 0.42,
    ":hover": { opacity: 0.92 },
  },
  deskArticleAttention: {
    ...shorthands.borderColor(tokens.colorPaletteDarkOrangeBorder2),
    boxShadow: `0 0 0 2px ${tokens.colorPaletteDarkOrangeBackground1}, 0 4px 14px -4px rgba(217, 119, 6, 0.24)`,
  },
  deskArticleSelected: {
    ...shorthands.borderColor(tokens.colorBrandStroke1),
    boxShadow: `0 0 0 2px ${tokens.colorBrandBackground2}, 0 6px 18px -6px rgba(91, 88, 212, 0.28)`,
  },
  ceoArticle: {
    width: "100%",
    minWidth: 0,
    maxWidth: "100%",
    ...shorthands.borderColor(tokens.colorBrandStroke2),
  },
  deskStatusHairline: {
    position: "absolute",
    top: 0,
    left: "16px",
    right: "16px",
    height: "2.5px",
    borderBottomLeftRadius: "9999px",
    borderBottomRightRadius: "9999px",
    opacity: 0.85,
    pointerEvents: "none",
  },
  deskStage: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    width: "100%",
    paddingTop: "4px",
    paddingRight: "6px",
    paddingBottom: "4px",
    paddingLeft: "6px",
    borderRadius: "10px",
    backgroundColor: "var(--orbit-desk-bay)",
  },
  staticAvatarBtn: {
    display: "inline-flex",
    flexDirection: "column",
    alignItems: "center",
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    ...shorthands.border("0", "none", "transparent"),
    backgroundColor: "transparent",
    cursor: "pointer",
    fontFamily: "inherit",
    color: tokens.colorNeutralForeground1,
    transitionProperty: "filter",
    transitionDuration: "140ms",
    ":hover": {
      filter: "drop-shadow(0 4px 8px rgba(0, 0, 0, 0.22))",
    },
    ":focus-visible": {
      ...shorthands.outline("2px", "solid", tokens.colorStrokeFocus2),
      outlineOffset: "2px",
      borderRadius: "8px",
    },
    ":disabled": {
      cursor: "default",
      opacity: 0.7,
    },
  },
  deskStageBtn: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "2px",
    paddingTop: "4px",
    paddingRight: "4px",
    paddingBottom: "4px",
    paddingLeft: "4px",
    borderRadius: "8px",
    backgroundColor: "transparent",
    ...shorthands.border("1px", "solid", "transparent"),
    cursor: "pointer",
    fontFamily: "inherit",
    color: tokens.colorNeutralForeground1,
    width: "100%",
    transitionProperty: "background-color, border-color",
    transitionDuration: "140ms",
    ":hover": {
      backgroundColor: tokens.colorSubtleBackgroundHover,
      ...shorthands.borderColor(tokens.colorBrandStroke2),
    },
    ":focus-visible": {
      ...shorthands.outline("2px", "solid", tokens.colorStrokeFocus2),
      outlineOffset: "2px",
    },
  },
  chairAnchorWrap: {
    position: "relative",
    width: "100%",
    height: "68px",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "flex-end",
  },
  chairAnchorCompact: {
    height: "46px",
  },
  awayNote: {
    fontSize: "10px",
    fontWeight: 500,
    color: tokens.colorNeutralForeground2,
    paddingTop: "2px",
    paddingRight: "8px",
    paddingBottom: "2px",
    paddingLeft: "8px",
    borderRadius: "9999px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    marginBottom: "6px",
  },
  deskMetaBlock: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    width: "100%",
    minWidth: 0,
  },
  deskNameRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    width: "100%",
    minWidth: 0,
  },
  deskSubtitle: {
    fontSize: "11px",
    color: tokens.colorNeutralForeground3,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
    minWidth: 0,
  },
  modelChipBtn: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    maxWidth: "100%",
    width: "fit-content",
    paddingTop: "2px",
    paddingRight: "7px",
    paddingBottom: "2px",
    paddingLeft: "6px",
    borderRadius: "9999px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    color: tokens.colorNeutralForeground2,
    fontFamily: "inherit",
    fontSize: "11px",
    fontWeight: tokens.fontWeightMedium,
    lineHeight: "1.25",
    cursor: "pointer",
    transitionProperty: "background-color, border-color, color",
    transitionDuration: "120ms",
    ":hover": {
      backgroundColor: tokens.colorBrandBackground2,
      ...shorthands.borderColor(tokens.colorBrandStroke2),
      color: tokens.colorBrandForeground1,
    },
    ":focus-visible": {
      ...shorthands.outline("2px", "solid", tokens.colorStrokeFocus2),
      outlineOffset: "1px",
    },
  },
  modelChipText: {
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    minWidth: 0,
  },
  deskActionsRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    width: "100%",
    paddingTop: "6px",
    ...shorthands.borderTop("1px", "solid", tokens.colorNeutralStroke2),
  },
  deskAssignBtn: {
    flexGrow: 1,
    minWidth: 0,
    borderRadius: "8px",
  },
  walkersLayer: {
    position: "absolute",
    top: 0,
    right: 0,
    bottom: 0,
    left: 0,
    pointerEvents: "none",
    zIndex: 12,
    overflow: "hidden",
  },
  walkerBtn: {
    position: "absolute",
    top: 0,
    left: 0,
    pointerEvents: "auto",
    display: "inline-flex",
    flexDirection: "column",
    alignItems: "center",
    gap: "2px",
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
    ...shorthands.border("0", "none", "transparent"),
    backgroundColor: "transparent",
    cursor: "pointer",
    fontFamily: "inherit",
    color: tokens.colorNeutralForeground1,
    willChange: "transform",
    transitionProperty: "filter",
    transitionDuration: "140ms",
    ":hover": {
      filter: "drop-shadow(0 4px 10px rgba(0, 0, 0, 0.24))",
    },
    ":focus-visible": {
      ...shorthands.outline("2px", "solid", tokens.colorStrokeFocus2),
      outlineOffset: "3px",
      borderRadius: "8px",
    },
  },
  empNameBtn: {
    paddingLeft: 0,
    paddingRight: 0,
    paddingTop: "1px",
    paddingBottom: "1px",
    minWidth: 0,
    minHeight: "auto",
    justifyContent: "flex-start",
    fontWeight: 600,
    fontSize: tokens.fontSizeBase200,
    textAlign: "left",
    overflow: "hidden",
    textOverflow: "ellipsis",
    whiteSpace: "nowrap",
    height: "auto",
  },
  holdingBox: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    width: "100%",
    paddingTop: "6px",
    paddingRight: "8px",
    paddingBottom: "6px",
    paddingLeft: "8px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    borderTopWidth: "1px",
    borderRightWidth: "1px",
    borderBottomWidth: "1px",
    borderLeftWidth: "3px",
    ...shorthands.borderStyle("solid"),
    borderTopColor: tokens.colorNeutralStroke2,
    borderRightColor: tokens.colorNeutralStroke2,
    borderBottomColor: tokens.colorNeutralStroke2,
    borderLeftColor: tokens.colorBrandStroke1,
    fontSize: "10.5px",
    minWidth: 0,
  },
  elapsedMeta: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    fontSize: "10px",
    color: tokens.colorNeutralForeground3,
  },
  shortcutsTable: {
    display: "grid",
    gridTemplateColumns: "auto 1fr",
    gap: "6px 12px",
    alignItems: "center",
    marginTop: "8px",
  },
  kbd: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    minWidth: "24px",
    paddingTop: "1px",
    paddingRight: "6px",
    paddingBottom: "1px",
    paddingLeft: "6px",
    borderRadius: "6px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke1),
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: "11px",
    fontWeight: 600,
  },
  muted: { color: tokens.colorNeutralForeground3 },
});

type RestoreProps = ReturnType<typeof useRestoreFocusTarget>;

function EmployeeDeskCard({
  employee: e,
  walker: w,
  measured,
  density,
  executive = false,
  atDirector = false,
  selected = false,
  dimmed = false,
  attention = false,
  inTeamSync = false,
  nowMs,
  avatarStyle,
  onAssign,
  onOpenEmployee,
  onOpenMission,
  onInspect,
  onChangeModel,
  restore,
}: {
  employee: EmployeeCard;
  walker: WalkerState | undefined;
  measured: boolean;
  density: FloorDensity;
  executive?: boolean;
  // Its work waits for the owner or the CEO (what sends its figure to the Director's Office).
  atDirector?: boolean;
  selected?: boolean;
  dimmed?: boolean;
  attention?: boolean;
  inTeamSync?: boolean;
  nowMs: number;
  avatarStyle?: AvatarCustomization;
  onAssign: (employeeId: string) => void;
  onOpenEmployee: (employeeId: string) => void;
  onOpenMission: (missionId: string) => void;
  onInspect: (employeeId: string) => void;
  onChangeModel?: (employee: EmployeeCard) => void;
  restore: RestoreProps;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const compact = density === "compact";
  const presence = presenceOf(e);
  const pose = deskPoseOf(presence);
  // Where its figure is, said beside the empty chair: on its way, at the Director's Office, or (the illustration) in the
  // Pantry. The card says what the records say whatever the figure does.
  const atDeskNow = !measured || w === undefined || seatedAtDesk(w);
  const awayReason =
    w === undefined || atDeskNow
      ? null
      : w.walking || w.path.length > 0
        ? t("office.floor.walkingInOffice")
        : w.zone === "pantry"
          ? t("office.floor.inPantryNote")
          : w.zone === "director"
            ? t("office.floor.atDirectorNote")
            : t("office.floor.inCorridor");
  const elapsed = presence.since !== null ? formatElapsed(presence.since, nowMs) : null;
  const elapsedText = elapsed === null ? null : presence.kind === "executing" ? t("office.floor.executingFor", { time: elapsed }) : t("office.floor.waitingFor", { time: elapsed });
  const occupied = presence.kind === "executing" || presence.kind === "waiting";
  const deskArt = executive ? <PixelDirectorDeskSvg /> : <PixelModernDeskSvg pose={pose} occupied={atDeskNow} penSpinning={atDeskNow && presence.kind === "available"} />;

  return (
    <article
      className={mergeClasses(
        s.deskArticle,
        compact && s.deskArticleCompact,
        executive && s.ceoArticle,
        dimmed && s.deskArticleDimmed,
        attention && !selected && s.deskArticleAttention,
        selected && s.deskArticleSelected,
      )}
      aria-label={e.name}
    >
      <span className={s.deskStatusHairline} style={{ backgroundColor: presenceColor(presence) }} aria-hidden />
      {!measured ? (
        <div className={s.deskStage}>
          <div className={mergeClasses(s.chairAnchorWrap, compact && s.chairAnchorCompact)}>
            <span data-wp={`desk-${e.id}`} style={{ position: "absolute", left: "50%", bottom: "-4px", width: 0, height: 0, pointerEvents: "none" }} aria-hidden />
            <button
              type="button"
              className={s.staticAvatarBtn}
              aria-label={t("office.floor.assignWorkTo", { name: e.name })}
              disabled={e.employment === "archived"}
              title={e.employment === "archived" ? t("office.floor.archivedTitle", { name: e.name }) : t("office.floor.assignWorkTo", { name: e.name })}
              onClick={() => onAssign(e.id)}
              {...restore}
            >
              {!compact && <PixelQuestBubble pose={pose} title={e.holding?.title ?? null} />}
              <div style={{ marginBottom: "-8px" }}>
                <PixelChibiSvg name={e.name} pose={pose} activity={activityOf(presence, atDirector)} executive={executive} avatarStyle={avatarStyle} seed={e.id} size={compact ? 30 : 38} />
              </div>
            </button>
          </div>
          <button type="button" className={s.deskStageBtn} aria-label={t("office.floor.openProfileAria", { name: e.name })} title={t("office.floor.openProfileAria", { name: e.name })} onClick={() => onOpenEmployee(e.id)}>
            {deskArt}
          </button>
        </div>
      ) : (
        <div className={s.deskStage}>
          <div className={mergeClasses(s.chairAnchorWrap, compact && s.chairAnchorCompact)}>
            <span data-wp={`desk-${e.id}`} style={{ position: "absolute", left: "50%", bottom: "0px", width: 0, height: 0, pointerEvents: "none" }} aria-hidden />
            {awayReason && (
              <span className={s.awayNote} aria-hidden>
                {awayReason}
              </span>
            )}
          </div>
          <button type="button" className={s.deskStageBtn} aria-label={t("office.floor.openProfileAria", { name: e.name })} title={t("office.floor.openProfileAria", { name: e.name })} onClick={() => onOpenEmployee(e.id)}>
            {deskArt}
          </button>
        </div>
      )}

      <div className={s.deskMetaBlock}>
        <div className={s.deskNameRow}>
          <Button className={s.empNameBtn} appearance="transparent" title={e.name} onClick={() => onOpenEmployee(e.id)}>
            {e.name}
          </Button>
          <PresenceBadge presence={presence} />
        </div>
        {occupied && (
          <Text size={100} className={o.wrap} style={{ color: presence.ownerActs ? presenceColor(presence) : undefined }}>
            {presenceSentence(presence)}
          </Text>
        )}
        {!compact && (
          <span className={s.deskSubtitle} title={e.title}>
            {e.title}
          </span>
        )}
        {onChangeModel && e.employment !== "archived" ? (
          <button
            type="button"
            className={s.modelChipBtn}
            aria-label={t("office.floor.changeModelNamed", { model: runtimeSummaryOf(e, t("office.floor.defaultModelShort")), name: e.name })}
            title={t("office.floor.changeModelFor", { name: e.name })}
            onClick={() => onChangeModel(e)}
            {...restore}
          >
            <Sparkle16Regular style={{ fontSize: "12px", flexShrink: 0 }} aria-hidden />
            <span className={s.modelChipText}>{runtimeSummaryOf(e, t("office.floor.defaultModelShort"))}</span>
            <ChevronDown12Regular style={{ flexShrink: 0, opacity: 0.75 }} aria-hidden />
          </button>
        ) : (
          !compact && (
            <span className={s.deskSubtitle} title={runtimeSummaryOf(e, t("office.floor.defaultModelShort"))}>
              {runtimeSummaryOf(e, t("office.floor.defaultModelShort"))}
            </span>
          )
        )}
      </div>

      {inTeamSync && (
        <Badge appearance="tint" color="informative" size="small" style={{ width: "fit-content", borderRadius: "9999px" }}>
          {t("office.floor.teamSyncBadge")}
        </Badge>
      )}

      {e.kind === "assistant" && (
        <Text size={100} className={mergeClasses(s.muted, o.wrap)}>
          {t("office.floor.temporaryAssistant", { until: e.expiresAt ? t("office.floor.until", { when: when(e.expiresAt) }) : "" })}
        </Text>
      )}

      {e.holding && (
        <div className={s.holdingBox}>
          <Text size={100} className={o.wrap}>
            <Link as="button" onClick={() => onOpenMission(e.holding?.missionId ?? "")}>
              {e.holding.title}
            </Link>
          </Text>
          {(elapsedText || e.queued > 0) && (
            <span className={s.elapsedMeta}>
              {elapsedText && (
                <>
                  <Clock16Regular style={{ fontSize: "11px" }} aria-hidden />
                  <span>{elapsedText}</span>
                </>
              )}
              {elapsedText && e.queued > 0 && <span aria-hidden>·</span>}
              {e.queued > 0 && <span>{t("office.floor.queuedBehind", { count: e.queued })}</span>}
            </span>
          )}
        </div>
      )}
      {!e.holding && e.queued > 0 && (
        <Text size={100} className={s.muted}>
          {t("office.floor.queuedBehind", { count: e.queued })}
        </Text>
      )}
      {e.notReadyReason && (
        <Callout tone="danger" icon={<ErrorCircle16Regular />}>
          {t("office.floor.notReady", { reason: e.notReadyReason })}
        </Callout>
      )}
      {e.connectionWarning && (
        <Callout tone="warn" icon={<Warning16Regular />}>
          {t("office.floor.connectionWarn", { reason: e.connectionWarning })}
        </Callout>
      )}

      {measured && (
        <div className={s.deskActionsRow}>
          {e.employment !== "archived" && (
            <Button size="small" appearance="outline" className={s.deskAssignBtn} aria-label={t("office.floor.assignWorkTo", { name: e.name })} onClick={() => onAssign(e.id)} {...restore}>
              {t("office.overview.assignWork")}
            </Button>
          )}
          <Button
            size="small"
            appearance={selected ? "primary" : "subtle"}
            icon={<Eye16Regular />}
            aria-label={t("office.floor.inspectAria", { name: e.name })}
            aria-pressed={selected}
            title={t("office.floor.inspectAria", { name: e.name })}
            onClick={() => onInspect(e.id)}
          />
        </div>
      )}
    </article>
  );
}

// How many of the employees a floor shows are in each operational state: what the HUD says, and what it announces.
interface ShownCounts {
  shown: number;
  executing: number;
  waiting: number;
  available: number;
  notReady: number;
}

function shownCountsOf(employees: readonly EmployeeCard[]): ShownCounts {
  const out: ShownCounts = { shown: employees.length, executing: 0, waiting: 0, available: 0, notReady: 0 };
  for (const e of employees) {
    const kind = presenceOf(e).kind;
    if (kind === "executing") out.executing++;
    else if (kind === "waiting") out.waiting++;
    else if (kind === "available") out.available++;
    else out.notReady++;
  }
  return out;
}

export function OfficeFloorMap({
  groups,
  departments = [],
  ceo = null,
  ceoEmployee = null,
  filter,
  filtered = false,
  account,
  asOf,
  inboxCount = 0,
  canHire = false,
  resourceSummary = null,
  prefs = DEFAULT_FLOOR_PREFS,
  onToggleAnimation,
  onToggleIllustrative,
  onToggleShortcuts,
  onToggleAnnounce,
  onToggleDensity,
  onToggleSound,
  onTogglePulse,
  onToggleRoomCollapsed,
  onCycleDeptAccent,
  onSetAvatarStyle,
  onAssign,
  onOpenEmployee,
  onOpenMission,
  onEditDepartment,
  onAppointment,
  onRecruit = null,
  onHireCeo = null,
  onHireInDepartment = null,
  onOpenReview = null,
  onChangeModel = null,
  onRosterChanged,
}: {
  groups: FloorGroup[];
  departments?: Department[];
  ceo?: AppointmentSummary | null;
  ceoEmployee?: EmployeeCard | null;
  filter: string;
  filtered?: boolean;
  account: AuthAccount | null;
  // When the records the floor shows were read (the pulse compares a change only with an earlier read).
  asOf: string;
  // The owner's open decisions, company-wide (reviews, answers and other blockers; never a notice).
  inboxCount?: number;
  canHire?: boolean;
  resourceSummary?: ResourceSummary | null;
  prefs?: FloorPrefs;
  onToggleAnimation?: () => void;
  onToggleIllustrative?: () => void;
  onToggleShortcuts?: () => void;
  onToggleAnnounce?: () => void;
  onToggleDensity?: () => void;
  onToggleSound?: () => void;
  onTogglePulse?: () => void;
  onToggleRoomCollapsed?: (deptKey: string) => void;
  onCycleDeptAccent?: (deptId: string, label: string) => void;
  onSetAvatarStyle?: (employeeId: string, style: AvatarCustomization | null) => void;
  onAssign: (employeeId: string) => void;
  onOpenEmployee: (employeeId: string) => void;
  onOpenMission: (missionId: string) => void;
  onEditDepartment: (edit: DepartmentEdit) => void;
  onAppointment?: (edit: AppointmentEdit) => void;
  onRecruit?: ((departmentId: string) => void) | null;
  onHireCeo?: (() => void) | null;
  onHireInDepartment?: ((departmentId: string) => void) | null;
  onOpenReview?: ((missionId: string | null) => void) | null;
  onChangeModel?: ((employee: EmployeeCard) => void) | null;
  onRosterChanged?: () => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const restore = useRestoreFocusTarget();
  const engine = useFloorEngine();
  const reducedMotion = useReducedMotion();
  const visible = usePageVisible();
  const [appointing, setAppointing] = useState<AppointmentEdit | null>(null);
  const pickAppointment = onAppointment ?? setAppointing;
  const buildingRef = useRef<HTMLDivElement>(null);
  // The walkers as they are this frame (the truth the loop moves), the layout they move on, and each figure's element.
  const walkersRef = useRef<WalkerState[]>([]);
  const layoutRef = useRef<FloorLayout | null>(null);
  const figuresRef = useRef(new Map<string, HTMLElement>());
  const [measured, setMeasured] = useState(false);
  const [buildingWidth, setBuildingWidth] = useState(0);
  // The walkers as last rendered: which figures exist and how each looks. Its place is written every frame outside React.
  const [walkers, setWalkers] = useState<WalkerState[]>([]);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const [inspectedId, setInspectedId] = useState<string | null>(null);
  const [attentionOnly, setAttentionOnly] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const ceoId = ceoEmployee?.id ?? ceo?.employeeId ?? null;
  const options: SimOptions = useMemo(() => ({ illustrative: prefs.illustrative, ceoId }), [prefs.illustrative, ceoId]);
  // The floor animates only while it is laid out, a person can see it, and neither they nor their system asked it not to.
  const animate = measured && visible && !reducedMotion && !prefs.animationPaused;

  const simItems: SimEmployee[] = useMemo(() => {
    let slot = 0;
    const out: SimEmployee[] = [];
    if (ceoEmployee !== null) out.push({ employee: ceoEmployee, deptKey: "director", visitorSlot: 0 });
    for (const g of groups) {
      const deptKey = g.department?.id ?? "unassigned";
      if (prefs.collapsedRooms[deptKey]) continue;
      for (const e of g.employees) {
        if (ceoEmployee !== null && e.id === ceoEmployee.id) continue;
        out.push({ employee: e, deptKey, visitorSlot: waitsAtDirector(e, ceoId) ? slot++ : 0 });
      }
    }
    return out;
  }, [groups, ceoEmployee, ceoId, prefs.collapsedRooms]);

  const allEmployees = useMemo(() => {
    const out: EmployeeCard[] = [];
    if (ceoEmployee !== null) out.push(ceoEmployee);
    for (const g of groups) {
      for (const e of g.employees) {
        if (ceoEmployee !== null && e.id === ceoEmployee.id) continue;
        out.push(e);
      }
    }
    return out;
  }, [groups, ceoEmployee]);
  const employeeById = useMemo(() => new Map(allEmployees.map((e) => [e.id, e])), [allEmployees]);

  const pulseEvents = useOfficePulse(allEmployees, asOf, prefs.soundEnabled);

  // Elapsed times ("Executing for 5m") are read again every 30 s while anybody executes or waits.
  const hasSince = allEmployees.some((e) => presenceOf(e).since !== null);
  useEffect(() => {
    if (!hasSince) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => window.clearInterval(timer);
  }, [hasSince]);

  // What the loop and the measurement read between renders.
  const simItemsRef = useRef(simItems);
  const optionsRef = useRef(options);
  const animateRef = useRef(animate);
  // The figure held still while the pointer is on it or its preview is open.
  const heldId = inspectedId ?? hoveredId;
  const pausedWalkerIdRef = useRef<string | null>(null);
  useEffect(() => {
    simItemsRef.current = simItems;
    optionsRef.current = options;
    animateRef.current = animate;
    pausedWalkerIdRef.current = heldId;
  }, [simItems, options, animate, heldId]);

  // Each figure's place, written to its element: every frame while the floor moves, never through a render.
  const paint = useCallback(() => {
    const width = layoutRef.current?.width ?? 0;
    const spread = spreadOf(walkersRef.current);
    for (const w of walkersRef.current) {
      const el = figuresRef.current.get(w.id);
      if (el) el.style.transform = transformOf(w, spread.get(w.id), width);
    }
  }, []);

  // The floor's layout, measured when it is drawn, resized, or shows other employees; every walker is then placed where
  // the records put it -- at once, unless the floor animates, when a walker whose place moved walks there.
  useEffect(() => {
    const root = buildingRef.current;
    if (!root) return;
    const place = () => {
      const layout = engine.measure(root);
      layoutRef.current = layout;
      if (layout === null) {
        setMeasured(false);
        return;
      }
      const items = simItemsRef.current;
      const wps = layout.waypoints;
      const prev = walkersRef.current;
      walkersRef.current =
        prev.length === 0
          ? items.map((item) => createWalker(item, wps, optionsRef.current))
          : animateRef.current
            ? resnapIdleWalkers(stepWalkers(prev, items, wps, 0, pausedWalkerIdRef.current, optionsRef.current), wps)
            : settleWalkers(prev, items, wps, optionsRef.current);
      setWalkers(walkersRef.current);
      setBuildingWidth(layout.width);
      setMeasured(true);
    };
    place();
    const observer = typeof ResizeObserver !== "undefined" ? new ResizeObserver(() => place()) : null;
    observer?.observe(root);
    return () => observer?.disconnect();
  }, [engine, simItems, options, prefs.density]);

  // When the floor stops animating (paused, reduced motion, a hidden page), every walker stands where it is going.
  useEffect(() => {
    if (animate) return;
    const settle = () => {
      const layout = layoutRef.current;
      if (layout === null || walkersRef.current.length === 0) return;
      walkersRef.current = settleWalkers(walkersRef.current, simItemsRef.current, layout.waypoints, optionsRef.current);
      setWalkers(walkersRef.current);
    };
    settle();
  }, [animate, simItems, options]);

  // The motion: one frame at a time while a walker has somewhere to go -- and none at all otherwise; a figure held still
  // has nowhere to go until it is let go, which starts the frames again. A figure's place is written each frame; the
  // floor is re-rendered only when a figure's look changes (a stride, a turn, an arrival), at most every
  // RENDER_EVERY_MS, and once more when everything has arrived.
  useEffect(() => {
    if (!animate || !walkersMoving(walkersRef.current, simItemsRef.current, optionsRef.current, heldId)) return;
    let handle = 0;
    let last = engine.now();
    let lastRender = last;
    let renderedKeys = frameKeysOf(walkersRef.current);
    const render = (now: number) => {
      renderedKeys = frameKeysOf(walkersRef.current);
      lastRender = now;
      setWalkers(walkersRef.current);
    };
    const tick = (now: number) => {
      const layout = layoutRef.current;
      if (layout === null) return;
      const dtMs = Math.min(64, Math.max(0, now - last));
      last = now;
      walkersRef.current = stepWalkers(walkersRef.current, simItemsRef.current, layout.waypoints, dtMs, pausedWalkerIdRef.current, optionsRef.current);
      paint();
      const moving = walkersMoving(walkersRef.current, simItemsRef.current, optionsRef.current, heldId);
      const changed = frameKeysOf(walkersRef.current) !== renderedKeys;
      if (changed && (!moving || now - lastRender >= RENDER_EVERY_MS)) render(now);
      handle = moving ? engine.requestFrame(tick) : 0;
    };
    handle = engine.requestFrame(tick);
    return () => {
      if (handle !== 0) engine.cancelFrame(handle);
    };
  }, [animate, engine, paint, simItems, options, heldId]);

  // The preview's keys belong to the floor: Escape closes it and the arrows cycle teammates while focus is on the floor
  // (never while typing, and never anywhere else on the page).
  useEffect(() => {
    const root = buildingRef.current;
    if (!root || inspectedId === null) return;
    const onKey = (ev: KeyboardEvent) => {
      if (ev.key === "Escape") {
        setInspectedId(null);
        return;
      }
      const target = ev.target as HTMLElement | null;
      const tag = target?.tagName;
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || target?.isContentEditable) return;
      if ((ev.key === "ArrowLeft" || ev.key === "ArrowRight") && allEmployees.length > 1) {
        ev.preventDefault();
        const curIdx = allEmployees.findIndex((e) => e.id === inspectedId);
        if (curIdx === -1) return;
        const step = ev.key === "ArrowRight" ? 1 : -1;
        const next = allEmployees[(curIdx + step + allEmployees.length) % allEmployees.length];
        if (next) setInspectedId(next.id);
      }
    };
    root.addEventListener("keydown", onKey);
    return () => root.removeEventListener("keydown", onKey);
  }, [inspectedId, allEmployees]);

  const directorName = account?.displayName?.trim() || t("office.floor.directorFallback");
  const counts = shownCountsOf(allEmployees);
  const summary = t("office.floor.summary", { shown: counts.shown, executing: counts.executing, waiting: counts.waiting, available: counts.available, notReady: counts.notReady });
  // Waiting for the owner or the CEO: the employees the Director's Office stands for (the CEO waits at its own desk).
  const atDirectorCount = allEmployees.filter((e) => e.id !== ceoId && waitsAtDirector(e, ceoId)).length;
  const attentionCount = allEmployees.filter(needsAttention).length;
  const spread = spreadOf(walkers);

  // Teammates holding parts of one mission: a delegation the records show, never a guess from a waiting word.
  const activeHuddles = useMemo(() => {
    const byMission = new Map<string, { missionId: string; title: string; members: EmployeeCard[] }>();
    for (const e of allEmployees) {
      if (!e.holding) continue;
      const cur = byMission.get(e.holding.missionId) ?? { missionId: e.holding.missionId, title: e.holding.title, members: [] };
      cur.members.push(e);
      byMission.set(e.holding.missionId, cur);
    }
    return [...byMission.values()].filter((h) => h.members.length >= 2);
  }, [allEmployees]);

  const teamSyncIds = useMemo(() => {
    const ids = new Set<string>();
    for (const h of activeHuddles) for (const m of h.members) ids.add(m.id);
    return ids;
  }, [activeHuddles]);

  const walkerById = new Map(walkers.map((w) => [w.id, w]));
  const inspectedEmployee = inspectedId !== null ? (employeeById.get(inspectedId) ?? null) : null;
  const inspectedIsCeo = inspectedEmployee !== null && (inspectedEmployee.id === ceoId || inspectedEmployee.role === "ceo");
  const inspectedDept =
    inspectedEmployee === null
      ? ""
      : inspectedIsCeo
        ? t("office.floor.directorsOffice")
        : (groups.find((g) => g.department?.id === inspectedEmployee.departmentId)?.department?.name ?? t("office.overview.unassigned"));
  const inspectedIsManager =
    inspectedEmployee !== null && (inspectedEmployee.role === "manager" || groups.some((g) => g.department?.manager?.employeeId === inspectedEmployee.id));

  const toggleInspect = (employeeId: string) => setInspectedId((cur) => (cur === employeeId ? null : employeeId));
  const cycleInspect = (dir: -1 | 1) => {
    if (inspectedId === null || allEmployees.length < 2) return;
    const idx = allEmployees.findIndex((e) => e.id === inspectedId);
    if (idx === -1) return;
    const next = allEmployees[(idx + dir + allEmployees.length) % allEmployees.length];
    if (next) setInspectedId(next.id);
  };

  const scrollToRoom = (roomId: string) => {
    const el = buildingRef.current?.querySelector<HTMLElement>(`[data-room-id="${roomId}"]`);
    el?.scrollIntoView({ behavior: reducedMotion ? "auto" : "smooth", block: "nearest" });
  };

  const allDepts = departments.length > 0 ? departments : groups.map((g) => g.department).filter((d): d is Department => d !== null);
  const still = prefs.animationPaused || reducedMotion;
  // What holds the account's slots, counted as admission counts it: attempts and CEO Chat answers alike.
  const slots = resourceSummary === null ? null : concurrencyOf(resourceSummary);
  const capacityTight = resourceSummary !== null && slots !== null && (slots.waiting > 0 || slots.running >= resourceSummary.budget.maxConcurrent);
  // The pill's own words, said first in its name too, so a voice user can say what they see (WCAG 2.5.3).
  const capacityText =
    resourceSummary === null || slots === null
      ? ""
      : t("office.floor.capacityPill", {
          running: slots.running,
          max: resourceSummary.budget.maxConcurrent,
          memUsed: sizeText(resourceSummary.reserved.memoryMiB),
          memTotal: sizeText(resourceSummary.budget.memoryMiB),
        }) + (slots.waiting > 0 ? t("office.floor.capacityWaiting", { count: slots.waiting }) : "");

  return (
    <div ref={buildingRef} className={mergeClasses(s.building, (prefs.animationPaused || !prefs.illustrative) && "orbit-floor-still")}>
      {/* The floor's head: what it shows, by state, and how it is drawn */}
      <div className={s.topHud}>
        <div className={s.hudLeft}>
          <IconBadge icon={<OfficeIcon size={15} active />} tone="brand" size="sm" />
          <Text weight="semibold" size={300}>
            {t("office.floor.companyFloor")}
          </Text>
          <span className={s.hudPillGroup}>
            {/* The summary a screen reader reads here, and hears politely when it changes (a person can turn that off) */}
            <span className={s.srOnly} role="status" aria-live={prefs.announce ? "polite" : "off"}>
              {summary}
            </span>
            <span className={s.hudStat} aria-hidden>
              {t("office.floor.shownLabel", { count: counts.shown })}
            </span>
            <span className={s.hudStat} aria-hidden>
              <span className={s.dot} style={{ backgroundColor: tokens.colorBrandForeground1 }} />
              {t("office.floor.executingCount", { count: counts.executing })}
            </span>
            <span className={s.hudStat} aria-hidden>
              <span className={s.dot} style={{ backgroundColor: tokens.colorPaletteDarkOrangeForeground1 }} />
              {t("office.floor.waitingCount", { count: counts.waiting })}
            </span>
            <span className={s.hudStat} aria-hidden>
              <span className={s.dot} style={{ backgroundColor: tokens.colorPaletteGreenForeground1 }} />
              {t("office.floor.availableCount", { count: counts.available })}
            </span>
            {counts.notReady > 0 && (
              <span className={s.hudStat} aria-hidden>
                <span className={s.dot} style={{ backgroundColor: tokens.colorPaletteRedForeground1 }} />
                {t("office.floor.notReadyCount", { count: counts.notReady })}
              </span>
            )}
          </span>
          {prefs.illustrative && (
            <span className={mergeClasses(s.liveChip, s.chipIllustrated)} title={t("office.floor.illustratedTitle")}>
              <PaintBrush16Regular style={{ fontSize: "12px" }} aria-hidden />
              <span>{t("office.floor.illustratedChip")}</span>
            </span>
          )}
          {measured && still && (
            <span className={mergeClasses(s.liveChip, s.liveChipPaused)}>
              <span>{prefs.animationPaused ? t("office.floor.motionPaused") : t("office.floor.motionReduced")}</span>
            </span>
          )}
          {resourceSummary && (
            <a href={settingsHref("compute")} className={s.capacityPill} aria-label={t("office.floor.capacityAriaNamed", { summary: capacityText })} title={t("office.floor.capacityAria")}>
              <span className={s.dot} style={{ backgroundColor: capacityTight ? tokens.colorPaletteDarkOrangeForeground1 : tokens.colorPaletteGreenForeground1 }} aria-hidden />
              <span>{capacityText}</span>
            </a>
          )}
        </div>
        <div className={s.hudRight}>
          <Button
            size="small"
            appearance="subtle"
            className={mergeClasses(attentionOnly && s.hudAttentionOn)}
            icon={<Alert16Regular />}
            aria-pressed={attentionOnly}
            title={t("office.floor.attentionFilter")}
            onClick={() => setAttentionOnly((v) => !v)}
          >
            {attentionCount > 0 ? t("office.floor.attentionCount", { count: attentionCount }) : t("office.floor.attentionFilter")}
          </Button>
          {onToggleDensity && (
            <Button
              size="small"
              appearance="subtle"
              className={mergeClasses(prefs.density === "compact" && s.hudToggleOn)}
              icon={<Grid16Regular />}
              aria-pressed={prefs.density === "compact"}
              title={prefs.density === "compact" ? t("office.floor.densityCozy") : t("office.floor.densityCompact")}
              aria-label={prefs.density === "compact" ? t("office.floor.densityCozy") : t("office.floor.densityCompact")}
              onClick={onToggleDensity}
            />
          )}
          {onTogglePulse && (
            <Button
              size="small"
              appearance="subtle"
              className={mergeClasses(prefs.pulseOpen && s.hudToggleOn)}
              icon={<Pulse20Regular />}
              aria-pressed={prefs.pulseOpen}
              title={t("office.floor.pulseTitle")}
              aria-label={t("office.floor.pulseTitle")}
              onClick={onTogglePulse}
            />
          )}
          {onToggleSound && (
            <Button
              size="small"
              appearance="subtle"
              className={mergeClasses(prefs.soundEnabled && s.hudToggleOn)}
              icon={prefs.soundEnabled ? <Speaker216Regular /> : <SpeakerOff16Regular />}
              aria-pressed={prefs.soundEnabled}
              title={prefs.soundEnabled ? t("office.floor.soundOn") : t("office.floor.soundOff")}
              aria-label={prefs.soundEnabled ? t("office.floor.soundOn") : t("office.floor.soundOff")}
              onClick={onToggleSound}
            />
          )}
          {onToggleIllustrative && (
            <Button
              size="small"
              appearance="subtle"
              className={mergeClasses(prefs.illustrative && s.hudToggleOn)}
              icon={<PaintBrush16Regular />}
              aria-pressed={prefs.illustrative}
              title={t("office.floor.illustratedTitle")}
              aria-label={t("office.floor.illustratedToggle")}
              onClick={onToggleIllustrative}
            />
          )}
          {onToggleAnimation && !reducedMotion && (
            <Button
              size="small"
              appearance="subtle"
              icon={prefs.animationPaused ? <Play16Regular /> : <Pause16Regular />}
              title={t("office.floor.pauseMotionTitle")}
              onClick={onToggleAnimation}
            >
              {prefs.animationPaused ? t("office.floor.resumeMotion") : t("office.floor.pauseMotion")}
            </Button>
          )}
          <Popover positioning="below-end">
            <PopoverTrigger disableButtonEnhancement>
              <Button size="small" appearance="subtle" icon={<Keyboard16Regular />} aria-label={t("office.floor.shortcutsAria")} title={t("office.floor.shortcutsAria")} />
            </PopoverTrigger>
            <PopoverSurface aria-label={t("office.floor.shortcutsTitle")}>
              <Text weight="semibold" size={200}>
                {t("office.floor.shortcutsTitle")}
              </Text>
              {onToggleShortcuts && <Switch checked={prefs.shortcuts} label={t("office.floor.shortcutsSwitch")} onChange={onToggleShortcuts} />}
              {onToggleAnnounce && <Switch checked={prefs.announce} label={t("office.floor.announceSwitch")} onChange={onToggleAnnounce} />}
              <div className={s.shortcutsTable}>
                <span className={s.kbd}>/</span>
                <Text size={200}>{t("office.floor.shortcutSearch")}</Text>
                <span className={s.kbd}>V</span>
                <Text size={200}>{t("office.floor.shortcutView")}</Text>
                <span className={s.kbd}>C</span>
                <Text size={200}>{t("office.floor.shortcutDensity")}</Text>
                <span className={s.kbd}>Space</span>
                <Text size={200}>{t("office.floor.shortcutPause")}</Text>
                <span className={s.kbd}>A</span>
                <Text size={200}>{t("office.floor.shortcutAssign")}</Text>
                <span className={s.kbd}>← / →</span>
                <Text size={200}>{t("office.floor.shortcutCycle")}</Text>
                <span className={s.kbd}>Esc</span>
                <Text size={200}>{t("office.floor.shortcutClose")}</Text>
              </div>
              {!prefs.shortcuts && (
                <Text size={100} className={s.muted}>
                  {t("office.floor.shortcutsOffNote")}
                </Text>
              )}
            </PopoverSurface>
          </Popover>
        </div>
      </div>

      {/* Optional Live Office Pulse Ribbon */}
      {prefs.pulseOpen && <LiveOfficePulseStrip events={pulseEvents} onSelectEmployee={(empId) => setInspectedId(empId)} onOpenMission={onOpenMission} />}

      {/* Room Jump Bar when multiple department rooms exist */}
      {groups.length >= 2 && (
        <nav className={mergeClasses(s.roomJumpBar, "orbit-hscroll")} aria-label={t("office.floor.roomJumpAria")}>
          <button type="button" className={s.roomJumpChip} onClick={() => scrollToRoom("director")}>
            <span className={s.dot} style={{ backgroundColor: DIRECTOR_ACCENT }} aria-hidden />
            <span>{t("office.floor.directorsOffice")}</span>
          </button>
          {groups.map((g) => {
            const key = g.department?.id ?? "unassigned";
            const name = g.department?.name ?? t("office.overview.unassigned");
            const accent = accentForDepartment(g.department?.id ?? null, name, prefs);
            const alerts = g.employees.filter(needsAttention).length;
            return (
              <button key={key} type="button" className={s.roomJumpChip} onClick={() => scrollToRoom(key)}>
                <span className={s.dot} style={{ backgroundColor: accent.dot }} aria-hidden />
                <span>{name}</span>
                <Text size={100} className={s.muted}>
                  {g.employees.length}
                </Text>
                {alerts > 0 && (
                  <span className={s.roomAlert}>
                    <Alert16Regular style={{ fontSize: "11px" }} aria-hidden />
                    <span className={s.srOnly}>{t("office.floor.roomNeedsAttention", { count: alerts })}</span>
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      )}

      {/* Teammates holding parts of one mission */}
      {activeHuddles.length > 0 && (
        <div className={s.huddleBanner} role="region" aria-label={t("office.floor.teamHuddleTitle")}>
          <div className={o.row} style={{ gap: "10px" }}>
            <PixelHuddleTableSvg />
            <div className={o.stack} style={{ gap: "2px" }}>
              <Text weight="semibold" size={200}>
                {t("office.floor.teamHuddleTitle")}
              </Text>
              {activeHuddles.map((h) => (
                <Text key={h.missionId} size={200} className={s.muted}>
                  <Link as="button" onClick={() => onOpenMission(h.missionId)}>
                    {t("office.floor.teamHuddleSync", { count: h.members.length, title: h.title })}
                  </Link>
                  {" · "}
                  {h.members.map((m) => m.name).join(", ")}
                </Text>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Top Wing: Director's Office (left) & Pantry & Lounge (right) */}
      <div className={mergeClasses(s.topWing, !prefs.illustrative && s.topWingEmptyPantry)}>
        <span data-wp="hall-aisle" style={{ position: "absolute", left: "50%", top: 0, width: 0, height: 0, pointerEvents: "none" }} aria-hidden />

        <section className={s.execRoom} data-room-id="director" aria-label={t("office.floor.directorsOffice")}>
          <span className={s.roomAccentLine} style={{ backgroundColor: DIRECTOR_ACCENT }} aria-hidden />
          <div className={mergeClasses(s.roomTitleBar, s.deptTitleBar)}>
            <div className={s.roomHead}>
              <span className={s.roomTag}>
                <span className={s.dot} style={{ backgroundColor: DIRECTOR_ACCENT }} aria-hidden />
                <Text as="h3" weight="semibold" size={200} className={mergeClasses(o.wrap, o.headingReset)}>
                  {t("office.floor.directorsOffice")}
                </Text>
              </span>
              {ceo ? (
                <AppointmentHolder who={ceo} prefix={`${t("office.leadership.ceo")}: `} onOpen={onOpenEmployee} />
              ) : (
                <Text size={200} className={s.muted}>
                  {t("office.floor.noCeo")}
                </Text>
              )}
            </div>
            <div className={s.directorRight}>
              <Text size={100} className={s.muted}>
                {atDirectorCount > 0 ? t("office.floor.askingOpinion", { count: atDirectorCount }) : t("office.floor.askOpinionReview")}
              </Text>
              {ceo === null && canHire && onHireCeo && (
                <Button className={o.touch} size="small" appearance="outline" icon={<Add16Regular />} onClick={onHireCeo}>
                  {t("office.floor.hireCeo")}
                </Button>
              )}
              <AppointmentMenu slot={{ role: "ceo", incumbent: ceo }} label={t("office.floor.actionsForDirector")} onPick={pickAppointment} />
            </div>
          </div>
          <div className={s.execCarpet}>
            <div className={s.execDeskCluster}>
              {ceoEmployee !== null ? (
                <EmployeeDeskCard
                  employee={ceoEmployee}
                  walker={walkerById.get(ceoEmployee.id)}
                  measured={measured}
                  density={prefs.density}
                  executive
                  atDirector={waitsAtDirector(ceoEmployee, ceoId)}
                  selected={inspectedId === ceoEmployee.id}
                  dimmed={attentionOnly && !needsAttention(ceoEmployee)}
                  attention={attentionOnly && needsAttention(ceoEmployee)}
                  inTeamSync={teamSyncIds.has(ceoEmployee.id)}
                  nowMs={nowMs}
                  avatarStyle={prefs.avatarStyles[ceoEmployee.id]}
                  onAssign={onAssign}
                  onOpenEmployee={onOpenEmployee}
                  onOpenMission={onOpenMission}
                  onInspect={toggleInspect}
                  onChangeModel={onChangeModel ?? undefined}
                  restore={restore}
                />
              ) : ceo !== null ? (
                <div className={s.directorSeat}>
                  <PixelDirectorDeskSvg />
                  <Text size={100} className={s.muted}>
                    {t("office.floor.ceoFilteredOut", { name: ceo.name })}
                  </Text>
                </div>
              ) : (
                <div className={s.directorSeat}>
                  <div style={{ marginBottom: "-10px" }} aria-hidden>
                    <PixelChibiSvg name={directorName} pose="ready" activity="director" size={38} />
                  </div>
                  <PixelDirectorDeskSvg />
                  <GatherNamePill name={directorName} dotColor={DIRECTOR_ACCENT} suffix={t("office.floor.directorSuffix")} />
                </div>
              )}
            </div>
            <div className={mergeClasses(s.visitorsCluster, inboxCount > 0 && s.visitorsClusterActive)}>
              <div className={s.visitorHeaderRow}>
                <span className={s.visitorZoneTag} aria-hidden>
                  {t("office.floor.visitorZoneLabel")}
                </span>
                <div className={s.bookshelfSlot} aria-hidden>
                  <PixelBookshelfSvg />
                </div>
              </div>
              <div className={s.visitorWaypointsRow}>
                <span data-wp="director-visitor-0" style={{ position: "relative", width: "2px", height: "44px" }} aria-hidden />
                <span data-wp="director-visitor-1" style={{ position: "relative", width: "2px", height: "44px" }} aria-hidden />
              </div>
              {inboxCount > 0 && onOpenReview ? (
                <Button size="small" appearance="primary" icon={<Flash16Regular />} onClick={() => onOpenReview(null)}>
                  {t("office.floor.reviewNowCount", { count: inboxCount })}
                </Button>
              ) : (
                atDirectorCount === 0 && (
                  <Text size={100} className={s.muted} style={{ textAlign: "center" }}>
                    {t("office.floor.directorEmptyNote")}
                  </Text>
                )
              )}
            </div>
          </div>
          <span className={s.doorwayBottom} data-wp="director-door" aria-hidden />
        </section>

        <section className={s.execRoom} aria-label={t("office.floor.pantryTitle")}>
          <span className={s.roomAccentLine} style={{ backgroundColor: PANTRY_ACCENT }} aria-hidden />
          <div className={s.roomTitleBar}>
            <span className={s.roomTag}>
              <span className={s.dot} style={{ backgroundColor: PANTRY_ACCENT }} aria-hidden />
              <Text as="h3" weight="semibold" size={200} className={mergeClasses(o.wrap, o.headingReset)}>
                {t("office.floor.pantryTitle")}
              </Text>
            </span>
            <Text size={100} className={s.muted}>
              {t("office.floor.coffeeBreakArea")}
            </Text>
          </div>
          <div className={s.pantryCarpet}>
            <PixelPantryLoungeSvg />
            <div className={s.pantryAnchorsZone}>
              <span data-wp="pantry-coffee" style={{ position: "absolute", left: "26%", bottom: "10px", width: 0, height: 0 }} aria-hidden />
              <span data-wp="pantry-sofa" style={{ position: "absolute", left: "52%", bottom: "8px", width: 0, height: 0 }} aria-hidden />
              <span data-wp="pantry-pingpong" style={{ position: "absolute", left: "78%", bottom: "10px", width: 0, height: 0 }} aria-hidden />
              <Text size={100} className={s.muted} style={{ textAlign: "center" }}>
                {prefs.illustrative ? t("office.floor.pantryIllustratedNote") : t("office.floor.pantryEmptyNote")}
              </Text>
            </div>
          </div>
          <span className={s.doorwayBottom} data-wp="pantry-door" aria-hidden />
        </section>
      </div>

      {/* Central Architectural Hallway */}
      <div className={s.hallway} aria-hidden>
        <span className={s.wayfindCluster}>
          <PixelPlantSvg variant="green" size={18} />
          <span className={s.wayfindPill}>↑ {t("office.floor.hallwayDirector")}</span>
          <Text size={100} className={s.muted}>
            {t("office.floor.hallwayCenter")}
          </Text>
          <span className={s.wayfindPill}>↑ {t("office.floor.hallwayPantry")}</span>
        </span>
        <span data-wp="hall-center" className={s.anchorDot} />
        {groups.length > 0 && (
          <span className={s.wayfindCluster}>
            <span className={s.wayfindPill}>{t("office.floor.hallwayDepartments")} ↓</span>
            <PixelPlantSvg variant="autumn" size={18} />
          </span>
        )}
      </div>

      {/* Bottom Wing: Integrated Partitioned Department Rooms */}
      {groups.length > 0 && (
        <div className={mergeClasses(s.departmentsGrid, groups.length === 1 && s.departmentsGridSingle)}>
          {groups.map((g) => {
            const deptKey = g.department?.id ?? "unassigned";
            const roomName = g.department?.name ?? t("office.overview.unassigned");
            const accent = accentForDepartment(g.department?.id ?? null, roomName, prefs);
            const collapsed = Boolean(prefs.collapsedRooms[deptKey]);
            const deptMembers =
              g.department && ceoEmployee !== null && ceoEmployee.departmentId === g.department.id ? Math.max(0, g.department.members - 1) : (g.department?.members ?? 0);
            return (
              <section key={deptKey} data-room-id={deptKey} className={s.deptRoom} aria-label={roomName}>
                <span className={s.roomAccentLine} style={{ backgroundColor: accent.dot }} aria-hidden />
                <span className={s.doorwayTop} data-wp={`dept-door-${deptKey}`} aria-hidden />
                <div className={mergeClasses(s.roomTitleBar, s.deptTitleBar)}>
                  <div className={s.deptHead}>
                    <div className={s.deptNameRow}>
                      <span className={s.dot} style={{ backgroundColor: accent.dot }} aria-hidden />
                      <Text as="h3" weight="semibold" size={300} className={mergeClasses(s.deptNameText, o.headingReset)} title={roomName}>
                        {roomName}
                      </Text>
                      <Text size={200} className={mergeClasses(s.muted, s.countPill)} style={{ flexShrink: 0, whiteSpace: "nowrap" }}>
                        {g.department
                          ? t("office.floor.membersCount", { count: deptMembers, word: deptMembers === 1 ? t("office.floor.memberOne") : t("office.floor.memberMany") })
                          : t("office.floor.shownCount", { count: g.employees.length })}
                      </Text>
                    </div>
                    {g.department &&
                      (g.department.manager ? (
                        <AppointmentHolder who={g.department.manager} prefix={`${t("office.leadership.managerLabel")} `} onOpen={onOpenEmployee} />
                      ) : (
                        <Text size={200} className={s.muted}>
                          {t("office.leadership.noManager")}
                        </Text>
                      ))}
                  </div>
                  <div className={s.deptControls}>
                    {g.department && g.department.systemKind !== "SOFTWARE_FACTORY" && canHire && onHireInDepartment && (
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={<Add16Regular />}
                        aria-label={t("office.floor.hireInDept", { name: g.department.name })}
                        title={t("office.floor.hireInDept", { name: g.department.name })}
                        onClick={() => g.department && onHireInDepartment(g.department.id)}
                      >
                        {t("office.floor.hireInDeptShort")}
                      </Button>
                    )}
                    {g.department && onCycleDeptAccent && (
                      <button
                        type="button"
                        className={s.colorDotBtn}
                        aria-label={t("office.floor.roomColorAria", { name: g.department.name })}
                        title={t("office.floor.roomColorAria", { name: g.department.name })}
                        onClick={() => g.department && onCycleDeptAccent(g.department.id, g.department.name)}
                      >
                        <Color16Regular style={{ fontSize: "12px", color: accent.dot }} />
                      </button>
                    )}
                    {onToggleRoomCollapsed && (
                      <Button
                        size="small"
                        appearance="subtle"
                        icon={collapsed ? <ChevronDown16Regular /> : <ChevronUp16Regular />}
                        aria-expanded={!collapsed}
                        aria-label={collapsed ? t("office.floor.expandRoom", { name: roomName }) : t("office.floor.collapseRoom", { name: roomName })}
                        onClick={() => onToggleRoomCollapsed(deptKey)}
                      />
                    )}
                    {g.department && (
                      <AppointmentMenu slot={{ role: "manager", department: g.department, incumbent: g.department.manager ?? null }} label={t("office.floor.actionsForDept", { name: g.department.name })} onPick={pickAppointment}>
                        {onRecruit !== null && <MenuItem onClick={() => g.department && onRecruit(g.department.id)}>{t("office.floor.recruit")}</MenuItem>}
                        <MenuItem onClick={() => g.department && onEditDepartment({ kind: "rename", department: g.department })}>{t("office.floor.rename")}</MenuItem>
                        <MenuItem onClick={() => g.department && onEditDepartment({ kind: "archive", department: g.department })}>{t("office.floor.archive")}</MenuItem>
                      </AppointmentMenu>
                    )}
                  </div>
                </div>

                {!collapsed &&
                  (g.employees.length === 0 ? (
                    <div className={s.emptyFloor} style={{ backgroundColor: accent.tint, border: `1px solid ${accent.border}` }}>
                      <div className={o.row} style={{ gap: "12px" }}>
                        <PixelEmptyDeskClusterSvg />
                        <Text size={200} className={s.muted}>
                          {t("office.floor.noEmployeeHere", { suffix: !filtered && filter === "all" ? t("office.floor.noEmployeeYet") : t("office.floor.noEmployeeMatches") })}
                        </Text>
                      </div>
                      {!filtered && filter === "all" && canHire && g.department && g.department.systemKind !== "SOFTWARE_FACTORY" && onHireInDepartment && (
                        <Button size="small" appearance="outline" icon={<Add16Regular />} onClick={() => g.department && onHireInDepartment(g.department.id)}>
                          {t("office.floor.hireInDept", { name: g.department.name })}
                        </Button>
                      )}
                    </div>
                  ) : (
                    <div className={mergeClasses(s.desksGrid, prefs.density === "compact" && s.desksGridCompact)} style={{ backgroundColor: accent.tint, border: `1px solid ${accent.border}` }}>
                      {g.employees.map((e) => (
                        <EmployeeDeskCard
                          key={e.id}
                          employee={e}
                          walker={walkerById.get(e.id)}
                          measured={measured}
                          density={prefs.density}
                          atDirector={waitsAtDirector(e, ceoId)}
                          selected={inspectedId === e.id}
                          dimmed={attentionOnly && !needsAttention(e)}
                          attention={attentionOnly && needsAttention(e)}
                          inTeamSync={teamSyncIds.has(e.id)}
                          nowMs={nowMs}
                          avatarStyle={prefs.avatarStyles[e.id]}
                          onAssign={onAssign}
                          onOpenEmployee={onOpenEmployee}
                          onOpenMission={onOpenMission}
                          onInspect={toggleInspect}
                          onChangeModel={onChangeModel ?? undefined}
                          restore={restore}
                        />
                      ))}
                    </div>
                  ))}
              </section>
            );
          })}
        </div>
      )}

      {/* The figures: one per employee, never cloned. A picture of the desks' records -- a pointer can open a preview
          from one, while the keyboard and a screen reader reach every employee through its desk card. */}
      {measured && walkers.length > 0 && (
        <div className={s.walkersLayer} aria-hidden>
          {walkers.map((w, idx) => {
            const e = employeeById.get(w.id);
            if (!e) return null;
            const presence = presenceOf(e);
            const pose = deskPoseOf(presence);
            const isCeo = e.id === ceoId || e.role === "ceo";
            const seated = seatedAtDesk(w);
            const isSelected = inspectedId === e.id || hoveredId === e.id;
            const waitingOnOwner = w.zone === "director" && presence.ownerActs && presence.tone !== "subtle";
            const iconText = w.walking ? "🚶" : w.zone === "pantry" ? "☕" : undefined;
            const pill = <GatherNamePill name={e.name} dotColor={presenceColor(presence)} suffix={isCeo ? t("office.leadership.ceo") : undefined} iconText={iconText} selected={isSelected} />;
            return (
              <button
                key={w.id}
                ref={(el) => {
                  if (el) figuresRef.current.set(w.id, el);
                  else figuresRef.current.delete(w.id);
                }}
                type="button"
                tabIndex={-1}
                className={s.walkerBtn}
                data-walker={w.id}
                data-zone={w.zone}
                title={presenceSentence(presence)}
                style={{
                  zIndex: isSelected ? 18 : 12 + idx,
                  opacity: attentionOnly && !needsAttention(e) ? 0.38 : 1,
                  transform: transformOf(w, spread.get(w.id), buildingWidth),
                }}
                onMouseEnter={() => setHoveredId(e.id)}
                onMouseLeave={() => setHoveredId((cur) => (cur === e.id ? null : cur))}
                onClick={() => {
                  if (waitingOnOwner && onOpenReview) onOpenReview(e.holding?.missionId ?? null);
                  else toggleInspect(e.id);
                }}
              >
                {w.walking ? pill : !(prefs.density === "compact" && seated) && <PixelQuestBubble pose={pose} title={e.holding?.title ?? null} />}
                <PixelChibiSvg
                  name={e.name}
                  pose={pose}
                  activity={w.activity}
                  facing={w.facing}
                  walking={w.walking}
                  stride={w.stride}
                  executive={isCeo}
                  avatarStyle={prefs.avatarStyles[e.id]}
                  seed={e.id}
                  size={prefs.density === "compact" && seated ? 30 : 38}
                />
                {!seated && !w.walking && pill}
              </button>
            );
          })}
        </div>
      )}

      {/* Floating Teammate Quick-Inspect & Control Spotlight */}
      {inspectedEmployee !== null && (
        <TeammateSpotlight
          key={inspectedEmployee.id}
          employee={inspectedEmployee}
          departmentLabel={inspectedDept}
          departments={allDepts}
          isCeo={inspectedIsCeo}
          isManager={inspectedIsManager}
          canCycle={allEmployees.length > 1}
          nowMs={nowMs}
          avatarStyle={prefs.avatarStyles[inspectedEmployee.id]}
          onSetAvatarStyle={(style) => onSetAvatarStyle?.(inspectedEmployee.id, style)}
          onCycle={cycleInspect}
          onClose={() => setInspectedId(null)}
          onAssign={onAssign}
          onOpenEmployee={onOpenEmployee}
          onOpenMission={onOpenMission}
          onOpenReview={onOpenReview ?? undefined}
          onChangeModel={onChangeModel ?? undefined}
          onRosterChanged={onRosterChanged}
        />
      )}

      {appointing && <AppointmentDialog edit={appointing} onClose={() => setAppointing(null)} onDone={() => setAppointing(null)} />}
    </div>
  );
}
