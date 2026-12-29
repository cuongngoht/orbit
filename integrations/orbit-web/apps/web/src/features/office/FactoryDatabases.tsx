// THE DATABASES WORK MAY READ (0.9.0; ADR 0065; ADR 0067, "What a database shows"): where each is, what of it is shown and what
// never is, and whether its sign-in was found to be a reader and nothing more. What a form says here is what holds: the row
// filter, the masks and the list of tables could only be set through the API in 0.8.2, and no page showed them.
//
// Its password is sent once and read back nowhere. A database is read only after it was checked, by whom Access lets.
import { Badge, Button, Field, Input, Link, Select, Switch, Text, Textarea, type BadgeProps } from "@fluentui/react-components";
import { DATABASE_ENVIRONMENTS, DATABASE_TLS_MODES, checkDatabaseRegistration, type ColumnMask, type DatabaseConnectionView, type DatabaseEnvironment, type DatabaseRegistration, type DatabaseTlsMode } from "@orbit-web/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { officeHref } from "../../hooks/useHashRoute";
import type { Resource } from "../../hooks/useResource";
import { useI18n, type I18nContextValue } from "../../i18n";
import { factoryApi } from "./factoryApi";
import { AskedAct, Facts, Thing, Things, Together, useThingStyles, type Fact, type Section } from "./FactoryParts";
import { ProblemBar, useAction, useOfficeStyles, when } from "./parts";

type T = I18nContextValue["t"];

// ---- one that is added -------------------------------------------------------------------------------------------------------

interface Draft {
  name: string;
  environment: DatabaseEnvironment;
  host: string;
  port: string;
  database: string;
  tls: DatabaseTlsMode;
  user: string;
  password: string;
  schemas: string;
  tables: string;
  column: string;
  value: string;
  hash: string;
  last4: string;
  masked: string;
  rows: string;
  shared: boolean;
}

const NOTHING: Draft = { name: "", environment: "staging", host: "", port: "5432", database: "", tls: "require", user: "", password: "", schemas: "public", tables: "", column: "", value: "", hash: "", last4: "", masked: "", rows: "100", shared: false };

const named = (text: string): string[] => [...new Set(text.split(/[,\n]/).map((x) => x.trim()).filter((x) => x !== ""))];
// (A number that is none is one the check refuses.)
const number = (text: string): number => (text.trim() === "" ? Number.NaN : Number(text));

function bodyOf(d: Draft): DatabaseRegistration {
  const masks: [string, ColumnMask][] = (["hash", "last4", "masked"] as const).flatMap((how) => named(d[how]).map((column) => [column, how] as [string, ColumnMask]));
  const tables = named(d.tables);
  const [column, value] = [d.column.trim(), d.value.trim()];
  return {
    name: d.name.trim(),
    engine: "postgresql",
    environment: d.environment,
    host: d.host.trim(),
    port: number(d.port),
    databaseName: d.database.trim(),
    tlsMode: d.tls,
    user: d.user.trim(),
    password: d.password,
    allowedSchemas: named(d.schemas),
    ...(tables.length === 0 ? {} : { allowedTables: tables }),
    ...(masks.length === 0 ? {} : { maskedColumns: Object.fromEntries(masks) }),
    ...(column === "" && value === "" ? {} : { tenantFilterColumn: column === "" ? null : column, tenantFilterValue: value === "" ? null : value }),
    allowProviderExport: d.shared,
    maxRows: number(d.rows),
  };
}

// What is wrong with it is what the server would refuse: one check, run here first. It names the field, and the page says what
// to do about it in its own words.
const FIELDS = ["name", "host", "port", "databaseName", "user", "password", "allowedSchemas", "allowedTables", "tenantFilterColumn", "tenantFilterValue", "maxRows"] as const;
type Wrong = Partial<Record<(typeof FIELDS)[number], string>>;
function wrongIn(d: Draft, t: T): Wrong {
  const checked = checkDatabaseRegistration(bodyOf(d));
  const at = new Set(checked.ok ? [] : checked.errors.map((e) => /^\w+/.exec(e)?.[0]));
  return Object.fromEntries(FIELDS.filter((f) => at.has(f)).map((f) => [f, t(`factory.databases.wrong.${f}`)]));
}

