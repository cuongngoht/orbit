// SOFTWARE FACTORY GOVERNANCE HUB: PROJECT BINDINGS, GOVERNED DATABASES, PIPELINES & CAPABILITY REGISTRY (ADR 0065 §19.5):
// Always visible under Company Settings -> Integrations (never vanishes when empty!). Provides guided owner forms
// to create versioned project bindings, register & attest/archive PostgreSQL databases, register deployment pipelines,
// and manage governed capability lifecycle (Activate / Rollback / Retire / Revoke) in mobile-safe layouts.
import {
  Badge,
  Button,
  Checkbox,
  Field,
  Input,
  MessageBar,
  MessageBarActions,
  MessageBarBody,
  Select,
  Switch,
  Tab,
  TabList,
  Text,
  makeStyles,
  shorthands,
  tokens,
} from "@fluentui/react-components";
import { Add16Regular, CheckmarkCircle16Regular, Database16Regular, Delete16Regular, DismissCircle16Regular, PlugConnected16Regular, ShieldCheckmark16Regular } from "@fluentui/react-icons";
import type { CompanyAccess, FactoryEngineStatusView, FactoryReadinessView, ProjectBindingView } from "@orbit-web/contracts";
import { useState } from "react";
import { useResource } from "../../hooks/useResource";
import { errorText } from "../../services/api";
import { office } from "./api";
import {
  factoryApi,
  type FactoryCapabilityView,
  type FactoryDatabaseView,
  type FactoryPipelineView,
} from "./factoryApi";
import { useOfficeStyles } from "./parts";

type HubTab = "all" | "bindings" | "databases" | "pipelines" | "capabilities";

const useStyles = makeStyles({
  section: { display: "flex", flexDirection: "column", gap: "14px", minWidth: 0 },
  head: { display: "flex", alignItems: "center", justifyContent: "space-between", gap: "8px", flexWrap: "wrap", minWidth: 0 },
  headTitle: { display: "flex", flexDirection: "column", gap: "4px", minWidth: 0 },
  subBlock: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    paddingTop: "12px",
    paddingRight: "14px",
    paddingBottom: "12px",
    paddingLeft: "14px",
    borderRadius: "10px",
    backgroundColor: tokens.colorNeutralBackground2,
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
    minWidth: 0,
  },
  tableWrap: { width: "100%", overflowX: "auto", minWidth: 0 },
  table: { width: "100%", minWidth: "560px", borderCollapse: "collapse", fontSize: tokens.fontSizeBase200 },
  cell: {
    textAlign: "left",
    paddingTop: "8px",
    paddingRight: "10px",
    paddingBottom: "8px",
    paddingLeft: "0",
    ...shorthands.borderBottom("1px", "solid", tokens.colorNeutralStroke3),
    verticalAlign: "top",
  },
  mono: { fontFamily: tokens.fontFamilyMonospace, fontSize: tokens.fontSizeBase100 },
  actions: { display: "flex", gap: "6px", flexWrap: "wrap" },
  form: {
    display: "flex",
    flexDirection: "column",
    gap: "10px",
    padding: "12px",
    borderRadius: "10px",
    backgroundColor: "var(--orbit-card-bg)",
    ...shorthands.border("1px", "solid", tokens.colorNeutralStroke2),
  },
  grid2: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fit, minmax(min(100%, 210px), 1fr))",
    gap: "10px",
  },
  tabStrip: { overflowX: "auto", minWidth: 0 },
  touch: { "@media (pointer: coarse)": { minHeight: "44px" } },
});

function capColor(state: FactoryCapabilityView["state"]): "success" | "warning" | "danger" | "informative" | "subtle" {
  if (state === "active") return "success";
  if (state === "validated") return "informative";
  if (state === "revoked") return "danger";
  if (state === "retired" || state === "rolled_back") return "subtle";
  return "warning";
}

