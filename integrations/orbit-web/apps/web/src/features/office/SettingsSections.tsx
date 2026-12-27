// THE SETTINGS SECTIONS COMPANY AND DEPARTMENT SHARE (0.8.2), each from what the API says now and changed only where it is
// changed today -- nothing here keeps a copy:
//   - INTEGRATIONS (the company's): the AI connections employees run on, the repository connectors, the MCP servers and
//     the mailboxes -- each as it stands, with where it is connected. Registered repositories and MCP servers are open by default.
//   - EXECUTION DEFAULTS (the company's or a department's): per runtime, the connection, model and effort an employee runs
//     on where its profile leaves them to the layer -- what a department leaves unset said as the company's -- edited in
//     the same dialog the workforce page opens, against the version read.
//   - POLICIES (the company's): the policy in effect and what waits on it, kept in Governance.
//   - POLICY (a department's): what its employees are held to -- the company's revision, its own revision or none, how
//     many actions it answers itself, may not loosen or had held to the delegation, its models and its runtime security.
//   - RESOURCES (a department's): a department holds no budget of its own, so the company's budget it draws on, and what
//     its employees are doing now (the office's own counts), with each member's sandbox one link away.
import { Badge, Button, Link, MessageBar, MessageBarBody, Spinner, Text, makeStyles, tokens } from "@fluentui/react-components";
import { Edit16Regular } from "@fluentui/react-icons";
import {
  ACCESS_CONNECTOR_LABELS,
  RUNTIME_KINDS,
  RUNTIME_LABELS,
  effortLabel,
  type AiConnectionsView,
  type CompanyAccess,
  type Department,
  type DepartmentPolicyOverview,
  type EmployeeCard,
  type ExecutionDefault,
  type ExecutionDefaults,
  type GovernanceOverview,
  type OfficeOperations,
  type RuntimeConnection,
  type SourcesStatus,
} from "@orbit-web/contracts";
import { useState, type ReactNode } from "react";
import { hrefOf, officeHref, settingsHref, type GovernancePage } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { get } from "../../services/api";
import { useConnections } from "../connections/AiConnectionsSection";
import { departmentPolicy } from "../governance/departmentApi";
import { useResourceSummary } from "../resources/ComputeStorageSection";
import { cpuText, sizeText } from "../resources/format";
import { office } from "./api";
import { DefaultsDialog, type DefaultsTarget } from "./DepartmentDialogs";
import { useOfficeStyles, when } from "./parts";

type T = ReturnType<typeof useI18n>["t"];

const useStyles = makeStyles({
  head: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
  list: { listStyleType: "none", margin: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  entry: { display: "flex", alignItems: "center", flexWrap: "wrap", gap: "4px 10px", minWidth: 0, overflowWrap: "anywhere" },
  facts: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(170px, 1fr))", gap: "8px 16px", margin: 0 },
  fact: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0, overflowWrap: "anywhere" },
  label: { fontSize: tokens.fontSizeBase100, color: tokens.colorNeutralForeground3 },
  value: { margin: 0, fontSize: tokens.fontSizeBase300, fontWeight: tokens.fontWeightSemibold, fontVariantNumeric: "tabular-nums" },
  runtime: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 },
  links: { display: "flex", flexWrap: "wrap", gap: "6px 16px" },
});

const governanceHref = (page: GovernancePage, item: string | null = null): string => hrefOf({ view: { view: "governance", page, item }, settings: null });

function Fact({ label, children }: { label: string; children: ReactNode }) {
  const s = useStyles();
  return (
    <div className={s.fact}>
      <dt className={s.label}>{label}</dt>
      <dd className={s.value}>{children}</dd>
    </div>
  );
}

// A read the section stands on, or why there is none yet.
function Reading<D>({ r, children }: { r: { data: D | null; error: string | null }; children: (d: D) => ReactNode }) {
  const { t } = useI18n();
  if (r.data !== null) return <>{children(r.data)}</>;
  return r.error !== null ? (
    <MessageBar intent="error">
      <MessageBarBody>{r.error}</MessageBarBody>
    </MessageBar>
  ) : (
    <Spinner size="tiny" label={t("office.shared.reading")} />
  );
}

// ---- execution defaults -------------------------------------------------------------------------------------------------

const modelOf = (connections: readonly RuntimeConnection[], id: string): string => connections.flatMap((c) => c.catalog.models).find((m) => m.id === id)?.label ?? id;

