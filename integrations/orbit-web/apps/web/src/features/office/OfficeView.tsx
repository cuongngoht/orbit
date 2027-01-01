// THE VIRTUAL OFFICE of the account: Orbit Today (what waits for the person, with or without a company), its overview
// (what needs the owner, who executes and who waits for whom), its
// workforce (departments and AI employees, on the floor or in a list), the work, what needs the owner and its automation
// (its schedules and the templates external systems ask from) -- and one employee or one mission, each its own screen with a way back. Every place is in the URL
// (`#/office/...`, the workforce's filters included), so a reload or a link comes back to it. Nothing here needs an AI
// connection to open: hiring and work say where to connect one.
import { Button, Text, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import { ArrowLeft20Regular, CalendarCheckmark16Regular, DataTrending16Regular, Navigation20Regular, ShieldLock16Regular } from "@fluentui/react-icons";
import type { AuthAccount } from "@orbit-web/contracts";
import { useCallback, useEffect, useRef, useState, type ReactElement } from "react";
import {
  IconBadge,
  InboxActionIcon,
  OfficeIcon,
  OverviewIcon,
  RosterIcon,
  ScheduleIcon,
  WorkMissionIcon,
  toneColor,
  type IconTone,
} from "../../components/SectionIcons";
import { isAutomationPage, isOfficeDetail, officeParamsKey, type AutomationPage as AutomationPlace, type OfficeGo, type OfficeKeep, type OfficePage, type OfficeParams } from "../../hooks/useHashRoute";
import { useViewport } from "../../hooks/useViewport";
import { useI18n, type MessageKey } from "../../i18n";
import { TodayBriefingPage } from "../today/Briefing";
import { CeoPlanPage } from "../today/CeoPlan";
import { briefingIn, planIn } from "../today/day";
import { TodayItemPage } from "../today/TodayItemPage";
import { TodayPage } from "../today/TodayPage";
import { CompanyGoingPage } from "./CompanyGoing";
import { CompanySettingsPage } from "./CompanySettingsPage";
import { DepartmentSettingsPage } from "./DepartmentSettingsPage";
import { EmployeePage } from "./EmployeePage";
import { InboxPage } from "./InboxPage";
import { MissionPage } from "./MissionPage";
import { OverviewPage } from "./OverviewPage";
import { PerformancePage } from "./PerformancePage";
import { AutomationPage } from "./AutomationPage";
import { WorkforcePage } from "./WorkforcePage";
import { WorkPage } from "./WorkPage";

type Go = OfficeGo;

// The office's own places, in the order its navigation shows them. Each later release adds its entry together with the
// page that works (Automation holds the schedules and, since the Enterprise API, the mission templates).
const NAV: { page: OfficePage; labelKey: MessageKey; tone: IconTone; icon: (active: boolean) => ReactElement }[] = [
  { page: "today", labelKey: "office.nav.today", tone: "warning", icon: () => <CalendarCheckmark16Regular /> },
  { page: "overview", labelKey: "office.nav.overview", tone: "brand", icon: (active) => <OverviewIcon size={16} active={active} /> },
  { page: "workforce", labelKey: "office.nav.workforce", tone: "brand", icon: (active) => <RosterIcon size={16} active={active} /> },
  { page: "work", labelKey: "office.nav.work", tone: "teal", icon: (active) => <WorkMissionIcon size={16} active={active} /> },
  { page: "inbox", labelKey: "office.nav.inbox", tone: "warning", icon: (active) => <InboxActionIcon size={16} active={active} /> },
  { page: "performance", labelKey: "office.nav.performance", tone: "teal", icon: () => <DataTrending16Regular /> },
  { page: "automation", labelKey: "office.nav.automation", tone: "teal", icon: (active) => <ScheduleIcon size={16} active={active} /> },
  { page: "company", labelKey: "office.nav.company", tone: "neutral", icon: () => <ShieldLock16Regular /> },
];

const TOP_LEVEL: readonly OfficePage[] = NAV.map((n) => n.page);

const TITLE_KEYS: Record<OfficePage, MessageKey> = {
  today: "office.nav.today",
  overview: "office.nav.overview",
  workforce: "office.nav.workforce",
  work: "office.nav.work",
  inbox: "office.nav.inbox",
  performance: "office.nav.performance",
  automation: "office.nav.automationSchedules",
  company: "office.nav.company",
  employee: "office.nav.employee",
  department: "office.nav.department",
  mission: "office.nav.mission",
};

// Automation's pages, each by its own title.
const AUTOMATION_TITLE_KEYS: Record<AutomationPlace, MessageKey> = {
  sources: "office.nav.automationSources",
  rules: "office.nav.automationRules",
  grants: "office.nav.automationGrants",
  templates: "office.nav.automationTemplates",
  destinations: "office.nav.automationDestinations",
  schedules: "office.nav.automationSchedules",
  history: "office.nav.automationHistory",
};

// A page's filters as one key: another set of filters is another page (its own reads, its own state).

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", height: "100%", minHeight: 0, minWidth: 0, backgroundColor: tokens.colorNeutralBackground1 },
  top: {
    backgroundColor: "var(--orbit-header-bg)",
    backdropFilter: "blur(12px)",
    WebkitBackdropFilter: "blur(12px)",
    ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke2),
    paddingTop: "max(10px, env(safe-area-inset-top))",
    paddingBottom: "10px",
    paddingLeft: "20px",
    paddingRight: "20px",
    "@media (max-width: 639px)": { paddingLeft: "8px", paddingRight: "8px" },
    flexShrink: 0,
  },
  // The title and the navigation share a row while both fit whole; when they do not (a tablet, a narrow window beside the
  // sidebar), the navigation wraps onto a row of its own -- never over the Back button or the title.
  topInner: { maxWidth: "1160px", width: "100%", marginLeft: "auto", marginRight: "auto", display: "flex", flexWrap: "wrap", alignItems: "center", justifyContent: "space-between", columnGap: "12px", rowGap: "8px", minWidth: 0 },
  left: { display: "flex", alignItems: "center", gap: "10px", minWidth: 0, flexGrow: 1 },
  title: { minWidth: 0, overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" },
  subnavBar: {
    backgroundColor: "var(--orbit-header-bg)",
    ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke2),
    paddingTop: "8px",
    paddingBottom: "8px",
    paddingLeft: "8px",
    paddingRight: "8px",
    flexShrink: 0,
  },
  pillTrack: {
    display: "inline-flex",
    alignItems: "center",
    gap: "2px",
    paddingTop: "3px",
    paddingRight: "3px",
    paddingBottom: "3px",
    paddingLeft: "3px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    // On a row of its own narrower than its pills, the track scrolls them rather than overflowing the page.
    flexShrink: 1,
    minWidth: 0,
    maxWidth: "100%",
    overflowX: "auto",
  },
  subnavMobile: { maxWidth: "1160px", width: "100%", marginLeft: "auto", marginRight: "auto", display: "flex", alignItems: "center", gap: "2px", overflowX: "auto", minWidth: 0 },
  tab: {
    flexShrink: 0,
    minHeight: "30px",
    borderRadius: "9999px",
    fontWeight: tokens.fontWeightRegular,
    color: tokens.colorNeutralForeground2,
    "&[data-fui-focus-visible]::after": { borderRadius: "9999px" },
    "@media (max-width: 639px)": { paddingLeft: "6px", paddingRight: "6px", fontSize: tokens.fontSizeBase200 },
    "@media (pointer: coarse)": { minHeight: "44px" },
  },
  tabOn: {
    backgroundColor: "var(--orbit-card-bg)",
    color: tokens.colorNeutralForeground1,
    fontWeight: tokens.fontWeightSemibold,
    boxShadow: "var(--orbit-soft-shadow)",
  },
  tabMobileOn: {
    backgroundColor: tokens.colorSubtleBackgroundSelected,
    color: tokens.colorNeutralForeground1,
    fontWeight: tokens.fontWeightSemibold,
  },
  touch: { minWidth: "44px", minHeight: "44px", flexShrink: 0 },
  content: {
    flexGrow: 1,
    minHeight: 0,
    minWidth: 0,
    overflowY: "auto",
    overflowX: "hidden",
    paddingTop: "14px",
    paddingBottom: "max(32px, env(safe-area-inset-bottom))",
    paddingLeft: "20px",
    paddingRight: "20px",
    "@media (max-width: 639px)": { paddingTop: "10px", paddingLeft: "10px", paddingRight: "10px" },
  },
});

