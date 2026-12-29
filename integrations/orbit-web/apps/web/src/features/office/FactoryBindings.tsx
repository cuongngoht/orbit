// THE PROJECTS OF THE SOFTWARE FACTORY (0.9.0, ADR 0067 F8): which repositories the work on each may use, and what it may do
// to them -- where a change may go, which checks have to pass on it, which files are held apart, and whether a verified pull
// request goes without asking the owner. A rule counts when it is used: a change of one counts for the work that is under way
// too, and the page says so.
import { Button, Checkbox, Field, Input, Label, Switch, Text, Textarea, makeStyles, mergeClasses, useId } from "@fluentui/react-components";
import { Edit16Regular } from "@fluentui/react-icons";
import {
  REQUIRED_WORKFLOWS_MAX,
  RUNTIME_KINDS,
  RUNTIME_LABELS,
  isBranchName,
  isPathRule,
  type DatabaseConnectionView,
  type ProjectBindingConfig,
  type ProjectBindingView,
  type ProjectRequiredWorkflow,
  type RepositoryCatalogEntry,
  type RepositoryWorkflowView,
  type RepositoryWorkflowsView,
  type RuntimeKind,
} from "@orbit-web/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useResource, type Resource } from "../../hooks/useResource";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useOpener } from "../today/keyboard";
import { factoryApi } from "./factoryApi";
import { Facts, Thing, Things, useThingStyles, type Fact } from "./FactoryParts";
import { ProblemBar, problemOf, short, useOfficeStyles, type Problem } from "./parts";

const useStyles = makeStyles({
  choices: { display: "flex", flexDirection: "column", maxHeight: "220px", overflowY: "auto", minWidth: 0, overflowWrap: "anywhere" },
  checks: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  checksOf: { display: "flex", flexDirection: "column", alignItems: "flex-start", minWidth: 0, overflowWrap: "anywhere" },
  // What is said of one that was chosen, under its name.
  ofIt: { marginLeft: "28px", display: "flex", flexDirection: "column", alignItems: "flex-start", minWidth: 0 },
});

type T = I18nContextValue["t"];
export type Registered = Pick<RepositoryCatalogEntry, "id" | "fullName" | "defaultBranch">;
export type KnownDatabase = Pick<DatabaseConnectionView, "id" | "name">;

// What a project may name: the company's repositories and its databases (null: they could not be read, and what a project
// names of them stays as it is), and whether this installation lets a project's verified pull request go without its owner
// (null: not known).
export interface Surroundings {
  readonly registered: readonly Registered[] | null;
  readonly databases: readonly KnownDatabase[] | null;
  readonly installationLets: boolean | null;
}

const NOTHING: ProjectBindingConfig = {
  allowedRepositoryIds: [],
  baseBranches: [],
  branchPrefix: null,
  automaticPullRequests: false,
  allowSensitiveChanges: false,
  environments: [],
  databaseConnectionIds: [],
  protectedPaths: [],
  requiredWorkflows: [],
  dataExportPolicy: { allowedProviders: [...RUNTIME_KINDS], allowRawDataExport: false },
  maxSpendUsd: null,
};

// ---- what a person changes of it, as they type it ----------------------------------------------------------------------------

interface Draft {
  name: string;
  repositories: readonly string[];
  // (Also those of a repository that was let go a moment ago: named again, it has them again.)
  checks: readonly ProjectRequiredWorkflow[];
  base: string;
  prefix: string;
  held: string;
  sensitive: boolean;
  automatic: boolean;
  environments: string;
  databases: readonly string[];
  providers: readonly RuntimeKind[];
  raw: boolean;
}

const draftOf = (b: ProjectBindingView | null): Draft => {
  const c = b?.config ?? NOTHING;
  return {
    name: b?.name ?? "",
    repositories: c.allowedRepositoryIds,
    checks: c.requiredWorkflows,
    base: c.baseBranches.join(", "),
    prefix: c.branchPrefix ?? "",
    held: c.protectedPaths.join("\n"),
    sensitive: c.allowSensitiveChanges,
    automatic: c.automaticPullRequests,
    environments: c.environments.join(", "),
    databases: c.databaseConnectionIds,
    providers: c.dataExportPolicy.allowedProviders,
    raw: c.dataExportPolicy.allowRawDataExport,
  };
};

