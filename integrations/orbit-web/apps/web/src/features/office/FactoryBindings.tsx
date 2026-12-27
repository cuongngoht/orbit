// THE PROJECTS OF THE SOFTWARE FACTORY (0.9.0, ADR 0067 F8): which repositories the work on each may use, and what it may do
// to them -- where a change may go, which checks have to pass on it, which files are held apart, and whether a verified pull
// request goes without asking the owner. A rule counts when it is used: a change of one counts for the work that is under way
// too, and the page says so.
import { Button, Checkbox, Field, Input, Label, Switch, Text, Textarea, makeStyles, shorthands, tokens, useId } from "@fluentui/react-components";
import { Add16Regular, Edit16Regular } from "@fluentui/react-icons";
import {
  REQUIRED_WORKFLOWS_MAX,
  RUNTIME_KINDS,
  isBranchName,
  isPathRule,
  type ProjectBindingConfig,
  type ProjectBindingView,
  type ProjectRequiredWorkflow,
  type RepositoryCatalogEntry,
  type RepositoryWorkflowView,
  type RepositoryWorkflowsView,
} from "@orbit-web/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useResource, type Resource } from "../../hooks/useResource";
import { useI18n, type I18nContextValue } from "../../i18n";
import { useOpener } from "../today/keyboard";
import { factoryApi } from "./factoryApi";
import { ProblemBar, problemOf, short, useOfficeStyles, type Problem } from "./parts";

const useStyles = makeStyles({
  root: { display: "flex", flexDirection: "column", gap: "10px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  list: { listStyleType: "none", paddingLeft: 0, marginTop: 0, marginBottom: 0, display: "flex", flexDirection: "column", gap: "10px" },
  item: {
    display: "flex",
    flexDirection: "column",
    gap: "8px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "10px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  fields: { display: "grid", gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 260px), 1fr))", gap: "10px 14px", alignItems: "start" },
  repositories: { display: "flex", flexDirection: "column", maxHeight: "220px", overflowY: "auto", minWidth: 0, overflowWrap: "anywhere" },
  // A name, and under it what it is the name of or what is said of it.
  named: { display: "flex", flexDirection: "column", minWidth: 0 },
  checks: { display: "flex", flexDirection: "column", gap: "8px", minWidth: 0 },
  checksOf: { display: "flex", flexDirection: "column", alignItems: "flex-start", minWidth: 0, overflowWrap: "anywhere" },
  // What is said of one that was chosen, under its name.
  ofIt: { marginLeft: "28px", display: "flex", flexDirection: "column", alignItems: "flex-start", minWidth: 0 },
  acts: { display: "flex", gap: "8px", flexWrap: "wrap" },
});

type T = I18nContextValue["t"];
export type Registered = Pick<RepositoryCatalogEntry, "id" | "fullName" | "defaultBranch">;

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

// What the form has no field for stays as it is.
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
  dataExportPolicy: { ...was.dataExportPolicy, allowRawDataExport: d.raw },
});