// `opened` keys a page with filters: the filters it was opened with, by a link, Back or a reload -- never those it wrote
// back itself, so writing them never opens it again.
function Page({ page, item, tab, params, opened, go, keep, account, deleting }: { page: OfficePage; item: string | null; tab: string | null; params: OfficeParams | null; opened: string; go: Go; keep: OfficeKeep; account: AuthAccount | null; deleting: boolean }) {
  // Today is the person's own, company or not; every other page is of the company that is going.
  if (deleting && page !== "today") return <CompanyGoingPage />;
  const briefing = page === "today" && item !== null ? briefingIn(item) : null;
  if (briefing !== null) return <TodayBriefingPage key={briefing} period={briefing} go={go} />;
  const plan = page === "today" && item !== null ? planIn(item) : null;
  if (plan !== null) return <CeoPlanPage key={plan} id={plan} go={go} />;
  if (page === "today" && item !== null) return <TodayItemPage key={item} itemKey={item} go={go} />;
  if (page === "today") return <TodayPage key={opened} params={params} go={go} keep={keep} />;
  if (page === "employee" && item !== null) return <EmployeePage key={item} id={item} tab={tab} go={go} />;
  if (page === "mission" && item !== null) return <MissionPage key={item} id={item} tab={tab} go={go} />;
  if (page === "department" && item !== null) return <DepartmentSettingsPage key={item} id={item} section={tab} go={go} />;
  if (page === "company") return <CompanySettingsPage section={item} go={go} />;
  if (page === "workforce") return <WorkforcePage key={opened} params={params} go={go} keep={keep} account={account} />;
  if (page === "work") return <WorkPage section={item} go={go} />;
  if (page === "inbox") return <InboxPage key={opened} params={params} go={go} keep={keep} />;
  if (page === "performance") return <PerformancePage go={go} />;
  if (page === "automation") return <AutomationPage item={item} tab={tab} params={params} opened={opened} go={go} keep={keep} account={account} />;
  return <OverviewPage go={go} account={account} />;
}

