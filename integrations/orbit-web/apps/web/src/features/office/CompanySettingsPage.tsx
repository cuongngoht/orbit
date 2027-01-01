// COMPANY SETTINGS (0.8.2, #/office/company[/<section>]): what every employee of the company may use, configured ONCE and
// inherited -- the company's default for each repository, MCP server and mailbox, the most anybody below may be given
// (its ceiling; "No access" closes it to everybody, a mandatory restriction nothing below overrides) and, for a
// repository, the branches nobody writes to -- and the repositories the company registered. Registering a repository
// opens company read-write access by default (with its default branch protected) until restricted in Access.
// Then the company's integrations (AI connections, repository connectors, MCP servers, mailboxes: each as it stands, with
// where it is connected), its execution defaults (the workforce page's own dialog), its resources and budgets (the same
// section Settings shows) and the policies it is held to (kept in Governance). Every change is a person's, decided by the
// account's policy and recorded; nothing here is copied into an employee. Deleting the whole company is in Settings (0.9.1).
import { Badge, Button, Input, Link, MessageBar, MessageBarBody, Spinner, Tab, TabList, Text, makeStyles } from "@fluentui/react-components";
import { Add16Regular, Archive16Regular, ShieldLock16Regular } from "@fluentui/react-icons";
import { ACCESS_CONNECTOR_LABELS, ACCESS_CONNECTORS, type AccessConnector, type CompanyAccess, type RepositoryCatalogEntry, type RepositoryList, type Roster, type SourcesStatus } from "@orbit-web/contracts";
import { useState } from "react";
import { MobileSectionSelect } from "../../components/MobileSectionSelect";
import { COMPANY_SECTIONS, isCompanySection, settingsHref, type CompanySection, type OfficeGo } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useViewport } from "../../hooks/useViewport";
import { useI18n, type MessageKey } from "../../i18n";
import { get } from "../../services/api";
import { ComputeStorageSection } from "../resources/ComputeStorageSection";
import { AccessRules } from "./AccessRules";
import { FactoryGovernancePanel } from "./FactoryGovernancePanel";
import { office } from "./api";
import { Callout, ProblemBar, useAction, useOfficeStyles, when } from "./parts";
import { CompanyIntegrationsSection, CompanyPoliciesSection, ExecutionDefaultsSection } from "./SettingsSections";

const SECTION_KEYS: Record<CompanySection, MessageKey> = {
  access: "office.company.section.access",
  repositories: "office.company.section.repositories",
  integrations: "office.company.section.integrations",
  execution: "office.company.section.execution",
  resources: "office.company.section.resources",
  policies: "office.company.section.policies",
};

const useStyles = makeStyles({
  list: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  entry: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px 12px", flexWrap: "wrap", minWidth: 0 },
  who: { display: "flex", flexDirection: "column", gap: "2px", flexGrow: 1, flexBasis: "240px", minWidth: 0, overflowWrap: "anywhere" },
  pick: { display: "flex", flexDirection: "column", gap: "2px", maxHeight: "260px", overflowY: "auto", minWidth: 0 },
});