const parts = (text: string, by: string | RegExp): string[] => [...new Set(text.split(by).map((x) => x.trim()).filter((x) => x !== ""))];
const named = (text: string): string[] => parts(text, ",");
const lines = (text: string): string[] => parts(text, /\r?\n/);

// A repository that is not registered any more can be named no longer (`registered` null: the company's could not be read,
// and what is named stays). What checks a repository is asked of it only while the project names it.
const repositoriesOf = (d: Draft, registered: readonly Registered[] | null): string[] => (registered === null ? [...d.repositories] : d.repositories.filter((id) => registered.some((r) => r.id === id)));
const checksOf = (d: Draft, registered: readonly Registered[] | null): ProjectRequiredWorkflow[] => {
  const of = repositoriesOf(d, registered);
  return d.checks.filter((w) => of.includes(w.repositoryId));
};

// What the form has no field for stays as it is. (A database that is not here any more stays named until somebody lets it
// go: a project that names none may read every one.)
const configOf = (d: Draft, was: ProjectBindingConfig, registered: readonly Registered[] | null): ProjectBindingConfig => ({
  ...was,
  allowedRepositoryIds: repositoriesOf(d, registered),
  requiredWorkflows: checksOf(d, registered),
  baseBranches: named(d.base),
  branchPrefix: d.prefix.trim() === "" ? null : d.prefix.trim(),
  protectedPaths: lines(d.held),
  allowSensitiveChanges: d.sensitive,
  automaticPullRequests: d.automatic,
  environments: named(d.environments),
  databaseConnectionIds: [...d.databases],
  dataExportPolicy: { allowedProviders: RUNTIME_KINDS.filter((k) => d.providers.includes(k)), allowRawDataExport: d.raw },
});

type Wrong = Partial<Record<"name" | "base" | "prefix" | "held" | "checks" | "providers", string>>;
function wrongIn(d: Draft, registered: readonly Registered[] | null, t: T): Wrong {
  const branch = named(d.base).find((x) => !isBranchName(x));
  const path = lines(d.held).find((x) => !isPathRule(x));
  return {
    ...(d.name.trim() === "" ? { name: t("factory.bindings.form.name.wrong") } : {}),
    ...(branch === undefined ? {} : { base: t("factory.bindings.form.base.wrong", { name: branch }) }),
    ...(d.prefix.trim() === "" || isBranchName(`${d.prefix.trim()}x`) ? {} : { prefix: t("factory.bindings.form.prefix.wrong") }),
    ...(path === undefined ? {} : { held: t("factory.bindings.form.held.wrong", { path }) }),
    ...(checksOf(d, registered).length <= REQUIRED_WORKFLOWS_MAX ? {} : { checks: t("factory.bindings.form.checks.tooMany", { max: REQUIRED_WORKFLOWS_MAX }) }),
    ...(d.providers.length > 0 ? {} : { providers: t("factory.bindings.form.providers.wrong") }),
  };
}

// ---- which checks have to pass -------------------------------------------------------------------------------------------------

// A version as its provider names it: on GitHub the file's own digest, in Azure DevOps the pipeline's settings and that.
const versionText = (revision: string): string => revision.split("@").map((x) => short(x)).join("@");

// One to choose: as it is there now (null: it is not, or nobody could say), and as the project named it when the form was
// opened (null: it did not).
interface Offered {
  readonly id: string;
  readonly name: string;
  readonly path: string | null;
  readonly there: RepositoryWorkflowView | null;
  readonly was: ProjectRequiredWorkflow | null;
}

// Those the project named come first and stay, whatever is there by now: what was let go by mistake is one press away.
function offeredOf(has: readonly RepositoryWorkflowView[], named: readonly ProjectRequiredWorkflow[]): Offered[] {
  const kept = named.map((was) => {
    const there = has.find((x) => x.workflowId === was.workflowId) ?? null;
    return { id: was.workflowId, name: there?.name ?? was.name, path: there?.path ?? was.path, there, was };
  });
  const others = has.filter((x) => !named.some((w) => w.workflowId === x.workflowId));
  return [...kept, ...others.map((there) => ({ id: there.workflowId, name: there.name, path: there.path, there, was: null }))];
}

