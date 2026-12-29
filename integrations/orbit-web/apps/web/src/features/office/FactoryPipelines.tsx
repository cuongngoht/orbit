// WHERE A DELIVERY IS RELEASED TO (0.9.0; ADR 0065): the deployment workflows the owner let in, each at the very version that was
// looked at, and what was last found well where it releases to. Whether anything on this installation runs one is said first:
// with nothing that does, no work can be brought that far, and a page that kept quiet about it promised a button.
import { Badge, Button, Field, Input, Select } from "@fluentui/react-components";
import { PIPELINE_ENVIRONMENTS, checkFactoryPipeline, type DeliveryTarget, type FactoryPipelineRegistration, type FactoryPipelineView, type PipelineEnvironment, type PipelineProvider } from "@orbit-web/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Resource } from "../../hooks/useResource";
import { useI18n, type I18nContextValue } from "../../i18n";
import { factoryApi } from "./factoryApi";
import { Facts, Thing, Things, useThingStyles, type Fact, type Section } from "./FactoryParts";
import { eitherTarget } from "./factoryWords";
import { ProblemBar, short, useAction, useOfficeStyles, when } from "./parts";

// (`custom_test` is what tests register one as: it is shown where there is one, and nobody is offered it.)
const OFFERED: readonly PipelineProvider[] = ["github_actions", "azure_devops"];

const NOTHING: FactoryPipelineRegistration = { name: "", provider: "github_actions", repositoryRef: "", workflowKey: "", workflowRevision: "", environment: "staging", targetKey: "" };
const FIELDS = ["name", "repositoryRef", "workflowKey", "workflowRevision", "targetKey"] as const;

const bodyOf = (d: FactoryPipelineRegistration): FactoryPipelineRegistration => ({ ...d, ...Object.fromEntries(FIELDS.map((f) => [f, d[f].trim()])), verifiesPinnedInput: true });

function wrongIn(d: FactoryPipelineRegistration, t: I18nContextValue["t"]): Partial<Record<(typeof FIELDS)[number], string>> {
  const checked = checkFactoryPipeline(bodyOf(d));
  const at = new Set(checked.ok ? [] : checked.errors.map((e) => /^\w+/.exec(e)?.[0]));
  return Object.fromEntries(FIELDS.filter((f) => at.has(f)).map((f) => [f, t(`factory.pipelines.wrong.${f}`)]));
}

function PipelineForm({ close, section }: { close: () => void; section: Section }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useThingStyles();
  const { busy, problem, run } = useAction();
  const [d, setD] = useState(NOTHING);
  const [tried, setTried] = useState(false);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  const set = (change: Partial<FactoryPipelineRegistration>): void => setD((now) => ({ ...now, ...change }));
  const wrong = tried ? wrongIn(d, t) : {};
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setTried(true);
    if (busy || Object.keys(wrongIn(d, t)).length > 0) return;
    const done = await run(async () => {
      const made = await factoryApi.registerPipeline(bodyOf(d));
      await section.did(t("factory.pipelines.added", { name: made.name }));
    });
    if (done) close();
  };
  return (
    <form className={o.form} noValidate aria-label={t("factory.pipelines.form")} onSubmit={(e) => void save(e)}>
      <div className={s.fields}>
        <Field label={t("factory.pipelines.name")} validationMessage={wrong.name}>
          <Input ref={first} value={d.name} maxLength={160} onChange={(_, x) => set({ name: x.value })} />
        </Field>
        <Field label={t("factory.pipelines.provider")}>
          <Select value={d.provider} onChange={(_, x) => set({ provider: x.value as PipelineProvider })}>
            {OFFERED.map((p) => (
              <option key={p} value={p}>
                {t(`factory.pipelines.provider.${p}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("factory.pipelines.repository")} hint={t("factory.pipelines.repository.hint")} validationMessage={wrong.repositoryRef}>
          <Input value={d.repositoryRef} onChange={(_, x) => set({ repositoryRef: x.value })} />
        </Field>
        <Field label={t("factory.pipelines.workflow")} hint={t("factory.pipelines.workflow.hint")} validationMessage={wrong.workflowKey}>
          <Input value={d.workflowKey} onChange={(_, x) => set({ workflowKey: x.value })} />
        </Field>
        <Field label={t("factory.pipelines.revision")} hint={t("factory.pipelines.revision.hint")} validationMessage={wrong.workflowRevision}>
          <Input value={d.workflowRevision} onChange={(_, x) => set({ workflowRevision: x.value })} />
        </Field>
        <Field label={t("factory.databases.environment")}>
          <Select value={d.environment} onChange={(_, x) => set({ environment: x.value as PipelineEnvironment })}>
            {PIPELINE_ENVIRONMENTS.map((e) => (
              <option key={e} value={e}>
                {t(`factory.databases.environment.${e}`)}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={t("factory.pipelines.target")} hint={t("factory.pipelines.target.hint")} validationMessage={wrong.targetKey}>
          <Input value={d.targetKey} onChange={(_, x) => set({ targetKey: x.value })} />
        </Field>
      </div>
      <ProblemBar problem={problem} />
      <div className={s.acts}>
        <Button type="submit" size="small" appearance="primary" className={o.touch} disabledFocusable={busy}>
          {t("factory.pipelines.add")}
        </Button>
        <Button size="small" appearance="subtle" className={o.touch} disabledFocusable={busy} onClick={close}>
          {t("factory.bindings.form.cancel")}
        </Button>
      </div>
    </form>
  );
}

function Pipeline({ p }: { p: FactoryPipelineView }) {
  const { t } = useI18n();
  const facts: Fact[] = [
    [t("factory.pipelines.provider"), t(`factory.pipelines.provider.${p.provider}`)],
    [t("factory.pipelines.repository"), p.repositoryRef],
    [t("factory.pipelines.workflow"), t("factory.pipelines.workflow.at", { workflow: p.workflowKey, revision: short(p.workflowRevision) })],
    [t("factory.pipelines.target"), p.targetKey],
    [t("factory.pipelines.last"), p.lastVerifiedRevision === null ? t("factory.pipelines.last.none") : p.lastVerifiedAt === null ? short(p.lastVerifiedRevision) : t("factory.pipelines.last.at", { revision: short(p.lastVerifiedRevision), at: when(p.lastVerifiedAt) })],
  ];
  return (
    <Thing
      name={p.name}
      beside={
        <Badge size="small" appearance="outline">
          {t(`factory.databases.environment.${p.environment}`)}
        </Badge>
      }
    >
      <Facts facts={facts} />
    </Thing>
  );
}

// `undeployed`: the targets no work can be brought to because nothing on this installation deploys.
export function FactoryPipelines({ read, undeployed }: { read: Resource<FactoryPipelineView[]>; undeployed: readonly DeliveryTarget[] }) {
  const { t } = useI18n();
  return (
    <Things
      title={t("factory.pipelines.title")}
      about={undeployed.length === 0 ? t("factory.pipelines.about") : t("factory.pipelines.closed", { targets: eitherTarget(undeployed, t) })}
      read={read}
      empty={t("factory.pipelines.none")}
      adding={{ label: t("factory.pipelines.new"), form: (close, section) => <PipelineForm close={close} section={section} /> }}
    >
      {(p) => <Pipeline key={p.id} p={p} />}
    </Things>
  );
}
