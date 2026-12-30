// ONE MISSION: what was wanted, who it was given to (an employee, a department through its manager, the CEO) and who has
// to act on it now; its assignments as the tree its leads made (each part reviewed by its lead, the root by the person),
// the questions they asked and where each went, and what each lead shared with its parts -- which a person may take back.
// Then what happened in order, the results handed in -- grouped by assignment, each revision with its artifacts, its
// claims (supported by a source, or not) and what it is missing -- and the last attempt, its model, effort and resources
// as asked, resolved and observed. A command names the version of the assignment read (If-Match) and a review the
// revision being read (its digest): if either moved on, nothing is done and the page offers the latest.
import {
  Badge,
  Button,
  Dialog,
  DialogActions,
  DialogBody,
  DialogContent,
  DialogSurface,
  DialogTitle,
  Field,
  Input,
  Link,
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
  Select,
  Spinner,
  Tab,
  TabList,
  Text,
  Textarea,
  makeStyles,
  mergeClasses,
  shorthands,
  tokens,
  useRestoreFocusTarget,
} from "@fluentui/react-components";
import {
  ArrowDownload16Regular,
  CheckmarkCircle16Regular,
  ChevronDown16Regular,
  ChevronRight16Regular,
  ChevronUp16Regular,
  Clock16Regular,
  Code16Regular,
  Document16Regular,
  Flash16Regular,
  Info16Regular,
  MoreHorizontal16Regular,
  Organization16Regular,
  People16Regular,
  Person16Regular,
  QuestionCircle16Regular,
  Send16Regular,
  Settings16Regular,
  Share16Regular,
  Target16Regular,
  Warning16Regular,
} from "@fluentui/react-icons";
import { IconBadge, type IconTone } from "../../components/SectionIcons";
import { Markdown } from "../../components/Markdown";
import { MobileSectionSelect } from "../../components/MobileSectionSelect";
import {
  ASSIGNMENT_STATE_TEXT,
  type AssignmentAction,
  type AssignmentTarget,
  type AssignmentView,
  type ArtifactSourceRef,
  type ArtifactView,
  type ClarificationKind,
  type ClarificationState,
  type ClarificationView,
  type DataShareView,
  type DeliveryView,
  type Employment,
  type FactoryDeliveryReviewView,
  type HandoffStatus,
  type HandoffView,
  type MissionDetail,
  type Roster,
  type TeamRoomChange,
  type TimelineEntry,
} from "@orbit-web/contracts";
import { useState, type ReactNode } from "react";
import type { OfficePage } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useViewport } from "../../hooks/useViewport";
import { useI18n, type I18nContextValue, type MessageKey } from "../../i18n";
import { bytesText } from "../resources/format";
import { office, useOfficeRead, wholeRoster, type AssignmentCommand } from "./api";
import { AsOf, Callout, EmployeeAvatar, ProblemBar, RUN_STATE_KEYS, StateBadge, humanizeActor, humanizeWaitingOn, short, useAction, useOfficeStyles, when, whenSeconds } from "./parts";
import { useAnswered } from "./AutomationParts";
import { DeliveryCard } from "./DeliveryCard";
import { whatFailed } from "./FactoryChecks";
import { FactoryMissionDeliveryReview } from "./FactoryDeliveryReviewCard";
import { useMissionOrder } from "./factoryApi";
import { ReviewDrafts } from "../reviews/ReviewDrafts";
import { MissionOrigin } from "../today/MissionOrigin";
import { FactoryOrderTimeline } from "./FactoryOrderTimeline";
import { presenceOf, presenceSentence } from "./presence";
import { MissionCommunication } from "./MissionThread";
import { QueuedBehindCallout } from "./QueuedBehindCallout";
import { RunDetails } from "./RunDetails";

const useStyles = makeStyles({
  // Single-column top-to-bottom reading flow: goal -> who acts now -> open questions -> full-width plan -> context.
  overviewStack: {
    display: "flex",
    flexDirection: "column",
    gap: "16px",
    minWidth: 0,
  },
  sectionHeader: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  sectionTitleRow: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  cardAttention: {
    ...shorthands.border("1px", "solid", tokens.colorPaletteDarkOrangeBorder1),
    borderLeftWidth: "3px",
    borderLeftColor: tokens.colorPaletteDarkOrangeForeground1,
  },
  heroTitle: {
    letterSpacing: "-0.015em",
    lineHeight: "1.3",
  },
  heroMetaBar: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px 14px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  progressWrap: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingTop: "4px",
    minWidth: 0,
  },
  progressTrack: {
    width: "100%",
    height: "8px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralBackground3,
    overflow: "hidden",
    display: "flex",
    gap: "2px",
  },
  progressLegend: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  progressLegendItems: {
    display: "flex",
    alignItems: "center",
    gap: "6px 12px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  legendStat: {
    display: "inline-flex",
    alignItems: "center",
    gap: "5px",
    fontVariantNumeric: "tabular-nums",
  },
  legendDot: {
    width: "7px",
    height: "7px",
    borderRadius: "9999px",
    flexShrink: 0,
  },
  progressPct: {
    fontVariantNumeric: "tabular-nums",
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground2,
  },
  // Mission brief / goal card ("What is wanted"): airy full-width objective spotlight + structured deliverables & criteria.
  goalSpotlight: {
    paddingTop: "14px",
    paddingRight: "16px",
    paddingBottom: "14px",
    paddingLeft: "16px",
    borderRadius: "12px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    borderLeftWidth: "3px",
    borderLeftColor: tokens.colorBrandStroke1,
    minWidth: 0,
  },
  goalText: {
    whiteSpace: "pre-wrap",
    overflowWrap: "anywhere",
    lineHeight: "1.65",
    color: tokens.colorNeutralForeground1,
    display: "block",
  },
  briefPanelsGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(2, minmax(0, 1fr))",
    gap: "12px",
    alignItems: "stretch",
    "@media (max-width: 720px)": { gridTemplateColumns: "1fr" },
    minWidth: 0,
  },
  briefPanelsSingle: {
    gridTemplateColumns: "1fr",
  },
  briefSubPanel: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground1,
    minWidth: 0,
  },
  briefSubHeader: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    color: tokens.colorNeutralForeground2,
  },
  deliverablesList: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
  },
  deliverableRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "8px",
    flexWrap: "wrap",
    paddingTop: "6px",
    paddingRight: "10px",
    paddingBottom: "6px",
    paddingLeft: "10px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  deliverableName: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    minWidth: 0,
  },
  deliverableIcon: {
    color: tokens.colorNeutralForeground3,
    flexShrink: 0,
  },
  criteriaList: {
    marginTop: 0,
    marginBottom: 0,
    paddingLeft: 0,
    listStyleType: "none",
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    minWidth: 0,
  },
  criteriaItem: {
    display: "flex",
    alignItems: "flex-start",
    gap: "7px",
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1.5",
    color: tokens.colorNeutralForeground1,
    overflowWrap: "anywhere",
    minWidth: 0,
  },
  criteriaIcon: {
    color: tokens.colorBrandForeground1,
    flexShrink: 0,
    marginTop: "2px",
  },
  briefMetaGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))",
    gap: "10px 18px",
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    paddingTop: "12px",
    borderTopWidth: "1px",
    borderTopStyle: "solid",
    borderTopColor: tokens.colorNeutralStroke2,
    minWidth: 0,
  },
  briefMetaCell: {
    display: "flex",
    flexDirection: "column",
    gap: "2px",
    minWidth: 0,
  },
  briefMetaTerm: {
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    color: tokens.colorNeutralForeground3,
    textTransform: "uppercase",
    letterSpacing: "0.04em",
  },
  briefMetaValue: {
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    fontSize: tokens.fontSizeBase200,
    color: tokens.colorNeutralForeground1,
    overflowWrap: "anywhere",
    minWidth: 0,
  },
  repoChipRow: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexWrap: "wrap",
    marginTop: "2px",
  },
  repoChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    paddingTop: "1px",
    paddingRight: "7px",
    paddingBottom: "1px",
    paddingLeft: "7px",
    borderRadius: "6px",
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground2,
    backgroundColor: tokens.colorNeutralBackground3,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  // Compact horizontal "Responsible now" strip.
  responsibleEmptyCard: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    flexWrap: "wrap",
    paddingTop: "11px",
    paddingRight: "18px",
    paddingBottom: "11px",
    paddingLeft: "18px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    borderRadius: "14px",
    backgroundColor: "var(--orbit-card-bg)",
    boxShadow: "var(--orbit-soft-shadow)",
    minWidth: 0,
  },
  responsibleGrid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 340px), 1fr))",
    gap: "10px",
    listStyleType: "none",
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    paddingLeft: 0,
    minWidth: 0,
  },
  responsibleGridSingle: {
    gridTemplateColumns: "1fr",
  },
  responsibleCard: {
    display: "flex",
    alignItems: "flex-start",
    gap: "10px",
    paddingTop: "11px",
    paddingRight: "14px",
    paddingBottom: "11px",
    paddingLeft: "13px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    borderLeftWidth: "3px",
    borderLeftColor: tokens.colorBrandStroke1,
    backgroundColor: tokens.colorNeutralBackground2,
    minWidth: 0,
  },
  responsibleCardOwner: {
    ...shorthands.borderColor(tokens.colorPaletteDarkOrangeBorder1),
    borderLeftColor: tokens.colorPaletteDarkOrangeForeground1,
    backgroundColor: tokens.colorPaletteMarigoldBackground1,
  },
  responsibleBody: {
    display: "flex",
    flexDirection: "column",
    gap: "3px",
    flexGrow: 1,
    minWidth: 0,
  },
  fileRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "10px",
    flexWrap: "wrap",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "12px",
    borderRadius: "10px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
  },
  digestPill: {
    fontFamily: tokens.fontFamilyMonospace,
    fontSize: tokens.fontSizeBase100,
    paddingTop: "1px",
    paddingRight: "6px",
    paddingBottom: "1px",
    paddingLeft: "6px",
    borderRadius: "6px",
    backgroundColor: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground2,
  },
  tabBarRow: {
    display: "flex",
    alignItems: "center",
    justifyContent: "space-between",
    gap: "6px",
    flexWrap: "nowrap",
    minWidth: 0,
    width: "100%",
  },
  tabBarMain: {
    display: "flex",
    alignItems: "center",
    gap: "4px",
    minWidth: 0,
    flexGrow: 1,
    overflowX: "auto",
  },
  advancedTabBtn: {
    flexShrink: 0,
    borderRadius: "8px",
    fontWeight: tokens.fontWeightMedium,
    color: tokens.colorNeutralForeground2,
  },
  advancedTabBtnActive: {
    color: tokens.colorBrandForeground1,
    backgroundColor: tokens.colorBrandBackground2,
    fontWeight: tokens.fontWeightSemibold,
  },
  // Full-width top-to-bottom interactive execution tree.
  planTree: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    listStyleType: "none",
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: 0,
    paddingLeft: 0,
    minWidth: 0,
  },
  treeBranch: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    listStyleType: "none",
    marginTop: "10px",
    marginRight: 0,
    marginBottom: 0,
    marginLeft: "20px",
    paddingLeft: "22px",
    borderLeftWidth: "2px",
    borderLeftStyle: "solid",
    borderLeftColor: tokens.colorNeutralStroke2,
    minWidth: 0,
    "@media (max-width: 639px)": { marginLeft: "11px", paddingLeft: "14px" },
  },
  treeBranchFlat: { marginLeft: "6px", paddingLeft: "12px" },
  treeNode: { position: "relative", minWidth: 0 },
  treeNodeChild: {
    "::before": {
      content: '""',
      position: "absolute",
      left: "-22px",
      top: "24px",
      width: "20px",
      height: "2px",
      borderTopRightRadius: "2px",
      borderBottomRightRadius: "2px",
      backgroundColor: tokens.colorNeutralStroke2,
      "@media (max-width: 639px)": { left: "-14px", width: "12px" },
    },
  },
  treeCard: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "12px",
    borderRadius: "12px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground2,
    transitionProperty: "border-color, background-color, box-shadow",
    transitionDuration: "140ms",
    ":hover": {
      ...shorthands.borderColor(tokens.colorNeutralStroke1Hover),
      backgroundColor: tokens.colorNeutralBackground1,
    },
    minWidth: 0,
  },
  treeCardRoot: {
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke1),
    boxShadow: "var(--orbit-soft-shadow)",
  },
  treeCardBranch: {
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    borderLeftWidth: "3px",
    borderLeftColor: tokens.colorBrandStroke2,
  },
  treeCardAttention: {
    borderLeftWidth: "3px",
    borderLeftColor: tokens.colorPaletteRedBorder2,
  },
  treeCardActive: {
    borderLeftWidth: "3px",
    borderLeftColor: tokens.colorBrandStroke1,
  },
  treeCardDone: {
    borderLeftWidth: "3px",
    borderLeftColor: tokens.colorPaletteGreenBorder2,
  },
  treeRowLayout: {
    display: "flex",
    alignItems: "flex-start",
    gap: "8px",
    minWidth: 0,
  },
  treeToggleSlot: {
    width: "24px",
    height: "24px",
    flexShrink: 0,
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    marginTop: "0px",
  },
  treeToggleBtn: {
    minWidth: "24px",
    width: "24px",
    height: "24px",
    paddingTop: 0,
    paddingRight: 0,
    paddingBottom: 0,
    paddingLeft: 0,
  },
  treeLeafDot: {
    width: "8px",
    height: "8px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralStroke1,
  },
  treeLeafDotDone: { backgroundColor: tokens.colorPaletteGreenBackground3 },
  treeLeafDotActive: { backgroundColor: tokens.colorBrandBackground },
  treeLeafDotDanger: { backgroundColor: tokens.colorPaletteRedBackground3 },
  treeContent: {
    display: "flex",
    flexDirection: "column",
    gap: "6px",
    flexGrow: 1,
    minWidth: 0,
  },
  rowHead: {
    display: "flex",
    alignItems: "flex-start",
    justifyContent: "space-between",
    gap: "8px 12px",
    flexWrap: "wrap",
    minWidth: 0,
  },
  rowMain: {
    display: "flex",
    alignItems: "center",
    gap: "8px",
    flexWrap: "wrap",
    flexGrow: 1,
    flexBasis: "240px",
    minWidth: 0,
    "@media (max-width: 639px)": { flexBasis: "100%" },
  },
  nodeTitle: {
    lineHeight: "1.4",
  },
  rowControls: {
    display: "flex",
    alignItems: "center",
    gap: "6px",
    flexShrink: 0,
    marginLeft: "auto",
    flexWrap: "wrap",
    "@media (max-width: 639px)": { marginLeft: 0 },
  },
  branchProgressPill: {
    display: "inline-flex",
    alignItems: "center",
    gap: "6px",
    paddingTop: "2px",
    paddingRight: "8px",
    paddingBottom: "2px",
    paddingLeft: "7px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralBackground3,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    fontSize: tokens.fontSizeBase100,
    fontWeight: tokens.fontWeightSemibold,
    fontVariantNumeric: "tabular-nums",
    color: tokens.colorNeutralForeground2,
    whiteSpace: "nowrap",
    flexShrink: 0,
  },
  branchProgressDone: {
    backgroundColor: tokens.colorPaletteGreenBackground1,
    ...shorthands.borderColor(tokens.colorPaletteGreenBorder1),
    color: tokens.colorPaletteGreenForeground1,
  },
  branchMiniTrack: {
    width: "26px",
    height: "4px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralStroke2,
    overflow: "hidden",
    flexShrink: 0,
  },
  branchMiniFill: {
    display: "block",
    height: "100%",
    borderRadius: "9999px",
  },
  partGoalPreview: {
    color: tokens.colorNeutralForeground2,
    lineHeight: "1.5",
    overflowWrap: "anywhere",
    display: "-webkit-box",
    WebkitLineClamp: 2,
    WebkitBoxOrient: "vertical",
    overflow: "hidden",
    minWidth: 0,
  },
  metaLine: { display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  deptChip: {
    display: "inline-flex",
    alignItems: "center",
    paddingTop: "1px",
    paddingRight: "8px",
    paddingBottom: "1px",
    paddingLeft: "8px",
    borderRadius: "9999px",
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground2,
    backgroundColor: tokens.colorNeutralBackground3,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  partFileChip: {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    paddingTop: "1px",
    paddingRight: "7px",
    paddingBottom: "1px",
    paddingLeft: "6px",
    borderRadius: "6px",
    fontSize: tokens.fontSizeBase100,
    color: tokens.colorNeutralForeground2,
    backgroundColor: tokens.colorNeutralBackground1,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    maxWidth: "100%",
    overflowWrap: "anywhere",
  },
  depStrip: {
    display: "inline-flex",
    alignItems: "flex-start",
    gap: "6px",
    alignSelf: "flex-start",
    paddingTop: "4px",
    paddingRight: "9px",
    paddingBottom: "4px",
    paddingLeft: "8px",
    borderRadius: "8px",
    backgroundColor: tokens.colorNeutralBackground3,
    color: tokens.colorNeutralForeground2,
    fontSize: tokens.fontSizeBase200,
    lineHeight: "1.4",
    overflowWrap: "anywhere",
    minWidth: 0,
    maxWidth: "100%",
  },
  depIcon: {
    flexShrink: 0,
    marginTop: "2px",
    color: tokens.colorNeutralForeground3,
  },
  detailsDrawer: {
    marginTop: "4px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "10px",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    backgroundColor: tokens.colorNeutralBackground1,
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    minWidth: 0,
  },
  disclosureToggle: {
    alignSelf: "flex-start",
    paddingLeft: "4px",
    paddingRight: "8px",
    color: tokens.colorNeutralForeground2,
    fontWeight: tokens.fontWeightMedium,
  },
  menuItemBody: { display: "flex", flexDirection: "column", gap: "1px" },
  menuItemSub: { fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3 },
  // What a person or an employee wrote, shown as the plain text it is: line breaks kept, never markup.
  plain: { whiteSpace: "pre-wrap", overflowWrap: "anywhere", minWidth: 0 },
  route: { display: "flex", flexDirection: "column", gap: "2px", marginTop: 0, marginRight: 0, marginBottom: 0, marginLeft: 0, paddingLeft: "18px", minWidth: 0 },
  group: { display: "flex", flexDirection: "column", gap: "12px", minWidth: 0 },
  timelineList: {
    display: "flex",
    flexDirection: "column",
    gap: "12px",
    listStyleType: "none",
    marginTop: 0,
    marginRight: 0,
    marginBottom: 0,
    marginLeft: "6px",
    paddingLeft: "16px",
    borderLeftWidth: "2px",
    borderLeftStyle: "solid",
    borderLeftColor: tokens.colorNeutralStroke2,
    minWidth: 0,
  },
  timelineItem: { position: "relative" },
  timelineDot: {
    position: "absolute",
    left: "-22px",
    top: "14px",
    width: "10px",
    height: "10px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorBrandBackground,
    ...shorthands.border("2px", "solid", "var(--orbit-card-bg)"),
  },
});