export function FactoryGovernancePanel() {
  const o = useOfficeStyles();
  const s = useStyles();
  const [tab, setTab] = useState<HubTab>("all");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmDisable, setConfirmDisable] = useState(false);

  // Inline creation form toggles
  const [addingBinding, setAddingBinding] = useState(false);
  const [bindingName, setBindingName] = useState("");
  const [bindingRepoIds, setBindingRepoIds] = useState<string[]>([]);
  const [bindingBranches, setBindingBranches] = useState("main, feat/*");
  const [bindingEnv, setBindingEnv] = useState("local, development, staging");
  const [bindingExport, setBindingExport] = useState(false);

  const [addingDb, setAddingDb] = useState(false);
  const [dbName, setDbName] = useState("");
  const [dbEnv, setDbEnv] = useState<"local" | "dev" | "staging" | "production">("staging");
  const [dbHost, setDbHost] = useState("127.0.0.1");
  const [dbPort, setDbPort] = useState("5432");
  const [dbDatabase, setDbDatabase] = useState("");
  const [dbUser, setDbUser] = useState("");
  const [dbPassword, setDbPassword] = useState("");
  const [dbTls, setDbTls] = useState<"require" | "verify-ca" | "verify-full" | "disable-dev-only">("require");
  const [dbSchemas, setDbSchemas] = useState("public");
  const [dbExport, setDbExport] = useState(false);

  const [addingPipe, setAddingPipe] = useState(false);
  const [pipeName, setPipeName] = useState("");
  const [pipeProvider, setPipeProvider] = useState<"github_actions" | "azure_devops" | "custom_test">("github_actions");
  const [pipeRepo, setPipeRepo] = useState("");
  const [pipeWorkflow, setPipeWorkflow] = useState("deploy-staging.yml");
  const [pipeRev, setPipeRev] = useState("");
  const [pipeEnv, setPipeEnv] = useState<"staging" | "production">("staging");
  const [pipeTarget, setPipeTarget] = useState("staging:app");

  const readiness = useResource<FactoryReadinessView | null>((signal) => factoryApi.readinessOptional(signal), []);
  const isOff = readiness.data?.status === "UNPROVISIONED";
  const loadDetails = readiness.data !== null && !isOff;

  const bindings = useResource<ProjectBindingView[]>(loadDetails ? (signal) => factoryApi.listBindingsOptional(signal) : null, [loadDetails]);
  const capabilities = useResource<FactoryCapabilityView[]>(loadDetails ? (signal) => factoryApi.listCapabilitiesOptional(signal) : null, [loadDetails]);
  const pipelines = useResource<FactoryPipelineView[]>(loadDetails ? (signal) => factoryApi.listPipelinesOptional(signal) : null, [loadDetails]);
  const databases = useResource<FactoryDatabaseView[]>(loadDetails ? (signal) => factoryApi.listDatabasesOptional(signal) : null, [loadDetails]);
  const engine = useResource<FactoryEngineStatusView | null>(loadDetails ? (signal) => factoryApi.engineStatusOptional(signal) : null, [loadDetails]);
  const companyAccess = useResource<CompanyAccess | null>(
    loadDetails
      ? async (signal) => {
          try {
            return await office.companyAccess(signal);
          } catch {
            return null;
          }
        }
      : null,
    [loadDetails],
  );
  const activeRepos = (companyAccess.data?.repositories ?? []).filter((r) => r.archivedAt === null);
  const repoNameById = new Map(activeRepos.map((r) => [r.id, r.fullName]));

  const binds = bindings.data ?? [];
  const caps = capabilities.data ?? [];
  const pipes = pipelines.data ?? [];
  const dbs = databases.data ?? [];

  const runAction = async (id: string, work: () => Promise<void>, successMessage?: string) => {
    setBusyId(id);
    setError(null);
    setNotice(null);
    try {
      await work();
      if (successMessage) setNotice(successMessage);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId(null);
    }
  };

  const handleCreateBinding = () =>
    runAction(
      "create-binding",
      async () => {
        const branches = bindingBranches.split(",").map((x) => x.trim()).filter(Boolean);
        const envs = bindingEnv.split(",").map((x) => x.trim()).filter(Boolean);
        await factoryApi.createBinding({
          name: bindingName.trim(),
          config: {
            allowedRepositoryIds: bindingRepoIds,
            allowedBranches: branches,
            environments: envs.length > 0 ? envs : ["local"],
            permittedApis: [],
            mcpServerIds: [],
            databaseConnectionIds: [],
            observabilityResources: [],
            dependencySources: [],
            pipelineIds: [],
            deploymentTargets: [],
            protectedPaths: [".github/workflows/**", "docker/**"],
            gateDefinitions: ["build", "lint", "test"],
            rollbackConstraints: ["Require verified known-good revision"],
            dataExportPolicy: {
              allowedProviders: ["claude", "codex", "agy"],
              allowRawDataExport: bindingExport,
            },
            maxDurationMinutes: 120,
            maxSpendUsd: null,
          },
        });
        setBindingName("");
        setBindingRepoIds([]);
        setAddingBinding(false);
        await bindings.reload();
      },
      "Project binding created.",
    );

  const handleRegisterDb = () =>
    runAction(
      "create-db",
      async () => {
        const schemas = dbSchemas.split(",").map((x) => x.trim()).filter(Boolean);
        await factoryApi.registerDatabase({
          name: dbName.trim(),
          engine: "postgresql",
          environment: dbEnv,
          host: dbHost.trim(),
          port: Number(dbPort) || 5432,
          databaseName: dbDatabase.trim(),
          tlsMode: dbTls,
          user: dbUser.trim(),
          password: dbPassword,
          allowedSchemas: schemas.length > 0 ? schemas : ["public"],
          allowProviderExport: dbExport,
        });
        setDbName("");
        setDbDatabase("");
        setDbUser("");
        setDbPassword("");
        setAddingDb(false);
        await databases.reload();
      },
      "Governed database destination registered (credentials stored in broker only). Run Attest to verify restricted read role.",
    );

  const handleRegisterPipe = () =>
    runAction(
      "create-pipe",
      async () => {
        await factoryApi.registerPipeline({
          name: pipeName.trim(),
          provider: pipeProvider,
          repositoryRef: pipeRepo.trim(),
          workflowKey: pipeWorkflow.trim(),
          workflowRevision: pipeRev.trim(),
          environment: pipeEnv,
          targetKey: pipeTarget.trim(),
          verifiesPinnedInput: true,
        });
        setPipeName("");
        setPipeRepo("");
        setPipeRev("");
        setAddingPipe(false);
        await pipelines.reload();
      },
      "Deployment pipeline registered.",
    );

  const showBindings = tab === "all" || tab === "bindings";
  const showDbs = tab === "all" || tab === "databases";
  const showPipes = tab === "all" || tab === "pipelines";
  const showCaps = tab === "all" || tab === "capabilities";

  if (isOff) {
    return (
      <section className={o.card} aria-labelledby="factory-optional-heading">
        <div className={s.section}>
          <div className={s.head}>
            <div className={s.headTitle}>
              <div className={s.actions}>
                <Text as="h2" id="factory-optional-heading" size={400} weight="semibold" className={o.headingReset}>
                  Software Factory (Optional)
                </Text>
                <Badge size="small" appearance="tint" color="subtle">
                  Off
                </Badge>
              </div>
              <Text size={200} block className={o.muted}>
                Optional autonomous software engineering module with an isolated permanent engineer, verified pull requests, and controlled staging/production releases. Leave this off if your company only uses ordinary departments and CEO delegation.
              </Text>
            </div>
            <Button
              size="small"
              appearance="primary"
              className={s.touch}
              disabled={busyId !== null}
              onClick={() =>
                void runAction(
                  "enable-factory",
                  async () => {
                    await factoryApi.provision();
                    await readiness.reload();
                  },
                  "Software Factory enabled. You can now configure its engineer and bindings.",
                )
              }
            >
              Enable Software Factory
            </Button>
          </div>
          {error !== null && (
            <MessageBar intent="error">
              <MessageBarBody>{error}</MessageBarBody>
            </MessageBar>
          )}
          {notice !== null && (
            <MessageBar intent="success">
              <MessageBarBody>{notice}</MessageBarBody>
            </MessageBar>
          )}
        </div>
      </section>
    );
  }

  return (
    <section className={o.card} aria-labelledby="factory-settings-registry-heading">
      <div className={s.section}>
        <div className={s.head}>
          <div className={s.headTitle}>
            <Text as="h2" id="factory-settings-registry-heading" size={400} weight="semibold" block className={o.headingReset}>
              Software Factory Bindings, Databases, Pipelines &amp; Capabilities
            </Text>
            <Text size={200} block className={o.muted}>
              Narrow scope for Software Work Orders, register governed PostgreSQL destinations with live role attestation, pin deployment workflows, and approve reusable capabilities.
            </Text>
          </div>
          <Button
            size="small"
            appearance="subtle"
            icon={<DismissCircle16Regular />}
            className={s.touch}
            disabled={busyId !== null}
            onClick={() => setConfirmDisable((prev) => !prev)}
          >
            Disable Software Factory
          </Button>
        </div>

        {confirmDisable && (
          <MessageBar intent="warning">
            <MessageBarBody>
              Disable Software Factory? This archives the optional Software Factory department{readiness.data?.employeeId ? " and its engineer (keeping desk evidence read-only)" : ""}. You can re-enable it here anytime.
            </MessageBarBody>
            <MessageBarActions>
              <Button
                size="small"
                appearance="primary"
                disabled={busyId !== null}
                onClick={() =>
                  void runAction(
                    "disable-factory",
                    async () => {
                      await factoryApi.disable("Disabled by owner in Company Settings");
                      setConfirmDisable(false);
                      await readiness.reload();
                    },
                    "Software Factory disabled.",
                  )
                }
              >
                Confirm disable
              </Button>
              <Button size="small" appearance="subtle" disabled={busyId !== null} onClick={() => setConfirmDisable(false)}>
                Cancel
              </Button>
            </MessageBarActions>
          </MessageBar>
        )}

        {engine.data && typeof engine.data === "object" && engine.data.consent && (
          <div className={s.subBlock} aria-label="Software Factory Default Orbit Profile">
            <div className={s.head}>
              <div className={s.actions}>
                <ShieldCheckmark16Regular />
                <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
                  Software Factory Default Orbit Profile
                </Text>
                <Badge size="small" appearance="tint" color={engine.data.consent.matchesInstalled ? "success" : "danger"}>
                  {engine.data.consent.matchesInstalled
                    ? engine.data.consent.autoApproved
                      ? "Auto-approved (Full Access)"
                      : "Approved (Full Access)"
                    : "Revoked by owner"}
                </Badge>
                {engine.data.defaults?.autoPushVerifiedFeaturePr && (
                  <Badge size="small" appearance="tint" color="informative">
                    Auto-PR after Control-Plane PASS
                  </Badge>
                )}
              </div>
              {engine.data.digest && (
                <div className={s.actions}>
                  {engine.data.consent.matchesInstalled ? (
                    <Button
                      size="small"
                      appearance="secondary"
                      disabled={busyId === "engine-consent"}
                      onClick={() =>
                        void runAction(
                          "engine-consent",
                          async () => {
                            await factoryApi.setEngineConsent({ digest: engine.data!.digest!, approved: false, reason: "Revoked by owner in Company Settings" });
                            engine.reload();
                          },
                          "Revoked Software Factory Orbit Plugin access.",
                        )
                      }
                    >
                      Revoke Orbit Plugin
                    </Button>
                  ) : (
                    <Button
                      size="small"
                      appearance="primary"
                      disabled={busyId === "engine-consent"}
                      onClick={() =>
                        void runAction(
                          "engine-consent",
                          async () => {
                            await factoryApi.setEngineConsent({ digest: engine.data!.digest!, approved: true, reason: "Re-approved by owner in Company Settings" });
                            engine.reload();
                          },
                          "Re-approved Software Factory Orbit Plugin access.",
                        )
                      }
                    >
                      Enable Orbit Plugin
                    </Button>
                  )}
                </div>
              )}
            </div>
            <Text size={200} className={o.muted}>
              Orbit Plugin v{engine.data.version ?? "unknown"} · {engine.data.cliScripts?.length ?? 0} CLIs · {engine.data.skills?.length ?? 0} skills · {engine.data.agents?.length ?? 0} agents · Scope: Software Factory only (Chat &amp; other departments unchanged). Default/protected branches (main) and production deployments remain protected.
            </Text>
          </div>
        )}

        <div className={`${s.tabStrip} orbit-hscroll`}>
          <TabList size="small" selectedValue={tab} onTabSelect={(_, d) => setTab(d.value as HubTab)} aria-label="Software Factory governance sections">
            <Tab value="all">All ({binds.length + dbs.length + pipes.length + caps.length})</Tab>
            <Tab value="bindings">Project bindings ({binds.length})</Tab>
            <Tab value="databases">Databases ({dbs.length})</Tab>
            <Tab value="pipelines">Pipelines ({pipes.length})</Tab>
            <Tab value="capabilities">Capabilities ({caps.length})</Tab>
          </TabList>
        </div>

        {error !== null && (
          <MessageBar intent="error">
            <MessageBarBody>{error}</MessageBarBody>
          </MessageBar>
        )}
        {notice !== null && (
          <MessageBar intent="success">
            <MessageBarBody>{notice}</MessageBarBody>
          </MessageBar>
        )}

        {showBindings && (
          <div className={s.subBlock}>
            <div className={s.head}>
              <div className={s.actions}>
                <PlugConnected16Regular />
                <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
                  Project Bindings
                </Text>
              </div>
              <Button size="small" appearance="secondary" icon={addingBinding ? undefined : <Add16Regular />} className={s.touch} onClick={() => setAddingBinding((v) => !v)}>
                {addingBinding ? "Close" : "New binding"}
              </Button>
            </div>

            {addingBinding && (
              <div className={s.form}>
                <div className={s.grid2}>
                  <Field label="Binding name" required>
                    <Input value={bindingName} onChange={(_, d) => setBindingName(d.value)} placeholder="e.g. Core Billing Service" />
                  </Field>
                  <Field label="Allowed branches (comma-separated)">
                    <Input value={bindingBranches} onChange={(_, d) => setBindingBranches(d.value)} />
                  </Field>
                  <Field label="Allowed environments (comma-separated)">
                    <Input value={bindingEnv} onChange={(_, d) => setBindingEnv(d.value)} />
                  </Field>
                </div>
                {activeRepos.length > 0 && (
                  <Field label="Bound registered repositories" hint="Select which registered company repositories Software Work Orders using this binding will clone and target.">
                    <div className={s.actions}>
                      {activeRepos.map((repo) => {
                        const checked = bindingRepoIds.includes(repo.id);
                        return (
                          <Checkbox
                            key={repo.id}
                            checked={checked}
                            label={`${repo.fullName}${repo.defaultBranch ? ` (${repo.defaultBranch})` : ""}`}
                            onChange={(_, d) =>
                              setBindingRepoIds((prev) =>
                                d.checked === true ? [...new Set([...prev, repo.id])] : prev.filter((id) => id !== repo.id),
                              )
                            }
                          />
                        );
                      })}
                    </div>
                  </Field>
                )}
                <Switch checked={bindingExport} onChange={(_, d) => setBindingExport(d.checked)} label="Allow raw data export to model provider (off by default)" />
                <div className={s.actions}>
                  <Button
                    size="small"
                    appearance="primary"
                    className={s.touch}
                    disabled={busyId === "create-binding" || bindingName.trim().length < 2}
                    onClick={() => void handleCreateBinding()}
                  >
                    Create binding
                  </Button>
                  <Button size="small" appearance="subtle" className={s.touch} onClick={() => setAddingBinding(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {binds.length === 0 ? (
              <Text size={200} className={o.muted}>
                No project bindings yet. Bindings narrow which branches, environments, protected paths, and data-export policies a Software Work Order may use.
              </Text>
            ) : (
              <div className={s.tableWrap}>
                <table className={s.table} aria-label="Project bindings">
                  <thead>
                    <tr>
                      <th className={s.cell}>Name</th>
                      <th className={s.cell}>Repositories</th>
                      <th className={s.cell}>Branches &amp; Envs</th>
                      <th className={s.cell}>Data Export</th>
                      <th className={s.cell}>Revision / Digest</th>
                    </tr>
                  </thead>
                  <tbody>
                    {binds.map((b) => (
                      <tr key={b.id}>
                        <td className={s.cell}>{b.name}</td>
                        <td className={s.cell}>
                          {(b.config.allowedRepositoryIds ?? []).length > 0
                            ? b.config.allowedRepositoryIds.map((id) => repoNameById.get(id) ?? id.slice(0, 8)).join(", ")
                            : "None"}
                        </td>
                        <td className={s.cell}>
                          {(b.config.allowedBranches ?? []).join(", ") || "default"} · {(b.config.environments ?? []).join(", ") || "—"}
                        </td>
                        <td className={s.cell}>
                          <Badge size="small" appearance="tint" color={b.config.dataExportPolicy.allowRawDataExport ? "warning" : "success"}>
                            {b.config.dataExportPolicy.allowRawDataExport ? "Allowed" : "Blocked"}
                          </Badge>
                        </td>
                        <td className={s.cell}>
                          rev {b.revision} · <span className={s.mono}>{b.digest.slice(0, 12)}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {showDbs && (
          <div className={s.subBlock}>
            <div className={s.head}>
              <div className={s.actions}>
                <Database16Regular />
                <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
                  Governed Database Destinations &amp; Attestations
                </Text>
              </div>
              <Button size="small" appearance="secondary" icon={addingDb ? undefined : <Add16Regular />} className={s.touch} onClick={() => setAddingDb((v) => !v)}>
                {addingDb ? "Close" : "Register database"}
              </Button>
            </div>

            {addingDb && (
              <div className={s.form}>
                <Text size={200} className={o.muted}>
                  Credentials stay in Orbit&apos;s trusted broker and are never passed to employee containers. Superuser, owner, or write-privileged read roles are automatically rejected during attestation.
                </Text>
                <div className={s.grid2}>
                  <Field label="Display name" required>
                    <Input value={dbName} onChange={(_, d) => setDbName(d.value)} placeholder="e.g. Staging Read Replica" />
                  </Field>
                  <Field label="Environment">
                    <Select value={dbEnv} onChange={(_, d) => setDbEnv(d.value as typeof dbEnv)}>
                      <option value="local">Local</option>
                      <option value="dev">Dev</option>
                      <option value="staging">Staging</option>
                      <option value="production">Production</option>
                    </Select>
                  </Field>
                  <Field label="Host" required>
                    <Input value={dbHost} onChange={(_, d) => setDbHost(d.value)} />
                  </Field>
                  <Field label="Port">
                    <Input type="number" value={dbPort} onChange={(_, d) => setDbPort(d.value)} />
                  </Field>
                  <Field label="Database name" required>
                    <Input value={dbDatabase} onChange={(_, d) => setDbDatabase(d.value)} placeholder="app_db" />
                  </Field>
                  <Field label="TLS mode">
                    <Select value={dbTls} onChange={(_, d) => setDbTls(d.value as typeof dbTls)}>
                      <option value="require">require</option>
                      <option value="verify-ca">verify-ca</option>
                      <option value="verify-full">verify-full</option>
                      <option value="disable-dev-only">disable-dev-only</option>
                    </Select>
                  </Field>
                  <Field label="Restricted reader user" required>
                    <Input value={dbUser} onChange={(_, d) => setDbUser(d.value)} placeholder="readonly_user" />
                  </Field>
                  <Field label="Password" required>
                    <Input type="password" value={dbPassword} onChange={(_, d) => setDbPassword(d.value)} />
                  </Field>
                  <Field label="Allowed schemas (comma-separated)">
                    <Input value={dbSchemas} onChange={(_, d) => setDbSchemas(d.value)} />
                  </Field>
                </div>
                <Switch checked={dbExport} onChange={(_, d) => setDbExport(d.checked)} label="Allow query result export to model provider (off by default)" />
                <div className={s.actions}>
                  <Button
                    size="small"
                    appearance="primary"
                    className={s.touch}
                    disabled={busyId === "create-db" || !dbName.trim() || !dbDatabase.trim() || !dbUser.trim() || !dbPassword}
                    onClick={() => void handleRegisterDb()}
                  >
                    Register PostgreSQL
                  </Button>
                  <Button size="small" appearance="subtle" className={s.touch} onClick={() => setAddingDb(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {dbs.length === 0 ? (
              <Text size={200} className={o.muted}>
                No governed databases registered yet. Register a restricted read-only PostgreSQL destination and run Attest to verify TLS and least-privilege role enforcement.
              </Text>
            ) : (
              <div className={s.tableWrap}>
                <table className={s.table} aria-label="Database attestations">
                  <thead>
                    <tr>
                      <th className={s.cell}>Database</th>
                      <th className={s.cell}>Endpoint / TLS</th>
                      <th className={s.cell}>Provider Export</th>
                      <th className={s.cell}>Attestation</th>
                      <th className={s.cell}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {dbs.map((db) => (
                      <tr key={db.id}>
                        <td className={s.cell}>
                          {db.name} ({db.engine} · {db.environment})
                        </td>
                        <td className={s.cell}>
                          <span className={s.mono}>
                            {db.host}:{db.port}/{db.databaseName}
                          </span>{" "}
                          · TLS: {db.tlsMode}
                        </td>
                        <td className={s.cell}>{db.allowProviderExport ? "Allowed" : "Broker-only"}</td>
                        <td className={s.cell}>
                          {db.lastAttestation === null ? (
                            <Badge size="small" appearance="tint" color="warning">
                              Unattested
                            </Badge>
                          ) : db.lastAttestation.passed ? (
                            <Badge size="small" appearance="tint" color="success">
                              Passed ({db.lastAttestation.effectiveRole})
                            </Badge>
                          ) : (
                            <Badge size="small" appearance="tint" color="danger">
                              Rejected ({db.lastAttestation.rejectionReasons.join(", ")})
                            </Badge>
                          )}
                        </td>
                        <td className={s.cell}>
                          <div className={s.actions}>
                            <Button
                              size="small"
                              appearance="secondary"
                              icon={<CheckmarkCircle16Regular />}
                              className={s.touch}
                              disabled={busyId === db.id}
                              onClick={() =>
                                void runAction(
                                  db.id,
                                  async () => {
                                    await factoryApi.attestDatabase(db.id);
                                    await databases.reload();
                                  },
                                  `Attested ${db.name}.`,
                                )
                              }
                            >
                              Attest
                            </Button>
                            <Button
                              size="small"
                              appearance="subtle"
                              icon={<Delete16Regular />}
                              className={s.touch}
                              disabled={busyId === `del-${db.id}`}
                              onClick={() =>
                                void runAction(
                                  `del-${db.id}`,
                                  async () => {
                                    await factoryApi.archiveDatabase(db.id);
                                    await databases.reload();
                                  },
                                  `Archived ${db.name}.`,
                                )
                              }
                            >
                              Archive
                            </Button>
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {showPipes && (
          <div className={s.subBlock}>
            <div className={s.head}>
              <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
                Registered Deployment Pipelines
              </Text>
              <Button size="small" appearance="secondary" icon={addingPipe ? undefined : <Add16Regular />} className={s.touch} onClick={() => setAddingPipe((v) => !v)}>
                {addingPipe ? "Close" : "Register pipeline"}
              </Button>
            </div>

            {addingPipe && (
              <div className={s.form}>
                <div className={s.grid2}>
                  <Field label="Pipeline name" required>
                    <Input value={pipeName} onChange={(_, d) => setPipeName(d.value)} placeholder="e.g. GHA Staging Deploy" />
                  </Field>
                  <Field label="Provider">
                    <Select value={pipeProvider} onChange={(_, d) => setPipeProvider(d.value as typeof pipeProvider)}>
                      <option value="github_actions">GitHub Actions</option>
                      <option value="azure_devops">Azure DevOps</option>
                      <option value="custom_test">Custom test harness</option>
                    </Select>
                  </Field>
                  <Field label="Repository reference" required>
                    <Input value={pipeRepo} onChange={(_, d) => setPipeRepo(d.value)} placeholder="github:org/repo" />
                  </Field>
                  <Field label="Workflow file / key" required>
                    <Input value={pipeWorkflow} onChange={(_, d) => setPipeWorkflow(d.value)} placeholder="deploy-staging.yml" />
                  </Field>
                  <Field label="Pinned workflow revision (SHA)" required>
                    <Input value={pipeRev} onChange={(_, d) => setPipeRev(d.value)} placeholder="40-char commit SHA" />
                  </Field>
                  <Field label="Environment">
                    <Select value={pipeEnv} onChange={(_, d) => setPipeEnv(d.value as typeof pipeEnv)}>
                      <option value="staging">Staging</option>
                      <option value="production">Production</option>
                    </Select>
                  </Field>
                  <Field label="Target key" required>
                    <Input value={pipeTarget} onChange={(_, d) => setPipeTarget(d.value)} placeholder="staging:app" />
                  </Field>
                </div>
                <div className={s.actions}>
                  <Button
                    size="small"
                    appearance="primary"
                    className={s.touch}
                    disabled={busyId === "create-pipe" || !pipeName.trim() || !pipeRepo.trim() || !pipeWorkflow.trim() || !pipeRev.trim()}
                    onClick={() => void handleRegisterPipe()}
                  >
                    Register pipeline
                  </Button>
                  <Button size="small" appearance="subtle" className={s.touch} onClick={() => setAddingPipe(false)}>
                    Cancel
                  </Button>
                </div>
              </div>
            )}

            {pipes.length === 0 ? (
              <Text size={200} className={o.muted}>
                No deployment pipelines registered yet. Register a pinned GitHub Actions or Azure DevOps workflow before targeting Staging or Production Verified deliveries.
              </Text>
            ) : (
              <div className={s.tableWrap}>
                <table className={s.table} aria-label="Deployment pipelines">
                  <thead>
                    <tr>
                      <th className={s.cell}>Pipeline</th>
                      <th className={s.cell}>Provider / Env</th>
                      <th className={s.cell}>Pinned Workflow Rev</th>
                      <th className={s.cell}>Known-Good Baseline</th>
                    </tr>
                  </thead>
                  <tbody>
                    {pipes.map((p) => (
                      <tr key={p.id}>
                        <td className={s.cell}>{p.name}</td>
                        <td className={s.cell}>
                          {p.provider} · {p.environment}
                        </td>
                        <td className={s.cell}>
                          <span className={s.mono}>{p.workflowRevision.slice(0, 12)}</span>
                        </td>
                        <td className={s.cell}>
                          {p.lastVerifiedRevision ? <span className={s.mono}>{p.lastVerifiedRevision.slice(0, 12)}</span> : "None"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {showCaps && (
          <div className={s.subBlock}>
            <div className={s.actions}>
              <ShieldCheckmark16Regular />
              <Text as="h3" size={300} weight="semibold" className={o.headingReset}>
                Governed Capability Registry
              </Text>
            </div>

            {caps.length === 0 ? (
              <Text size={200} className={o.muted}>
                No drafted or activated capabilities yet. When the Software Factory detects a missing workflow, mapping, or adapter (such as a PostgreSQL reader), validated candidates appear here for owner review, activation, rollback, or revocation.
              </Text>
            ) : (
              <div className={s.tableWrap}>
                <table className={s.table} aria-label="Capability registry">
                  <thead>
                    <tr>
                      <th className={s.cell}>Capability</th>
                      <th className={s.cell}>Kind / Transport</th>
                      <th className={s.cell}>Digest</th>
                      <th className={s.cell}>Policy / State</th>
                      <th className={s.cell}>Actions</th>
                    </tr>
                  </thead>
                  <tbody>
                    {caps.map((c) => (
                      <tr key={c.id}>
                        <td className={s.cell}>
                          {c.capabilityKey}@{c.version}
                        </td>
                        <td className={s.cell}>
                          {c.kind} · {c.transport}
                        </td>
                        <td className={s.cell}>
                          <span className={s.mono}>{c.digest.slice(0, 12)}</span>
                        </td>
                        <td className={s.cell}>
                          <Badge size="small" appearance="tint" color={capColor(c.state)}>
                            {c.state}
                          </Badge>{" "}
                          <Text size={100} className={o.muted}>
                            ({c.policyVerdict})
                          </Text>
                        </td>
                        <td className={s.cell}>
                          <div className={s.actions}>
                            {c.state === "validated" && (
                              <Button
                                size="small"
                                appearance="primary"
                                className={s.touch}
                                disabled={busyId === c.id}
                                onClick={() =>
                                  void runAction(
                                    c.id,
                                    async () => {
                                      await factoryApi.activateCapability(c.id, c.digest);
                                      await capabilities.reload();
                                    },
                                    `Activated ${c.capabilityKey}@${c.version}.`,
                                  )
                                }
                              >
                                Activate
                              </Button>
                            )}
                            {c.state === "active" && (
                              <>
                                <Button
                                  size="small"
                                  appearance="secondary"
                                  className={s.touch}
                                  disabled={busyId === c.id}
                                  onClick={() =>
                                    void runAction(
                                      c.id,
                                      async () => {
                                        await factoryApi.revokeCapability(c.id, "rolled_back", "Rolled back by owner");
                                        await capabilities.reload();
                                      },
                                      `Rolled back ${c.capabilityKey}.`,
                                    )
                                  }
                                >
                                  Rollback
                                </Button>
                                <Button
                                  size="small"
                                  appearance="subtle"
                                  className={s.touch}
                                  disabled={busyId === c.id}
                                  onClick={() =>
                                    void runAction(
                                      c.id,
                                      async () => {
                                        await factoryApi.revokeCapability(c.id, "retired", "Retired by owner");
                                        await capabilities.reload();
                                      },
                                      `Retired ${c.capabilityKey}.`,
                                    )
                                  }
                                >
                                  Retire
                                </Button>
                                <Button
                                  size="small"
                                  appearance="subtle"
                                  className={s.touch}
                                  disabled={busyId === c.id}
                                  onClick={() =>
                                    void runAction(
                                      c.id,
                                      async () => {
                                        await factoryApi.revokeCapability(c.id, "revoked", "Revoked by owner");
                                        await capabilities.reload();
                                      },
                                      `Revoked ${c.capabilityKey}.`,
                                    )
                                  }
                                >
                                  Revoke
                                </Button>
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}
