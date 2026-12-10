// ONE DEPARTMENT'S SETTINGS (0.8.2, #/office/department/<id>[/<section>]): what it is for (its responsibilities, in a
// person's words: what the CEO routes work by), who is in it (its manager and members), what its employees may use of the
// company's repositories and MCP servers (INHERIT: the company's default; a mode of its own: every member holds it at
// once, read live -- never copied into the employees, so a new member holds it and a transferred one loses it), and the
// mailboxes its members read (unless an employee's own grant says otherwise). The company's ceiling caps all of it and
// its mandatory restrictions win; an employee's own restriction or a person's exception is set on that employee's page.
// Then its execution defaults (what it leaves unset said as the company's), the resources it draws on (the company's
// budget: a department holds none of its own) with what its employees are doing now, and the policy its employees are
// held to -- the company's, and its own revision if it has one -- kept in Governance. An archived department is read
// only: the API refuses every change to it (its responsibilities, access, mailboxes and defaults), so none is offered --
// each section shows what it was left with, and nothing to save.
import { Badge, Button, Field, Link, MessageBar, MessageBarBody, Spinner, Tab, TabList, Text, Textarea, makeStyles } from "@fluentui/react-components";
import { Archive16Regular, ShieldLock16Regular } from "@fluentui/react-icons";
import { WORKFORCE_LIMITS, type Department, type DepartmentAccess, type Roster } from "@orbit-web/contracts";
import { useState } from "react";
import { officeHref, type OfficeGo } from "../../hooks/useHashRoute";
import { useResource } from "../../hooks/useResource";
import { useI18n, type MessageKey } from "../../i18n";
import { AccessRules, resourcesOf } from "./AccessRules";
import { office, wholeRoster } from "./api";
import { MailboxGrants } from "./EmployeeMailboxes";
import { Callout, ProblemBar, useAction, useOfficeStyles } from "./parts";
import { DepartmentPolicySection, DepartmentResourcesSection, ExecutionDefaultsSection } from "./SettingsSections";

export const DEPARTMENT_SECTIONS = ["overview", "access", "mailboxes", "execution", "resources", "policy"] as const;
type DepartmentSection = (typeof DEPARTMENT_SECTIONS)[number];
const SECTION_KEYS: Record<DepartmentSection, MessageKey> = {
  overview: "office.department.section.overview",
  access: "office.department.section.access",
  mailboxes: "office.department.section.mailboxes",
  execution: "office.department.section.execution",
  resources: "office.department.section.resources",
  policy: "office.department.section.policy",
};

const useStyles = makeStyles({
  members: { display: "flex", flexWrap: "wrap", gap: "6px 12px", minWidth: 0 },
});

function Responsibilities({ department, onSaved }: { department: Department; onSaved: (d: Department) => void }) {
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
      <Field label={t("office.department.responsibilitiesTitle")} hint={t("office.department.responsibilitiesHint")}>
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
  const current: DepartmentSection = (DEPARTMENT_SECTIONS as readonly string[]).includes(section ?? "") ? (section as DepartmentSection) : "overview";
  const roster = useResource<Roster>(() => wholeRoster(id), [id]);
  const access = useResource<DepartmentAccess>((signal) => office.departmentAccess(id, signal), [id]);
  const department = roster.data?.departments.find((d) => d.id === id) ?? null;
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
  return (
    <div className={o.page}>
      <section className={o.heroCard} aria-label={department.name}>
        <div className={o.row}>
          <Text weight="semibold" size={500}>
            {department.name}
          </Text>
          {department.archived && (
            <Badge appearance="tint" color="subtle" style={{ borderRadius: "9999px" }}>
              {t("office.company.archived")}
            </Badge>
          )}
        </div>
        <Text size={200} className={o.muted}>
          {department.manager !== null ? t("office.department.managedBy", { name: department.manager.name }) : t("office.department.noManager")} · {t(department.members === 1 ? "office.department.memberCountOne" : "office.department.memberCountMany", { count: department.members })}
        </Text>
      </section>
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
          <Responsibilities key={department.version} department={department} onSaved={() => void roster.reload()} />
          <section className={o.card} aria-label={t("office.department.membersTitle")}>
            <Text weight="semibold" size={400}>
              {t("office.department.membersTitle")}
            </Text>
            {members.length === 0 ? (
              <Text size={200} className={o.muted}>
                {t("office.department.noMembers")}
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
      {current === "execution" && <ExecutionDefaultsSection key={department.version} target={{ kind: "department", department, company: roster.data?.office?.defaults ?? {} }} onSaved={() => void roster.reload()} />}
      {current === "resources" && <DepartmentResourcesSection department={department} members={members} />}
      {current === "policy" && <DepartmentPolicySection department={department} />}
    </div>
  );
}