function SectionHeader({ icon, tone, title, extra, actions }: { icon: ReactNode; tone: IconTone; title: string; extra?: ReactNode; actions?: ReactNode }) {
  const s = useStyles();
  return (
    <div className={s.sectionHeader}>
      <div className={s.sectionTitleRow}>
        <IconBadge icon={icon} tone={tone} size="sm" />
        <Text weight="semibold" size={400}>
          {title}
        </Text>
        {extra}
      </div>
      {actions}
    </div>
  );
}

type Go = (page: OfficePage, item?: string | null, tab?: string | null) => void;

export const MISSION_TABS = ["overview", "communication", "timeline", "handoffs", "team", "run"] as const;
type MissionTab = (typeof MISSION_TABS)[number];
const PRIMARY_MISSION_TABS: readonly MissionTab[] = ["overview", "handoffs", "communication"];
const ADVANCED_MISSION_TABS: readonly MissionTab[] = ["timeline", "team", "run"];
const TAB_KEYS: Record<MissionTab, MessageKey> = {
  overview: "office.mission.tab.overview",
  communication: "office.mission.tab.communication",
  timeline: "office.mission.tab.timeline",
  handoffs: "office.mission.tab.handoffs",
  team: "office.mission.tab.team",
  run: "office.mission.tab.run",
};
const ADVANCED_TAB_DESC: Record<"timeline" | "team" | "run", MessageKey> = {
  timeline: "office.mission.tab.timelineDesc",
  team: "office.mission.tab.teamDesc",
  run: "office.mission.tab.runDesc",
};

const HANDOFF_KEYS: Record<HandoffStatus, MessageKey> = {
  submitted: "office.mission.handoff.submitted",
  revision_requested: "office.mission.handoff.revision_requested",
  accepted: "office.mission.handoff.accepted",
  superseded: "office.mission.handoff.superseded",
};

const ACTION_KEYS: Partial<Record<AssignmentCommand, MessageKey>> = {
  pause: "office.mission.action.pause",
  resume: "office.mission.action.resume",
  cancel: "office.mission.action.cancel",
  retry: "office.mission.action.retry",
};

const QUESTION_STATE_KEYS: Record<ClarificationState, MessageKey> = {
  open: "office.mission.questionState.open",
  answered: "office.mission.questionState.answered",
  withdrawn: "office.mission.questionState.withdrawn",
};

const QUESTION_KIND_KEYS: Record<ClarificationKind, MessageKey> = {
  information: "office.mission.questionKind.information",
  human_decision: "office.mission.questionKind.human_decision",
  beyond_authority: "office.mission.questionKind.beyond_authority",
  deadline: "office.mission.questionKind.deadline",
  unanswered: "office.mission.questionKind.unanswered",
};

// The commands of an assignment given at once (a review is given from its hand-in, an answer from its question; a
// handover and a repin ask first).
const COMMAND_OF: Partial<Record<AssignmentAction, AssignmentCommand>> = { pause: "pause", resume: "resume", cancel: "cancel", retry: "retry" };

// Who may take work handed over (the API's rule, said again here only to offer the right people): on trial or active.
const WORKING: readonly Employment[] = ["probation", "active"];

// How deep the tree is drawn under its root; what lies deeper is shown at the top, never hidden.
const MAX_DEPTH = 8;
// How many levels the tree is indented; deeper parts line up under the last indented one.
const INDENTED = 3;

interface TreeNode {
  a: AssignmentView;
  children: TreeNode[];
}

// Order sibling parts so prerequisites come before dependents, and active/handed-in work comes before queued work.
function sortSiblings(siblings: AssignmentView[]): AssignmentView[] {
  const byKey = new Map<string, AssignmentView>();
  for (const s of siblings) if (s.unitKey) byKey.set(s.unitKey, s);
  const depthMemo = new Map<string, number>();
  const depDepth = (a: AssignmentView, seen = new Set<string>()): number => {
    if (depthMemo.has(a.id)) return depthMemo.get(a.id)!;
    if (seen.has(a.id)) return 0;
    const nextSeen = new Set(seen);
    nextSeen.add(a.id);
    let maxParent = 0;
    for (const key of a.brief.dependsOn) {
      const target = byKey.get(key);
      if (target) maxParent = Math.max(maxParent, 1 + depDepth(target, nextSeen));
    }
    depthMemo.set(a.id, maxParent);
    return maxParent;
  };
  const stateOrder: Partial<Record<AssignmentView["state"], number>> = {
    COMPLETED: 0,
    AWAITING_ACCEPTANCE: 1,
    REVIEWING: 2,
    RUNNING: 3,
    RECOVERING: 3,
    ASSIGNED: 4,
    BLOCKED: 5,
    PAUSED: 6,
    QUEUED: 7,
  };
  return [...siblings].sort((a, b) => {
    const dd = depDepth(a) - depDepth(b);
    if (dd !== 0) return dd;
    return (stateOrder[a.state] ?? 8) - (stateOrder[b.state] ?? 8);
  });
}

// The assignments as the tree their parents make: the root and, under each, the parts it gave its team. Anything whose
// parent is not in the list (or that lies deeper than MAX_DEPTH) is shown at the top, never hidden.
function treeOf(assignments: readonly AssignmentView[]): TreeNode[] {
  const ids = new Set(assignments.map((a) => a.id));
  const placed = new Set<string>();
  const build = (a: AssignmentView, depth: number): TreeNode => {
    placed.add(a.id);
    const children = depth < MAX_DEPTH ? sortSiblings(assignments.filter((x) => x.parentId === a.id && !placed.has(x.id))) : [];
    return { a, children: children.map((c) => build(c, depth + 1)) };
  };
  const out: TreeNode[] = [];
  for (const a of assignments) if (!placed.has(a.id) && (a.parentId === null || !ids.has(a.parentId))) out.push(build(a, 0));
  for (const a of assignments) if (!placed.has(a.id)) out.push(build(a, 0));
  return out;
}

const flatten = (nodes: readonly TreeNode[]): AssignmentView[] => nodes.flatMap((n) => [n.a, ...flatten(n.children)]);

// Who reviews an assignment's hand-ins: the person (a mission's root) or its lead (a part).
const reviewText = (t: I18nContextValue["t"], a: AssignmentView): string =>
  a.reviewedBy === "owner" ? t("office.mission.reviewedByYou") : a.leadName ? t("office.mission.reviewedByLead", { name: a.leadName }) : t("office.mission.reviewedByItsLead");

// Who a mission was given to, in plain non-technical words (appointment revision stays in Advanced details).
function givenToPlainText(t: I18nContextValue["t"], target: AssignmentTarget): string {
  if (target.kind === "department") return t("office.mission.givenToDepartmentPlain", { department: target.departmentName ?? t("office.mission.aDepartment") });
  if (target.kind === "ceo") return t("office.mission.givenToCeoPlain");
  return t("office.mission.givenToEmployee");
}

function givenToText(t: I18nContextValue["t"], target: AssignmentTarget): string {
  const revision = target.appointmentRevision === null ? "" : t("office.mission.appointmentRevision", { revision: target.appointmentRevision });
  if (target.kind === "department") return t("office.mission.givenToDepartment", { department: target.departmentName ?? t("office.mission.aDepartment"), revision });
  if (target.kind === "ceo") return t("office.mission.givenToCeo", { revision });
  return t("office.mission.givenToEmployee");
}

// Count leaf & nested descendants completed under a branch node so collapsed subtrees still show live progress.
function branchProgress(node: TreeNode): { done: number; total: number } {
  let done = 0;
  let total = 0;
  const walk = (children: readonly TreeNode[]) => {
    for (const child of children) {
      total += 1;
      if (child.a.state === "COMPLETED") done += 1;
      walk(child.children);
    }
  };
  walk(node.children);
  return { done, total };
}