// One field of a layer's default as it is said: set here, else what the next layer gives (the company's, for a department).
function fieldText(t: T, d: ExecutionDefault | undefined, company: ExecutionDefault | null, field: keyof ExecutionDefault, said: (v: string | null) => string): string {
  if (d !== undefined && Object.hasOwn(d, field)) return said(d[field] ?? null);
  if (company !== null && Object.hasOwn(company, field)) return t("office.defaults.notSetCompany", { value: said(company[field] ?? null) });
  return field === "connectionId" ? t("office.defaults.notSetAccount") : t("office.defaults.notSet");
}

export function DefaultsSummary({ defaults, company }: { defaults: ExecutionDefaults; company: ExecutionDefaults | null }) {
  const { t } = useI18n();
  const s = useStyles();
  const connections = useConnections();
  const all = connections.data?.connections ?? [];
  const runtimes = RUNTIME_KINDS.filter((r) => defaults[r] !== undefined || company?.[r] !== undefined);
  if (runtimes.length === 0)
    return (
      <Text size={200} role="note">
        {t(company === null ? "office.settings.execution.noneCompany" : "office.settings.execution.noneDepartment")}
      </Text>
    );
  const connectionText = (id: string | null) => (id === null ? t("office.defaults.accountConnection") : (all.find((c) => c.id === id)?.label ?? id));
  const effortText = (e: string | null) => (e === null ? t("office.defaults.noEffortLevel") : effortLabel(e));
  return (
    <ul className={s.list} aria-label={t("office.settings.execution.listAria")}>
      {runtimes.map((r) => {
        const d = defaults[r];
        const c = company?.[r] ?? null;
        return (
          <li key={r} className={s.runtime} aria-label={RUNTIME_LABELS[r]}>
            <Text weight="semibold" size={300}>
              {RUNTIME_LABELS[r]}
            </Text>
            <dl className={s.facts}>
              <Fact label={t("office.hire.connectionLabel")}>{fieldText(t, d, c, "connectionId", connectionText)}</Fact>
              <Fact label={t("office.hire.modelLabel")}>{fieldText(t, d, c, "model", (v) => modelOf(all, v ?? ""))}</Fact>
              <Fact label={t("office.hire.effortLabel")}>{fieldText(t, d, c, "effort", effortText)}</Fact>
            </dl>
          </li>
        );
      })}
    </ul>
  );
}

