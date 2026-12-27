// ONE DEPARTMENT'S SETTINGS (0.8.2, #/office/department/<id>[/<section>]): what it is for (its responsibilities, in a
// person's words: what the CEO routes work by), who is in it (its manager and members), what its employees may use of the
// company's repositories and MCP servers (INHERIT: the company's default; a mode of its own: every member holds it at
// once, read live -- never copied into the employees, so a new member holds it and a transferred one loses it), and the
// mailboxes and (0.9.0) Teams conversations its members read (unless an employee's own grant says otherwise). For the built-in SOFTWARE_FACTORY system
// department, surfaces routing-isolation guarantees and direct owner setup/configure/bindings controls.
import { Badge, Button, Field, Link, MessageBar, MessageBarActions, MessageBarBody, Spinner, Tab, TabList, Text, Textarea, makeStyles } from "@fluentui/react-components";
import { Archive16Regular, DismissCircle16Regular, Settings16Regular, ShieldLock16Regular, Wrench16Regular } from "@fluentui/react-icons";
import { FACTORY_SYSTEM_KIND, WORKFORCE_LIMITS, type Department, type DepartmentAccess, type FactoryReadinessView, type Roster } from "@orbit-web/contracts";
import { useState } from "react";
import { officeHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { ConversationGrants } from "../teams/ConversationGrants";
import { AccessRules, resourcesOf } from "./AccessRules";
import { office, wholeRoster } from "./api";
import { MailboxGrants } from "./EmployeeMailboxes";
import { STATUS_LABELS, factoryApi } from "./factoryApi";
import { FactorySetupDialog } from "./FactorySetupDialog";
import { Callout, ProblemBar, useAction, useOfficeStyles } from "./parts";
import { DepartmentPolicySection, DepartmentResourcesSection, ExecutionDefaultsSection } from "./SettingsSections";

export const DEPARTMENT_SECTIONS = ["overview", "access", "mailboxes", "conversations", "execution", "resources", "policy"] as const;
type DepartmentSection = (typeof DEPARTMENT_SECTIONS)[number];
const SECTION_KEYS: Record<DepartmentSection, MessageKey> = {
  overview: "office.department.section.overview",
  access: "office.department.section.access",
  mailboxes: "office.department.section.mailboxes",
  conversations: "office.department.section.conversations",
  execution: "office.department.section.execution",
  resources: "office.department.section.resources",
  policy: "office.department.section.policy",
};

const useStyles = makeStyles({
  members: { display: "flex", flexWrap: "wrap", gap: "6px 12px", minWidth: 0 },
  actions: { display: "flex", flexWrap: "wrap", gap: "8px", alignItems: "center", marginTop: "6px" },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

function Responsibilities({ department, isFactory, onSaved }: { department: Department; isFactory: boolean; onSaved: (d: Department) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const act = useAction();
  const [text, setText] = useState(department.responsibilities);
  const unchanged = text.trim() === department.responsibilities.trim();
  const save = () =>
    act.run(async () => {
      onSaved(await office.setResponsibilities(department, text.trim()));
    });
  return (
    <section className={o.card} aria-label={t("office.department.responsibilitiesTitle")}>
      <Field
        label={t("office.department.responsibilitiesTitle")}
        hint={
          isFactory
            ? "Optional Software Factory module: the CEO never routes ordinary business research here. Work enters only via an explicit owner-authorized requirement transfer."
            : t("office.department.responsibilitiesHint")
        }
      >
        <Textarea value={text} resize="vertical" readOnly={department.archived} maxLength={WORKFORCE_LIMITS.responsibilitiesLength} onChange={(_, d) => setText(d.value)} />
      </Field>
      {!department.archived && (
        <div className={o.row}>
          <Button appearance="primary" size="small" disabled={act.busy || unchanged} onClick={() => void save()}>
            {t("office.department.save")}
          </Button>
        </div>
      )}
      <ProblemBar problem={act.problem} />
    </section>
  );
}

export function DepartmentSettingsPage({ id, section, go }: { id: string; section: string | null; go: OfficeGo }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [setupOpen, setSetupOpen] = useState(false);
  const [confirmDisable, setConfirmDisable] = useState(false);
  const disableAct = useAction();
  const current: DepartmentSection = (DEPARTMENT_SECTIONS as readonly string[]).includes(section ?? "") ? (section as DepartmentSection) : "overview";
  const roster = useResource<Roster>(() => wholeRoster(id), [id]);
  const access = useResource<DepartmentAccess>((signal) => office.departmentAccess(id, signal), [id]);
  const department = roster.data?.departments.find((d) => d.id === id) ?? null;
  const isFactory = department?.systemKind === FACTORY_SYSTEM_KIND;
  const factoryReadiness = useResource<FactoryReadinessView | null>(isFactory ? (signal) => factoryApi.readinessOptional(signal) : null, [isFactory, id]);
  const members = (roster.data?.employees ?? []).filter((e) => e.departmentId === id);
  const error = roster.error ?? access.error;
  if (department === null || access.data === null)
    return error !== null ? (
      <MessageBar intent="error">
        <MessageBarBody>{error}</MessageBarBody>
      </MessageBar>
    ) : roster.data !== null && department === null ? (
      <MessageBar intent="warning">
        <MessageBarBody>{t("office.department.notFound")}</MessageBarBody>
      </MessageBar>
    ) : (
      <Spinner size="tiny" label={t("office.shared.reading")} />
    );
  const fr = factoryReadiness.data;
  return (
    <div className={o.page}>
      <section className={o.heroCard} aria-label={department.name}>
        <div className={o.row}>
          <Text weight="semibold" size={500}>
            {department.name}
          </Text>
          {isFactory && (
            <Badge appearance="tint" color="brand" style={{ borderRadius: "9999px" }}>
              Optional system module
            </Badge>
          )}
          {isFactory && fr !== null && (
            <Badge appearance="outline" color={fr.status === "READY" ? "success" : fr.status === "SUSPENDED" ? "danger" : "warning"}>
              {STATUS_LABELS[fr.status] ?? fr.status}
            </Badge>
          )}
          {department.archived && (
            <Badge appearance="tint" color="subtle" style={{ borderRadius: "9999px" }}>
              {t("office.company.archived")}
            </Badge>
          )}
        </div>
        <Text size={200} className={o.muted}>
          {department.manager !== null ? t("office.department.managedBy", { name: department.manager.name }) : t("office.department.noManager")} · {t(department.members === 1 ? "office.department.memberCountOne" : "office.department.memberCountMany", { count: department.members })}
          {isFactory ? " · Single permanent engineer (0 assistants)" : ""}
        </Text>
        {isFactory && !department.archived && fr !== null && fr.status !== "UNPROVISIONED" && (
          <div className={s.actions}>
            <Button
              size="small"
              appearance={fr.employeeId === null ? "primary" : "secondary"}
              icon={fr.employeeId === null ? <Wrench16Regular /> : <Settings16Regular />}
              className={s.touch}
              onClick={() => setSetupOpen(true)}
            >
              {fr.employeeId === null ? "Set up Software Factory Engineer" : "Configure Engineer"}
            </Button>
            <Button size="small" appearance="outline" className={s.touch} onClick={() => go("company", "integrations")}>
              Bindings, Databases &amp; Capabilities
            </Button>
            <Button
              size="small"
              appearance="subtle"
              icon={<DismissCircle16Regular />}
              className={s.touch}
              disabled={disableAct.busy}
              onClick={() => setConfirmDisable((prev) => !prev)}
            >
              Disable Software Factory
            </Button>
          </div>
        )}
        {confirmDisable && (
          <MessageBar intent="warning">
            <MessageBarBody>
              Disable Software Factory? This archives the Software Factory department{fr?.employeeId ? " and its engineer (keeping evidence read-only)" : ""}. You can re-enable it anytime in Company Settings → Integrations.
            </MessageBarBody>
            <MessageBarActions>
              <Button
                size="small"
                appearance="primary"
                disabled={disableAct.busy}
                onClick={() =>
                  void disableAct.run(async () => {
                    await factoryApi.disable("Disabled by owner from Department settings");
                    setConfirmDisable(false);
                    go("workforce");
                  })
                }
              >
                Confirm disable
              </Button>
              <Button size="small" appearance="subtle" disabled={disableAct.busy} onClick={() => setConfirmDisable(false)}>
                Cancel
              </Button>
            </MessageBarActions>
          </MessageBar>
        )}
        <ProblemBar problem={disableAct.problem} />
      </section>
      {isFactory && (
        <Callout tone="info" icon={<ShieldLock16Regular />}>
          This optional module is strictly isolated from ordinary CEO business routing. It accepts work only through explicit owner-authorized requirement transfers, enforces a single permanent engineer with 0 temporary assistants, and routes all external writes through Orbit Governance.
        </Callout>
      )}
      {department.archived && (
        <Callout tone="info" icon={<Archive16Regular />}>
          {t("office.department.archivedReadOnly", { name: department.name })}
        </Callout>
      )}
      <div className={`${o.tabStrip} orbit-hscroll`}>
        <TabList selectedValue={current} onTabSelect={(_, d) => go("department", id, d.value as string)} aria-label={t("office.department.tabsAria")}>
          {DEPARTMENT_SECTIONS.map((k) => (
            <Tab key={k} value={k}>
              {t(SECTION_KEYS[k])}
            </Tab>
          ))}
        </TabList>
      </div>
      {current === "overview" && (
        <>
          <Responsibilities key={department.version} department={department} isFactory={isFactory} onSaved={() => void roster.reload()} />
          <section className={o.card} aria-label={t("office.department.membersTitle")}>
            <Text weight="semibold" size={400}>
              {t("office.department.membersTitle")}
            </Text>
            {members.length === 0 ? (
              <div className={o.stack}>
                <Text size={200} className={o.muted}>
                  {isFactory
                    ? "No Software Factory Engineer is configured yet. Set up the single permanent engineer above to enable authorized work orders."
                    : t("office.department.noMembers")}
                </Text>
                {isFactory && fr !== null && (
                  <div className={o.row}>
                    <Button size="small" appearance="primary" icon={<Wrench16Regular />} className={s.touch} onClick={() => setSetupOpen(true)}>
                      Set up Engineer
                    </Button>
                  </div>
                )}
              </div>
            ) : (
              <div className={s.members}>
                {members.map((m) => (
                  <Link key={m.id} href={officeHref("employee", m.id, "access")}>
                    {m.name}
                  </Link>
                ))}
              </div>
            )}
          </section>
        </>
      )}
      {current === "access" && (
        <section className={o.card} aria-label={t("office.department.section.access")}>
          <Callout tone="info" icon={<ShieldLock16Regular />}>
            {t("office.department.accessIntro", { name: department.name })}{" "}
            <Link href={officeHref("company", "access")} inline>
              {t("office.access.companyLink")}
            </Link>
          </Callout>
          <AccessRules scope="department" path={`/api/departments/${id}/access`} resources={resourcesOf(access.data.effective)} rules={access.data.rules} effective={access.data.effective} readOnly={department.archived} onSaved={access.reload} />
        </section>
      )}
      {current === "mailboxes" && <MailboxGrants key={access.loadedAt ?? ""} holder={{ kind: "department", id, name: department.name }} start={access.data.mailboxes} readOnly={department.archived} />}
      {current === "conversations" && <ConversationGrants key={access.loadedAt ?? ""} holder={{ kind: "department", id, name: department.name }} start={access.data.conversations} readOnly={department.archived} />}
      {current === "execution" && <ExecutionDefaultsSection key={department.version} target={{ kind: "department", department, company: roster.data?.office?.defaults ?? {} }} onSaved={() => void roster.reload()} />}
      {current === "resources" && <DepartmentResourcesSection department={department} members={members} />}
      {current === "policy" && <DepartmentPolicySection department={department} />}
      {isFactory && setupOpen && fr !== null && (
        <FactorySetupDialog
          open={setupOpen}
          readiness={fr}
          onClose={() => setSetupOpen(false)}
          onSaved={() => {
            void factoryReadiness.reload();
            void roster.reload();
          }}
        />
      )}
    </div>
  );
}
