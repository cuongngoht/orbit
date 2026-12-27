// THE PROJECTS OF THE SOFTWARE FACTORY (0.9.0, ADR 0067 F8): which repositories the work on each may use, and what it may do
// to them -- where a change may go, which files are held apart, and whether a verified pull request goes without asking the
// owner. A rule counts when it is used: a change of one counts for the work that is under way too, and the page says so.
import { Button, Checkbox, Field, Input, Label, Switch, Text, Textarea, makeStyles, shorthands, tokens, useId } from "@fluentui/react-components";
import { Add16Regular, Edit16Regular } from "@fluentui/react-icons";
import { RUNTIME_KINDS, isBranchName, isPathRule, type ProjectBindingConfig, type ProjectBindingView, type RepositoryCatalogEntry } from "@orbit-web/contracts";
import { useEffect, useRef, useState, type FormEvent } from "react";
import type { Resource } from "../../hooks/useResource";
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
  gateDefinitions: [],
  dataExportPolicy: { allowedProviders: [...RUNTIME_KINDS], allowRawDataExport: false },
  maxSpendUsd: null,
};

// ---- what a person changes of it, as they type it ----------------------------------------------------------------------------

interface Draft {
  name: string;
  repositories: readonly string[];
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

// What the form has no field for stays as it is. A repository that is not registered any more can be named no longer
// (`registered` null: the company's could not be read, and what is named stays).
const configOf = (d: Draft, was: ProjectBindingConfig, registered: readonly Registered[] | null): ProjectBindingConfig => ({
  ...was,
  allowedRepositoryIds: registered === null ? [...d.repositories] : d.repositories.filter((id) => registered.some((r) => r.id === id)),
  baseBranches: named(d.base),
  branchPrefix: d.prefix.trim() === "" ? null : d.prefix.trim(),
  protectedPaths: lines(d.held),
  allowSensitiveChanges: d.sensitive,
  automaticPullRequests: d.automatic,
  environments: named(d.environments),
  dataExportPolicy: { ...was.dataExportPolicy, allowRawDataExport: d.raw },
});

type Wrong = Partial<Record<"name" | "base" | "prefix" | "held", string>>;
function wrongIn(d: Draft, t: T): Wrong {
  const branch = named(d.base).find((x) => !isBranchName(x));
  const path = lines(d.held).find((x) => !isPathRule(x));
  return {
    ...(d.name.trim() === "" ? { name: t("factory.bindings.form.name.wrong") } : {}),
    ...(branch === undefined ? {} : { base: t("factory.bindings.form.base.wrong", { name: branch }) }),
    ...(d.prefix.trim() === "" || isBranchName(`${d.prefix.trim()}x`) ? {} : { prefix: t("factory.bindings.form.prefix.wrong") }),
    ...(path === undefined ? {} : { held: t("factory.bindings.form.held.wrong", { path }) }),
  };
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
  const wrong = wrongIn(d, t);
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
      <div>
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