// The company's or a department's execution defaults, and the dialog that changes them (saved whole, against the version
// read; never offered for an archived department, whose changes the API refuses); `onSaved` reads the record again.
export function ExecutionDefaultsSection({ target, onSaved }: { target: DefaultsTarget; onSaved: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [editing, setEditing] = useState(false);
  const company = target.kind === "department" ? target.company : null;
  const defaults = target.kind === "company" ? target.office.defaults : target.department.defaults;
  return (
    <section className={o.card} aria-label={t("office.settings.execution.title")}>
      <div className={o.between}>
        <div className={s.head}>
          <Text weight="semibold" size={400}>
            {t("office.settings.execution.title")}
          </Text>
          <Text size={200} className={o.muted}>
            {target.kind === "company" ? t("office.defaults.companyLead") : t("office.defaults.departmentLead", { name: target.department.name })}
          </Text>
        </div>
        {!(target.kind === "department" && target.department.archived) && (
          <Button size="small" icon={<Edit16Regular />} onClick={() => setEditing(true)}>
            {t("office.settings.execution.edit")}
          </Button>
        )}
      </div>
      <DefaultsSummary defaults={defaults} company={company} />
      {editing && (
        <DefaultsDialog
          target={target}
          onClose={() => setEditing(false)}
          onDone={() => {
            setEditing(false);
            onSaved();
          }}
        />
      )}
    </section>
  );
}

// ---- integrations (the company's) ---------------------------------------------------------------------------------------

const STATE_TONE = { connected: "success", not_connected: "subtle", expired: "warning", unavailable: "danger" } as const;
const STATE_KEYS: Record<keyof typeof STATE_TONE, MessageKey> = {
  connected: "common.status.connection.connected",
  not_connected: "common.status.connection.not_connected",
  expired: "common.status.connection.expired",
  unavailable: "common.status.connection.unavailable",
};

function AiConnections({ view }: { view: AiConnectionsView }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  return view.connections.length === 0 ? (
    <Text size={200} className={o.muted}>
      {t("office.settings.integrations.aiNone")}
    </Text>
  ) : (
    <ul className={s.list} aria-label={t("office.settings.integrations.aiTitle")}>
      {view.connections.map((c) => (
        <li key={c.id} className={s.entry} aria-label={c.label}>
          <Text size={200} weight="semibold">
            {c.label}
          </Text>
          <Text size={200} className={o.muted}>
            {RUNTIME_LABELS[c.runtime]}
            {c.isDefault ? ` · ${t("office.settings.integrations.aiDefault")}` : ""}
          </Text>
          <Badge appearance="tint" color={c.employeeReady.ready ? "success" : "warning"} size="small" style={{ borderRadius: "9999px" }}>
            {t(c.employeeReady.ready ? "office.settings.integrations.aiReady" : "office.settings.integrations.aiNotReady")}
          </Badge>
          {!c.employeeReady.ready && c.employeeReady.reason !== null && (
            <Text size={200} className={o.muted}>
              {c.employeeReady.reason}
            </Text>
          )}
          <Text size={200} className={o.muted}>
            {t(c.employees === 1 ? "office.settings.integrations.aiEmployeesOne" : "office.settings.integrations.aiEmployees", { count: c.employees })}
          </Text>
        </li>
      ))}
    </ul>
  );
}

function Connectors({ status }: { status: SourcesStatus }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  return (
    <ul className={s.list} aria-label={t("office.settings.integrations.connectorsTitle")}>
      {status.sources.map((x) => (
        <li key={x.source} className={s.entry} aria-label={ACCESS_CONNECTOR_LABELS[x.source]}>
          <Text size={200} weight="semibold">
            {ACCESS_CONNECTOR_LABELS[x.source]}
          </Text>
          <Badge appearance="tint" color={STATE_TONE[x.state]} size="small" style={{ borderRadius: "9999px" }}>
            {t(STATE_KEYS[x.state])}
          </Badge>
          {x.account !== null && (
            <Text size={200} className={o.muted}>
              {t("office.settings.integrations.as", { account: x.account })}
            </Text>
          )}
        </li>
      ))}
    </ul>
  );
}

function AccessResources({ access, kind, none }: { access: CompanyAccess; kind: "mcp_server" | "mailbox" | "teams_account"; none: MessageKey }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const rs = access.resources.filter((r) => r.kind === kind);
  if (rs.length === 0)
    return (
      <Text size={200} className={o.muted}>
        {t(none)}
      </Text>
    );
  return (
    <ul className={s.list}>
      {rs.map((r) => (
        <li key={r.id} className={s.entry} aria-label={r.name}>
          <Text size={200} weight="semibold">
            {r.name}
          </Text>
          <Text size={200} className={o.muted}>
            {r.detail}
          </Text>
          <Badge appearance="tint" color={r.available ? "success" : "subtle"} size="small" style={{ borderRadius: "9999px" }}>
            {t(r.available ? "office.settings.integrations.available" : "office.settings.integrations.unavailable")}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

function IntegrationBlock({ title, manage, href, children }: { title: string; manage: string; href: string; children: ReactNode }) {
  const o = useOfficeStyles();
  const s = useStyles();
  return (
    <section className={o.card} aria-label={title}>
      <div className={o.between}>
        <div className={s.head}>
          <Text weight="semibold" size={400}>
            {title}
          </Text>
        </div>
        <Link href={href}>{manage}</Link>
      </div>
      {children}
    </section>
  );
}

export function CompanyIntegrationsSection({ access }: { access: CompanyAccess }) {
  const { t } = useI18n();
  const connections = useConnections();
  const sources = useResource<SourcesStatus>((signal) => get("/api/sources", signal), []);
  return (
    <>
      <Text size={200} role="note">
        {t("office.settings.integrations.lead")}{" "}
        <Link href={officeHref("company", "access")} inline>
          {t("office.settings.integrations.accessLink")}
        </Link>
      </Text>
      <IntegrationBlock title={t("office.settings.integrations.aiTitle")} manage={t("office.settings.integrations.manageAi")} href={settingsHref("ai-connections")}>
        <Reading r={connections}>{(v) => <AiConnections view={v} />}</Reading>
      </IntegrationBlock>
      <IntegrationBlock title={t("office.settings.integrations.connectorsTitle")} manage={t("office.settings.integrations.manageConnectors")} href={settingsHref("connectors")}>
        <Reading r={sources}>{(v) => <Connectors status={v} />}</Reading>
      </IntegrationBlock>
      <IntegrationBlock title={t("office.settings.integrations.mcpTitle")} manage={t("office.settings.integrations.manageMcp")} href={settingsHref("mcp-servers")}>
        <AccessResources access={access} kind="mcp_server" none="office.settings.integrations.mcpNone" />
      </IntegrationBlock>
      <IntegrationBlock title={t("office.settings.integrations.mailboxesTitle")} manage={t("office.settings.integrations.manageMailboxes")} href={officeHref("automation", "sources")}>
        <AccessResources access={access} kind="mailbox" none="office.settings.integrations.mailboxesNone" />
      </IntegrationBlock>
      <IntegrationBlock title={t("office.settings.integrations.teamsTitle")} manage={t("office.settings.integrations.manageTeams")} href={settingsHref("connections")}>
        <AccessResources access={access} kind="teams_account" none="office.settings.integrations.teamsNone" />
      </IntegrationBlock>
    </>
  );
}

// ---- policies (the company's) -------------------------------------------------------------------------------------------

const SOURCE_KEYS: Record<NonNullable<GovernanceOverview["effective"]>["source"], MessageKey> = {
  owner: "governance.overview.source.owner",
  agent: "governance.overview.source.agent",
  default: "governance.overview.source.default",
  copy: "governance.overview.source.copy",
  upgrade: "governance.overview.source.upgrade",
};

export function CompanyPoliciesSection() {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const overview = useResource<GovernanceOverview>((signal) => get("/api/governance/overview", signal), []);
  return (
    <section className={o.card} aria-label={t("office.settings.policies.title")}>
      <div className={s.head}>
        <Text weight="semibold" size={400}>
          {t("office.settings.policies.title")}
        </Text>
        <Text size={200} className={o.muted}>
          {t("office.settings.policies.lead")}
        </Text>
      </div>
      <Reading r={overview}>
        {(v) => (
          <>
            <Text size={200} role="status">
              {v.effective === null ? t("governance.overview.noPolicy") : t("office.settings.policies.effective", { revision: v.effective.revision, at: when(v.effective.publishedAt), source: t(SOURCE_KEYS[v.effective.source]) })}
            </Text>
            <dl className={s.facts}>
              <Fact label={t("office.settings.policies.drafts")}>{v.counts.draftRevisions}</Fact>
              <Fact label={t("office.settings.policies.overrides")}>{v.counts.overrides}</Fact>
              <Fact label={t("office.settings.policies.approvals")}>{v.counts.pendingApprovals}</Fact>
              <Fact label={t("office.settings.policies.findings")}>{v.counts.openFindings}</Fact>
            </dl>
          </>
        )}
      </Reading>
      <div className={s.links}>
        <Link href={governanceHref("policy")}>{t("office.settings.policies.openPolicy")}</Link>
        <Link href={governanceHref("departments")}>{t("office.settings.policies.openDepartments")}</Link>
        <Link href={governanceHref("approvals")}>{t("office.settings.policies.openApprovals")}</Link>
        <Link href={governanceHref("runtime-security")}>{t("office.settings.policies.openRuntime")}</Link>
        <Link href={governanceHref("audit")}>{t("office.settings.policies.openAudit")}</Link>
      </div>
    </section>
  );
}

// ---- a department's policy and resources --------------------------------------------------------------------------------

// Who set the runtime security mode in effect, as the department's policy page says it.
const RUNTIME_FROM_KEYS: Record<NonNullable<DepartmentPolicyOverview["runtimeSecurity"]>["effective"]["from"]["mode"], MessageKey> = {
  deployment: "governance.deptPolicy.fromDeployment",
  company: "governance.deptPolicy.fromCompany",
  department: "governance.deptPolicy.fromDepartment",
};

function policyFacts(v: DepartmentPolicyOverview) {
  return {
    own: v.rows.filter((r) => r.department !== null).length,
    locked: v.rows.filter((r) => r.locked !== null).length,
    capped: v.rows.filter((r) => r.capped).length,
  };
}

export function DepartmentPolicySection({ department }: { department: Department }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const overview = useResource<DepartmentPolicyOverview>(() => departmentPolicy.overview(department.id), [department.id]);
  return (
    <section className={o.card} aria-label={t("office.settings.policy.title")}>
      <div className={o.between}>
        <div className={s.head}>
          <Text weight="semibold" size={400}>
            {t("office.settings.policy.title")}
          </Text>
          <Text size={200} className={o.muted}>
            {t("office.settings.policy.lead", { name: department.name })}
          </Text>
        </div>
        <Link href={governanceHref("departments", department.id)}>{t("office.settings.policy.open", { name: department.name })}</Link>
      </div>
      <Reading r={overview}>
        {(v) => {
          const f = policyFacts(v);
          return (
            <>
              <Text size={200} role="status">
                {v.companyRevision === null || v.companyRevision.revision === null ? t("office.settings.policy.companyNone") : t("office.settings.policy.company", { revision: v.companyRevision.revision })}{" "}
                {v.effective === null ? t("office.settings.policy.ownNone") : t("office.settings.policy.own", { revision: v.effective.revision ?? "—", at: when(v.effective.publishedAt) })}
              </Text>
              <dl className={s.facts}>
                <Fact label={t("office.settings.policy.ownAnswers")}>{f.own}</Fact>
                <Fact label={t("office.settings.policy.locked")}>{f.locked}</Fact>
                <Fact label={t("office.settings.policy.capped")}>{f.capped}</Fact>
                <Fact label={t("office.settings.policy.models")}>{v.models.allow === null ? t("office.settings.policy.modelsAll") : v.models.allow.length === 0 ? t("office.settings.policy.modelsNone") : v.models.allow.join(", ")}</Fact>
                <Fact label={t("office.settings.policy.runtime")}>{v.runtimeSecurity === null ? t("office.settings.policy.runtimeNone") : t("governance.deptPolicy.runtimeMode", { mode: v.runtimeSecurity.effective.mode, from: t(RUNTIME_FROM_KEYS[v.runtimeSecurity.effective.from.mode]) })}</Fact>
              </dl>
            </>
          );
        }}
      </Reading>
    </section>
  );
}

export function DepartmentResourcesSection({ department, members }: { department: Department; members: readonly EmployeeCard[] }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const summary = useResourceSummary();
  const operations = useResource<OfficeOperations>((signal) => office.operations(null, signal), []);
  return (
    <>
      <section className={o.card} aria-label={t("office.settings.resources.budgetTitle")}>
        <div className={o.between}>
          <Text weight="semibold" size={400}>
            {t("office.settings.resources.budgetTitle")}
          </Text>
          <Link href={officeHref("company", "resources")}>{t("office.settings.resources.companyLink")}</Link>
        </div>
        <Reading r={summary}>
          {(r) => (
            <Text size={200} role="note">
              {t("office.settings.resources.lead", { name: department.name, cpu: cpuText(r.budget.cpuMillis), memory: sizeText(r.budget.memoryMiB), concurrent: r.budget.maxConcurrent, reservedCpu: cpuText(r.reserved.cpuMillis), reservedMemory: sizeText(r.reserved.memoryMiB) })}
            </Text>
          )}
        </Reading>
      </section>
      <section className={o.card} aria-label={t("office.settings.resources.nowTitle")}>
        <Text weight="semibold" size={400}>
          {t("office.settings.resources.nowTitle")}
        </Text>
        <Reading r={operations}>
          {(v) => {
            const c = v.departments.find((d) => d.id === department.id)?.counts ?? null;
            return c === null ? (
              <Text size={200} className={o.muted}>
                {t("office.settings.resources.noCounts")}
              </Text>
            ) : (
              <dl className={s.facts}>
                <Fact label={t("office.settings.resources.executing")}>{c.executing}</Fact>
                <Fact label={t("office.settings.resources.waiting")}>{c.waiting}</Fact>
                <Fact label={t("office.settings.resources.waitingCapacity")}>{c.waitingFor.capacity}</Fact>
                <Fact label={t("office.settings.resources.available")}>{c.available}</Fact>
                <Fact label={t("office.settings.resources.notReady")}>{c.notReady}</Fact>
                <Fact label={t("office.settings.resources.held")}>{c.heldAssignments}</Fact>
                <Fact label={t("office.settings.resources.queued")}>{c.queuedAssignments}</Fact>
                <Fact label={t("office.settings.resources.openMissions")}>{c.openMissions}</Fact>
              </dl>
            );
          }}
        </Reading>
      </section>
      <section className={o.card} aria-label={t("office.settings.resources.membersTitle")}>
        <Text weight="semibold" size={400}>
          {t("office.settings.resources.membersTitle")}
        </Text>
        {members.length === 0 ? (
          <Text size={200} className={o.muted}>
            {t("office.department.noMembers")}
          </Text>
        ) : (
          <div className={s.links}>
            {members.map((m) => (
              <Link key={m.id} href={officeHref("employee", m.id, "resources")}>
                {m.name}
              </Link>
            ))}
          </div>
        )}
      </section>
    </>
  );
}