function collectBranchIds(nodes: readonly TreeNode[]): string[] {
  const ids: string[] = [];
  const walk = (list: readonly TreeNode[]) => {
    for (const n of list) {
      if (n.children.length > 0) {
        ids.push(n.a.id);
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return ids;
}

// ---- the commands on one assignment -------------------------------------------------------------------------------

function useCommands(a: AssignmentView, onDone: () => void) {
  const act = useAction();
  const [dialog, setDialog] = useState<"hand_over" | "repin" | null>(null);
  const commands = a.actions.map((x) => COMMAND_OF[x]).filter((c): c is AssignmentCommand => c !== undefined);
  const run = async (command: AssignmentCommand, body?: unknown) => {
    if (await act.run(() => office.command(a.id, a.version, command, body))) onDone();
  };
  return { act, dialog, setDialog, commands, run, handOver: a.actions.includes("hand_over"), repin: a.actions.includes("repin") };
}

// HAND OVER: open work moves to another employee, chosen among those on trial or active -- a person's act, against the
// version of the assignment read. What the API refuses (an attempt still running, an employee who cannot take it) is
// said as it said it.
function HandOverDialog({ a, onClose, onDone, onLoadLatest }: { a: AssignmentView; onClose: () => void; onDone: () => void; onLoadLatest: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const people = useResource<Roster>(() => wholeRoster(), []);
  const act = useAction();
  const [employeeId, setEmployeeId] = useState("");
  const [reason, setReason] = useState("");
  const candidates = (people.data?.employees ?? []).filter((e) => WORKING.includes(e.employment) && e.id !== a.employeeId);
  const save = async () => {
    const body = { employeeId, ...(reason.trim() === "" ? {} : { reason: reason.trim() }) };
    if (await act.run(() => office.handOver(a.id, a.version, body))) {
      onClose();
      onDone();
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className="orbit-touch">
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void save();
          }}
        >
          <DialogBody>
            <DialogTitle>{t("office.mission.handOver.title", { title: a.title })}</DialogTitle>
            <DialogContent className={o.form}>
              <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
                {t("office.mission.handOver.means", { name: a.employeeName })}
              </Text>
              {people.data === null ? (
                people.error !== null ? (
                  <Text size={200} className={o.danger}>
                    {people.error}
                  </Text>
                ) : (
                  <Spinner size="tiny" label={t("office.mission.handOver.reading")} />
                )
              ) : candidates.length === 0 ? (
                <Text size={200} className={o.muted}>
                  {t("office.mission.handOver.nobody")}
                </Text>
              ) : (
                <Field label={t("office.mission.handOver.whoLabel")} required>
                  <Select value={employeeId} onChange={(_, d) => setEmployeeId(d.value)}>
                    <option value="">{t("office.mission.handOver.choose")}</option>
                    {candidates.map((e) => (
                      <option key={e.id} value={e.id}>
                        {e.name} — {e.title} ({presenceSentence(presenceOf(e))})
                      </option>
                    ))}
                  </Select>
                </Field>
              )}
              <Field label={t("office.mission.handOver.reasonLabel")} hint={t("office.mission.handOver.reasonHint")}>
                <Input value={reason} maxLength={1000} onChange={(_, d) => setReason(d.value)} />
              </Field>
              <ProblemBar
                problem={act.problem}
                onLoadLatest={() => {
                  onClose();
                  onLoadLatest();
                }}
              />
            </DialogContent>
            <DialogActions>
              <Button onClick={onClose}>{t("office.assign.cancel")}</Button>
              <Button appearance="primary" type="submit" disabled={act.busy || employeeId === ""}>
                {t("office.mission.handOver.submit")}
              </Button>
            </DialogActions>
          </DialogBody>
        </form>
      </DialogSurface>
    </Dialog>
  );
}

// REPIN: work blocked or paused goes on with its employee's profile in effect now, asked first.
function RepinDialog({ a, onClose, onDone, onLoadLatest }: { a: AssignmentView; onClose: () => void; onDone: () => void; onLoadLatest: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const act = useAction();
  const save = async () => {
    if (await act.run(() => office.repin(a.id, a.version))) {
      onClose();
      onDone();
    }
  };
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className="orbit-touch">
        <DialogBody>
          <DialogTitle>{t("office.mission.repin.title", { title: a.title })}</DialogTitle>
          <DialogContent className={o.form}>
            <Text className={o.wrap}>{t("office.mission.repin.means", { name: a.employeeName })}</Text>
            <ProblemBar
              problem={act.problem}
              onLoadLatest={() => {
                onClose();
                onLoadLatest();
              }}
            />
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{t("office.assign.cancel")}</Button>
            <Button appearance="primary" disabled={act.busy} onClick={() => void save()}>
              {t("office.mission.repin.submit")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function CommandDialogs({ a, dialog, onClose, onDone, onLoadLatest }: { a: AssignmentView; dialog: "hand_over" | "repin" | null; onClose: () => void; onDone: () => void; onLoadLatest: () => void }) {
  if (dialog === "hand_over") return <HandOverDialog a={a} onClose={onClose} onDone={onDone} onLoadLatest={onLoadLatest} />;
  if (dialog === "repin") return <RepinDialog a={a} onClose={onClose} onDone={onDone} onLoadLatest={onLoadLatest} />;
  return null;
}

// The commands of the mission's root, under its plan. Its question is answered where the questions are; here only when
// the mission says no question of it (an answer the API still asks for is never left without a form).
function CancelConfirmDialog({
  open,
  title,
  busy,
  onConfirm,
  onCancel,
}: {
  open: boolean;
  title: string;
  busy: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const { t } = useI18n();
  if (!open) return null;
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && !busy && onCancel()}>
      <DialogSurface className="orbit-touch">
        <DialogBody>
          <DialogTitle>{t("office.mission.confirmCancelTitle", { title })}</DialogTitle>
          <DialogContent>
            <Text>{t("office.mission.confirmCancelBody")}</Text>
          </DialogContent>
          <DialogActions>
            <Button disabled={busy} onClick={onCancel}>
              {t("office.mission.confirmCancelKeep")}
            </Button>
            <Button
              appearance="primary"
              disabled={busy}
              style={{ backgroundColor: tokens.colorPaletteRedBackground3, color: tokens.colorNeutralForegroundOnBrand }}
              onClick={onConfirm}
            >
              {t("office.mission.action.cancel")}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

function AssignmentActions({ a, answerHere, onDone, onLoadLatest }: { a: AssignmentView; answerHere: boolean; onDone: () => void; onLoadLatest: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const restore = useRestoreFocusTarget();
  const c = useCommands(a, onDone);
  const [answer, setAnswer] = useState("");
  const [confirmCancel, setConfirmCancel] = useState(false);
  const directCommands = c.commands.filter((cmd) => cmd !== "cancel");
  const canCancel = c.commands.includes("cancel");
  const hasMore = canCancel || c.handOver || c.repin;
  return (
    <div className={o.stack}>
      {(directCommands.length > 0 || hasMore) && (
        <div className={o.row} style={{ gap: "6px" }}>
          {directCommands.map((command) => (
            <Button
              key={command}
              className={o.touch}
              size="small"
              appearance={command === "retry" || command === "resume" ? "primary" : "secondary"}
              disabled={c.act.busy}
              onClick={() => void c.run(command)}
            >
              {ACTION_KEYS[command] ? t(ACTION_KEYS[command]!) : command}
            </Button>
          ))}
          {hasMore && (
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <Button
                  className={o.touch}
                  size="small"
                  appearance="subtle"
                  icon={<ChevronDown16Regular />}
                  iconPosition="after"
                  disabled={c.act.busy}
                  aria-label={t("office.mission.moreActionsAria")}
                  {...restore}
                >
                  {t("office.mission.moreActions")}
                </Button>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  {(c.handOver || c.repin) && (
                    <MenuGroup>
                      <MenuGroupHeader>{t("office.mission.advancedMenuHeader")}</MenuGroupHeader>
                      {c.handOver && <MenuItem onClick={() => c.setDialog("hand_over")}>{t("office.mission.action.handOver")}</MenuItem>}
                      {c.repin && <MenuItem onClick={() => c.setDialog("repin")}>{t("office.mission.action.repin")}</MenuItem>}
                    </MenuGroup>
                  )}
                  {(c.handOver || c.repin) && canCancel && <MenuDivider />}
                  {canCancel && (
                    <MenuItem className={o.dangerMenuItem} onClick={() => setConfirmCancel(true)}>
                      {t("office.mission.action.cancel")}
                    </MenuItem>
                  )}
                </MenuList>
              </MenuPopover>
            </Menu>
          )}
        </div>
      )}
      {answerHere && a.actions.includes("answer") && (
        <form
          className={o.form}
          aria-label={t("office.mission.answerAria")}
          onSubmit={(e) => {
            e.preventDefault();
            void c.run("answer", { answer: answer.trim() });
          }}
        >
          <Field label={t("office.mission.yourAnswer")} hint={a.waitingOn ? t("office.mission.itAsked", { question: a.waitingOn }) : t("office.mission.waitsForInfo")}>
            <Textarea value={answer} resize="vertical" onChange={(_, d) => setAnswer(d.value)} />
          </Field>
          <div>
            <Button type="submit" appearance="primary" disabled={c.act.busy || answer.trim() === ""}>
              {t("office.mission.sendAnswer")}
            </Button>
          </div>
        </form>
      )}
      <ProblemBar problem={c.act.problem} onLoadLatest={onLoadLatest} />
      <CommandDialogs a={a} dialog={c.dialog} onClose={() => c.setDialog(null)} onDone={onDone} onLoadLatest={onLoadLatest} />
      <CancelConfirmDialog
        open={confirmCancel}
        title={a.title}
        busy={c.act.busy}
        onConfirm={() => {
          setConfirmCancel(false);
          void c.run("cancel");
        }}
        onCancel={() => setConfirmCancel(false)}
      />
    </div>
  );
}

// The commands of a part, in a menu on its tree row.
function PartActions({ a, c, go, onInspectRun }: { a: AssignmentView; c: ReturnType<typeof useCommands>; go: Go; onInspectRun: (assignmentId: string) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [confirmCancel, setConfirmCancel] = useState(false);
  const directCommands = c.commands.filter((cmd) => cmd !== "cancel");
  const canCancel = c.commands.includes("cancel");
  const hasAdvanced = c.handOver || c.repin || canCancel || a.lastRun !== null;
  if (directCommands.length === 0 && !hasAdvanced) return null;
  return (
    <>
      <Menu>
        <MenuTrigger disableButtonEnhancement>
          <Button className={o.touch} appearance="subtle" size="small" icon={<MoreHorizontal16Regular />} disabled={c.act.busy} aria-label={t("office.mission.partActions", { title: a.title })} />
        </MenuTrigger>
        <MenuPopover>
          <MenuList>
            {directCommands.map((command) => (
              <MenuItem key={command} onClick={() => void c.run(command)}>
                {ACTION_KEYS[command] ? t(ACTION_KEYS[command]!) : command}
              </MenuItem>
            ))}
            {directCommands.length > 0 && <MenuDivider />}
            <MenuItem onClick={() => go("employee", a.employeeId)}>{t("office.mission.openEmployeeProfile", { name: a.employeeName })}</MenuItem>
            {hasAdvanced && (
              <>
                <MenuDivider />
                <MenuGroup>
                  <MenuGroupHeader>{t("office.mission.advancedMenuHeader")}</MenuGroupHeader>
                  {a.lastRun !== null && <MenuItem onClick={() => onInspectRun(a.id)}>{t("office.mission.inspectRunAction")}</MenuItem>}
                  {c.handOver && <MenuItem onClick={() => c.setDialog("hand_over")}>{t("office.mission.action.handOver")}</MenuItem>}
                  {c.repin && <MenuItem onClick={() => c.setDialog("repin")}>{t("office.mission.action.repin")}</MenuItem>}
                  {canCancel && (
                    <MenuItem className={o.dangerMenuItem} onClick={() => setConfirmCancel(true)}>
                      {t("office.mission.action.cancel")}
                    </MenuItem>
                  )}
                </MenuGroup>
              </>
            )}
          </MenuList>
        </MenuPopover>
      </Menu>
      <CancelConfirmDialog
        open={confirmCancel}
        title={a.title}
        busy={c.act.busy}
        onConfirm={() => {
          setConfirmCancel(false);
          void c.run("cancel");
        }}
        onCancel={() => setConfirmCancel(false)}
      />
    </>
  );
}

// ---- the plan: hierarchical interactive TreeView -----------------------------------------------------------------

// A part's brief begins with its title, which stands above it here: said once.
function goalBelowTitle(a: AssignmentView): string {
  const [goal, title] = [a.brief.goal.trim(), a.title.trim()];
  if (goal === title) return "";
  return goal.startsWith(`${title}\n`) ? goal.slice(title.length).trim() : goal;
}

function AssignmentTreeItem({
  node,
  depth,
  collapsedIds,
  onToggleCollapse,
  titleByUnitKey,
  go,
  onInspectRun,
  onDone,
  onLoadLatest,
}: {
  node: TreeNode;
  depth: number;
  collapsedIds: ReadonlySet<string>;
  onToggleCollapse: (id: string) => void;
  titleByUnitKey: ReadonlyMap<string, string>;
  go: Go;
  onInspectRun: (assignmentId: string) => void;
  onDone: () => void;
  onLoadLatest: () => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const a = node.a;
  const c = useCommands(a, onDone);
  const [showDetails, setShowDetails] = useState(false);
  const part = a.parentId !== null;
  const hasChildren = node.children.length > 0;
  const expanded = !collapsedIds.has(a.id);
  const progress = hasChildren ? branchProgress(node) : null;
  const isAttention = a.state === "BLOCKED" || a.state === "FAILED_FINAL";
  const isActive = a.state === "RUNNING" || a.state === "RECOVERING" || a.state === "AWAITING_ACCEPTANCE" || a.state === "REVIEWING";
  const isDone = a.state === "COMPLETED";
  const runAlert = a.lastRun !== null && (a.state === "BLOCKED" || a.lastRun.state === "failed" || a.lastRun.state === "interrupted");
  const extraRunDetail = runAlert && a.lastRun?.detail && !(a.reason ?? "").includes(a.lastRun.detail) ? a.lastRun.detail : null;
  const facts = [
    reviewText(t, a),
    a.planCount > 0 ? t("office.mission.plansGiven", { count: a.planCount }) : null,
    a.questionCount > 0 ? t("office.mission.questionsAskedCount", { count: a.questionCount }) : null,
  ].filter((f): f is string => f !== null);
  const friendlyDeps = a.brief.dependsOn.map((k) => titleByUnitKey.get(k) ?? k);
  const needsOwnerCallout = a.waitingOn !== null && a.waitingOn !== "team" && a.state !== "WAITING_FOR_SUBORDINATES";
  const showReasonLine = isAttention || (a.reason !== null && a.state !== "WAITING_FOR_SUBORDINATES" && a.state !== "COMPLETED");
  const trimmedGoal = goalBelowTitle(a);
  const showPartGoal = part && trimmedGoal !== "";
  const progressPct = progress !== null && progress.total > 0 ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <li
      role="treeitem"
      aria-expanded={hasChildren ? expanded : undefined}
      aria-level={depth + 1}
      aria-label={a.title}
      className={mergeClasses(s.treeNode, depth > 0 && depth <= INDENTED && s.treeNodeChild)}
    >
      <div
        className={mergeClasses(
          s.treeCard,
          depth === 0 ? s.treeCardRoot : hasChildren ? s.treeCardBranch : undefined,
          isAttention ? s.treeCardAttention : isDone ? s.treeCardDone : isActive ? s.treeCardActive : undefined,
        )}
      >
        <div className={s.treeRowLayout}>
          <div className={s.treeToggleSlot}>
            {hasChildren ? (
              <Button
                type="button"
                size="small"
                appearance="subtle"
                className={s.treeToggleBtn}
                icon={expanded ? <ChevronDown16Regular /> : <ChevronRight16Regular />}
                aria-label={expanded ? t("office.mission.collapseBranch", { title: a.title }) : t("office.mission.expandBranch", { title: a.title })}
                onClick={() => onToggleCollapse(a.id)}
              />
            ) : (
              <span
                className={mergeClasses(s.treeLeafDot, isDone && s.treeLeafDotDone, isActive && s.treeLeafDotActive, isAttention && s.treeLeafDotDanger)}
                aria-hidden
              />
            )}
          </div>
          <div className={s.treeContent}>
            <div className={s.rowHead}>
              <div className={s.rowMain}>
                <Text weight="semibold" size={300} className={mergeClasses(o.wrap, s.nodeTitle)}>
                  {a.title}
                </Text>
              </div>
              <div className={s.rowControls}>
                {progress !== null && (
                  <span className={mergeClasses(s.branchProgressPill, progress.done === progress.total && s.branchProgressDone)}>
                    <span className={s.branchMiniTrack} aria-hidden>
                      <span
                        className={s.branchMiniFill}
                        style={{
                          width: `${progressPct}%`,
                          backgroundColor: progress.done === progress.total ? tokens.colorPaletteGreenBackground3 : tokens.colorBrandBackground,
                        }}
                      />
                    </span>
                    <span>{t("office.mission.branchProgress", { done: progress.done, total: progress.total })}</span>
                  </span>
                )}
                <StateBadge text={ASSIGNMENT_STATE_TEXT[a.state]} state={a.state} />
                <Button
                  type="button"
                  size="small"
                  appearance="subtle"
                  icon={<Info16Regular />}
                  aria-expanded={showDetails}
                  aria-label={t("office.mission.nodeDetailsAria", { title: a.title })}
                  title={showDetails ? t("office.mission.nodeHideDetails") : t("office.mission.nodeDetails")}
                  onClick={() => setShowDetails((prev) => !prev)}
                />
                {part && <PartActions a={a} c={c} go={go} onInspectRun={onInspectRun} />}
              </div>
            </div>
            {showPartGoal && (
              <Text size={200} className={s.partGoalPreview} title={trimmedGoal}>
                {trimmedGoal}
              </Text>
            )}
            <div className={s.metaLine}>
              <EmployeeAvatar name={a.employeeName} employeeId={a.employeeId} size="xs" />
              <Link as="button" onClick={() => go("employee", a.employeeId)} style={{ fontSize: tokens.fontSizeBase200, fontWeight: 600 }}>
                {a.employeeName}
              </Link>
              {a.pinned.departmentName && <span className={s.deptChip}>{a.pinned.departmentName}</span>}
              {part &&
                a.brief.deliverables.map((d) => (
                  <span key={d.name} className={s.partFileChip}>
                    <Document16Regular aria-hidden style={{ flexShrink: 0, color: tokens.colorNeutralForeground3 }} />
                    <span>
                      {d.name}
                      {d.required ? "" : ` (${t("office.assign.optionalTag")})`}
                    </span>
                  </span>
                ))}
            </div>
            {friendlyDeps.length > 0 && a.state !== "COMPLETED" && (
              <div className={s.depStrip}>
                <Clock16Regular className={s.depIcon} aria-hidden />
                <span>{t("office.mission.waitsForFriendly", { deps: friendlyDeps.join(", ") })}</span>
              </div>
            )}
            {(showReasonLine || needsOwnerCallout) && (
              <Text size={200} className={mergeClasses(isAttention ? o.danger : o.warn, o.wrap)}>
                {showReasonLine ? (a.reason ?? "") : ""}
                {showReasonLine && a.reason && needsOwnerCallout ? " · " : ""}
                {needsOwnerCallout && a.waitingOn ? t("office.mission.waitingOnFriendly", { what: humanizeWaitingOn(a.waitingOn, t) }) : ""}
              </Text>
            )}
            {a.lastRun && (a.lastRun.state === "waiting_for_resources" || a.lastRun.state === "unschedulable") && (
              <Text size={200} className={mergeClasses(a.lastRun.state === "unschedulable" ? o.danger : o.warn, o.wrap)}>
                {t(RUN_STATE_KEYS[a.lastRun.state])}: {a.lastRun.waitingReason ?? t("office.run.noReasonGiven")}
              </Text>
            )}
            {extraRunDetail && (
              <Text size={200} className={mergeClasses(o.danger, o.wrap)}>
                {t("office.mission.runDetailLabel", { detail: extraRunDetail })}
              </Text>
            )}
            {(runAlert || (part && isAttention && (c.commands.includes("retry") || c.commands.includes("resume") || c.repin))) && (
              <div style={{ display: "flex", flexWrap: "wrap", alignItems: "center", gap: "8px", marginTop: "4px" }}>
                {part && isAttention && c.commands.includes("retry") && (
                  <Button size="small" appearance="primary" disabled={c.act.busy} onClick={() => void c.run("retry")}>
                    {t("office.mission.action.retry")}
                  </Button>
                )}
                {part && isAttention && c.commands.includes("resume") && (
                  <Button size="small" appearance="primary" disabled={c.act.busy} onClick={() => void c.run("resume")}>
                    {t("office.mission.action.resume")}
                  </Button>
                )}
                {part && isAttention && c.repin && (
                  <Button size="small" appearance="secondary" disabled={c.act.busy} onClick={() => c.setDialog("repin")}>
                    {t("office.mission.action.repin")}
                  </Button>
                )}
                {part && isAttention && (
                  <Link as="button" onClick={() => go("employee", a.employeeId)} style={{ fontSize: tokens.fontSizeBase200 }}>
                    {t("office.mission.openEmployeeProfile", { name: a.employeeName })}
                  </Link>
                )}
                {runAlert && (
                  <Link as="button" onClick={() => onInspectRun(a.id)} style={{ fontSize: tokens.fontSizeBase200 }}>
                    {t("office.mission.inspectRunAction")}
                  </Link>
                )}
              </div>
            )}
            {showDetails && (
              <div className={s.detailsDrawer} aria-label={t("office.mission.nodeDetailsAria", { title: a.title })}>
                <dl className={o.dl}>
                  {part && trimmedGoal !== "" && (
                    <>
                      <dt className={o.dt}>{t("office.mission.detailGoal")}</dt>
                      <dd className={mergeClasses(o.dd, s.plain)}>{trimmedGoal}</dd>
                    </>
                  )}
                  {part && a.brief.acceptanceCriteria.length > 0 && (
                    <>
                      <dt className={o.dt}>{t("office.mission.acceptedWhen")}</dt>
                      <dd className={o.dd}>
                        <ul className={s.criteriaList}>
                          {a.brief.acceptanceCriteria.map((criterion, idx) => (
                            <li key={`${idx}:${criterion}`} className={s.criteriaItem}>
                              <CheckmarkCircle16Regular className={s.criteriaIcon} aria-hidden />
                              <span>{criterion}</span>
                            </li>
                          ))}
                        </ul>
                      </dd>
                    </>
                  )}
                  <dt className={o.dt}>{t("office.mission.detailReviewer")}</dt>
                  <dd className={o.dd}>{facts.join(" · ")}</dd>
                  <dt className={o.dt}>{t("office.mission.detailAttempts")}</dt>
                  <dd className={o.dd}>
                    {a.employeeName}
                    {a.pinned.departmentName ? t("office.mission.deptWhenClaimed", { dept: a.pinned.departmentName }) : ""}
                    {t("office.mission.attemptsAndRevision", { attempts: a.attempts, revision: a.handoffRevision })}
                  </dd>
                  {a.target?.kind === "department" && (
                    <>
                      <dt className={o.dt}>{t("office.mission.detailRouting")}</dt>
                      <dd className={o.dd}>
                        {t("office.mission.givenThroughDepartment", {
                          department: a.target.departmentName ?? t("office.mission.aDepartment"),
                          revision: a.target.appointmentRevision === null ? "" : t("office.mission.appointmentRevision", { revision: a.target.appointmentRevision }),
                        })}
                      </dd>
                    </>
                  )}
                  {a.unitKey !== null && a.parentId !== null && (
                    <>
                      <dt className={o.dt}>{t("office.mission.detailPlanKey")}</dt>
                      <dd className={o.dd}>
                        {t("office.mission.partOfPlan", { key: a.unitKey })}
                        {a.brief.dependsOn.length > 0 ? t("office.mission.waitsForDeps", { deps: a.brief.dependsOn.map((k) => `“${k}”`).join(", ") }) : ""}
                      </dd>
                    </>
                  )}
                  {a.lastRun?.wakeReason && (
                    <>
                      <dt className={o.dt}>{t("office.mission.detailLastStart")}</dt>
                      <dd className={o.dd}>{t("office.mission.lastWake", { no: a.lastRun.attemptNo, why: a.lastRun.wakeReason })}</dd>
                    </>
                  )}
                </dl>
                {a.lastRun !== null && (
                  <div>
                    <Link as="button" onClick={() => onInspectRun(a.id)} style={{ fontSize: tokens.fontSizeBase200 }}>
                      {t("office.mission.inspectRunAction")}
                    </Link>
                  </div>
                )}
              </div>
            )}
            {part && (
              <>
                <ProblemBar problem={c.act.problem} onLoadLatest={onLoadLatest} />
                <CommandDialogs a={a} dialog={c.dialog} onClose={() => c.setDialog(null)} onDone={onDone} onLoadLatest={onLoadLatest} />
              </>
            )}
          </div>
        </div>
      </div>
      {hasChildren && expanded && (
        <ul
          role="group"
          className={mergeClasses(s.treeBranch, depth + 1 > INDENTED && s.treeBranchFlat)}
          aria-label={t("office.mission.partsOf", { title: a.title })}
        >
          {node.children.map((child) => (
            <AssignmentTreeItem
              key={child.a.id}
              node={child}
              depth={depth + 1}
              collapsedIds={collapsedIds}
              onToggleCollapse={onToggleCollapse}
              titleByUnitKey={titleByUnitKey}
              go={go}
              onInspectRun={onInspectRun}
              onDone={onDone}
              onLoadLatest={onLoadLatest}
            />
          ))}
        </ul>
      )}
    </li>
  );
}

// The plan: interactive collapsible TreeView from root assignment down through department leads and teammates.
function Plan({
  assignments,
  collapsedIds,
  onToggleCollapse,
  go,
  onInspectRun,
  onDone,
  onLoadLatest,
}: {
  assignments: AssignmentView[];
  collapsedIds: ReadonlySet<string>;
  onToggleCollapse: (id: string) => void;
  go: Go;
  onInspectRun: (assignmentId: string) => void;
  onDone: () => void;
  onLoadLatest: () => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const roots = treeOf(assignments);
  const titleByUnitKey = new Map<string, string>();
  for (const a of assignments) if (a.unitKey) titleByUnitKey.set(a.unitKey, a.title);
  return (
    <ul role="tree" className={s.planTree} aria-label={t("office.mission.assignmentsAria")}>
      {roots.map((node) => (
        <AssignmentTreeItem
          key={node.a.id}
          node={node}
          depth={0}
          collapsedIds={collapsedIds}
          onToggleCollapse={onToggleCollapse}
          titleByUnitKey={titleByUnitKey}
          go={go}
          onInspectRun={onInspectRun}
          onDone={onDone}
          onLoadLatest={onLoadLatest}
        />
      ))}
    </ul>
  );
}

// ---- who acts now, the questions, what was shared ---------------------------------------------------------------

// Who holds the mission's next move now, and why: the employees acting, the leads reviewing or asked a question, and the
// person, for what is theirs.
function ResponsibleNowCard({ m, go }: { m: MissionDetail; go: Go }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const hasOwnerAction = m.responsibleNow.some((r) => r.employeeId === null);
  if (m.responsibleNow.length === 0) {
    return (
      <section className={s.responsibleEmptyCard} aria-label={t("office.mission.responsibleNow")}>
        <div className={s.sectionTitleRow}>
          <IconBadge icon={<People16Regular />} tone="neutral" size="sm" />
          <Text weight="semibold" size={300}>
            {t("office.mission.responsibleNow")}
          </Text>
        </div>
        <Text size={200} className={o.muted}>
          {t("office.mission.nobodyNow")}
        </Text>
      </section>
    );
  }
  return (
    <section className={o.card} aria-label={t("office.mission.responsibleNow")}>
      <SectionHeader
        icon={<Flash16Regular />}
        tone={hasOwnerAction ? "warning" : "teal"}
        title={t("office.mission.responsibleNow")}
        extra={
          <Badge appearance="tint" color={hasOwnerAction ? "warning" : "informative"} size="small" style={{ borderRadius: "9999px" }}>
            {m.responsibleNow.length}
          </Badge>
        }
      />
      <ul className={mergeClasses(s.responsibleGrid, m.responsibleNow.length === 1 && s.responsibleGridSingle)} aria-label={t("office.mission.responsibleNowAria")}>
        {m.responsibleNow.map((r, i) => (
          <li key={`${r.assignmentId}:${i}`} className={mergeClasses(s.responsibleCard, r.employeeId === null && s.responsibleCardOwner)}>
            {r.employeeId !== null ? (
              <EmployeeAvatar name={r.name} employeeId={r.employeeId} size="sm" />
            ) : (
              <IconBadge icon={<Person16Regular />} tone="warning" size="md" />
            )}
            <div className={s.responsibleBody}>
              <Text size={300} className={o.wrap}>
                {r.employeeId !== null ? (
                  <Link as="button" inline onClick={() => go("employee", r.employeeId)}>
                    {r.name}
                  </Link>
                ) : (
                  <Text weight="semibold">{r.name}</Text>
                )}{" "}
                {r.what}
              </Text>
              <Text size={200} className={mergeClasses(o.muted, s.plain)}>
                {t("office.mission.why", { why: r.why })}
              </Text>
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

// One question: who asked whom, how it stands, the answer and who gave it, and every hop it took (to whom, why, when). A
// question asked of the person is answered here, against the version of the asker read.
function Question({ c, asker, assignments, onDone, onLoadLatest }: { c: ClarificationView; asker: AssignmentView | null; assignments: readonly AssignmentView[]; onDone: () => void; onLoadLatest: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const act = useAction();
  const [answer, setAnswer] = useState("");
  const to = c.addressee === "owner" ? t("office.mission.toYou") : (c.addresseeName ?? t("office.mission.toItsLead"));
  const answerable = c.state === "open" && c.addressee === "owner" && asker !== null && asker.actions.includes("answer");
  const send = async () => {
    if (asker === null) return;
    if (await act.run(() => office.command(asker.id, asker.version, "answer", { answer: answer.trim() }))) onDone();
  };
  return (
    <li className={o.item} aria-label={t("office.mission.questionAria", { name: c.askerName })}>
      <div className={o.between}>
        <Text weight="semibold" size={300} className={o.wrap}>
          {t("office.mission.questionHead", { asker: c.askerName, to })}
        </Text>
        <Badge appearance="tint" color={c.state === "open" ? "warning" : c.state === "answered" ? "success" : "subtle"} style={{ borderRadius: "9999px", flexShrink: 0 }}>
          {t(QUESTION_STATE_KEYS[c.state])}
        </Badge>
      </div>
      <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
        {t("office.mission.askedAt", { at: when(c.askedAt) })}
        {c.kind !== "information" ? ` · ${t(QUESTION_KIND_KEYS[c.kind])}` : ""}
      </Text>
      <Text className={s.plain}>{c.question}</Text>
      {c.answer !== null && (
        <div className={o.inset}>
          <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
            {t("office.mission.answeredBy", { by: humanizeActor(c.answeredBy, assignments, t).label, at: when(c.answeredAt) })}
          </Text>
          <Text size={200} className={s.plain}>
            {c.answer}
          </Text>
        </div>
      )}
      {c.route.length > 0 && (
        <ol className={s.route} aria-label={t("office.mission.routeAria")}>
          {c.route.map((hop, i) => (
            <li key={`${i}:${hop.at}`}>
              <Text size={200} className={s.plain}>
                {t("office.mission.routeHop", { to: hop.addressee === "owner" ? t("office.mission.routeToYou") : (hop.addresseeName ?? t("office.mission.toItsLead")), why: hop.why, at: when(hop.at) })}
              </Text>
            </li>
          ))}
        </ol>
      )}
      {answerable && (
        <form
          className={o.form}
          aria-label={t("office.mission.answerQuestionAria", { name: c.askerName })}
          onSubmit={(e) => {
            e.preventDefault();
            void send();
          }}
        >
          <Field label={t("office.mission.yourAnswer")} required>
            <Textarea value={answer} resize="vertical" onChange={(_, d) => setAnswer(d.value)} />
          </Field>
          <div>
            <Button type="submit" appearance="primary" disabled={act.busy || answer.trim() === ""}>
              {t("office.mission.sendAnswer")}
            </Button>
          </div>
        </form>
      )}
      <ProblemBar problem={act.problem} onLoadLatest={onLoadLatest} />
    </li>
  );
}

function Questions({ m, onDone, onLoadLatest }: { m: MissionDetail; onDone: () => void; onLoadLatest: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const openCount = m.clarifications.filter((c) => c.state === "open").length;
  return (
    <section className={mergeClasses(o.card, openCount > 0 && s.cardAttention)} aria-label={t("office.mission.questions")}>
      <SectionHeader
        icon={<QuestionCircle16Regular />}
        tone={openCount > 0 ? "warning" : "neutral"}
        title={t("office.mission.questions")}
        extra={
          openCount > 0 ? (
            <Badge appearance="tint" color="warning" size="small" style={{ borderRadius: "9999px" }}>
              {t("office.mission.openQuestionsCount", { count: openCount })}
            </Badge>
          ) : undefined
        }
      />
      <ul className={o.list} aria-label={t("office.mission.questionsAria")}>
        {m.clarifications.map((c) => (
          <Question key={c.id} c={c} asker={m.assignments.find((a) => a.id === c.askerAssignmentId) ?? null} assignments={m.assignments} onDone={onDone} onLoadLatest={onLoadLatest} />
        ))}
      </ul>
    </section>
  );
}

// One thing a lead shared with a part of its team: what (a source revision, or a part's hand-in -- its summary or in
// full), with whom, and whether it still holds. Taking it back asks first; every attempt that holds it is stopped.
function Share({ sh, leadName, assignments, onDone }: { sh: DataShareView; leadName: string; assignments: readonly AssignmentView[]; onDone: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const act = useAction();
  const restore = useRestoreFocusTarget();
  const [confirming, setConfirming] = useState(false);
  const revoked = sh.revokedAt !== null;
  const unit = sh.fromUnit ?? t("office.mission.unknownUnit");
  const what = sh.kind === "source" ? t("office.mission.shareSource", { revision: short(sh.sourceRevisionId, 8) }) : t(sh.mode === "full" ? "office.mission.shareHandoffFull" : "office.mission.shareHandoffSummary", { unit });
  const revoke = async () => {
    const ok = await act.run(() => office.revokeShare(sh.id));
    setConfirming(false);
    if (ok) onDone();
  };
  return (
    <li className={o.item} aria-label={t("office.mission.shareItemAria", { recipient: sh.recipientName, unit: sh.recipientUnit })}>
      <div className={o.between}>
        <Text size={200} weight="semibold" className={o.wrap}>
          {t("office.mission.shareLine", { lead: leadName, recipient: sh.recipientName, unit: sh.recipientUnit })}
        </Text>
        <div className={o.row} style={{ gap: "6px", flexShrink: 0 }}>
          <Badge appearance="tint" color={revoked ? "subtle" : "success"} style={{ borderRadius: "9999px", flexShrink: 0 }}>
            {revoked ? t("office.mission.shareRevoked") : t("office.mission.shareHolds")}
          </Badge>
          {!revoked && (
            <Button className={o.touch} size="small" disabled={act.busy} onClick={() => setConfirming(true)} {...restore}>
              {t("office.mission.revokeShare")}
            </Button>
          )}
        </div>
      </div>
      <Text size={200} className={o.wrap}>
        {what}
      </Text>
      <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
        {t("office.mission.sharedAt", { at: when(sh.sharedAt) })}
        {revoked ? t("office.mission.revokedMeta", { at: when(sh.revokedAt), by: humanizeActor(sh.revokedBy, assignments, t).label }) : ""}
      </Text>
      <ProblemBar problem={act.problem} />
      {confirming && (
        <Dialog open onOpenChange={(_, d) => !d.open && setConfirming(false)}>
          <DialogSurface className="orbit-touch">
            <DialogBody>
              <DialogTitle>{t("office.mission.revokeTitle")}</DialogTitle>
              <DialogContent className={o.form}>
                <Text className={o.wrap}>{t("office.mission.revokeMeans", { recipient: sh.recipientName, unit: sh.recipientUnit })}</Text>
              </DialogContent>
              <DialogActions>
                <Button onClick={() => setConfirming(false)}>{t("office.assign.cancel")}</Button>
                <Button appearance="primary" disabled={act.busy} onClick={() => void revoke()}>
                  {t("office.mission.revokeConfirm")}
                </Button>
              </DialogActions>
            </DialogBody>
          </DialogSurface>
        </Dialog>
      )}
    </li>
  );
}

// Where the mission's accepted result goes. What a person's word answered is shown at once, over the mission as last read
// -- the newer of the two by when the delivery last moved -- so the card says it even when the mission cannot be read
// again just then; the mission is read again after it all the same.
function Deliveries({ deliveries, reload }: { deliveries: readonly DeliveryView[]; reload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const answered = useAnswered<DeliveryView>();
  return (
    <section className={o.card} aria-label={t("office.mission.deliveries")}>
      <SectionHeader icon={<Send16Regular />} tone="neutral" title={t("office.mission.deliveries")} />
      <ul className={o.list}>
        {answered.over(deliveries).map((d) => (
          <DeliveryCard
            key={d.id}
            d={d}
            of="mission"
            onChanged={(x) => {
              answered.answer(x);
              reload();
            }}
            onReload={reload}
          />
        ))}
      </ul>
    </section>
  );
}

function Shares({ m, onDone }: { m: MissionDetail; onDone: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  return (
    <section className={o.card} aria-label={t("office.mission.shares")}>
      <SectionHeader icon={<Share16Regular />} tone="neutral" title={t("office.mission.shares")} />
      <Text size={200} className={o.muted}>
        {t("office.mission.sharesSub")}
      </Text>
      <ul className={o.list} aria-label={t("office.mission.sharesAria")}>
        {m.dataShares.map((sh) => (
          <Share key={sh.id} sh={sh} leadName={m.assignments.find((a) => a.id === sh.leadAssignmentId)?.employeeName ?? humanizeActor(sh.sharedBy, m.assignments, t).label} assignments={m.assignments} onDone={onDone} />
        ))}
      </ul>
    </section>
  );
}

// The mission's team room: every change its members' attempts made, in order -- which file, what it became, and whose
// attempt changed it. The room is a workbench shared by the mission's team; what was accepted is in the handoffs.
function TeamRoom({ missionId, go }: { missionId: string; go: Go }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const changes = useOfficeRead<TeamRoomChange[]>(() => office.teamRoom(missionId), [missionId], ["missions"], missionId);
  if (changes.data === null)
    return changes.error ? (
      <MessageBar intent="error">
        <MessageBarBody>{t("office.mission.teamRoomError", { error: changes.error })}</MessageBarBody>
      </MessageBar>
    ) : (
      <Spinner size="tiny" label={t("office.mission.readingTeamRoom")} />
    );
  if (changes.data.length === 0)
    return (
      <Text className={o.muted}>
        {t("office.mission.teamRoomEmpty")}
      </Text>
    );
  return (
    <ol className={o.list} aria-label={t("office.mission.teamRoomChangesAria")}>
      {changes.data.map((c, i) => (
        <li key={`${i}:${c.path}`} className={o.item}>
          <div className={o.row}>
            <Text weight="semibold" size={200} className={o.mono}>
              {c.path}
            </Text>
            <Text size={200} className={o.muted}>
              {c.sha256 === null ? t("office.mission.removed") : `${bytesText(c.size)} · ${short(c.sha256)}`}
            </Text>
          </div>
          <Text size={200} className={o.muted}>
            {when(c.at)} ·{" "}
            {c.employeeId !== null && c.employeeName !== null ? (
              <Link as="button" onClick={() => go("employee", c.employeeId)}>
                {c.employeeName}
              </Link>
            ) : (
              t("office.mission.attemptNoLongerOnRecord")
            )}
          </Text>
        </li>
      ))}
    </ol>
  );
}

// `commit`: of a result of the Software Factory's that came with a pull request, the one it is at (null: any other result).
function AcceptDialog({ h, commit, onClose, onConfirm, busy }: { h: HandoffView; commit: string | null; onClose: () => void; onConfirm: (note: string) => void; busy: boolean }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const [note, setNote] = useState("");
  return (
    <Dialog open onOpenChange={(_, d) => !d.open && onClose()}>
      <DialogSurface className="orbit-touch">
        <DialogBody>
          <DialogTitle>
            {t("office.mission.acceptTitle", { revision: h.revision })}
          </DialogTitle>
          <DialogContent className={o.form}>
            <Text>
              {t("office.mission.acceptConfirmBefore", { revision: h.revision })}
              <span className={o.mono}>{short(h.digest)}</span>
              {t("office.mission.acceptConfirmAfter")}
            </Text>
            {commit !== null && <Text>{t("factory.accept.what", { commit: short(commit) })}</Text>}
            {h.missing.length > 0 && (
              <MessageBar intent="warning">
                <MessageBarBody>{t("office.mission.missingRequired", { missing: h.missing.join(", ") })}</MessageBarBody>
              </MessageBar>
            )}
            <Field label={t("office.mission.noteLabel")} hint={t("office.mission.noteHint")}>
              <Input value={note} onChange={(_, d) => setNote(d.value)} />
            </Field>
          </DialogContent>
          <DialogActions>
            <Button onClick={onClose}>{t("office.assign.cancel")}</Button>
            <Button appearance="primary" disabled={busy} onClick={() => onConfirm(note.trim())}>
              {t("office.mission.acceptBtn", { revision: h.revision })}
            </Button>
          </DialogActions>
        </DialogBody>
      </DialogSurface>
    </Dialog>
  );
}

const SHOWN = /^(text\/(markdown|plain|csv)|application\/(json|pdf)|image\/(png|jpeg))$/;

function formatArtifactProvenance(
  t: I18nContextValue["t"],
  x: ArtifactView,
  handoffRevision: number,
  submitterLabel: string,
): string {
  const partSuffix = (ref: ArtifactSourceRef): string => (ref.unitKey && ref.unitKey !== "root" ? ` (${ref.unitKey})` : "");
  const via = x.attachedFrom ?? null;
  const origin = x.origin ?? null;
  if (via !== null) {
    if (origin !== null && origin.artifactId !== via.artifactId) {
      return t("office.mission.artifactOriginVia", {
        originBy: origin.employeeName || submitterLabel,
        originPart: partSuffix(origin),
        originRevision: origin.revision,
        viaBy: via.employeeName || submitterLabel,
        viaPart: partSuffix(via),
        viaRevision: via.revision,
      });
    }
    return t("office.mission.artifactAttachedFrom", {
      by: via.employeeName || submitterLabel,
      part: partSuffix(via),
      revision: via.revision,
    });
  }
  const by = origin?.employeeName || submitterLabel;
  const revision = origin?.revision ?? handoffRevision;
  return t("office.mission.artifactCreatedBy", { by, revision });
}

// `delivery`: of the hand-in that a Software Factory's work order is accepted by, how that delivery stands (null: any other).
function Handoff({
  h,
  a,
  assignments,
  pinnedSourceCount,
  delivery,
  onDone,
  onLoadLatest,
}: {
  h: HandoffView;
  a: AssignmentView | null;
  assignments: readonly AssignmentView[];
  pinnedSourceCount: number;
  delivery: FactoryDeliveryReviewView | null;
  onDone: () => void;
  onLoadLatest: () => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const act = useAction();
  const restore = useRestoreFocusTarget();
  const [revising, setRevising] = useState(false);
  const [criteria, setCriteria] = useState("");
  const [accepting, setAccepting] = useState(false);
  const [showTech, setShowTech] = useState(false);
  const reviewable = h.status === "submitted" && a !== null;
  const submitter = humanizeActor(h.submittedBy, assignments, t);
  const reviewer = h.review ? humanizeActor(h.review.by, assignments, t) : null;
  const claimBasisOf = (c: HandoffView["claims"][number]): "pinned_source" | "brief" | "web" | "external" => {
    if (c.supported) return "pinned_source";
    if (c.basis === "brief") return "brief";
    if (c.basis === "web" || c.web) return "web";
    return "external";
  };
  const supportedCount = h.claims.filter((c) => claimBasisOf(c) === "pinned_source").length;
  const briefCount = h.claims.filter((c) => claimBasisOf(c) === "brief").length;
  const webCount = h.claims.filter((c) => claimBasisOf(c) === "web").length;
  const externalCount = h.claims.filter((c) => claimBasisOf(c) === "external").length;
  const claimsSummaryParts = [
    t("office.mission.claimsHeading", { total: h.claims.length }),
    t("office.mission.claimsCountVerified", { count: supportedCount }),
    ...(briefCount > 0 ? [t("office.mission.claimsCountBrief", { count: briefCount })] : []),
    ...(webCount > 0 ? [t("office.mission.claimsCountWeb", { count: webCount })] : []),
    ...(externalCount > 0 || (briefCount === 0 && webCount === 0) ? [t("office.mission.claimsCountExternal", { count: externalCount })] : []),
  ];
  const review = async (command: AssignmentCommand, body: object) => {
    if (a === null) return;
    const ok = await act.run(() => office.command(a.id, a.version, command, { handoffDigest: h.digest, ...body }));
    setAccepting(false);
    if (ok) {
      setRevising(false);
      onDone();
    }
  };
  return (
    <article className={o.card} aria-label={t("office.mission.revisionAria", { revision: h.revision })}>
      <div className={o.between}>
        <div className={o.row}>
          <Text weight="semibold">{t("office.mission.revisionTitle", { revision: h.revision })}</Text>
          <Badge appearance="tint" color={h.status === "accepted" ? "success" : h.status === "submitted" ? "important" : "subtle"}>
            {t(HANDOFF_KEYS[h.status])}
          </Badge>
        </div>
        <Text size={200} className={mergeClasses(o.muted, o.wrap)} title={submitter.raw ?? undefined}>
          {t("office.mission.handedIn", { at: when(h.submittedAt), by: submitter.label }).replace(/^ · /, "")}
        </Text>
      </div>
      <Markdown text={h.summary} />
      {h.artifacts.length > 0 && (
        <ul className={o.list} aria-label={t("office.mission.artifactsAria", { revision: h.revision })}>
          {h.artifacts.map((x) => {
            const canPreview = SHOWN.test(x.mediaType);
            const provenance = formatArtifactProvenance(t, x, h.revision, submitter.label);
            return (
              <li key={x.id} className={s.fileRow}>
                <div className={o.stack} style={{ gap: "2px", minWidth: 0 }}>
                  <div className={o.row}>
                    <Link className="orbit-target" href={office.artifactHref(x.id)} {...(canPreview ? {} : { download: x.name })} target="_blank" rel="noopener noreferrer" style={{ fontWeight: 600 }}>
                      {!canPreview && <ArrowDownload16Regular aria-hidden />} {x.name}
                    </Link>
                    <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
                      {bytesText(x.size)}
                      {showTech ? ` · ${x.kind} · ${x.mediaType} · sha256 ${short(x.sha256)}` : ""}
                    </Text>
                  </div>
                  <Text size={100} className={mergeClasses(o.muted, o.wrap)}>
                    {provenance}
                  </Text>
                </div>
                {canPreview && (
                  <Link className="orbit-target" href={office.artifactHref(x.id)} download={x.name} target="_blank" rel="noopener noreferrer" style={{ fontSize: tokens.fontSizeBase200 }}>
                    <ArrowDownload16Regular aria-hidden /> {t("office.mission.downloadFile")}
                  </Link>
                )}
              </li>
            );
          })}
        </ul>
      )}
      {h.claims.length > 0 && (
        <div className={o.stack} style={{ gap: "8px" }}>
          <div className={o.stack} style={{ gap: "4px" }}>
            <div className={o.row} style={{ gap: "8px", flexWrap: "wrap" }}>
              <Text size={200} weight="semibold">
                {claimsSummaryParts.join(" · ")}
              </Text>
              <Badge appearance="outline" color={pinnedSourceCount === 0 ? "subtle" : "informative"} size="small">
                {pinnedSourceCount === 0 ? t("office.mission.noPinnedSourcesBadge") : t("office.mission.pinnedSourcesBadge", { count: pinnedSourceCount })}
              </Badge>
            </div>
            {(pinnedSourceCount === 0 || briefCount > 0 || webCount > 0 || externalCount > 0) && (
              <Text size={200} className={o.muted}>
                {pinnedSourceCount === 0 ? t("office.mission.claimsNoSourcesHint") : t("office.mission.claimsUnverifiedHint")}
              </Text>
            )}
          </div>
          <ul className={o.list} aria-label={t("office.mission.claimsAria", { revision: h.revision })}>
            {h.claims.map((c, i) => {
              const basis = claimBasisOf(c);
              const badgeColor = basis === "pinned_source" ? "success" : basis === "brief" ? "informative" : basis === "web" ? "subtle" : "warning";
              const badgeText =
                basis === "pinned_source"
                  ? t("office.mission.supported")
                  : basis === "brief"
                    ? t("office.mission.claimFromBrief")
                    : basis === "web"
                      ? t("office.mission.claimFromWeb")
                      : t("office.mission.notSupported");
              return (
                <li key={`${i}:${c.text}`} className={o.item}>
                  <div className={o.row}>
                    <Badge appearance="tint" color={badgeColor} title={basis === "pinned_source" ? t("office.mission.supported") : t("office.mission.claimsUnverifiedHint")}>
                      {badgeText}
                    </Badge>
                  </div>
                  <Text size={200} className={o.wrap}>
                    {c.text}
                  </Text>
                  {c.sources.map((src) => (
                    <Text key={`${src.label}:${src.revisionId}`} size={200} className={mergeClasses(o.muted, o.wrap)}>
                      [{src.label}] {src.locator}: “{src.excerpt}”
                    </Text>
                  ))}
                  {basis === "brief" && c.briefExcerpt && (
                    <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
                      {t("office.mission.briefExcerptLine", { excerpt: c.briefExcerpt })}
                    </Text>
                  )}
                  {c.web?.url && (
                    <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
                      {t("office.mission.webSourceLine", { url: c.web.url })}
                    </Text>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      {h.missing.length > 0 && (
        <MessageBar intent="warning">
          <MessageBarBody>{t("office.mission.missingDeliverables", { missing: h.missing.join(", "), revision: h.revision })}</MessageBarBody>
        </MessageBar>
      )}
      {h.review && reviewer && (
        <Text size={200} className={mergeClasses(o.muted, s.plain)} title={reviewer.raw ?? undefined}>
          {t("office.mission.reviewedBy", { by: reviewer.label, at: when(h.review.at) })}
          {h.review.note ? `: ${h.review.note}` : ""}
        </Text>
      )}
      {h.status === "submitted" && a !== null && a.reviewedBy === "lead" && (
        <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
          {a.leadName ? t("office.mission.leadReviewsIt", { name: a.leadName }) : t("office.mission.itsLeadReviewsIt")}
        </Text>
      )}
      {reviewable && a.actions.includes("accept") && delivery !== null && delivery.short.length > 0 && (
        <Callout tone="warn">
          <Text size={200} className={o.wrap}>
            {t("factory.accept.notYet", { target: t(`factory.target.${delivery.deliveryTarget}`), why: delivery.short.join("; ") })}
          </Text>
        </Callout>
      )}
      <div className={o.between}>
        {reviewable ? (
          <div className={o.row}>
            {a.actions.includes("request_revision") && (
              <Button
                className={o.touch}
                disabled={act.busy}
                onClick={() => {
                  if (!revising && criteria === "" && delivery !== null) setCriteria(whatFailed(delivery.checks, t));
                  setRevising(!revising);
                }}
              >
                {t("office.mission.requestRevision")}
              </Button>
            )}
            {a.actions.includes("accept") && (
              <Button className={o.touch} appearance="primary" disabled={act.busy} onClick={() => setAccepting(true)} {...restore}>
                {t("office.mission.acceptEllipsis")}
              </Button>
            )}
          </div>
        ) : (
          <span />
        )}
        <Button
          type="button"
          size="small"
          appearance="subtle"
          className={s.disclosureToggle}
          icon={showTech ? <ChevronUp16Regular /> : <ChevronDown16Regular />}
          iconPosition="after"
          aria-expanded={showTech}
          onClick={() => setShowTech((v) => !v)}
        >
          {showTech ? t("office.mission.hideTechnicalDetails") : t("office.mission.technicalDetails")}
        </Button>
      </div>
      {showTech && (
        <div className={s.detailsDrawer}>
          <dl className={o.dl}>
            <dt className={o.dt}>{t("office.mission.revisionDigestLabel")}</dt>
            <dd className={o.dd}>
              <span className={s.digestPill}>{short(h.digest)}</span>
            </dd>
          </dl>
        </div>
      )}
      {revising && (
        <form
          className={o.form}
          aria-label={t("office.mission.requestRevisionAria", { revision: h.revision })}
          onSubmit={(e) => {
            e.preventDefault();
            void review("request-revision", { criteria: criteria.trim() });
          }}
        >
          <Field label={t("office.mission.whatMustChange")} required hint={t("office.mission.whatMustChangeHint", { revision: h.revision, digest: short(h.digest) })}>
            <Textarea value={criteria} resize="vertical" onChange={(_, d) => setCriteria(d.value)} />
          </Field>
          <div>
            <Button type="submit" appearance="primary" disabled={act.busy || criteria.trim() === ""}>
              {t("office.mission.sendRequest")}
            </Button>
          </div>
        </form>
      )}
      <ProblemBar problem={act.problem} onLoadLatest={onLoadLatest} />
      {accepting && <AcceptDialog h={h} commit={delivery?.pullRequest.headCommit ?? null} busy={act.busy} onClose={() => setAccepting(false)} onConfirm={(note) => void review("accept", { note })} />}
    </article>
  );
}

// The hand-ins, grouped by the assignment that handed them in (in the order of the tree), newest revision first; a
// part's are its lead's to review, so only the root's offer a review here.
function HandIns({ m, onDone, onLoadLatest }: { m: MissionDetail; onDone: () => void; onLoadLatest: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const newestFirst = (list: HandoffView[]) => [...list].sort((x, y) => y.revision - x.revision);
  const order = flatten(treeOf(m.assignments));
  // Of a mission the Software Factory works on, how what it delivers stands: its work order's own hand-in is accepted by it.
  const factory = useMissionOrder(m.id);
  const deliveryOf = (a: AssignmentView | null) => (factory.data !== null && a !== null && factory.data.rootAssignmentId === a.id ? factory.data.deliveryReview : null);
  const groups: { key: string; a: AssignmentView | null; list: HandoffView[] }[] = order.map((a) => ({ key: a.id, a, list: newestFirst(m.handoffs.filter((h) => h.assignmentId === a.id)) }));
  // Hand-ins of an assignment the mission does not list: shown, never hidden (there is nothing to review them against).
  groups.push({ key: "", a: null, list: newestFirst(m.handoffs.filter((h) => !order.some((a) => a.id === h.assignmentId))) });
  const shown = groups.filter((g) => g.list.length > 0);
  if (shown.length === 0) {
    return (
      <>
        <FactoryMissionDeliveryReview order={factory} />
        <Text className={o.muted}>{t("office.mission.handoffsEmpty")}</Text>
      </>
    );
  }
  return (
    <>
      <FactoryMissionDeliveryReview order={factory} />
      {shown.map((g) => (
        <section key={g.key} className={s.group} aria-label={g.a === null ? t("office.mission.handInsOther") : t("office.mission.handInsOf", { title: g.a.title })}>
          {g.a !== null && (
            <div className={o.row}>
              <Text weight="semibold" size={400} className={o.wrap}>
                {g.a.title}
              </Text>
              <Text size={200} className={mergeClasses(o.muted, o.wrap)}>
                {t("office.mission.handInsBy", { name: g.a.employeeName, review: reviewText(t, g.a) })}
              </Text>
            </div>
          )}
          {g.list.map((h) => (
            <Handoff key={`${h.id}:${h.status}`} h={h} a={g.a} assignments={m.assignments} pinnedSourceCount={m.sourceRevisionIds.length} delivery={deliveryOf(g.a)} onDone={onDone} onLoadLatest={onLoadLatest} />
          ))}
        </section>
      ))}
    </>
  );
}

interface TimelineGroup {
  key: number;
  at: string;
  lastAt: string;
  actor: string;
  summary: string;
  count: number;
}

function collapseTimeline(items: readonly TimelineEntry[]): TimelineGroup[] {
  const out: TimelineGroup[] = [];
  for (const item of items) {
    const prev = out[out.length - 1];
    if (prev && prev.actor === item.actor && prev.summary === item.summary) {
      prev.count += 1;
      prev.lastAt = item.at;
    } else {
      out.push({ key: item.seq, at: item.at, lastAt: item.at, actor: item.actor, summary: item.summary, count: 1 });
    }
  }
  return out;
}

function MissionTimeline({ items, assignments }: { items: readonly TimelineEntry[]; assignments: readonly AssignmentView[] }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const [grouped, setGrouped] = useState(true);
  if (items.length === 0) return <Text className={o.muted}>{t("office.mission.timelineEmpty")}</Text>;
  const rows: TimelineGroup[] = grouped
    ? collapseTimeline(items)
    : items.map((item) => ({ key: item.seq, at: item.at, lastAt: item.at, actor: item.actor, summary: item.summary, count: 1 }));
  return (
    <div className={o.stack} style={{ gap: "12px" }}>
      <div className={o.between}>
        <Text weight="semibold" size={300}>
          {t("office.mission.tab.timeline")} ({items.length})
        </Text>
        <div className={o.row} style={{ gap: "4px" }}>
          <Button size="small" appearance={grouped ? "primary" : "subtle"} onClick={() => setGrouped(true)}>
            {t("office.mission.timelineCollapse")}
          </Button>
          <Button size="small" appearance={!grouped ? "primary" : "subtle"} onClick={() => setGrouped(false)}>
            {t("office.mission.timelineAll")}
          </Button>
        </div>
      </div>
      <ol className={s.timelineList}>
        {rows.map((row) => {
          const actor = humanizeActor(row.actor, assignments, t);
          return (
            <li key={row.key} className={mergeClasses(o.item, s.timelineItem)}>
              <span className={s.timelineDot} aria-hidden />
              <div className={o.between}>
                <Text size={200} className={o.muted} title={actor.raw ?? undefined}>
                  {whenSeconds(row.at)}
                  {row.count > 1 && row.lastAt !== row.at ? ` – ${whenSeconds(row.lastAt)}` : ""} · {actor.label}
                </Text>
                {row.count > 1 && (
                  <Badge appearance="tint" color="informative" size="small">
                    {t("office.mission.timelineRepeated", { count: row.count })}
                  </Badge>
                )}
              </div>
              <Text size={200} className={o.wrap}>
                {row.summary}
              </Text>
            </li>
          );
        })}
      </ol>
    </div>
  );
}

function MissionBriefCard({
  m,
  latestRootHandoff,
  showAdvanced,
  onToggleAdvanced,
}: {
  m: MissionDetail;
  latestRootHandoff: HandoffView | null;
  showAdvanced: boolean;
  onToggleAdvanced: () => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const creator = humanizeActor(m.createdBy, m.assignments, t);
  const hasDeliverables = m.deliverables.length > 0;
  const hasCriteria = m.acceptanceCriteria.length > 0;
  const repos = m.repositories ?? [];
  return (
    <section className={o.card} aria-label={t("office.mission.whatIsWanted")}>
      <SectionHeader icon={<Target16Regular />} tone="brand" title={t("office.mission.whatIsWanted")} />
      <div className={s.goalSpotlight}>
        <Text size={300} className={s.goalText}>
          {m.goal}
        </Text>
      </div>
      {(hasDeliverables || hasCriteria) && (
        <div className={mergeClasses(s.briefPanelsGrid, (!hasDeliverables || !hasCriteria) && s.briefPanelsSingle)}>
          {hasDeliverables && (
            <div className={s.briefSubPanel}>
              <div className={s.briefSubHeader}>
                <Document16Regular aria-hidden />
                <Text size={200} weight="semibold">
                  {t("office.assign.deliverables")}
                </Text>
              </div>
              <div className={s.deliverablesList} role="group" aria-label={t("office.assign.deliverables")}>
                {m.deliverables.map((d) => {
                  const delivered = latestRootHandoff !== null && latestRootHandoff.artifacts.some((art) => art.name === d.name);
                  const isMissing = latestRootHandoff !== null && d.required && (!delivered || latestRootHandoff.missing.includes(d.name));
                  return (
                    <div key={d.name} className={s.deliverableRow}>
                      <span className={s.deliverableName}>
                        <Document16Regular className={s.deliverableIcon} aria-hidden />
                        <Text size={200} weight="medium" className={o.wrap}>
                          {d.name}
                          {d.required ? "" : ` (${t("office.assign.optionalTag")})`}
                        </Text>
                      </span>
                      {latestRootHandoff !== null && delivered && !isMissing && (
                        <Badge appearance="tint" color="success" size="small">
                          {t("office.mission.deliverableDelivered", { revision: latestRootHandoff.revision })}
                        </Badge>
                      )}
                      {latestRootHandoff !== null && isMissing && (
                        <Badge appearance="tint" color="danger" size="small">
                          {t("office.mission.deliverableNotDelivered", { revision: latestRootHandoff.revision })}
                        </Badge>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>
          )}
          {hasCriteria && (
            <div className={s.briefSubPanel}>
              <div className={s.briefSubHeader}>
                <CheckmarkCircle16Regular aria-hidden />
                <Text size={200} weight="semibold">
                  {t("office.mission.acceptedWhen")}
                </Text>
              </div>
              <ul className={s.criteriaList}>
                {m.acceptanceCriteria.map((criterion, idx) => (
                  <li key={`${idx}:${criterion}`} className={s.criteriaItem}>
                    <CheckmarkCircle16Regular className={s.criteriaIcon} aria-hidden />
                    <span>{criterion}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}
      <dl className={s.briefMetaGrid}>
        {m.target !== null && (
          <div className={s.briefMetaCell}>
            <dt className={s.briefMetaTerm}>{t("office.mission.givenTo")}</dt>
            <dd className={s.briefMetaValue}>{givenToPlainText(t, m.target)}</dd>
          </div>
        )}
        {repos.length > 0 && (
          <div className={s.briefMetaCell}>
            <dt className={s.briefMetaTerm}>{t("office.repos.title")}</dt>
            <dd className={s.briefMetaValue}>
              <div className={s.repoChipRow}>
                {repos.map((r) => (
                  <span key={`${r.source}:${r.fullName}:${r.branch ?? ""}`} className={s.repoChip}>
                    <Code16Regular aria-hidden style={{ flexShrink: 0 }} />
                    <span>
                      {r.fullName}
                      {r.branch === null ? "" : ` (${r.branch})`}
                    </span>
                  </span>
                ))}
              </div>
            </dd>
          </div>
        )}
        <div className={s.briefMetaCell}>
          <dt className={s.briefMetaTerm}>{t("office.mission.created")}</dt>
          <dd className={s.briefMetaValue} title={creator.raw ?? undefined}>
            {t("office.mission.createdBy", { at: when(m.createdAt), by: creator.label })}
          </dd>
        </div>
      </dl>
      <Button
        type="button"
        size="small"
        appearance="subtle"
        className={s.disclosureToggle}
        icon={showAdvanced ? <ChevronUp16Regular /> : <ChevronDown16Regular />}
        iconPosition="after"
        aria-expanded={showAdvanced}
        onClick={onToggleAdvanced}
      >
        {showAdvanced ? t("office.mission.hideAdvancedDetails") : t("office.mission.advancedDetails")}
      </Button>
      {showAdvanced && (
        <div className={s.detailsDrawer}>
          <dl className={o.dl}>
            {m.target !== null && (
              <>
                <dt className={o.dt}>{t("office.mission.detailRouting")}</dt>
                <dd className={o.dd}>{givenToText(t, m.target)}</dd>
              </>
            )}
            {!hasDeliverables && (
              <>
                <dt className={o.dt}>{t("office.assign.deliverables")}</dt>
                <dd className={o.dd}>{t("office.mission.noneNamed")}</dd>
              </>
            )}
            {!hasCriteria && (
              <>
                <dt className={o.dt}>{t("office.mission.acceptedWhen")}</dt>
                <dd className={o.dd}>{t("office.mission.noCriteriaNamed")}</dd>
              </>
            )}
            <dt className={o.dt}>{t("office.mission.acceptedBy")}</dt>
            <dd className={o.dd}>{m.acceptanceMode === "owner_review" ? t("office.mission.ownerYou") : t("office.mission.itsManager")}</dd>
            <dt className={o.dt}>{t("office.sources.title")}</dt>
            <dd className={o.dd}>{m.sourceRevisionIds.length === 0 ? t("office.mission.nonePinned") : t("office.mission.sourcesPinned", { count: m.sourceRevisionIds.length })}</dd>
            {repos.length === 0 && (
              <>
                <dt className={o.dt}>{t("office.repos.title")}</dt>
                <dd className={o.dd}>{t("office.mission.none")}</dd>
              </>
            )}
          </dl>
        </div>
      )}
    </section>
  );
}

export function MissionPage({ id, tab, go }: { id: string; tab: string | null; go: Go }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const { isMobile } = useViewport();
  const mission = useOfficeRead<MissionDetail>(() => office.mission(id), [id], ["missions", "inbox"], id);
  const [runAssignmentId, setRunAssignmentId] = useState<string | null>(null);
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set());
  const [showBriefAdvanced, setShowBriefAdvanced] = useState(false);
  const current: MissionTab = (MISSION_TABS as readonly string[]).includes(tab ?? "") ? (tab as MissionTab) : "overview";
  if (mission.data === null)
    return mission.error ? (
      <MessageBar intent="error">
        <MessageBarBody>{mission.error}</MessageBarBody>
      </MessageBar>
    ) : (
      <Spinner label={t("office.mission.reading")} />
    );
  const m = mission.data;
  const roots = treeOf(m.assignments);
  const branchIds = collectBranchIds(roots);
  const allCollapsed = branchIds.length > 0 && branchIds.every((bid) => collapsedIds.has(bid));
  const toggleCollapse = (assignmentId: string) =>
    setCollapsedIds((prev) => {
      const next = new Set(prev);
      if (next.has(assignmentId)) next.delete(assignmentId);
      else next.add(assignmentId);
      return next;
    });
  const toggleAllBranches = () => setCollapsedIds(allCollapsed ? new Set() : new Set(branchIds));
  const ordered = flatten(roots);
  const root = m.assignments.find((a) => a.id === m.assignment.id) ?? m.assignments.find((a) => a.parentId === null) ?? null;
  const selectedRunAssignment = (runAssignmentId !== null ? ordered.find((a) => a.id === runAssignmentId) : undefined) ?? root ?? ordered[0] ?? null;
  const inspectRun = (assignmentId: string) => {
    setRunAssignmentId(assignmentId);
    go("mission", id, "run");
  };
  const reload = () => void mission.reload();
  // A mission whose work was split into parts has a team room (the tab shows when asked for by its address too).
  const parts = m.assignments.filter((a) => a.parentId !== null);
  const hasTeam = parts.length > 0 || current === "team";
  const advancedTabs = ADVANCED_MISSION_TABS.filter((tabKey): tabKey is "timeline" | "team" | "run" => tabKey !== "team" || hasTeam);
  const onAdvancedTab = (ADVANCED_MISSION_TABS as readonly string[]).includes(current);
  // The root's question, when the mission lists it, is answered where the questions are.
  const rootAsked = root !== null && m.clarifications.some((c) => c.askerAssignmentId === root.id && c.state === "open" && c.addressee === "owner");
  const hasOpenQuestions = m.clarifications.some((c) => c.state === "open");
  const doneCount = parts.filter((p) => p.state === "COMPLETED").length;
  const awaitingCount = parts.filter((p) => p.state === "AWAITING_ACCEPTANCE" || p.state === "REVIEWING").length;
  const workingCount = parts.filter((p) => p.state === "RUNNING" || p.state === "RECOVERING" || p.state === "ASSIGNED" || p.state === "ANSWERING" || p.state === "WAITING_FOR_SUBORDINATES").length;
  const blockedCount = parts.filter((p) => p.state === "BLOCKED" || p.state === "FAILED_FINAL").length;
  const queuedCount = parts.filter((p) => p.state === "QUEUED").length;
  const donePct = parts.length > 0 ? Math.round((doneCount / parts.length) * 100) : 0;
  const rootRunWaiting = root?.lastRun && (root.lastRun.state === "waiting_for_resources" || root.lastRun.state === "unschedulable") ? root.lastRun : null;
  const awaitingOwnerAcceptance = root?.state === "AWAITING_ACCEPTANCE" && root.actions.includes("accept");
  const latestRootHandoff = root === null ? null : (m.handoffs.filter((h) => h.assignmentId === root.id).sort((x, y) => y.revision - x.revision)[0] ?? null);
  return (
    <div className={o.page}>
      <section className={o.heroCard} aria-label={m.title}>
        <div className={o.between} style={{ alignItems: "flex-start" }}>
          <Text as="h2" weight="semibold" size={600} className={mergeClasses(o.wrap, o.headingReset, s.heroTitle)}>
            {m.title}
          </Text>
          {m.handoffs.length > 0 && current !== "handoffs" && (
            <Button size="small" appearance="primary" onClick={() => go("mission", id, "handoffs")}>
              {awaitingOwnerAcceptance ? t("office.mission.reviewAndAccept", { count: m.handoffs.length }) : t("office.mission.jumpHandoffs", { count: m.handoffs.length })}
            </Button>
          )}
        </div>
        <div className={s.heroMetaBar}>
          <div className={o.row}>
            <StateBadge text={ASSIGNMENT_STATE_TEXT[m.assignment.state]} state={m.assignment.state} />
            <EmployeeAvatar name={m.assignment.employeeName} employeeId={m.assignment.employeeId} size="xs" />
            <Text size={200} className={o.wrap}>
              {t("office.mission.heldByPrefix")}
              <Link as="button" onClick={() => go("employee", m.assignment.employeeId)}>
                {m.assignment.employeeName}
              </Link>
              {m.deadline ? t("office.work.due", { at: when(m.deadline) }) : ""}
              {m.nextAction ? t("office.work.next", { next: m.nextAction }) : ""}
            </Text>
          </div>
          <AsOf at={mission.loadedAt} refreshError={mission.refreshError} />
        </div>
        {m.assignment.state === "QUEUED" && m.queuedBehind && <QueuedBehindCallout employeeName={m.assignment.employeeName} queuedBehind={m.queuedBehind} go={go} />}
        {parts.length > 0 && (
          <div className={s.progressWrap}>
            <div className={s.progressTrack} aria-hidden>
              {doneCount > 0 && <div style={{ flexGrow: doneCount, backgroundColor: tokens.colorPaletteGreenBackground3 }} />}
              {awaitingCount > 0 && <div style={{ flexGrow: awaitingCount, backgroundColor: tokens.colorPaletteMarigoldBackground3 }} />}
              {workingCount > 0 && <div style={{ flexGrow: workingCount, backgroundColor: tokens.colorBrandBackground }} />}
              {blockedCount > 0 && <div style={{ flexGrow: blockedCount, backgroundColor: tokens.colorPaletteRedBackground3 }} />}
              {queuedCount > 0 && <div style={{ flexGrow: queuedCount, backgroundColor: tokens.colorNeutralStroke1 }} />}
            </div>
            <div className={s.progressLegend}>
              <div className={s.progressLegendItems}>
                <Text size={200} weight="semibold" className={s.legendStat}>
                  <span className={s.legendDot} style={{ backgroundColor: tokens.colorPaletteGreenBackground3 }} aria-hidden />
                  {t("office.mission.progressParts", { done: doneCount, total: parts.length })}
                </Text>
                {awaitingCount > 0 && (
                  <Text size={200} className={mergeClasses(o.warn, s.legendStat)}>
                    <span className={s.legendDot} style={{ backgroundColor: tokens.colorPaletteMarigoldBackground3 }} aria-hidden />
                    {t("office.mission.progressAwaiting", { count: awaitingCount })}
                  </Text>
                )}
                {workingCount > 0 && (
                  <Text size={200} className={mergeClasses(o.muted, s.legendStat)}>
                    <span className={s.legendDot} style={{ backgroundColor: tokens.colorBrandBackground }} aria-hidden />
                    {t("office.mission.progressWorking", { count: workingCount })}
                  </Text>
                )}
                {blockedCount > 0 && (
                  <Text size={200} className={mergeClasses(o.danger, s.legendStat)}>
                    <span className={s.legendDot} style={{ backgroundColor: tokens.colorPaletteRedBackground3 }} aria-hidden />
                    {t("office.mission.progressBlocked", { count: blockedCount })}
                  </Text>
                )}
                {queuedCount > 0 && (
                  <Text size={200} className={mergeClasses(o.muted, s.legendStat)}>
                    <span className={s.legendDot} style={{ backgroundColor: tokens.colorNeutralStroke1 }} aria-hidden />
                    {t("office.mission.progressQueued", { count: queuedCount })}
                  </Text>
                )}
              </div>
              <Text size={200} className={s.progressPct}>
                {donePct}%
              </Text>
            </div>
          </div>
        )}
        {rootRunWaiting && (
          <Callout tone={rootRunWaiting.state === "unschedulable" ? "danger" : "warn"} icon={<Warning16Regular />}>
            <div className={o.between}>
              <div className={o.stack} style={{ gap: "2px", flexGrow: 1 }}>
                <Text size={200} weight="semibold">
                  {t(RUN_STATE_KEYS[rootRunWaiting.state])}: {rootRunWaiting.waitingReason ?? t("office.run.noReasonGiven")}
                </Text>
                <Text size={200}>{t(rootRunWaiting.state === "unschedulable" ? "office.mission.unschedulableExplain" : "office.mission.resourceWaitExplain")}</Text>
              </div>
              {current !== "run" && root && (
                <Button size="small" onClick={() => inspectRun(root.id)} style={{ flexShrink: 0 }}>
                  {t("office.mission.inspectLastRun")}
                </Button>
              )}
            </div>
          </Callout>
        )}
      </section>
      {isMobile ? (
        <MobileSectionSelect
          value={current}
          ariaLabel={t("office.mission.tabsAria")}
          options={[...PRIMARY_MISSION_TABS, ...advancedTabs].map((tabKey) => ({
            value: tabKey,
            label: `${t(TAB_KEYS[tabKey])}${tabKey === "handoffs" && m.handoffs.length > 0 ? ` (${m.handoffs.length})` : ""}`,
          }))}
          onChange={(next) => go("mission", id, next)}
        />
      ) : (
        <div className={o.tabStrip}>
          <div className={s.tabBarRow}>
            <div className={`${s.tabBarMain} orbit-hscroll`}>
              <TabList selectedValue={onAdvancedTab ? "" : current} onTabSelect={(_, d) => go("mission", id, d.value as string)} aria-label={t("office.mission.tabsAria")}>
                {PRIMARY_MISSION_TABS.map((tabKey) => (
                  <Tab key={tabKey} value={tabKey}>
                    {t(TAB_KEYS[tabKey])}
                    {tabKey === "handoffs" && m.handoffs.length > 0 ? ` (${m.handoffs.length})` : ""}
                  </Tab>
                ))}
              </TabList>
            </div>
            <Menu>
              <MenuTrigger disableButtonEnhancement>
                <Button
                  size="small"
                  appearance="subtle"
                  icon={<Settings16Regular />}
                  className={mergeClasses(s.advancedTabBtn, onAdvancedTab && s.advancedTabBtnActive)}
                  aria-label={t("office.mission.tab.advancedAria")}
                >
                  {onAdvancedTab ? t("office.mission.tab.advancedActive", { tab: t(TAB_KEYS[current]) }) : t("office.mission.tab.advanced")}{" "}
                  <ChevronDown16Regular aria-hidden style={{ verticalAlign: "middle", marginLeft: "2px" }} />
                </Button>
              </MenuTrigger>
              <MenuPopover>
                <MenuList>
                  <MenuGroup>
                    <MenuGroupHeader>{t("office.mission.advancedMenuHeader")}</MenuGroupHeader>
                    {advancedTabs.map((tabKey) => (
                      <MenuItem key={tabKey} onClick={() => go("mission", id, tabKey)}>
                        <div className={s.menuItemBody}>
                          <Text weight={current === tabKey ? "semibold" : "regular"}>{t(TAB_KEYS[tabKey])}</Text>
                          <span className={s.menuItemSub}>{t(ADVANCED_TAB_DESC[tabKey])}</span>
                        </div>
                      </MenuItem>
                    ))}
                  </MenuGroup>
                </MenuList>
              </MenuPopover>
            </Menu>
          </div>
        </div>
      )}

      {current === "overview" && (
        <div className={s.overviewStack}>
          {/* A work order of the Software Factory's: where it stands, and what waits for its owner, before the whole of its text. */}
          <FactoryOrderTimeline missionId={m.id} />
          <MissionBriefCard
            m={m}
            latestRootHandoff={latestRootHandoff}
            showAdvanced={showBriefAdvanced}
            onToggleAdvanced={() => setShowBriefAdvanced((v) => !v)}
          />
          <MissionOrigin missionId={m.id} go={go} />
          {m.confined !== null && <ReviewDrafts of={{ mission: m.id }} go={go} />}
          <ResponsibleNowCard m={m} go={go} />
          {hasOpenQuestions && <Questions m={m} onDone={reload} onLoadLatest={reload} />}
          <section className={o.card} aria-label={t("office.mission.plan")}>
            <SectionHeader
              icon={<Organization16Regular />}
              tone="brand"
              title={t("office.mission.plan")}
              extra={
                branchIds.length > 0 ? (
                  <Button size="small" appearance="subtle" onClick={toggleAllBranches}>
                    {allCollapsed ? t("office.mission.expandAll") : t("office.mission.collapseAll")}
                  </Button>
                ) : undefined
              }
              actions={root ? <AssignmentActions a={root} answerHere={!rootAsked} onDone={reload} onLoadLatest={reload} /> : undefined}
            />
            <Plan
              assignments={m.assignments}
              collapsedIds={collapsedIds}
              onToggleCollapse={toggleCollapse}
              go={go}
              onInspectRun={inspectRun}
              onDone={reload}
              onLoadLatest={reload}
            />
          </section>
          {!hasOpenQuestions && m.clarifications.length > 0 && <Questions m={m} onDone={reload} onLoadLatest={reload} />}
          {m.dataShares.length > 0 && <Shares m={m} onDone={reload} />}
          {m.deliveries.length > 0 && <Deliveries deliveries={m.deliveries} reload={reload} />}
        </div>
      )}

      {current === "timeline" && (
        <section className={o.card} aria-label={t("office.mission.tab.timeline")}>
          <MissionTimeline items={m.timeline} assignments={m.assignments} />
        </section>
      )}

      {current === "communication" && <MissionCommunication m={m} />}

      {current === "handoffs" && m.confined !== null && <ReviewDrafts of={{ mission: m.id }} go={go} />}
      {current === "handoffs" && <HandIns m={m} onDone={reload} onLoadLatest={reload} />}

      {current === "team" && (
        <section className={o.card} aria-label={t("office.mission.tab.team")}>
          <TeamRoom missionId={m.id} go={go} />
        </section>
      )}

      {current === "run" && (
        <section className={o.card} aria-label={t("office.mission.tab.run")}>
          {ordered.length > 1 && selectedRunAssignment && (
            <Field label={t("office.mission.runForAssignment")}>
              <Select
                aria-label={t("office.mission.runAssignmentAria")}
                value={selectedRunAssignment.id}
                onChange={(_, d) => setRunAssignmentId(d.value)}
              >
                {ordered.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.employeeName} — {a.title} ({ASSIGNMENT_STATE_TEXT[a.state]}
                    {a.lastRun ? ` · ${t(RUN_STATE_KEYS[a.lastRun.state])}` : ""})
                  </option>
                ))}
              </Select>
            </Field>
          )}
          {selectedRunAssignment?.lastRun ? <RunDetails run={selectedRunAssignment.lastRun} /> : <Text className={o.muted}>{t("office.mission.runEmpty")}</Text>}
        </section>
      )}
    </div>
  );
}
