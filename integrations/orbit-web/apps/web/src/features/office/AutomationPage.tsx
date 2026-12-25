// AUTOMATION (0.8.2): the work the office makes or takes by itself -- the event sources outside systems (and Orbit Web
// itself) send events through, the trigger rules that start work from them, the grants that bound what automation may
// start, the templates its missions (and an external system's) are made from, the destinations their accepted results are
// delivered to, its schedules, and what each rule matching each event came to. Each is a page of its own, with its own
// address (#/office/automation/<page>).
import { Button, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import type { AuthAccount } from "@orbit-web/contracts";
import { MobileSectionSelect } from "../../components/MobileSectionSelect";
import { AUTOMATION_PAGES, isAutomationPage, type AutomationPage as Place, type OfficeGo, type OfficeKeep, type OfficeParams } from "../../hooks/useHashRoute";
import { useViewport } from "../../hooks/useViewport";
import { useI18n, type MessageKey } from "../../i18n";
import { DestinationsPage } from "./DestinationsPage";
import { GrantsPage } from "./GrantsPage";
import { HistoryPage } from "./HistoryPage";
import { useOfficeStyles } from "./parts";
import { RulesPage } from "./RulesPage";
import { SchedulePage } from "./SchedulePage";
import { SourcesPage } from "./SourcesPage";
import { TemplatesPage } from "./TemplatesPage";

export const AUTOMATION_LABELS: Record<Place, MessageKey> = {
  sources: "office.automation.sources",
  rules: "office.automation.rules",
  grants: "office.automation.grants",
  templates: "office.automation.templates",
  destinations: "office.automation.destinations",
  schedules: "office.automation.schedules",
  history: "office.automation.history",
};

const useStyles = makeStyles({
  track: {
    display: "inline-flex",
    alignSelf: "flex-start",
    alignItems: "center",
    gap: "2px",
    maxWidth: "100%",
    overflowX: "auto",
    paddingTop: "3px",
    paddingRight: "3px",
    paddingBottom: "3px",
    paddingLeft: "3px",
    borderRadius: "9999px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  tab: { flexShrink: 0, borderRadius: "9999px", fontWeight: tokens.fontWeightRegular, color: tokens.colorNeutralForeground2, "@media (pointer: coarse)": { minHeight: "44px" } },
  tabOn: { backgroundColor: "var(--orbit-card-bg)", color: tokens.colorNeutralForeground1, fontWeight: tokens.fontWeightSemibold, boxShadow: "var(--orbit-soft-shadow)" },
});

function AutomationPlace({ place, tab, params, opened, go, keep, account }: { place: Place; tab: string | null; params: OfficeParams | null; opened: string; go: OfficeGo; keep?: OfficeKeep; account: AuthAccount | null }) {
  if (place === "sources") return <SourcesPage id={tab} />;
  if (place === "rules") return <RulesPage id={tab} />;
  if (place === "grants") return <GrantsPage id={tab} />;
  if (place === "templates") return <TemplatesPage id={tab} />;
  if (place === "destinations") return <DestinationsPage id={tab} />;
  // A link to the history with other filters opens it again with them.
  if (place === "history") return <HistoryPage key={opened} id={tab} params={params} keep={keep} />;
  return <SchedulePage go={go} account={account} />;
}

export function AutomationPage({
  item,
  tab,
  params = null,
  opened = "",
  go,
  keep,
  account,
}: {
  item: string | null;
  tab: string | null;
  params?: OfficeParams | null;
  opened?: string;
  go: OfficeGo;
  keep?: OfficeKeep;
  account: AuthAccount | null;
}) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const { isMobile } = useViewport();
  const place: Place = isAutomationPage(item ?? undefined) ? (item as Place) : "schedules";
  return (
    <div className={o.page}>
      {isMobile ? (
        <nav aria-label={t("office.automation.navAria")}>
          <MobileSectionSelect
            value={place}
            ariaLabel={t("office.automation.navAria")}
            options={AUTOMATION_PAGES.map((p) => ({ value: p, label: t(AUTOMATION_LABELS[p]) }))}
            onChange={(p) => go("automation", p)}
          />
        </nav>
      ) : (
        <nav className={s.track} aria-label={t("office.automation.navAria")}>
          {AUTOMATION_PAGES.map((p) => (
            <Button key={p} size="small" appearance="subtle" className={mergeClasses(s.tab, p === place && s.tabOn)} aria-current={p === place ? "page" : undefined} onClick={() => go("automation", p)}>
              {t(AUTOMATION_LABELS[p])}
            </Button>
          ))}
        </nav>
      )}
      <AutomationPlace place={place} tab={tab} params={params} opened={opened} go={go} keep={keep} account={account} />
    </div>
  );
}