function OfficeNav({ page, go, mobile }: { page: OfficePage; go: Go; mobile: boolean }) {
  const { t } = useI18n();
  const s = useStyles();
  const navEl = useRef<HTMLElement | null>(null);
  const activeRef = useRef<HTMLButtonElement | null>(null);
  const [fade, setFade] = useState<"none" | "left" | "right" | "both">("right");
  const measureFade = useCallback(() => {
    const el = navEl.current;
    if (!el || !mobile) return setFade("none");
    const left = el.scrollLeft > 4;
    const right = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
    setFade(left && right ? "both" : left ? "left" : right ? "right" : "none");
  }, [mobile]);
  useEffect(() => {
    activeRef.current?.scrollIntoView?.({ inline: "center", block: "nearest" });
    const id = window.requestAnimationFrame(measureFade);
    return () => window.cancelAnimationFrame(id);
  }, [page, mobile, measureFade]);
  useEffect(() => {
    window.addEventListener("resize", measureFade);
    return () => window.removeEventListener("resize", measureFade);
  }, [measureFade]);
  const fadeClass = !mobile
    ? undefined
    : fade === "both"
      ? "orbit-hscroll-fade-both"
      : fade === "left"
        ? "orbit-hscroll-fade-left"
        : fade === "right"
          ? "orbit-hscroll-fade"
          : undefined;
  return (
    <nav ref={navEl} onScroll={measureFade} className={mergeClasses(mobile ? s.subnavMobile : s.pillTrack, "orbit-hscroll", fadeClass)} aria-label={t("office.nav.ariaOffice")}>
      {NAV.map((n) => {
        const active = n.page === page;
        return (
          <Button
            key={n.page}
            ref={active ? activeRef : undefined}
            size="small"
            appearance="subtle"
            icon={<span style={{ display: "inline-flex", color: active ? toneColor(n.tone) : undefined }}>{n.icon(active)}</span>}
            className={mergeClasses(s.tab, active && (mobile ? s.tabMobileOn : s.tabOn))}
            aria-current={active ? "page" : undefined}
            onClick={() => go(n.page)}
          >
            {t(n.labelKey)}
          </Button>
        );
      })}
    </nav>
  );
}

