// ONE DEPARTMENT'S SETTINGS (0.8.2, #/office/department/<id>[/<section>]): what it is for (its responsibilities, in a
// person's words: what the CEO routes work by), who is in it (its manager and members), what its employees may use of the
// company's repositories and MCP servers (INHERIT: the company's default; a mode of its own: every member holds it at
// once, read live -- never copied into the employees, so a new member holds it and a transferred one loses it), and the
// mailboxes and (0.9.0) Teams conversations its members read (unless an employee's own grant says otherwise). For the built-in SOFTWARE_FACTORY system
// department it says how it differs from the others, and leads to its engineer and to what its projects may do.
import { Badge, Button, Field, Link, MessageBar, MessageBarBody, Spinner, Tab, TabList, Text, Textarea, makeStyles } from "@fluentui/react-components";
import { Archive16Regular, Settings16Regular, ShieldLock16Regular, Wrench16Regular } from "@fluentui/react-icons";
import { FACTORY_SYSTEM_KIND, WORKFORCE_LIMITS, type Department, type DepartmentAccess, type FactoryReadinessView, type Roster } from "@orbit-web/contracts";
import { useState } from "react";
import { officeHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { ConversationGrants } from "../teams/ConversationGrants";
import { useOpener } from "../today/keyboard";
import { AccessRules, resourcesOf } from "./AccessRules";
import { office, wholeRoster } from "./api";
import { MailboxGrants } from "./EmployeeMailboxes";
import { TurnOffFactory } from "./FactoryActs";
import { factoryApi } from "./factoryApi";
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
        hint={t(isFactory ? "factory.department.responsibilities" : "office.department.responsibilitiesHint")}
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
  const engineer = useOpener(setupOpen);
  const current: DepartmentSection = (DEPARTMENT_SECTIONS as readonly string[]).includes(section ?? "") ? (section as DepartmentSection) : "overview";
  const roster = useResource<Roster>(() => wholeRoster(id), [id]);
  const access = useResource<DepartmentAccess>((signal) => office.departmentAccess(id, signal), [id]);
  const department = roster.data?.departments.find((d) => d.id === id) ?? null;
  const isFactory = department?.systemKind === FACTORY_SYSTEM_KIND;
  const factory = useResource<FactoryReadinessView>(isFactory ? (signal) => factoryApi.readiness(signal) : null, [isFactory, id]);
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
  const fr = factory.data;
  return (
    <div className={o.page}>
      <section className={o.heroCard} aria-label={department.name}>
        <div className={o.row}>
          <Text weight="semibold" size={500}>
            {department.name}
          </Text>
          {isFactory && (
            <Badge appearance="tint" color="brand" style={{ borderRadius: "9999px" }}>
              {t("factory.department.module")}
            </Badge>
          )}
          {isFactory && fr !== null && (
            <Badge appearance="outline" color={fr.status === "READY" ? "success" : fr.status === "SUSPENDED" ? "danger" : "warning"}>
              {t(`factory.status.${fr.status}`)}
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
        </Text>
        {isFactory && !department.archived && fr !== null && fr.status !== "UNPROVISIONED" && (
          <div className={s.actions}>
            <Button ref={engineer} size="small" appearance={fr.employeeId === null ? "primary" : "secondary"} icon={fr.employeeId === null ? <Wrench16Regular /> : <Settings16Regular />} className={o.touch} onClick={() => setSetupOpen(true)}>
              {t(fr.employeeId === null ? "factory.card.setUp" : "factory.card.change")}
            </Button>
            <Button as="a" size="small" appearance="outline" className={o.touch} href={officeHref("company", "integrations")}>
              {t("factory.card.hub")}
            </Button>
            {/* (The department is put away with it, so the page goes to those that are left.) */}
            <TurnOffFactory onDone={() => go("workforce")} goesOn={() => undefined} />
          </div>
        )}
        <ProblemBar problem={factory.error === null ? null : { text: t("factory.department.unread", { error: factory.error }), stale: false }} />
      </section>
      {isFactory && (
        <Callout tone="info" icon={<ShieldLock16Regular />}>
          {t("factory.department.about")}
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
              <Text size={200} className={o.muted}>
                {t(isFactory ? "factory.department.empty" : "office.department.noMembers")}
              </Text>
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
          onSaved={async () => {
            await Promise.all([factory.reload(), roster.reload()]);
          }}
          onLatest={factory.reload}
        />
      )}
    </div>
  );
}
