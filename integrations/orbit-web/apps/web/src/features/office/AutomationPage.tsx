// AUTOMATION (0.8.2): the work the office makes or takes by itself -- its schedules, and the templates an external system
// asks for missions from. Each is a page of its own, with its own address (#/office/automation/<page>).
import { Button, makeStyles, mergeClasses, shorthands, tokens } from "@fluentui/react-components";
import type { AuthAccount } from "@orbit-web/contracts";
import { AUTOMATION_PAGES, type AutomationPage as Place, type OfficeGo } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { useOfficeStyles } from "./parts";
import { SchedulePage } from "./SchedulePage";
import { TemplatesPage } from "./TemplatesPage";

const LABELS: Record<Place, MessageKey> = { schedules: "office.automation.schedules", templates: "office.automation.templates" };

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

export function AutomationPage({ item, tab, go, account }: { item: string | null; tab: string | null; go: OfficeGo; account: AuthAccount | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const place: Place = item === "templates" ? "templates" : "schedules";
  return (
    <div className={o.page}>
      <nav className={s.track} aria-label={t("office.automation.navAria")}>
        {AUTOMATION_PAGES.map((p) => (
          <Button key={p} size="small" appearance="subtle" className={mergeClasses(s.tab, p === place && s.tabOn)} aria-current={p === place ? "page" : undefined} onClick={() => go("automation", p)}>
            {t(LABELS[p])}
          </Button>
        ))}
      </nav>
      {place === "templates" ? <TemplatesPage id={tab} /> : <SchedulePage go={go} account={account} />}
    </div>
  );
}