type Wrong = Partial<Record<"name" | "base" | "prefix" | "held" | "checks", string>>;
function wrongIn(d: Draft, registered: readonly Registered[] | null, t: T): Wrong {
  const branch = named(d.base).find((x) => !isBranchName(x));
  const path = lines(d.held).find((x) => !isPathRule(x));
  return {
    ...(d.name.trim() === "" ? { name: t("factory.bindings.form.name.wrong") } : {}),
    ...(branch === undefined ? {} : { base: t("factory.bindings.form.base.wrong", { name: branch }) }),
    ...(d.prefix.trim() === "" || isBranchName(`${d.prefix.trim()}x`) ? {} : { prefix: t("factory.bindings.form.prefix.wrong") }),
    ...(path === undefined ? {} : { held: t("factory.bindings.form.held.wrong", { path }) }),
    ...(checksOf(d, registered).length <= REQUIRED_WORKFLOWS_MAX ? {} : { checks: t("factory.bindings.form.checks.tooMany", { max: REQUIRED_WORKFLOWS_MAX }) }),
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

function BindingForm({ binding, registered, installationLets, onSaved, onClose, onReload }: { binding: ProjectBindingView | null; registered: readonly Registered[] | null; installationLets: boolean | null; onSaved: (b: ProjectBindingView) => Promise<void>; onClose: () => void; onReload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const id = useId("binding");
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
  const title = binding === null ? t("factory.bindings.form.new") : t("factory.bindings.form.edit", { name: binding.name });
  return (
    <form className={o.form} noValidate aria-label={title} onSubmit={(e) => void save(e)}>
      <div className={s.fields}>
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
      <div className={s.named}>
        <Label id={`${id}-repositories`}>{t("factory.bindings.form.repositories")}</Label>
        {registered === null || registered.length === 0 ? (
          <Text as="p" size={200} className={o.muted} style={{ marginTop: 0, marginBottom: 0 }}>
            {t(registered === null ? "factory.bindings.form.unread" : "factory.bindings.form.noneRegistered")}
          </Text>
        ) : (
          <div className={s.repositories} role="group" aria-labelledby={`${id}-repositories`}>
            {registered.map((r) => (
              <Checkbox
                key={r.id}
                checked={d.repositories.includes(r.id)}
                label={r.fullName}
                onChange={(_, x) => set({ repositories: x.checked === true ? [...d.repositories, r.id] : d.repositories.filter((y) => y !== r.id) })}
              />
            ))}
          </div>
        )}
      </div>
      {registered !== null && registered.length > 0 && (
        <div className={s.checks} role="group" aria-labelledby={`${id}-checks`} aria-describedby={`${id}-checks-hint`}>
          <div className={s.named}>
            <Label id={`${id}-checks`}>{t("factory.bindings.form.checks")}</Label>
            <Text as="p" id={`${id}-checks-hint`} size={200} className={o.muted} style={{ marginTop: 0, marginBottom: 0 }}>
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
      <Switch checked={d.raw} label={t("factory.bindings.form.export")} onChange={(_, x) => set({ raw: x.checked })} />
      <ProblemBar problem={problem} onLoadLatest={onReload} />
      <div className={s.acts}>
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

function Row({ b, registered, installationLets, onSaved, onReload }: { b: ProjectBindingView; registered: readonly Registered[] | null; installationLets: boolean | null; onSaved: (b: ProjectBindingView) => Promise<void>; onReload: () => void }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [changing, setChanging] = useState(false);
  const opener = useOpener(changing);
  const c = b.config;
  const nameOf = (id: string): string => registered?.find((r) => r.id === id)?.fullName ?? (registered === null ? short(id, 8) : t("factory.bindings.gone"));
  const facts: [string, string][] = [
    [t("factory.bindings.repositories"), c.allowedRepositoryIds.length === 0 ? t("factory.bindings.noRepositories") : c.allowedRepositoryIds.map(nameOf).join(", ")],
    [t("factory.bindings.onto"), c.baseBranches.length === 0 ? t("factory.bindings.defaultBranch") : c.baseBranches.join(", ")],
    ...(c.branchPrefix === null ? [] : [[t("factory.bindings.prefix"), c.branchPrefix] as [string, string]]),
    [t("factory.bindings.pulls"), pullsText(c, installationLets, t)],
    ...(c.allowedRepositoryIds.length === 0 ? [] : [[t("factory.bindings.checks"), requiredText(c, nameOf, t)] as [string, string]]),
    [t("factory.bindings.held"), heldText(c, t)],
    ...(c.environments.length === 0 ? [] : [[t("factory.bindings.environments"), c.environments.join(", ")] as [string, string]]),
    [t("factory.bindings.export"), t(c.dataExportPolicy.allowRawDataExport ? "factory.bindings.export.on" : "factory.bindings.export.off")],
  ];
  return (
    <li className={s.item} aria-label={b.name}>
      <div className={s.head}>
        <Text as="h4" size={300} weight="semibold" className={o.headingReset}>
          {b.name}
        </Text>
        <Text size={200} className={o.muted}>
          {t("factory.bindings.revision", { n: b.revision })} · <span className={o.mono}>{short(b.digest)}</span>
        </Text>
      </div>
      {changing ? (
        <BindingForm
          key={b.version}
          binding={b}
          registered={registered}
          installationLets={installationLets}
          onSaved={async (next) => {
            await onSaved(next);
            setChanging(false);
          }}
          onClose={() => setChanging(false)}
          onReload={onReload}
        />
      ) : (
        <>
          <dl className={o.dl}>
            {facts.map(([what, is]) => (
              <div key={what} style={{ display: "contents" }}>
                <dt className={o.dt}>{what}</dt>
                <dd className={o.dd}>{is}</dd>
              </div>
            ))}
          </dl>
          <div className={s.acts}>
            <Button ref={opener} size="small" icon={<Edit16Regular />} className={o.touch} aria-label={t("factory.bindings.edit.aria", { name: b.name })} onClick={() => setChanging(true)}>
              {t("factory.bindings.edit")}
            </Button>
          </div>
        </>
      )}
    </li>
  );
}

// `registered`: the company's repositories (null: they could not be read). `installationLets`: whether this installation lets
// a project's verified pull request go without its owner (null: not known).
export function FactoryBindings({ bindings, registered, installationLets }: { bindings: Resource<ProjectBindingView[]>; registered: readonly Registered[] | null; installationLets: boolean | null }) {
  const { t } = useI18n();
  const o = useOfficeStyles();
  const s = useStyles();
  const [adding, setAdding] = useState(false);
  const [said, setSaid] = useState<string | null>(null);
  const opener = useOpener(adding);
  const all = bindings.data;
  const again = async (text: string): Promise<void> => {
    await bindings.reload();
    setSaid(text);
  };
  return (
    <section className={s.root} aria-label={t("factory.bindings.title")}>
      <div className={s.head}>
        <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
          {t("factory.bindings.title")}
        </Text>
        {!adding && (
          <Button
            ref={opener}
            size="small"
            icon={<Add16Regular />}
            className={o.touch}
            onClick={() => {
              setSaid(null);
              setAdding(true);
            }}
          >
            {t("factory.bindings.new")}
          </Button>
        )}
      </div>
      <Text size={200} className={o.muted}>
        {t("factory.bindings.about")}
      </Text>
      <div role="status">{said !== null && <Text size={200}>{said}</Text>}</div>
      <ProblemBar problem={bindings.error === null ? null : { text: bindings.error, stale: false }} />
      {adding && (
        <div className={s.item}>
          <BindingForm
            binding={null}
            registered={registered}
            installationLets={installationLets}
            onSaved={async (b) => {
              await again(t("factory.bindings.created", { name: b.name }));
              setAdding(false);
            }}
            onClose={() => setAdding(false)}
            onReload={() => void bindings.reload()}
          />
        </div>
      )}
      {all !== null && all.length === 0 && !adding && (
        <Text size={200} className={o.muted}>
          {t("factory.bindings.empty")}
        </Text>
      )}
      {all !== null && all.length > 0 && (
        <ul className={s.list} aria-label={t("factory.bindings.title")}>
          {all.map((b) => (
            <Row key={b.id} b={b} registered={registered} installationLets={installationLets} onSaved={(next) => again(t("factory.bindings.saved", { name: next.name }))} onReload={() => void bindings.reload()} />
          ))}
        </ul>
      )}
    </section>
  );
}
