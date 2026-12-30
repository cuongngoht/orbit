// WHAT THE SOFTWARE FACTORY LEARNED TO DO (0.9.0; ADR 0065 §12): commands of its own for reading a database, each used only once
// its owner let it in -- and that only once it was tried. 0.8.2 had the button that lets one in and nothing that ever tried
// one, so nobody could press it: a draft is tried here now, on a database that was checked, with what the engineer may read
// there. What each trial found is said, and what one that ended ended for.
import { Badge, Button, Field, Input, Select, Text, Textarea, type BadgeProps } from "@fluentui/react-components";
import type { CapabilityRecordView, CapabilityTrialReport, DatabaseConnectionView, FactoryCapabilityState, ProjectBindingView } from "@orbit-web/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Resource } from "../../hooks/useResource";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useOpener } from "../today/keyboard";
import { factoryApi } from "./factoryApi";
import { AskedAct, Facts, Thing, Things, useThingStyles, type Fact, type Section } from "./FactoryParts";
import { ProblemBar, short, useAction, useOfficeStyles, when } from "./parts";

type T = I18nContextValue["t"];

const COLOR: Readonly<Record<FactoryCapabilityState, BadgeProps["color"]>> = { draft: "informative", validated: "warning", active: "success", revoked: "subtle", retired: "subtle", rolled_back: "subtle" };
const isOver = (c: CapabilityRecordView): boolean => c.state === "revoked" || c.state === "retired" || c.state === "rolled_back";
const nameOf = (c: Pick<CapabilityRecordView, "capabilityKey" | "version">): string => `${c.capabilityKey} ${c.version}`;

// ---- trying one ----------------------------------------------------------------------------------------------------------------

// What it is held to in a trial, by the names its report gives them.
const HELD_TO = ["pg.discovery", "pg.parameterized_read_and_masking", "pg.restricted_schema_denied", "pg.unsafe_sql_and_functions_denied", "pg.safe_explain_only", "pg.excessive_privilege_denied"] as const;
const heldTo = (name: string, t: T): string => {
  const is = HELD_TO.find((x) => x === name);
  return is === undefined ? name : t(`factory.capabilities.held.${is}`);
};

function Trial({ report }: { report: CapabilityTrialReport }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useThingStyles();
  const failed = report.checks.filter((c) => !c.passed);
  if (failed.length === 0) return null;
  return (
    <div role="group" aria-label={t("factory.capabilities.failed")}>
      <Text size={200} className={o.danger}>
        {t("factory.capabilities.failed")}
      </Text>
      <ul className={s.plain}>
        {failed.map((c) => (
          <li key={c.name}>
            <Text size={200}>
              {heldTo(c.name, t)}: {c.detail}
            </Text>
          </li>
        ))}
      </ul>
    </div>
  );
}