// Registering from what a connector lists now: one at a time, as the API refuses one it does not list.
function RegisterRepositories({ catalog, onChanged }: { catalog: RepositoryCatalogEntry[]; onChanged: () => Promise<unknown> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const act = useAction();
  const [source, setSource] = useState<AccessConnector | null>(null);
  const [filter, setFilter] = useState("");
  const sources = useResource<SourcesStatus>(() => get("/api/sources"), []);
  const listing = useResource<RepositoryList>(source !== null ? () => get(`/api/repositories?source=${source}`) : null, [source]);
  const registered = new Set(catalog.filter((c) => c.archivedAt === null).map((c) => `${c.source}:${c.externalId}`));
  const connected = (c: AccessConnector) => sources.data?.sources.some((x) => x.source === c && x.state === "connected") === true;
  const shown = (listing.data?.repositories ?? []).filter((r) => !registered.has(`${r.source}:${r.id}`) && r.fullName.toLowerCase().includes(filter.trim().toLowerCase()));
  const register = (r: { source: AccessConnector; id: string }) =>
    act.run(async () => {
      await office.registerRepository({ source: r.source, id: r.id });
      await onChanged();
    });
  return (
    <section className={o.card} aria-label={t("office.company.registerTitle")}>
      <Text weight="semibold" size={400}>
        {t("office.company.registerTitle")}
      </Text>
      <Text size={200} className={o.muted}>
        {t("office.company.registerSub")}
      </Text>
      <div className={o.row}>
        {ACCESS_CONNECTORS.map((c) => (
          <Button key={c} size="small" appearance={source === c ? "primary" : "secondary"} disabled={!connected(c)} onClick={() => setSource(c)}>
            {ACCESS_CONNECTOR_LABELS[c]}
          </Button>
        ))}
        {sources.data !== null && !ACCESS_CONNECTORS.some(connected) && (
          <Text size={200} className={o.muted}>
            {t("office.company.noConnector")} <Link href={settingsHref("connectors")}>{t("office.access.settingsConnectors")}</Link>
          </Text>
        )}
      </div>
      {source !== null &&
        (listing.data === null ? (
          listing.error !== null ? (
            <Text size={200} className={o.danger}>
              {listing.error}
            </Text>
          ) : (
            <Spinner size="tiny" label={t("office.repos.readingRepos")} />
          )
        ) : (
          <>
            <Input size="small" placeholder={t("office.repos.filterPlaceholder")} value={filter} onChange={(_, d) => setFilter(d.value)} aria-label={t("office.repos.filterPlaceholder")} />
            <div className={s.pick}>
              {shown.length === 0 ? (
                <Text size={200} className={o.muted}>
                  {t("office.company.nothingToRegister")}
                </Text>
              ) : (
                shown.map((r) => (
                  <div key={r.id} className={s.entry}>
                    <Text size={200}>{r.fullName}</Text>
                    <Button size="small" icon={<Add16Regular />} disabled={act.busy} onClick={() => void register(r)} aria-label={t("office.company.registerAria", { repo: r.fullName })}>
                      {t("office.company.register")}
                    </Button>
                  </div>
                ))
              )}
            </div>
          </>
        ))}
      <ProblemBar problem={act.problem} />
    </section>
  );
}

function Catalog({ catalog, onChanged }: { catalog: RepositoryCatalogEntry[]; onChanged: () => Promise<unknown> }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const act = useAction();
  const [confirming, setConfirming] = useState<string | null>(null);
  const archive = (e: RepositoryCatalogEntry) =>
    act.run(async () => {
      await office.archiveRepository(e.id);
      setConfirming(null);
      await onChanged();
    });
  return (
    <section className={o.card} aria-label={t("office.company.catalogTitle")}>
      <Text weight="semibold" size={400}>
        {t("office.company.catalogTitle")}
      </Text>
      <Text size={200} className={o.muted}>
        {t("office.company.catalogSub")}
      </Text>
      {catalog.length === 0 ? (
        <Text size={200} className={o.muted}>
          {t("office.company.catalogEmpty")}
        </Text>
      ) : (
        <ul className={o.list} aria-label={t("office.company.catalogTitle")}>
          {catalog.map((e) => (
            <li key={e.id} className={o.item} aria-label={e.fullName}>
              <div className={s.entry}>
                <div className={s.who}>
                  <div className={o.row}>
                    <Text weight="semibold" size={200}>
                      {e.fullName}
                    </Text>
                    <Badge appearance="outline" size="small" style={{ borderRadius: "9999px" }}>
                      {ACCESS_CONNECTOR_LABELS[e.source]}
                    </Badge>
                    {e.archivedAt !== null && (
                      <Badge appearance="tint" color="subtle" size="small" style={{ borderRadius: "9999px" }}>
                        {t("office.company.archived")}
                      </Badge>
                    )}
                  </div>
                  <Text size={200} className={o.muted}>
                    {t("office.company.registeredMeta", { at: when(e.registeredAt), branch: e.defaultBranch ?? "—" })}
                  </Text>
                </div>
                {e.archivedAt === null &&
                  (confirming === e.id ? (
                    <div className={o.row}>
                      <Text size={200}>{t("office.company.archiveConfirm")}</Text>
                      <Button size="small" appearance="primary" disabled={act.busy} onClick={() => void archive(e)} aria-label={t("office.company.archiveConfirmAria", { repo: e.fullName })}>
                        {t("office.company.archive")}
                      </Button>
                      <Button size="small" disabled={act.busy} onClick={() => setConfirming(null)}>
                        {t("office.delegation.cancel")}
                      </Button>
                    </div>
                  ) : (
                    <Button size="small" icon={<Archive16Regular />} disabled={act.busy} onClick={() => setConfirming(e.id)} aria-label={t("office.company.archiveAria", { repo: e.fullName })}>
                      {t("office.company.archive")}
                    </Button>
                  ))}
              </div>
            </li>
          ))}
        </ul>
      )}
      <ProblemBar problem={act.problem} />
    </section>
  );
}

export function CompanySettingsPage({ section, go }: { section: string | null; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const { isMobile } = useViewport();
  const current: CompanySection = isCompanySection(section) ? section : "access";
  const access = useResource<CompanyAccess>((signal) => office.companyAccess(signal), []);
  // The company's own record (its execution defaults and their version), read only where they are shown.
  const roster = useResource<Roster>(current === "execution" ? (signal) => office.roster({ department: null, q: "", status: null }, signal) : null, [current]);
  return (
    <div className={o.page}>
      <Callout tone="info" icon={<ShieldLock16Regular />}>
        {t("office.company.intro")}
      </Callout>
      {isMobile ? (
        <MobileSectionSelect
          value={current}
          ariaLabel={t("office.company.tabsAria")}
          options={COMPANY_SECTIONS.map((k) => ({ value: k, label: t(SECTION_KEYS[k]) }))}
          onChange={(k) => go("company", k)}
        />
      ) : (
        <div className={`${o.tabStrip} orbit-hscroll`}>
          <TabList selectedValue={current} onTabSelect={(_, d) => go("company", d.value as string)} aria-label={t("office.company.tabsAria")}>
            {COMPANY_SECTIONS.map((k) => (
              <Tab key={k} value={k}>
                {t(SECTION_KEYS[k])}
              </Tab>
            ))}
          </TabList>
        </div>
      )}
      {current === "resources" ? (
        <ComputeStorageSection />
      ) : current === "policies" ? (
        <CompanyPoliciesSection />
      ) : current === "execution" ? (
        roster.data === null ? (
          roster.error !== null ? (
            <MessageBar intent="error">
              <MessageBarBody>{roster.error}</MessageBarBody>
            </MessageBar>
          ) : (
            <Spinner size="tiny" label={t("office.shared.reading")} />
          )
        ) : roster.data.office === null ? (
          <Text size={200}>{t("office.settings.execution.noOffice")}</Text>
        ) : (
          <ExecutionDefaultsSection key={roster.data.office.version} target={{ kind: "company", office: roster.data.office }} onSaved={() => void roster.reload()} />
        )
      ) : access.data === null ? (
        access.error !== null ? (
          <MessageBar intent="error">
            <MessageBarBody>{access.error}</MessageBarBody>
          </MessageBar>
        ) : (
          <Spinner size="tiny" label={t("office.shared.reading")} />
        )
      ) : current === "integrations" ? (
        <>
          <CompanyIntegrationsSection access={access.data} />
          <FactoryGovernancePanel />
        </>
      ) : current === "access" ? (
        <section className={o.card} aria-label={t("office.company.section.access")}>
          <Text size={200} className={o.muted}>
            {t("office.company.accessSub")}
          </Text>
          <AccessRules scope="company" path="/api/company/access" resources={access.data.resources} rules={access.data.rules} effective={null} onSaved={access.reload} />
        </section>
      ) : (
        <>
          <Catalog catalog={access.data.repositories} onChanged={access.reload} />
          <RegisterRepositories catalog={access.data.repositories} onChanged={access.reload} />
        </>
      )}
      <Text size={200} className={o.muted}>
        {t("office.company.delete.ask")} <Link href={settingsHref("company")}>{t("office.company.delete.link")}</Link>
      </Text>
    </div>
  );
}