interface Origin {
  page: OfficePage;
  item: string | null;
  params: OfficeParams | null;
}

export function OfficeView({
  page,
  item,
  tab,
  params = null,
  go,
  keepParams,
  account,
  deleting = false,
  onOpenNav,
}: {
  page: OfficePage;
  item: string | null;
  tab: string | null;
  params?: OfficeParams | null;
  go: Go;
  keepParams?: OfficeKeep;
  account: AuthAccount | null;
  // The company is being deleted (0.9.1): none of its pages is there to work on any more.
  deleting?: boolean;
  onOpenNav?: () => void;
}) {
  const { t } = useI18n();
  const s = useStyles();
  const { isMobile } = useViewport();
  // The filters a page wrote back itself keep it open as it is; any other change of them -- a link, Back, Forward, a
  // reload -- opens it with them. What it wrote counts once: Back and then Forward to that address opens the page again.
  const incoming = officeParamsKey(params);
  const [written, setWritten] = useState<string | null>(null);
  const [opened, setOpened] = useState({ seen: incoming, key: incoming });
  if (opened.seen !== incoming) {
    setOpened({ seen: incoming, key: incoming === written ? opened.key : incoming });
    if (written !== null) setWritten(null);
  }
  const keep = useCallback<OfficeKeep>(
    (next) => {
      const key = officeParamsKey(next);
      if (key === incoming || keepParams === undefined) return;
      setWritten(key);
      keepParams(next);
    },
    [incoming, keepParams],
  );
  // Where a detail screen was opened from (with the workforce's filters then), so Back returns there.
  const [origin, setOrigin] = useState<Origin | null>(null);
  const detail = isOfficeDetail(page, item);
  const goTracked: Go = (...args) => {
    const [nextPage, nextItem] = args;
    const toDetail = isOfficeDetail(nextPage, nextItem);
    if (!detail && toDetail) setOrigin({ page, item, params });
    else if (!toDetail && TOP_LEVEL.includes(nextPage)) setOrigin(null);
    go(...args);
  };
  // A detail screen goes back to the originating view or the list it belongs to.
  const back: Origin = origin ?? { page: page === "mission" ? "work" : page === "today" ? "today" : "workforce", item: null, params: null };
  return (
    <div className={`${s.root} orbit-touch`}>
      <header className={s.top}>
        <div className={s.topInner}>
          <div className={s.left}>
            {onOpenNav && <Button className={s.touch} appearance="subtle" icon={<Navigation20Regular />} aria-label={t("office.nav.openNav")} onClick={onOpenNav} />}
            {detail ? (
              <Button className={s.touch} appearance="subtle" icon={<ArrowLeft20Regular />} onClick={() => goTracked(back.page, back.item, null, back.params)}>
                {t("office.nav.back")}
              </Button>
            ) : (
              !isMobile && <IconBadge icon={<OfficeIcon size={18} active />} tone="brand" size="md" />
            )}
            <Text as="h1" weight="semibold" size={isMobile ? 400 : 500} className={s.title}>
              {t("office.nav.headerTitle", { title: t(page === "automation" ? AUTOMATION_TITLE_KEYS[isAutomationPage(item ?? undefined) ? (item as AutomationPlace) : "schedules"] : TITLE_KEYS[page]) })}
            </Text>
          </div>
          {!isMobile && <OfficeNav page={page} go={goTracked} mobile={false} />}
        </div>
      </header>
      {isMobile && !detail && (
        <div className={s.subnavBar}>
          <OfficeNav page={page} go={goTracked} mobile />
        </div>
      )}
      <div className={s.content}>
        <Page page={page} item={item} tab={tab} params={params} opened={opened.key} go={goTracked} keep={keep} account={account} deleting={deleting} />
      </div>
    </div>
  );
}
