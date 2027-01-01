// SETTINGS › COMPANY (0.9.1, ADR 0068): the company deleted by its owner, so that another can be made in its place. What it
// holds is counted, what goes with it and what stays is said, and its name is typed back before anything is asked. Then how
// far it is, until nothing of it is left -- here, or wherever the person went meanwhile: it goes on by itself.
import { Button, Link, MessageBar, MessageBarBody, Spinner, Text, makeStyles, mergeClasses, tokens } from "@fluentui/react-components";
import { Building20Regular, Checkmark16Regular, CheckmarkCircle20Regular, Delete16Regular } from "@fluentui/react-icons";
import { WORKFORCE_LIMITS, companyNameKey, type CompanyDeletionView, type CompanyHolds } from "@orbit-web/contracts";
import { useState } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import { useI18n, type MessageKey } from "../../i18n";
import { office, useCompanyDeletion } from "../office/api";
import { Confirm } from "../office/AutomationParts";
import { CompanyGoing, useHoldsKeyboard } from "../office/CompanyGoing";
import { Callout, EmptyState, ProblemBar, useAction, useOfficeStyles } from "../office/parts";
import { sizeText } from "../resources/format";

// The longest name there is, however a keyboard composes its accents.
const TYPED_MAX = WORKFORCE_LIMITS.nameLength * 3;

const COUNTED: { of: Exclude<keyof CompanyHolds, "openMissions" | "storageMiB">; labelKey: MessageKey }[] = [
  { of: "employees", labelKey: "settings.company.holds.employees" },
  { of: "departments", labelKey: "settings.company.holds.departments" },
  { of: "missions", labelKey: "settings.company.holds.missions" },
  { of: "records", labelKey: "settings.company.holds.records" },
  { of: "repositories", labelKey: "settings.company.holds.repositories" },
  { of: "databases", labelKey: "settings.company.holds.databases" },
  { of: "automations", labelKey: "settings.company.holds.automations" },
];

const GOES: MessageKey[] = ["settings.company.delete.goes.people", "settings.company.delete.goes.desks", "settings.company.delete.goes.work", "settings.company.delete.goes.access"];
const STAYS: MessageKey[] = ["settings.company.delete.stays.account", "settings.company.delete.stays.own", "settings.company.delete.stays.signins", "settings.company.delete.stays.audit"];

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
  facts: { display: "grid", gridTemplateColumns: "repeat(auto-fill, minmax(112px, 1fr))", gap: "10px 16px", marginTop: 0, marginBottom: 0 },
  fact: { display: "flex", flexDirection: "column", gap: "2px", minWidth: 0 },
  label: { fontSize: tokens.fontSizeBase200, color: tokens.colorNeutralForeground3 },
  value: { marginLeft: 0, fontSize: tokens.fontSizeBase400, fontWeight: tokens.fontWeightSemibold, fontVariantNumeric: "tabular-nums" },
  columns: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 240px), 1fr))", gap: "14px 24px" },
  column: { display: "flex", flexDirection: "column", gap: "6px", minWidth: 0 },
  items: { listStyleType: "none", marginTop: 0, marginBottom: 0, paddingLeft: 0, display: "flex", flexDirection: "column", gap: "6px" },
  entry: { display: "flex", alignItems: "flex-start", gap: "8px", minWidth: 0 },
  mark: { flexShrink: 0, marginTop: "2px", display: "inline-flex" },
  goes: { color: tokens.colorPaletteRedForeground1 },
  stays: { color: tokens.colorPaletteGreenForeground1 },
  held: { ":focus-visible": { outlineStyle: "none" } },
});

function Holds({ name, holds }: { name: string; holds: CompanyHolds }) {
  const { t } = useI18n();
  const s = useStyles();
  const facts = [...COUNTED.map((c) => ({ label: t(c.labelKey), n: holds[c.of], value: holds[c.of].toLocaleString("en-US") })), { label: t("settings.company.holds.storage"), n: holds.storageMiB, value: sizeText(holds.storageMiB) }].filter((f) => f.n > 0);
  if (facts.length === 0) return <Text size={200}>{t("settings.company.holds.nothing")}</Text>;
  return (
    <dl className={s.facts} aria-label={t("settings.company.holds.aria", { name })}>
      {facts.map((f) => (
        <div key={f.label} className={s.fact}>
          <dt className={s.label}>{f.label}</dt>
          <dd className={s.value}>{f.value}</dd>
        </div>
      ))}
    </dl>
  );
}

function Listed({ title, items, goes }: { title: string; items: readonly MessageKey[]; goes: boolean }) {
  const { t } = useI18n();
  const s = useStyles();
  return (
    <div className={s.column}>
      <Text weight="semibold" size={300}>
        {title}
      </Text>
      <ul className={s.items} aria-label={title}>
        {items.map((k) => (
          <li key={k} className={s.entry}>
            <span className={mergeClasses(s.mark, goes ? s.goes : s.stays)} aria-hidden>
              {goes ? <Delete16Regular /> : <Checkmark16Regular />}
            </span>
            <Text size={200}>{t(k)}</Text>
          </li>
        ))}
      </ul>
    </div>
  );
}