function TrialForm({ c, databases, close, section }: { c: CapabilityRecordView; databases: readonly DatabaseConnectionView[]; close: () => void; section: Section }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useThingStyles();
  const { busy, problem, run } = useAction();
  const checked = databases.filter((d) => d.lastAttestation?.passed === true);
  const [on, setOn] = useState(checked[0]?.id ?? "");
  const [sql, setSql] = useState(c.commandSchemas.find((x) => x.sqlTemplate !== undefined)?.sqlTemplate ?? "");
  const [values, setValues] = useState("");
  const [masked, setMasked] = useState("");
  const first = useRef<HTMLSelectElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  const go = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy || on === "" || sql.trim() === "") return;
    const probeParams = values.split("\n").filter((x) => x !== "");
    const done = await run(async () => {
      const after = await factoryApi.tryCapability(c.id, { connectionId: on, probeSql: sql.trim(), ...(probeParams.length === 0 ? {} : { probeParams }), ...(masked.trim() === "" ? {} : { expectedMaskedColumn: masked.trim() }) });
      await section.did(t(after.conformanceWitness?.passed === true ? "factory.capabilities.passed" : "factory.capabilities.notPassed", { name: nameOf(c) }));
    });
    if (!done) return;
    close();
    section.goesOn();
  };
  return (
    <form className={o.form} noValidate aria-label={t("factory.capabilities.try.of", { name: nameOf(c) })} onSubmit={(e) => void go(e)}>
      <Text size={200} className={o.muted}>
        {t("factory.capabilities.try.what")}
      </Text>
      <div className={s.fields}>
        <Field label={t("factory.capabilities.try.on")} hint={checked.length === 0 ? t("factory.capabilities.try.on.none") : undefined}>
          <Select ref={first} value={on} onChange={(_, x) => setOn(x.value)}>
            {checked.map((d) => (
              <option key={d.id} value={d.id}>
                {d.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("factory.capabilities.try.masked")} hint={t("factory.capabilities.try.masked.hint")}>
          <Input value={masked} maxLength={200} onChange={(_, x) => setMasked(x.value)} />
        </Field>
      </div>
      <Field label={t("factory.capabilities.try.sql")}>
        <Textarea value={sql} rows={3} onChange={(_, x) => setSql(x.value)} />
      </Field>
      <Field label={t("factory.capabilities.try.values")} hint={t("factory.capabilities.try.values.hint")}>
        <Textarea value={values} rows={2} onChange={(_, x) => setValues(x.value)} />
      </Field>
      <ProblemBar problem={problem} />
      <div className={s.acts}>
        <Button type="submit" size="small" appearance="primary" className={o.touch} disabledFocusable={busy || on === "" || sql.trim() === ""}>
          {t(busy ? "factory.capabilities.trying" : "factory.capabilities.try.go")}
        </Button>
        <Button size="small" appearance="subtle" className={o.touch} disabledFocusable={busy} onClick={close}>
          {t("factory.bindings.form.cancel")}
        </Button>
      </div>
    </form>
  );
}

// ---- one of them -----------------------------------------------------------------------------------------------------------------

// The version it can be given up for: one that was in use once, and is not now.
const versionBefore = (c: CapabilityRecordView, all: readonly CapabilityRecordView[]): CapabilityRecordView | null => {
  const before = all.find((x) => x.id === c.previousRevisionId) ?? null;
  return before !== null && before.activatedAt !== null && before.state !== "active" ? before : null;
};

function forWhom(c: CapabilityRecordView, projects: readonly ProjectBindingView[], t: T): string {
  const project = projects.find((b) => b.id === c.projectBindingId);
  return c.scope === "project" && project !== undefined ? t("factory.capabilities.for.the", { project: project.name }) : t(`factory.capabilities.for.${c.scope}`);
}

function Ends({ c, all, section }: { c: CapabilityRecordView; all: readonly CapabilityRecordView[]; section: Section }) {
  const { t } = useI18n();
  const name = nameOf(c);
  const before = versionBefore(c, all);
  const [why, setWhy] = useState("");
  const end = (state: "revoked" | "retired" | "rolled_back", said: string) => async (): Promise<void> => {
    await factoryApi.endCapability(c.id, state, why);
    await section.did(said);
  };
  const reason = (
    <Field label={t("factory.pr.ask.cancel.why")}>
      <Input value={why} maxLength={500} onChange={(_, x) => setWhy(x.value)} />
    </Field>
  );
  if (c.state !== "active") {
    return (
      <AskedAct
        appearance="subtle"
        label={t("factory.capabilities.discard")}
        name={t("factory.capabilities.discard.of", { name })}
        title={t("factory.capabilities.discard.title", { name })}
        what={t("factory.capabilities.discard.what")}
        go={t("factory.capabilities.discard.go")}
        goesOn={section.goesOn}
        work={end("retired", t("factory.capabilities.discarded", { name }))}
      />
    );
  }
  return (
    <>
      {before !== null && (
        <AskedAct
          label={t("factory.capabilities.back", { version: before.version })}
          name={t("factory.capabilities.back.of", { name, version: before.version })}
          title={t("factory.capabilities.back.title", { name: nameOf(before) })}
          what={before.revokedReason === null ? t("factory.capabilities.back.what", { name, before: before.version }) : t("factory.capabilities.back.whatEnded", { name, before: before.version, why: before.revokedReason })}
          go={t("factory.capabilities.back.go")}
          goesOn={section.goesOn}
          work={end("rolled_back", t("factory.capabilities.wentBack", { name: nameOf(before) }))}
        >
          {reason}
        </AskedAct>
      )}
      <AskedAct
        appearance="subtle"
        label={t("factory.capabilities.away")}
        name={t("factory.capabilities.away.of", { name })}
        title={t("factory.capabilities.away.title", { name })}
        what={t("factory.capabilities.away.what")}
        go={t("factory.capabilities.away.go")}
        goesOn={section.goesOn}
        work={end("revoked", t("factory.capabilities.taken", { name }))}
      >
        {reason}
      </AskedAct>
    </>
  );
}

function Capability({ c, all, databases, projects, section }: { c: CapabilityRecordView; all: readonly CapabilityRecordView[]; databases: readonly DatabaseConnectionView[]; projects: readonly ProjectBindingView[]; section: Section }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useThingStyles();
  const { busy, problem, run } = useAction();
  const [trying, setTrying] = useState(false);
  const opener = useOpener(trying);
  const name = nameOf(c);
  const trial = c.conformanceWitness;
  const over = isOver(c);
  const facts: Fact[] = [
    [
      t("factory.capabilities.does"),
      <ul key="does" className={s.plain} style={{ paddingLeft: "18px" }}>
        {c.commandSchemas.map((x) => (
          <li key={x.name}>
            <span className={o.mono}>{x.name}</span>: {x.description}
          </li>
        ))}
      </ul>,
    ],
    [t("factory.capabilities.for"), forWhom(c, projects, t)],
    [t("factory.capabilities.digest"), <span key="digest" className={o.mono}>{short(c.digest)}</span>],
    ...(trial === null ? [] : [[t("factory.capabilities.trial"), t(trial.passed ? "factory.capabilities.trial.passed" : "factory.capabilities.trial.failed", { at: when(trial.testedAt) })] as Fact]),
    ...(c.activatedAt === null ? [] : [[t("factory.capabilities.since"), when(c.activatedAt)] as Fact]),
    ...(over ? [[t("factory.capabilities.ended"), c.revokedReason === null ? when(c.revokedAt) : t("factory.capabilities.ended.why", { at: when(c.revokedAt), why: c.revokedReason })] as Fact] : []),
  ];
  const turnOn = async (): Promise<void> => {
    const done = await run(async () => {
      await factoryApi.activateCapability(c);
      await section.did(t("factory.capabilities.on", { name }));
    });
    if (done) section.goesOn();
  };
  return (
    <Thing
      name={name}
      beside={
        <Badge size="small" appearance="tint" color={COLOR[c.state]}>
          {t(`factory.capabilities.state.${c.state}`)}
        </Badge>
      }
    >
      {trial !== null && c.state === "draft" && <Trial report={trial} />}
      <Facts facts={facts} />
      <ProblemBar problem={problem} />
      {trying ? (
        <TrialForm c={c} databases={databases} close={() => setTrying(false)} section={section} />
      ) : (
        !over && (
          <div className={s.acts}>
            {c.state === "draft" && (
              <Button ref={opener} size="small" appearance="primary" className={o.touch} aria-label={t("factory.capabilities.try.of", { name })} onClick={() => setTrying(true)}>
                {t("factory.capabilities.try")}
              </Button>
            )}
            {c.state === "validated" && (
              <Button size="small" appearance="primary" className={o.touch} disabledFocusable={busy} aria-label={t("factory.capabilities.turnOn.of", { name })} onClick={() => void turnOn()}>
                {t("factory.capabilities.turnOn")}
              </Button>
            )}
            <Ends c={c} all={all} section={section} />
          </div>
        )
      )}
    </Thing>
  );
}

// `databases`: those a draft can be tried on. `projects`: whose names it says.
export function FactoryCapabilities({ read, databases, projects }: { read: Resource<CapabilityRecordView[]>; databases: readonly DatabaseConnectionView[]; projects: readonly ProjectBindingView[] }) {
  const { t } = useI18n();
  return (
    <Things title={t("factory.capabilities.title")} about={t("factory.capabilities.about")} read={read} empty={t("factory.capabilities.empty")}>
      {(c, section) => <Capability key={c.id} c={c} all={read.data ?? []} databases={databases} projects={projects} section={section} />}
    </Things>
  );
}