function DatabaseForm({ close, section }: { close: () => void; section: Section }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useThingStyles();
  const { busy, problem, run } = useAction();
  const [d, setD] = useState<Draft>(NOTHING);
  const [tried, setTried] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  const set = (change: Partial<Draft>): void => setD((now) => ({ ...now, ...change }));
  const wrong = tried ? wrongIn(d, t) : {};
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setTried(true);
    if (busy || Object.keys(wrongIn(d, t)).length > 0) return;
    const done = await run(async () => {
      const made = await factoryApi.registerDatabase(bodyOf(d));
      await section.did(t("factory.databases.added", { name: made.name }));
    });
    if (done) close();
  };
  return (
    <form className={o.form} noValidate aria-label={t("factory.databases.form")} onSubmit={(e) => void save(e)}>
      <div className={s.fields}>
        <Field label={t("factory.databases.name")} validationMessage={wrong.name}>
          <Input ref={first} value={d.name} maxLength={100} onChange={(_, x) => set({ name: x.value })} />
        </Field>
        <Field label={t("factory.databases.environment")}>
          <Select value={d.environment} onChange={(_, x) => set({ environment: x.value as DatabaseEnvironment })}>
            {DATABASE_ENVIRONMENTS.map((e) => (
              <option key={e} value={e}>
                {t(`factory.databases.environment.${e}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("factory.databases.host")} hint={t("factory.databases.host.hint")} validationMessage={wrong.host}>
          <Input value={d.host} onChange={(_, x) => set({ host: x.value })} />
        </Field>
        <Field label={t("factory.databases.port")} validationMessage={wrong.port}>
          <Input type="number" min={1} max={65_535} value={d.port} onChange={(_, x) => set({ port: x.value })} />
        </Field>
        <Field label={t("factory.databases.database")} validationMessage={wrong.databaseName}>
          <Input value={d.database} onChange={(_, x) => set({ database: x.value })} />
        </Field>
        <Field label={t("factory.databases.tls")}>
          <Select value={d.tls} onChange={(_, x) => set({ tls: x.value as DatabaseTlsMode })}>
            {DATABASE_TLS_MODES.map((m) => (
              <option key={m} value={m}>
                {t(`factory.databases.tls.${m}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("factory.databases.user")} hint={t("factory.databases.user.hint")} validationMessage={wrong.user}>
          <Input value={d.user} autoComplete="off" onChange={(_, x) => set({ user: x.value })} />
        </Field>
        <Field label={t("factory.databases.password")} hint={t("factory.databases.password.hint")} validationMessage={wrong.password}>
          <Input type="password" value={d.password} autoComplete="new-password" onChange={(_, x) => set({ password: x.value })} />
        </Field>
        <Field label={t("factory.databases.schemas")} hint={t("factory.databases.schemas.hint")} validationMessage={wrong.allowedSchemas}>
          <Input value={d.schemas} onChange={(_, x) => set({ schemas: x.value })} />
        </Field>
        <Field label={t("factory.databases.rows")} validationMessage={wrong.maxRows}>
          <Input type="number" min={1} max={1_000} value={d.rows} onChange={(_, x) => set({ rows: x.value })} />
        </Field>
      </div>
      <Field label={t("factory.databases.tables")} hint={t("factory.databases.tables.hint")} validationMessage={wrong.allowedTables}>
        <Textarea value={d.tables} rows={2} onChange={(_, x) => set({ tables: x.value })} />
      </Field>
      <Together title={t("factory.databases.only")} about={t("factory.databases.only.hint")}>
        <Field label={t("factory.databases.only.column")} validationMessage={wrong.tenantFilterColumn}>
          <Input value={d.column} onChange={(_, x) => set({ column: x.value })} />
        </Field>
        <Field label={t("factory.databases.only.value")} validationMessage={wrong.tenantFilterValue}>
          <Input value={d.value} maxLength={200} onChange={(_, x) => set({ value: x.value })} />
        </Field>
      </Together>
      <Together title={t("factory.databases.masks")} about={t("factory.databases.masks.hint")}>
        {(["masked", "last4", "hash"] as const).map((how) => (
          <Field key={how} label={t(`factory.databases.masks.${how}`)}>
            <Input value={d[how]} onChange={(_, x) => set({ [how]: x.value })} />
          </Field>
        ))}
      </Together>
      <Field hint={t(d.shared ? "factory.databases.shared.on" : "factory.databases.shared.off")}>
        <Switch checked={d.shared} label={t("factory.databases.shared")} onChange={(_, x) => set({ shared: x.checked })} />
      </Field>
      <ProblemBar problem={problem} />
      <div className={s.acts}>
        <Button type="submit" size="small" appearance="primary" className={o.touch} disabledFocusable={busy}>
          {t("factory.databases.add")}
        </Button>
        <Button size="small" appearance="subtle" className={o.touch} disabledFocusable={busy} onClick={close}>
          {t("factory.bindings.form.cancel")}
        </Button>
      </div>
    </form>
  );
}

// ---- as it stands ------------------------------------------------------------------------------------------------------------

const standing = (d: DatabaseConnectionView): { word: "unchecked" | "checked" | "refused"; color: BadgeProps["color"] } =>
  d.lastAttestation === null ? { word: "unchecked", color: "warning" } : d.lastAttestation.passed ? { word: "checked", color: "success" } : { word: "refused", color: "danger" };

const isMask = (v: string): v is ColumnMask => v === "hash" || v === "last4" || v === "masked";

// What of it is shown: its schemas, and in them these tables and views alone where it names any.
function readText(d: DatabaseConnectionView, t: T): string {
  const [schemas, tables] = [d.allowedSchemas.join(", "), [...d.allowedTables, ...d.allowedViews].join(", ")];
  return tables === "" ? t("factory.databases.reads.all", { schemas }) : t("factory.databases.reads.only", { schemas, tables });
}

const maskText = (d: DatabaseConnectionView, t: T): string =>
  Object.entries(d.maskedColumns)
    .map(([column, how]) => t(`factory.databases.mask.${isMask(how) ? how : "masked"}`, { column }))
    .join(", ");

function Database({ d, section }: { d: DatabaseConnectionView; section: Section }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useThingStyles();
  const { busy, problem, run } = useAction();
  const { word, color } = standing(d);
  const last = d.lastAttestation;
  const check = (): Promise<boolean> =>
    run(async () => {
      const { passed } = await factoryApi.attestDatabase(d.id);
      await section.did(t(passed ? "factory.databases.passed" : "factory.databases.refused", { name: d.name }));
    });
  const facts: Fact[] = [
    [t("factory.databases.where"), <span key="where" className={o.mono}>{`${d.host}:${d.port}/${d.databaseName}`}</span>],
    [t("factory.databases.environment"), t(`factory.databases.environment.${d.environment}`)],
    [t("factory.databases.tls"), t(`factory.databases.tls.${d.tlsMode}`)],
    [t("factory.databases.reads"), readText(d, t)],
    ...(d.allowedFunctions.length === 0 ? [] : [[t("factory.databases.functions"), d.allowedFunctions.join(", ")] as Fact]),
    [t("factory.databases.only"), d.tenantFilterColumn === null ? t("factory.databases.only.none") : t("factory.databases.only.is", { column: d.tenantFilterColumn, value: d.tenantFilterValue ?? "" })],
    [t("factory.databases.masks"), Object.keys(d.maskedColumns).length === 0 ? t("factory.databases.masks.none") : maskText(d, t)],
    [t("factory.databases.most"), t("factory.databases.most.rows", { rows: d.maxRows })],
    [t("factory.databases.shared.is"), t(d.allowProviderExport ? "factory.databases.shared.on" : "factory.databases.shared.off")],
    ...(last === null ? [] : [[t("factory.databases.last"), t("factory.databases.last.as", { at: when(last.attestedAt), role: last.effectiveRole ?? "—" })] as Fact]),
  ];
  return (
    <Thing
      name={d.name}
      beside={
        <Badge size="small" appearance="tint" color={color}>
          {t(`factory.databases.state.${word}`)}
        </Badge>
      }
    >
      {word === "refused" && (
        <div role="group" aria-label={t("factory.databases.why")}>
          <Text size={200} className={o.danger}>
            {t("factory.databases.why")}
          </Text>
          <ul className={s.plain}>
            {last?.rejectionReasons.map((why) => (
              <li key={why}>
                <Text size={200}>{why}</Text>
              </li>
            ))}
          </ul>
        </div>
      )}
      <Facts facts={facts} />
      <ProblemBar problem={problem} />
      <div className={s.acts}>
        <Button size="small" appearance={word === "unchecked" ? "primary" : "secondary"} className={o.touch} disabledFocusable={busy} aria-label={t("factory.databases.check.of", { name: d.name })} onClick={() => void check()}>
          {t(busy ? "factory.databases.checking" : "factory.databases.check")}
        </Button>
        <AskedAct
          appearance="subtle"
          label={t("factory.databases.archive")}
          name={t("factory.databases.archive.of", { name: d.name })}
          title={t("factory.databases.archive.title", { name: d.name })}
          what={t("factory.databases.archive.what")}
          go={t("factory.databases.archive.go")}
          goesOn={section.goesOn}
          work={async () => {
            await factoryApi.archiveDatabase(d.id);
            await section.did(t("factory.databases.archived", { name: d.name }));
          }}
        />
      </div>
    </Thing>
  );
}

export function FactoryDatabases({ read }: { read: Resource<DatabaseConnectionView[]> }) {
  const { t } = useI18n();
  return (
    <Things
      title={t("factory.databases.title")}
      about={
        <>
          {t("factory.databases.about")}{" "}
          <Link inline href={officeHref("company", "access")}>
            {t("factory.databases.access")}
          </Link>
        </>
      }
      read={read}
      empty={t("factory.databases.empty")}
      adding={{ label: t("factory.databases.new"), form: (close, section) => <DatabaseForm close={close} section={section} /> }}
    >
      {(d, section) => <Database key={d.id} d={d} section={section} />}
    </Things>
  );
}