function Delete({ company, holds, onAsked, onLatest }: { company: NonNullable<CompanyDeletionView["company"]>; holds: CompanyHolds; onAsked: (v: CompanyDeletionView) => void; onLatest: () => void }) {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const act = useAction();
  const [asking, setAsking] = useState(false);
  const [typed, setTyped] = useState("");
  const { name } = company;
  const remove = () => act.run(async () => onAsked(await office.deleteCompany(company.version, typed)));
  const leave = () => {
    setAsking(false);
    setTyped("");
    act.setProblem(null);
  };
  return (
    <section className={o.card} aria-label={t("settings.company.delete.title")}>
      <div className={o.stack}>
        <Text weight="semibold" size={400}>
          {t("settings.company.delete.title")}
        </Text>
        <Text size={200} className={o.muted}>
          {t("settings.company.delete.lead")}
        </Text>
      </div>
      <div className={s.columns}>
        <Listed title={t("settings.company.delete.goes")} items={GOES} goes />
        <Listed title={t("settings.company.delete.stays")} items={STAYS} goes={false} />
      </div>
      <Text size={200} className={o.muted}>
        {t("settings.company.delete.outside")}
      </Text>
      {holds.openMissions > 0 && <Callout tone="warn">{holds.openMissions === 1 ? t("settings.company.delete.openOne") : t("settings.company.delete.openMany", { count: holds.openMissions })}</Callout>}
      <div>
        <Button className={mergeClasses(o.touch, o.wrap)} icon={<Delete16Regular />} aria-expanded={asking} onClick={() => setAsking(true)}>
          {t("settings.company.delete.ask", { name })}
        </Button>
      </div>
      {asking && (
        <Confirm
          title={t("settings.company.delete.confirmTitle", { name })}
          body={t("settings.company.delete.confirmBody", { name })}
          confirm={t("settings.company.delete.confirm")}
          typed={{ label: t("settings.company.delete.confirmLabel"), value: typed, maxLength: TYPED_MAX, right: companyNameKey(typed) === companyNameKey(name), onChange: setTyped }}
          danger
          busy={act.busy}
          onConfirm={() => void remove()}
          onCancel={leave}
        />
      )}
      <ProblemBar problem={act.problem} onLoadLatest={onLatest} />
    </section>
  );
}

// Nothing of it is left (`name`: of what this page saw being deleted), or there never was one.
function None({ name }: { name: string | null }) {
  const { t } = useI18n();
  const s = useStyles();
  const panel = useHoldsKeyboard<HTMLDivElement>(name !== null);
  return (
    <div ref={panel} tabIndex={-1} role="status" className={s.held}>
      <EmptyState
        icon={name === null ? <Building20Regular /> : <CheckmarkCircle20Regular />}
        title={name === null ? t("settings.company.none.title") : t("settings.company.none.gone", { name })}
        body={t(name === null ? "settings.company.none.body" : "settings.company.none.goneBody")}
        action={<Link href={officeHref("overview")}>{t("settings.company.none.create")}</Link>}
      />
    </div>
  );
}

export function CompanySection() {
  const { t } = useI18n();
  const s = useStyles();
  const o = useOfficeStyles();
  const read = useCompanyDeletion();
  const [asked, setAsked] = useState(false);
  const view = read.data;
  // The company this page saw being deleted: once it is gone, that is what there is to say.
  const [seen, setSeen] = useState<string | null>(null);
  const going = view?.deletion !== null && view?.company ? view.company.name : null;
  if (going !== null && going !== seen) setSeen(going);
  if (view === null)
    return read.error !== null ? (
      <MessageBar intent="error">
        <MessageBarBody>{read.error}</MessageBarBody>
      </MessageBar>
    ) : (
      <Spinner size="tiny" label={t("settings.company.reading")} />
    );
  const { company, holds, deletion } = view;
  if (company === null) return <None name={seen} />;
  if (deletion !== null || holds === null) return deletion === null ? null : <CompanyGoing name={company.name} deletion={deletion} focus={asked} />;
  const onAsked = (v: CompanyDeletionView): void => {
    setAsked(true);
    read.set(v);
  };
  return (
    <div className={s.root}>
      <section className={o.card} aria-label={company.name}>
        <Text weight="semibold" size={400} className={o.wrap}>
          {company.name}
        </Text>
        <Holds name={company.name} holds={holds} />
      </section>
      <Delete key={company.id} company={company} holds={holds} onAsked={onAsked} onLatest={() => void read.reload()} />
    </div>
  );
}