function RepositoryChecks({ repository, chosen, onChoose }: { repository: Registered; chosen: readonly ProjectRequiredWorkflow[]; onChoose: (next: ProjectRequiredWorkflow[]) => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [first] = useState(chosen);
  const there = useResource<RepositoryWorkflowsView>((signal) => factoryApi.workflowsOf(repository.id, signal), [repository.id]);
  const has = there.data?.workflows ?? null;
  const offered = offeredOf(has ?? [], first);
  const put = (x: Offered, is: ProjectRequiredWorkflow | null): void => {
    const at = chosen.findIndex((w) => w.workflowId === x.id);
    if (is === null) onChoose(chosen.filter((w) => w.workflowId !== x.id));
    else onChoose(at === -1 ? [...chosen, is] : chosen.map((w, i) => (i === at ? is : w)));
  };
  const freshOf = (x: Offered): ProjectRequiredWorkflow | null => x.was ?? (x.there === null ? null : { provider: x.there.provider, repositoryId: repository.id, workflowId: x.id, name: x.name, path: x.path, revision: null });
  return (
    <div className={s.checksOf} role="group" aria-label={t("factory.bindings.form.checks.of", { repository: repository.fullName })}>
      <Text size={200} weight="semibold">
        {repository.fullName}
      </Text>
      {offered.map((x) => {
        const w = chosen.find((y) => y.workflowId === x.id) ?? null;
        const now = x.there?.revision ?? null;
        const version = w?.revision ?? now ?? x.was?.revision ?? null;
        const notes = [x.path, x.there?.enabled === false ? t("factory.bindings.form.checks.off") : null, has !== null && x.there === null ? t("factory.bindings.form.checks.gone") : null].filter((y) => y !== null);
        return (
          <div key={x.id}>
            <Checkbox
              checked={w !== null}
              label={
                notes.length === 0 ? (
                  x.name
                ) : (
                  <>
                    {x.name} <span className={o.muted}>· {notes.join(" · ")}</span>
                  </>
                )
              }
              onChange={(_, c) => put(x, c.checked === true ? freshOf(x) : null)}
            />
            {w !== null && version !== null && (
              <div className={s.ofIt}>
                <Checkbox
                  checked={w.revision !== null}
                  label={t(version === now ? "factory.bindings.form.checks.version" : "factory.bindings.form.checks.versionKept", { revision: versionText(version) })}
                  onChange={(_, c) => put(x, { ...w, revision: c.checked === true ? version : null })}
                />
                {w.revision !== null && now !== null && w.revision !== now && (
                  <Text size={200} className={o.warn}>
                    {t("factory.bindings.form.checks.versionMoved", { revision: versionText(now) })}
                  </Text>
                )}
              </div>
            )}
          </div>
        );
      })}
      {there.data === null && there.error === null && (
        <Text size={200} className={o.muted}>
          {t("factory.bindings.form.checks.reading", { repository: repository.fullName })}
        </Text>
      )}
      {there.error !== null && (
        <>
          <Text size={200} className={o.warn}>
            {t("factory.bindings.form.checks.unread", { repository: repository.fullName, why: there.error })}
          </Text>
          <Button size="small" className={o.touch} disabledFocusable={there.loading} onClick={() => void there.reload()}>
            {t("factory.bindings.form.checks.again")}
          </Button>
        </>
      )}
      {has !== null && offered.length === 0 && (
        <Text size={200} className={o.muted}>
          {t("factory.bindings.form.checks.nothing", { repository: repository.fullName })}
        </Text>
      )}
    </div>
  );
}

// Some of a list, by a name of their own. `about`: what choosing them means. `wrong`: what is wrong with what is chosen.
function Choice<X extends string>({ title, about, all, chosen, wrong, onChoose }: { title: string; about?: string; all: readonly (readonly [x: X, name: string])[]; chosen: readonly X[]; wrong?: string; onChoose: (next: X[]) => void }) {
  const o = useOfficeStyles();
  const s = useStyles();
  const p = useThingStyles();
  const id = useId("choice");
  const says = [about === undefined ? null : `${id}-about`, wrong === undefined ? null : `${id}-wrong`].filter((x) => x !== null).join(" ");
  return (
    <div className={p.named}>
      <Label id={id}>{title}</Label>
      {about !== undefined && (
        <Text as="p" id={`${id}-about`} size={200} className={mergeClasses(o.muted, p.plain)}>
          {about}
        </Text>
      )}
      <div className={s.choices} role="group" aria-labelledby={id} aria-describedby={says === "" ? undefined : says}>
        {all.map(([x, name]) => (
          <Checkbox key={x} checked={chosen.includes(x)} label={name} onChange={(_, c) => onChoose(c.checked === true ? [...chosen, x] : chosen.filter((y) => y !== x))} />
        ))}
      </div>
      {wrong !== undefined && (
        <Text id={`${id}-wrong`} size={200} className={o.danger} role="alert">
          {wrong}
        </Text>
      )}
    </div>
  );
}

// The company's databases, and those the project names that are not among them.
const databasesOf = (named: readonly string[], known: readonly KnownDatabase[] | null, t: T): (readonly [string, string])[] => [
  ...(known ?? []).map((x) => [x.id, x.name] as const),
  ...named.filter((id) => !(known ?? []).some((x) => x.id === id)).map((id) => [id, known === null ? short(id, 8) : t("factory.bindings.databases.gone", { id: short(id, 8) })] as const),
];

function BindingForm({ binding, around, onSaved, onClose, onReload }: { binding: ProjectBindingView | null; around: Surroundings; onSaved: (b: ProjectBindingView) => Promise<void>; onClose: () => void; onReload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const p = useThingStyles();
  const id = useId("binding");
  const { registered, installationLets } = around;
  const [d, setD] = useState<Draft>(() => draftOf(binding));
  const [tried, setTried] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<Problem | null>(null);
  const first = useRef<HTMLInputElement>(null);
  useEffect(() => {
    first.current?.focus();
  }, []);
  const set = (change: Partial<Draft>): void => setD((now) => ({ ...now, ...change }));
  const wrong = wrongIn(d, registered, t);
  const said = (k: keyof Wrong): string | undefined => (tried ? wrong[k] : undefined);
  const save = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    setTried(true);
    if (busy || Object.keys(wrong).length > 0) return;
    setBusy(true);
    setProblem(null);
    try {
      const body = { name: d.name.trim(), config: configOf(d, binding?.config ?? NOTHING, registered) };
      await onSaved(await (binding === null ? factoryApi.createBinding(body) : factoryApi.updateBinding(binding, body)));
    } catch (err) {
      setProblem(problemOf(err, t("factory.bindings.form.stale")));
      setBusy(false);
    }
  };
  const checked = (registered ?? []).filter((r) => d.repositories.includes(r.id));
  const databases = databasesOf(binding?.config.databaseConnectionIds ?? [], around.databases, t);
  const title = binding === null ? t("factory.bindings.form.new") : t("factory.bindings.form.edit", { name: binding.name });
  return (
    <form className={o.form} noValidate aria-label={title} onSubmit={(e) => void save(e)}>
      <div className={p.fields}>
        <Field label={t("factory.bindings.form.name")} validationMessage={said("name")}>
          <Input ref={first} value={d.name} maxLength={120} onChange={(_, x) => set({ name: x.value })} />
        </Field>
        <Field label={t("factory.bindings.form.base")} hint={t("factory.bindings.form.base.hint")} validationMessage={said("base")}>
          <Input value={d.base} onChange={(_, x) => set({ base: x.value })} />
        </Field>
        <Field label={t("factory.bindings.form.prefix")} hint={t("factory.bindings.form.prefix.hint")} validationMessage={said("prefix")}>
          <Input value={d.prefix} maxLength={80} onChange={(_, x) => set({ prefix: x.value })} />
        </Field>
        <Field label={t("factory.bindings.form.environments")} hint={t("factory.bindings.form.environments.hint")}>
          <Input value={d.environments} onChange={(_, x) => set({ environments: x.value })} />
        </Field>
      </div>
      <Choice
        title={t("factory.bindings.form.repositories")}
        about={registered === null ? t("factory.bindings.form.unread") : registered.length === 0 ? t("factory.bindings.form.noneRegistered") : undefined}
        all={(registered ?? []).map((r) => [r.id, r.fullName] as const)}
        chosen={d.repositories}
        onChoose={(repositories) => set({ repositories })}
      />
      {registered !== null && registered.length > 0 && (
        <div className={s.checks} role="group" aria-labelledby={`${id}-checks`} aria-describedby={`${id}-checks-hint`}>
          <div className={p.named}>
            <Label id={`${id}-checks`}>{t("factory.bindings.form.checks")}</Label>
            <Text as="p" id={`${id}-checks-hint`} size={200} className={mergeClasses(o.muted, p.plain)}>
              {t(checked.length === 0 ? "factory.bindings.form.checks.noRepository" : "factory.bindings.form.checks.hint")}
            </Text>
          </div>
          {checked.map((r) => (
            <RepositoryChecks key={r.id} repository={r} chosen={d.checks.filter((w) => w.repositoryId === r.id)} onChoose={(next) => set({ checks: [...d.checks.filter((w) => w.repositoryId !== r.id), ...next] })} />
          ))}
          {said("checks") !== undefined && (
            <Text size={200} className={o.danger} role="alert">
              {said("checks")}
            </Text>
          )}
        </div>
      )}
      <Field label={t("factory.bindings.form.held")} hint={t("factory.bindings.form.held.hint")} validationMessage={said("held")}>
        <Textarea value={d.held} rows={3} onChange={(_, x) => set({ held: x.value })} />
      </Field>
      <Field hint={t(d.sensitive ? "factory.bindings.form.sensitive.on" : "factory.bindings.form.sensitive.off")}>
        <Switch checked={d.sensitive} label={t("factory.bindings.form.sensitive")} onChange={(_, x) => set({ sensitive: x.checked })} />
      </Field>
      <Field hint={t(installationLets === false ? "factory.bindings.form.automatic.notHere" : "factory.bindings.form.automatic.here")}>
        <Switch checked={d.automatic} label={t("factory.bindings.form.automatic")} onChange={(_, x) => set({ automatic: x.checked })} />
      </Field>
      <Choice title={t("factory.bindings.form.providers")} about={t("factory.bindings.form.providers.hint")} all={RUNTIME_KINDS.map((k) => [k, RUNTIME_LABELS[k]] as const)} chosen={d.providers} wrong={said("providers")} onChoose={(providers) => set({ providers })} />
      {databases.length > 0 && (
        <Choice
          title={t("factory.bindings.form.databases")}
          about={t(around.databases === null ? "factory.bindings.form.databases.unread" : "factory.bindings.form.databases.hint")}
          all={databases}
          chosen={d.databases}
          onChoose={(next) => set({ databases: next })}
        />
      )}
      <Switch checked={d.raw} label={t("factory.bindings.form.export")} onChange={(_, x) => set({ raw: x.checked })} />
      <ProblemBar problem={problem} onLoadLatest={onReload} />
      <div className={p.acts}>
        <Button type="submit" size="small" appearance="primary" className={o.touch} disabledFocusable={busy}>
          {t(binding === null ? "factory.bindings.form.create" : "factory.bindings.form.save")}
        </Button>
        <Button size="small" appearance="subtle" className={o.touch} disabledFocusable={busy} onClick={onClose}>
          {t("factory.bindings.form.cancel")}
        </Button>
      </div>
    </form>
  );
}

// ---- as it stands --------------------------------------------------------------------------------------------------------------

const pullsText = (c: ProjectBindingConfig, installationLets: boolean | null, t: T): string => {
  if (!c.automaticPullRequests) return t("factory.bindings.pulls.asks");
  return t(installationLets === null ? "factory.bindings.pulls.unknown" : installationLets ? "factory.bindings.pulls.automatic" : "factory.bindings.pulls.notHere");
};

// Which checks have to pass, by the repository they are of.
export function requiredText(c: ProjectBindingConfig, nameOf: (repositoryId: string) => string, t: T): string {
  if (c.requiredWorkflows.length === 0) return t("factory.bindings.checks.none");
  const of = (id: string): string =>
    c.requiredWorkflows
      .filter((w) => w.repositoryId === id)
      .map((w) => (w.revision === null ? w.name : t("factory.bindings.checks.pinned", { name: w.name, revision: versionText(w.revision) })))
      .join(", ");
  const [only, ...more] = c.allowedRepositoryIds;
  if (only !== undefined && more.length === 0) return of(only);
  return c.allowedRepositoryIds.map((id) => (of(id) === "" ? t("factory.bindings.checks.noneIn", { repository: nameOf(id) }) : t("factory.bindings.checks.of", { checks: of(id), repository: nameOf(id) }))).join("; ");
}

const heldText = (c: ProjectBindingConfig, t: T): string => {
  const what = c.protectedPaths.length === 0 ? t("factory.bindings.held.always") : t("factory.bindings.held.also", { paths: c.protectedPaths.join(", ") });
  return t(c.allowSensitiveChanges ? "factory.bindings.held.asks" : "factory.bindings.held.refused", { what });
};

// (Every AI unless it names some: only then is it worth a line. What no field of the form changes is said all the same.)
function limitsOf(c: ProjectBindingConfig, databases: readonly KnownDatabase[] | null, t: T): Fact[] {
  const { allowedProviders } = c.dataExportPolicy;
  return [
    ...(RUNTIME_KINDS.every((k) => allowedProviders.includes(k)) ? [] : [[t("factory.bindings.providers"), allowedProviders.length === 0 ? t("factory.bindings.providers.none") : allowedProviders.map((k) => RUNTIME_LABELS[k]).join(", ")] as Fact]),
    ...(c.maxSpendUsd === null ? [] : [[t("factory.bindings.most"), t("factory.bindings.most.is", { usd: c.maxSpendUsd })] as Fact]),
    [
      t("factory.bindings.databases"),
      c.databaseConnectionIds.length === 0
        ? t("factory.bindings.databases.all")
        : databasesOf(c.databaseConnectionIds, databases, t)
            .filter(([id]) => c.databaseConnectionIds.includes(id))
            .map(([, name]) => name)
            .join(", "),
    ],
    [t("factory.bindings.export"), t(c.dataExportPolicy.allowRawDataExport ? "factory.bindings.export.on" : "factory.bindings.export.off")],
  ];
}

function Project({ b, around, onSaved, onReload }: { b: ProjectBindingView; around: Surroundings; onSaved: (b: ProjectBindingView) => Promise<void>; onReload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const p = useThingStyles();
  const [changing, setChanging] = useState(false);
  const opener = useOpener(changing);
  const { registered, installationLets } = around;
  const c = b.config;
  const nameOf = (id: string): string => registered?.find((r) => r.id === id)?.fullName ?? (registered === null ? short(id, 8) : t("factory.bindings.gone"));
  const facts: Fact[] = [
    [t("factory.bindings.repositories"), c.allowedRepositoryIds.length === 0 ? t("factory.bindings.noRepositories") : c.allowedRepositoryIds.map(nameOf).join(", ")],
    [t("factory.bindings.onto"), c.baseBranches.length === 0 ? t("factory.bindings.defaultBranch") : c.baseBranches.join(", ")],
    ...(c.branchPrefix === null ? [] : [[t("factory.bindings.prefix"), c.branchPrefix] as Fact]),
    [t("factory.bindings.pulls"), pullsText(c, installationLets, t)],
    ...(c.allowedRepositoryIds.length === 0 ? [] : [[t("factory.bindings.checks"), requiredText(c, nameOf, t)] as Fact]),
    [t("factory.bindings.held"), heldText(c, t)],
    ...(c.environments.length === 0 ? [] : [[t("factory.bindings.environments"), c.environments.join(", ")] as Fact]),
    ...limitsOf(c, around.databases, t),
  ];
  const saved = async (next: ProjectBindingView): Promise<void> => {
    await onSaved(next);
    setChanging(false);
  };
  return (
    <Thing
      name={b.name}
      beside={
        <Text size={200} className={o.muted}>
          {t("factory.bindings.revision", { n: b.revision })} · <span className={o.mono}>{short(b.digest)}</span>
        </Text>
      }
    >
      {changing ? (
        <BindingForm key={b.version} binding={b} around={around} onSaved={saved} onClose={() => setChanging(false)} onReload={onReload} />
      ) : (
        <>
          <Facts facts={facts} />
          <div className={p.acts}>
            <Button ref={opener} size="small" icon={<Edit16Regular />} className={o.touch} aria-label={t("factory.bindings.edit.aria", { name: b.name })} onClick={() => setChanging(true)}>
              {t("factory.bindings.edit")}
            </Button>
          </div>
        </>
      )}
    </Thing>
  );
}

export function FactoryBindings({ bindings, ...around }: { bindings: Resource<ProjectBindingView[]> } & Surroundings) {
  const { t } = useI18n();
  const reload = (): void => void bindings.reload();
  return (
    <Things
      title={t("factory.bindings.title")}
      about={t("factory.bindings.about")}
      read={bindings}
      empty={t("factory.bindings.empty")}
      adding={{
        label: t("factory.bindings.new"),
        form: (close, section) => (
          <BindingForm
            binding={null}
            around={around}
            onSaved={async (b) => {
              await section.did(t("factory.bindings.created", { name: b.name }));
              close();
            }}
            onClose={close}
            onReload={reload}
          />
        ),
      }}
    >
      {(b, section) => <Project key={b.id} b={b} around={around} onSaved={(next) => section.did(t("factory.bindings.saved", { name: next.name }))} onReload={reload} />}
    </Things>
  );
}
