// ASKING A CONNECTION'S CLI, NOW -- one class the API and the installation's terminal (cli/connect.ts) both use, so the
// page and the terminal read a connection the same way. It runs each CLI with that connection's OWN home (and, for an
// API-key connection, its own key from the credential store), reads its answer (runtimes.ts), holds it to the two rules
// below, and writes what it found:
//
//   ONE IDENTITY, ONE ACCOUNT. The identity a CLI names is connected to one live connection at a time (the database's
//   unique index `one_account_per_identity`): a home signed in as an identity another connection holds -- of another
//   account above all -- is `auth_required` with `identity_already_connected`, and is never used.
//   THE IDENTITY LINKED. Once connected, a connection is that identity's until it is disconnected: a CLI that names
//   another one is `auth_required` (`identity_changed`); a login that is gone is `auth_required` (`login_ended`).
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { FALLBACK_CATALOG, type ConnectionCatalog, type ConnectionReason, type ModelCatalog, type RuntimeCapabilities, type RuntimeInstallation, type RuntimeKind } from "@orbit-web/contracts";
import type { AppConfig } from "../../config/config.js";
import { CredentialStore } from "../../infra/connections/credentials.js";
import { ensureHome } from "../../infra/connections/homes.js";
import { ConnectionStore, InstallationStore, type ConnectionRecord, type ConnectionStatus } from "../../infra/connections/stores.js";
import { pgCode, UNIQUE_VIOLATION } from "../../infra/db/db.js";
import { agyEnv, claudeEnv, codexEnv, neutralClaudeDir } from "../../infra/process/env.js";
import { LineSplitter } from "../../infra/process/lines.js";
import { endedHow, succeeded, type ProcessPort, type RunResult } from "../../infra/process/process.port.js";
import { redactSecrets, tail } from "../../infra/security/redact.js";
import { parseModelCatalog, PROBE_ARGS, PROBE_REQUEST } from "./claude-models.js";
import { CODEX_BUNDLED_MODELS_ARGS, CODEX_MODELS_REQUEST, codexModelsOf, parseBundledCodexModels } from "./codex-models.js";
import { CODEX_BRIDGE_MAIN, observeCodexSplit, observeCodexToolless, type CodexSplit } from "./codex-split.js";
import { AGY_EMPLOYEE_MODES, AGY_EMPLOYEE_SETTINGS, agyEmployeeAgent, neutralizedCodexModel } from "../../contexts/execution/infrastructure/employee-runtimes.js";
import { sha256 } from "../../infra/accounts/stores.js";
import { AGY_SIGN_IN_DIR, AGY_STATUS_ARGS, parseAgyModels, readAgyStatus, underPty } from "./agy-cli.js";
import { agyAgentFile, type AgyAgent, type AgyMode, type AgySettings } from "./agy-agent.js";
import { AGY_ANSWER_MODES, AgyAutoModes } from "./agy-autonomy.js";
import { agySplitVerdict, agyToollessVerdict, observeAgyOffered, type AgySplit } from "./agy-split.js";

// A mode an observation was made in, as a reason says it.
const AGY_MODE_WORDS: Readonly<Record<AgyMode, string>> = { plan: "in its plan mode", auto: "in its Auto mode", bypass: "with every approval skipped", default: "in its own default (no mode asked)" };
import { supportOf } from "./methods.js";
import {
  chatgptUnnamed,
  claudeCapabilities,
  CODEX_ACCOUNT_REQUEST,
  codexAccountOf,
  codexAccountReading,
  codexCapabilities,
  CODEX_WEB_SEARCH_PROBE,
  agyCapabilities,
  otherCapabilities,
  type CodexHelp,
  parseClaudeStatus,
  readClaudeStatus,
  readCodexStatus,
  readVersion,
  RUNTIME_SPECS,
  UNKNOWN_CAPABILITIES,
  type CodexAccount,
  type StatusReading,
} from "./runtimes.js";

const MODELS_TIMEOUT_MS = 20_000;
// How long Codex's app server has to name the account it is signed in as.
const CODEX_ACCOUNT_TIMEOUT_MS = 15_000;
const MODELS_OUTPUT_BYTES = 2 * 1024 * 1024;
// `codex debug models`: every model's whole entry, instructions included.
const RAW_MODELS_OUTPUT_BYTES = 8 * 1024 * 1024;
// How long an account's raw Codex entries are used before they are read again, and how long one observation may take.
const RAW_MODELS_MS = 10 * 60_000;
const OBSERVATION_TIMEOUT_MS = 90_000;
// How long what a CLI said about its installation is used before it is asked again.
const INSTALLATION_MS = 10 * 60_000;

// An employee's agent as every attempt's is made (employee-runtimes.ts agyEmployeeAgent), Orbit's real bridge its one MCP
// server -- with agy's own web search named when `webSearch`: what the observations are made of.
const observationAgent = (webSearch: boolean): AgyAgent => agyEmployeeAgent({ bridge: { command: process.execPath, args: [CODEX_BRIDGE_MAIN], env: {} }, systemPrompt: "orbit-observation: you work only through Orbit's tools.", sessionId: "observation" }, ["submit_handoff"], webSearch);

export const noCatalog = (at: string | null): ConnectionCatalog => ({ source: "none", models: [], recommended: null, checkedAt: at });

export interface CatalogRefreshResult {
  record: ConnectionRecord;
  changed: boolean;
}

const catalogSignature = (cat: ConnectionCatalog): string => JSON.stringify({ source: cat.source, recommended: cat.recommended, models: cat.models });

interface Reading extends StatusReading {
  reasonCode: ConnectionReason | null;
}

export interface ProbeDeps {
  config: AppConfig;
  // Where the CLIs run (the agent's side).
  process: ProcessPort;
  connections: ConnectionStore;
  installations: InstallationStore;
  credentials: CredentialStore;
}

export class ConnectionProbe {
  private readonly installed = new Map<RuntimeKind, { at: number; value: Promise<RuntimeInstallation> }>();
  private readonly helps = new Map<string, Promise<string | null>>();
  private readonly codexHelps = new Map<string, Promise<CodexHelp | null>>();
  // A connection's raw Codex entries (by connection), and every observation made (by version and Orbit's entry's digest).
  private readonly codexEntries = new Map<string, { at: number; value: Promise<Map<string, Record<string, unknown>> | null> }>();
  private readonly observations = new Map<string, Promise<CodexSplit>>();
  // Every observation of Google Antigravity made (by version, mode and the agent's digest).
  private readonly agyObservations = new Map<string, Promise<AgySplit>>();
  // Whether agy's Auto mode holds for a connection, in the place its runs run (agy-autonomy.ts): agy's own answers, kept.
  readonly agyModes = new AgyAutoModes();

  constructor(private readonly d: ProbeDeps) {}

  binaryOf(runtime: RuntimeKind): string {
    return this.d.config.binaries[runtime];
  }

  // The environment one connection's CLI runs with: its own home -- and, for an API-key connection of Claude Code, its
  // own key, read from the credential store at this moment. Never anything of another connection's.
  envOf(c: ConnectionRecord): Record<string, string> {
    const dir = ensureHome(this.d.config, c.home, c.runtime);
    if (c.runtime === "claude") return { ...claudeEnv(this.d.config, dir), ...this.secretEnvOf(c) };
    if (c.runtime === "codex") return codexEnv(this.d.config, dir);
    return agyEnv(this.d.config, dir);
  }

  // A Claude Code API-key connection's own key, as the variable Claude Code reads it -- read from the credential store
  // now, and given to that connection's process alone (Codex keeps its key's login in its own home instead).
  secretEnvOf(c: ConnectionRecord): Record<string, string> {
    const key = c.runtime === "claude" && c.method === "api_key" ? this.d.credentials.read(c.credentialRef) : null;
    return key !== null ? { ANTHROPIC_API_KEY: key } : {};
  }

  // The connection's config home for its runtime (made when it is not there yet).
  configDir(c: ConnectionRecord): string {
    return ensureHome(this.d.config, c.home, c.runtime);
  }

  // What signs a subscription in (RUNTIME_SPECS' login): the CLI itself -- or, for one that asks for its code only on a
  // terminal (agy), the CLI under Orbit's own pseudo-terminal, in an empty directory of the connection's home
  // (agy-cli.ts). An argument list, never a shell line. Null: no sign-in is offered.
  loginCommand(c: ConnectionRecord): { file: string; args: string[]; cwd: string } | null {
    const spec = RUNTIME_SPECS[c.runtime];
    if (spec.login === null) return null;
    if (!spec.pty) return { file: this.binaryOf(c.runtime), args: spec.login, cwd: this.d.config.data.home };
    // Emptied before every sign-in: nothing a previous run left there is read by the next.
    const cwd = join(this.configDir(c), AGY_SIGN_IN_DIR);
    rmSync(cwd, { recursive: true, force: true });
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    return { file: this.d.config.binaries.python, args: underPty(this.binaryOf(c.runtime), spec.login), cwd };
  }

  // What is installed of the three CLIs: what each said, asked again once it is older than `maxAgeMs`.
  async installations(maxAgeMs = INSTALLATION_MS): Promise<RuntimeInstallation[]> {
    return Promise.all((["claude", "codex", "agy"] as const).map((r) => this.installation(r, maxAgeMs)));
  }

  installation(runtime: RuntimeKind, maxAgeMs = 0): Promise<RuntimeInstallation> {
    const known = this.installed.get(runtime);
    if (known !== undefined && Date.now() - known.at <= maxAgeMs) return known.value;
    const value = this.askVersion(runtime);
    this.installed.set(runtime, { at: Date.now(), value });
    return value;
  }

  // What the binary can do, from what it says of itself (read once per version): Claude Code's `--help`; Codex's help and
  // the web search modes its configuration takes (runtimes.ts).
  async capabilities(installation: RuntimeInstallation): Promise<RuntimeCapabilities> {
    if (installation.state !== "installed") return { ...UNKNOWN_CAPABILITIES, start: "no" };
    if (installation.runtime === "codex") return codexCapabilities(await this.codexHelp(installation.version ?? ""));
    if (installation.runtime === "agy") return agyCapabilities(await this.agyHelp(installation.version ?? ""));
    if (installation.runtime !== "claude") return otherCapabilities(true);
    const key = installation.version ?? "";
    let help = this.helps.get(key);
    if (help === undefined) {
      help = this.d.process
        .run(this.binaryOf("claude"), ["--help"], { cwd: this.d.config.data.home, env: claudeEnv(this.d.config, neutralClaudeDir(this.d.config)), timeoutMs: this.d.config.limits.commandTimeoutMs })
        .then((r) => (succeeded(r) ? r.stdout : null));
      this.helps.set(key, help);
    }
    return claudeCapabilities(await help);
  }

  // agy's help, asked once per version in a scratch home of its own -- never a connection's.
  private agyHelp(version: string): Promise<string | null> {
    let help = this.helps.get(`agy:${version}`);
    if (help === undefined) {
      const scratch = join(this.d.config.data.home, "agy-probe");
      mkdirSync(scratch, { recursive: true, mode: 0o700 });
      help = this.d.process.run(this.binaryOf("agy"), ["--help"], { cwd: scratch, env: agyEnv(this.d.config, scratch), timeoutMs: this.d.config.limits.commandTimeoutMs }).then((r) => (r.spawnError === null && !r.timedOut ? `${r.stdout}\n${r.stderr}` : null));
      this.helps.set(`agy:${version}`, help);
    }
    return help;
  }

  // Codex's help and its web search modes, asked once per version in a scratch home of its own -- never a connection's:
  // nothing there is signed in, and the probe stops at the configuration, before any model.
  private codexHelp(version: string): Promise<CodexHelp | null> {
    let help = this.codexHelps.get(version);
    if (help === undefined) {
      help = this.askCodexHelp();
      this.codexHelps.set(version, help);
    }
    return help;
  }

  private async askCodexHelp(): Promise<CodexHelp | null> {
    const scratch = join(this.d.config.data.home, "codex-probe");
    mkdirSync(scratch, { recursive: true, mode: 0o700 });
    const ask = (args: string[], input?: string) => this.d.process.run(this.binaryOf("codex"), args, { cwd: this.d.config.data.home, env: codexEnv(this.d.config, scratch), timeoutMs: this.d.config.limits.commandTimeoutMs, ...(input !== undefined ? { input } : {}) });
    const [top, exec, web] = await Promise.all([ask(["--help"]), ask(["exec", "--help"]), ask(CODEX_WEB_SEARCH_PROBE, "")]);
    if (!succeeded(top) || !succeeded(exec)) return null;
    const said = `${web.stdout}\n${web.stderr}`;
    return { top: top.stdout, exec: exec.stdout, webSearch: web.spawnError === null && !web.timedOut && /web_search/.test(said) ? said : null };
  }

  // Codex with an API key: the key is handed to `codex login --with-api-key` on its standard input, and Codex keeps the
  // login in the connection's own home (CODEX_HOME). What it said, when it failed.
  async codexKeyLogin(c: ConnectionRecord, key: string): Promise<string | null> {
    const r = await this.d.process.run(this.binaryOf("codex"), ["login", "--with-api-key"], { cwd: this.d.config.data.home, env: this.envOf(c), input: `${key}\n`, timeoutMs: this.d.config.limits.commandTimeoutMs });
    return succeeded(r) ? null : redactSecrets(`codex login --with-api-key ${endedHow(r)}: ${tail(r.stderr || r.stdout, 2)}`).slice(0, 300);
  }

  // THE CHECK: the CLI asked now, its answer held to the rules above, written, and returned.
  async check(c: ConnectionRecord): Promise<ConnectionRecord> {
    const at = new Date().toISOString();
    const installation = await this.installation(c.runtime);
    const capabilities = await this.capabilities(installation);
    const said = await this.read(c, installation);
    const held = said.auth === "connected" ? await this.hold(c, said) : this.unlinked(c, said);
    const catalog = held.auth === "connected" ? await this.catalog(c, at) : noCatalog(at);
    const split = c.runtime === "codex" && catalog.source === "account" && catalog.recommended !== null ? await this.codexEmployeeModel(c, catalog.recommended) : c.runtime === "agy" && catalog.source === "account" && catalog.models.length > 0 ? await this.agyEmployeeSplit() : null;
    // agy's own web search, OBSERVED the same way -- once its employees' model plane is held at all.
    const search = c.runtime === "agy" && split?.split === "yes" ? await this.agyEmployeeSearch() : null;
    const observed = { ...capabilities, ...(split === null ? {} : { toolPlaneSplit: split.split }), ...(search === null ? {} : { webSearch: search.split }) };
    const status: ConnectionStatus = { authState: held.auth, reason: held.reason, reasonCode: held.reasonCode, identity: held.identity, identityKey: held.identityKey, catalog, capabilities: observed, checkedAt: at };
    try {
      return (await this.d.connections.setStatus(c.accountId, c.id, status)) ?? c;
    } catch (err) {
      // Another connection took the identity between the look and the write: this one does not hold it.
      if (pgCode(err) !== UNIQUE_VIOLATION) throw err;
      const taken = { ...status, authState: "auth_required" as const, reason: `${held.identity ?? "This identity"} was connected elsewhere at the same moment. One identity is connected to one account at a time.`, reasonCode: "identity_already_connected" as const, identityKey: null, catalog: noCatalog(at) };
      return (await this.d.connections.setStatus(c.accountId, c.id, taken)) ?? c;
    }
  }

  // Non-destructive background refresh of a connected connection's catalog and capabilities (e.g. after a CLI upgrade or
  // periodically). Unlike `check()`, transient CLI errors or fallback probe results never downgrade a connected
  // connection or replace a live `account` catalog with `fallback`.
  async refreshCatalog(c: ConnectionRecord, knownInstallation?: RuntimeInstallation, at = new Date().toISOString()): Promise<CatalogRefreshResult> {
    const installation = knownInstallation ?? (await this.installation(c.runtime));
    if (installation.state !== "installed") return { record: c, changed: false };
    const capabilities = await this.capabilities(installation);
    const said = await this.read(c, installation);
    const held = said.auth === "connected" ? await this.hold(c, said) : null;
    if (held === null || held.auth !== "connected") return { record: c, changed: false };
    const probed = await this.catalog(c, at);
    const downgrade = c.catalog.source === "account" && probed.source !== "account";
    const catalog = downgrade ? c.catalog : probed;
    const split = c.runtime === "codex" && catalog.source === "account" && catalog.recommended !== null ? await this.codexEmployeeModel(c, catalog.recommended) : c.runtime === "agy" && catalog.source === "account" && catalog.models.length > 0 ? await this.agyEmployeeSplit() : null;
    const search = c.runtime === "agy" && split?.split === "yes" ? await this.agyEmployeeSearch() : null;
    const observed = { ...capabilities, ...(split === null ? {} : { toolPlaneSplit: split.split }), ...(search === null ? {} : { webSearch: search.split }) };
    const changed = catalogSignature(c.catalog) !== catalogSignature(catalog) || JSON.stringify(c.capabilities) !== JSON.stringify(observed);
    if (downgrade && !changed) return { record: c, changed: false };
    const status: ConnectionStatus = { authState: held.auth, reason: held.reason, reasonCode: held.reasonCode, identity: held.identity, identityKey: held.identityKey, catalog, capabilities: observed, checkedAt: at };
    try {
      const updated = (await this.d.connections.setStatus(c.accountId, c.id, status)) ?? c;
      return { record: updated, changed };
    } catch (err) {
      if (pgCode(err) !== UNIQUE_VIOLATION) throw err;
      return { record: c, changed: false };
    }
  }

  // What the CLI says, as a reading (nothing held to the rules yet).
  private async read(c: ConnectionRecord, installation: RuntimeInstallation): Promise<Reading> {
    const none = { identity: null, identityKey: null };
    if (c.method === "cloud") return { ...none, auth: "disconnected", reason: supportOf(c.runtime, c.method).note, reasonCode: "not_verified" };
    if (installation.state !== "installed") return { ...none, auth: "error", reason: installation.detail, reasonCode: installation.state === "not_installed" ? "not_installed" : null };
    const spec = RUNTIME_SPECS[c.runtime];
    if (spec.status === null) return { ...none, auth: "error", reason: `${spec.label} documents no command that says whether it is signed in, so Orbit cannot verify a connection of it.`, reasonCode: null };
    const r = await this.d.process.run(this.binaryOf(c.runtime), spec.status, { cwd: this.d.config.data.home, env: this.envOf(c), timeoutMs: this.d.config.limits.commandTimeoutMs });
    if (r.spawnError === "ENOENT") return { ...none, auth: "error", reason: `${spec.label} is not installed on this server.`, reasonCode: "not_installed" };
    if (r.spawnError !== null || r.timedOut) return { ...none, auth: "error", reason: `${spec.label}'s status ${endedHow(r)}.`, reasonCode: null };
    if (c.runtime === "agy") return { ...readAgyStatus(r, c.id), reasonCode: null };
    const key = c.method === "api_key" ? this.d.credentials.read(c.credentialRef) : null;
    if (c.runtime === "codex") return this.codexReading(c, r, key);
    const parsed = parseClaudeStatus(r.stdout.trim());
    if (parsed === null) return { ...none, auth: "error", reason: redactSecrets(`claude auth status gave no answer Orbit Web could read (${endedHow(r)}): ${tail(r.stderr, 2)}`).slice(0, 300), reasonCode: null };
    return { ...readClaudeStatus(parsed, c.method, key), reasonCode: null };
  }

  // Codex: its status -- and, for a ChatGPT sign-in its status names nobody in, the account its own app server names.
  private async codexReading(c: ConnectionRecord, r: RunResult, key: string | null): Promise<Reading> {
    const said = readCodexStatus(r, c.method, key);
    if (c.method !== "subscription" || !chatgptUnnamed(r)) return { ...said, reasonCode: null };
    const account = await this.codexAccount(c);
    return { ...(account !== null ? codexAccountReading(account) : said), reasonCode: null };
  }

  // `codex app-server`'s `account/read` (runtimes.ts), in that connection's home.
  private codexAccount(c: ConnectionRecord): Promise<CodexAccount | null> {
    return this.askAppServer(c, CODEX_ACCOUNT_REQUEST, codexAccountOf, CODEX_ACCOUNT_TIMEOUT_MS);
  }

  // One question to `codex app-server` in that connection's home: what `pick` reads off the line that answers it (`undefined`:
  // not that line). The server answers only while its input stays open: a spawn, ended at the answer, at its exit, or at
  // the deadline (then null).
  private askAppServer<T>(c: ConnectionRecord, request: string, pick: (line: string) => T | null | undefined, timeoutMs: number): Promise<T | null> {
    return new Promise((resolve) => {
      let finished = false;
      const handle = this.d.process.spawn(this.binaryOf("codex"), ["app-server"], { cwd: this.d.config.data.home, env: this.envOf(c) });
      const finish = (answer: T | null): void => {
        if (finished) return;
        finished = true;
        clearTimeout(deadline);
        handle.closeInput();
        handle.kill("SIGTERM");
        resolve(answer);
      };
      const deadline = setTimeout(() => finish(null), timeoutMs);
      deadline.unref();
      const splitter = new LineSplitter((line) => {
        const answer = pick(line);
        if (answer !== undefined) finish(answer);
      });
      handle.onStdout((chunk) => splitter.push(chunk));
      handle.onExit(() => finish(null));
      handle.write(request);
    });
  }

  // A connected reading, held to ONE IDENTITY, ONE ACCOUNT and to the identity this connection was linked to.
  private async hold(c: ConnectionRecord, r: Reading): Promise<Reading> {
    if (c.identityKey !== null && r.identityKey !== c.identityKey) {
      return { auth: "auth_required", reason: `This connection is ${c.identity ?? "another identity"}'s, and its CLI now names ${r.identity ?? "somebody else"}: disconnect it and connect again to change who it is.`, reasonCode: "identity_changed", identity: c.identity, identityKey: c.identityKey };
    }
    const holder = r.identityKey === null ? null : await this.d.connections.holderOf(c.runtime, r.identityKey);
    if (holder !== null && holder.id !== c.id) {
      const where = holder.accountId === c.accountId ? "in another connection of this account: use that one" : "to another Orbit account. One identity is connected to one account at a time -- each person signs in with their own";
      return { auth: "auth_required", reason: `${r.identity ?? "This identity"} is connected ${where}.`, reasonCode: "identity_already_connected", identity: r.identity, identityKey: null };
    }
    return r;
  }

  // A reading that is not connected keeps the identity the connection was linked to; a login that is gone from a linked
  // connection is not "disconnected" (nobody disconnected it) but `auth_required`.
  private unlinked(c: ConnectionRecord, r: Reading): Reading {
    if (c.identityKey !== null && r.auth === "disconnected") return { auth: "auth_required", reason: `The login of ${c.identity ?? "this connection"} in its home is gone (it expired, was revoked, or was signed out elsewhere): sign in again.`, reasonCode: "login_ended", identity: c.identity, identityKey: c.identityKey };
    return { ...r, identity: c.identityKey !== null ? c.identity : null, identityKey: c.identityKey };
  }

  // The models this connection may use, as its own CLI says (Claude Code's control protocol; Codex's app server,
  // codex-models.ts; `agy models`; no model is called). When the CLI cannot be asked: a fallback list, labelled as such
  // (never one an employee runs on) -- none for Antigravity.
  private async catalog(c: ConnectionRecord, at: string): Promise<ConnectionCatalog> {
    if (c.runtime === "codex") return this.codexCatalog(c, at);
    if (c.runtime === "agy") return this.agyCatalog(c, at);
    const r = await this.d.process.run(this.binaryOf("claude"), PROBE_ARGS, { cwd: this.d.config.data.home, env: this.envOf(c), input: PROBE_REQUEST, timeoutMs: MODELS_TIMEOUT_MS, maxOutputBytes: MODELS_OUTPUT_BYTES });
    const parsed = r.spawnError === null && !r.timedOut ? parseModelCatalog(r.stdout) : null;
    if (parsed === null) return { source: "fallback", models: FALLBACK_CATALOG.models, recommended: FALLBACK_CATALOG.recommended, checkedAt: at };
    return { source: "account", models: parsed.models, recommended: parsed.recommended, checkedAt: at };
  }

  // Antigravity: `agy models` in the connection's home -- the account's own list, or nothing. agy lists its default model
  // first: that one is recommended.
  private async agyCatalog(c: ConnectionRecord, at: string): Promise<ConnectionCatalog> {
    const r = await this.d.process.run(this.binaryOf("agy"), AGY_STATUS_ARGS, { cwd: this.d.config.data.home, env: this.envOf(c), timeoutMs: MODELS_TIMEOUT_MS, maxOutputBytes: MODELS_OUTPUT_BYTES });
    const models = succeeded(r) ? parseAgyModels(r.stdout) : null;
    return models === null ? noCatalog(at) : { source: "account", models, recommended: models[0]?.id ?? null, checkedAt: at };
  }

  // Codex: its app server's model/list in the connection's home -- or, when it cannot answer, the catalog bundled in the
  // binary (offline, in a scratch home), labelled fallback.
  private async codexCatalog(c: ConnectionRecord, at: string): Promise<ConnectionCatalog> {
    const listed = await this.askAppServer<ModelCatalog>(c, CODEX_MODELS_REQUEST, codexModelsOf, MODELS_TIMEOUT_MS);
    if (listed !== null) return { source: "account", models: listed.models, recommended: listed.recommended, checkedAt: at };
    const scratch = join(this.d.config.data.home, "codex-probe");
    mkdirSync(scratch, { recursive: true, mode: 0o700 });
    const r = await this.d.process.run(this.binaryOf("codex"), CODEX_BUNDLED_MODELS_ARGS, { cwd: this.d.config.data.home, env: codexEnv(this.d.config, scratch), timeoutMs: MODELS_TIMEOUT_MS, maxOutputBytes: MODELS_OUTPUT_BYTES });
    const bundled = succeeded(r) ? parseBundledCodexModels(r.stdout) : null;
    return bundled === null ? noCatalog(at) : { source: "fallback", models: bundled.models, recommended: bundled.recommended, checkedAt: at };
  }

  // AN EMPLOYEE'S CODEX MODEL: Orbit's entry for `model` (its account's own entry, read from that connection's CLI and
  // made Orbit's: neutralizedCodexModel), and whether the installed binary was observed to hold a model plane running it
  // to Orbit's tools (codex-split.ts) -- observed once per version and entry. `file`: what the model plane is given as
  // its model catalog, only when held.
  codexEmployeeModel(c: { id: string; runtime: RuntimeKind; home: string }, model: string): Promise<CodexSplit & { file: string | null }> {
    return this.codexObservedModel(c, model, "split");
  }

  // A CEO'S CODEX MODEL, for an answer in CEO Chat: the same entry, and whether the installed binary was observed to
  // answer with it holding NO tool that acts (codex-split.ts observeCodexToolless) -- observed once per version and entry.
  codexToollessModel(c: { id: string; runtime: RuntimeKind; home: string }, model: string): Promise<CodexSplit & { file: string | null }> {
    return this.codexObservedModel(c, model, "toolless");
  }

  private async codexObservedModel(c: { id: string; runtime: RuntimeKind; home: string }, model: string, kind: "split" | "toolless"): Promise<CodexSplit & { file: string | null }> {
    const installation = await this.installation("codex", INSTALLATION_MS);
    if (installation.state !== "installed") return { split: "unknown", reason: "OpenAI Codex is not installed here", file: null };
    const entries = await this.rawCodexEntries(c);
    const own = entries?.get(model) ?? null;
    if (own === null) return { split: "unknown", reason: `Codex did not give the catalog entry of ${model} for this connection`, file: null };
    const entry = neutralizedCodexModel(own);
    const file = JSON.stringify({ models: [entry] });
    const key = `${kind}:${installation.version ?? ""}:${sha256(file)}`;
    let observed = this.observations.get(key);
    if (observed === undefined) {
      observed = this.observeCodex(model, entry, kind);
      this.observations.set(key, observed);
      // An observation that could not be made is asked again next time.
      void observed.then((o) => (o.split === "unknown" ? this.observations.delete(key) : undefined));
    }
    const verdict = await observed;
    return { ...verdict, file: verdict.split === "yes" ? file : null };
  }

  private observeCodex(model: string, entry: Record<string, unknown>, kind: "split" | "toolless"): Promise<CodexSplit> {
    const scratchParent = join(this.d.config.data.home, "codex-probe");
    mkdirSync(scratchParent, { recursive: true, mode: 0o700 });
    const { CODEX_HOME: _home, ...env } = codexEnv(this.d.config, scratchParent);
    const deps = { process: this.d.process, codex: this.binaryOf("codex"), node: process.execPath, bridge: CODEX_BRIDGE_MAIN, scratchParent, env, timeoutMs: OBSERVATION_TIMEOUT_MS };
    return (kind === "split" ? observeCodexSplit(deps, { model, entry }) : observeCodexToolless(deps, { model, entry })).catch((err: unknown) => ({ split: "unknown" as const, reason: `the observation failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) }));
  }

  // AN ANSWER ON GOOGLE ANTIGRAVITY (a CEO's, a research question's): whether the installed binary was observed offering
  // the answer's agent (Orbit's fixed prompt, no tool) nothing that acts (agy-split.ts) -- under EACH mode an answer may
  // start in (agy-autonomy.ts: its Auto mode or every approval skipped in a run sandbox, its own default elsewhere),
  // observed once per version, mode and agent.
  agyToollessProof(agent: AgyAgent, settings: AgySettings): Promise<AgySplit> {
    return this.agyObservedIn(AGY_ANSWER_MODES, agent, settings, (o) => agyToollessVerdict({ ...o, prompt: agent.body }));
  }

  // AN EMPLOYEE'S MODEL PLANE ON GOOGLE ANTIGRAVITY: whether the installed binary was observed offering an employee's
  // agent (Orbit's bridge its one MCP server, no tool of agy's own) Orbit's tools alone -- under each mode an attempt may
  // start in (employee-runtimes.ts: every approval skipped in a container, its own default elsewhere), observed once per
  // version, mode and agent.
  // `search`: the agent names agy's own web search, which must be offered too (agy-split.ts).
  agySplitProof(agent: AgyAgent, settings: AgySettings, search = false): Promise<AgySplit> {
    const server = agent.mcp?.name ?? "";
    return this.agyObservedIn(AGY_EMPLOYEE_MODES, agent, settings, (o) => agySplitVerdict({ offered: o.offered, server, search }));
  }

  // Whether an employee's agent -- no tool of agy's own, Orbit's real bridge its one MCP server -- is held to Orbit's tools
  // on the installed binary: the shape every attempt's agent has (employee-runtimes.ts agyEmployeeAgent).
  agyEmployeeSplit(): Promise<AgySplit> {
    return this.agySplitProof(observationAgent(false), AGY_EMPLOYEE_SETTINGS);
  }

  // Whether that agent, for a run that may search, is offered agy's own web search beside Orbit's tools -- and nothing
  // else: what an employee's `webSearch` may be given on (the capability).
  agyEmployeeSearch(): Promise<AgySplit> {
    return this.agySplitProof(observationAgent(true), AGY_EMPLOYEE_SETTINGS, true);
  }

  // Held only when observed held under every mode given: the first that is not says why -- and, when it was seen offering
  // what it may not, in which mode.
  private async agyObservedIn(modes: readonly AgyMode[], agent: AgyAgent, settings: AgySettings, verdict: (o: { offered: string[]; system: string }) => AgySplit): Promise<AgySplit> {
    const each = await Promise.all(modes.map(async (mode) => ({ mode, held: await this.agyObserved(agent, settings, mode, verdict) })));
    const refused = each.find((e) => e.held.split === "no");
    if (refused !== undefined) return { split: "no", reason: `${refused.held.reason ?? "it was not held"} (started ${AGY_MODE_WORDS[refused.mode]})` };
    return each.find((e) => e.held.split === "unknown")?.held ?? { split: "yes", reason: null };
  }

  private async agyObserved(agent: AgyAgent, settings: AgySettings, mode: AgyMode, verdict: (o: { offered: string[]; system: string }) => AgySplit): Promise<AgySplit> {
    const installation = await this.installation("agy", INSTALLATION_MS);
    if (installation.state !== "installed") return { split: "unknown", reason: "Google Antigravity is not installed here" };
    const key = `${installation.version ?? ""}:${mode}:${sha256(`${agyAgentFile(agent)}\n${JSON.stringify(settings)}`)}`;
    let observed = this.agyObservations.get(key);
    if (observed === undefined) {
      const scratchParent = join(this.d.config.data.home, "agy-probe");
      mkdirSync(scratchParent, { recursive: true, mode: 0o700 });
      const { HOME: _home, ...env } = agyEnv(this.d.config, scratchParent);
      observed = observeAgyOffered({ process: this.d.process, agy: this.binaryOf("agy"), scratchParent, env, timeoutMs: OBSERVATION_TIMEOUT_MS }, { agent, settings, mode })
        .then((o) => ("unknown" in o ? { split: "unknown" as const, reason: o.unknown } : verdict(o)))
        .catch((err: unknown) => ({ split: "unknown" as const, reason: `the observation failed: ${err instanceof Error ? err.message : String(err)}`.slice(0, 300) }));
      this.agyObservations.set(key, observed);
      // An observation that could not be made is asked again next time.
      void observed.then((o) => (o.split === "unknown" ? this.agyObservations.delete(key) : undefined));
    }
    return observed;
  }

  // `codex debug models` in that connection's home: every model's whole entry, as its account's catalog has it.
  private rawCodexEntries(c: { id: string; runtime: RuntimeKind; home: string }): Promise<Map<string, Record<string, unknown>> | null> {
    const known = this.codexEntries.get(c.id);
    if (known !== undefined && Date.now() - known.at <= RAW_MODELS_MS) return known.value;
    const value = this.d.process
      .run(this.binaryOf("codex"), ["debug", "models"], { cwd: this.d.config.data.home, env: codexEnv(this.d.config, ensureHome(this.d.config, c.home, c.runtime)), timeoutMs: MODELS_TIMEOUT_MS, maxOutputBytes: RAW_MODELS_OUTPUT_BYTES })
      .then((r) => (succeeded(r) ? rawEntriesOf(r.stdout) : null));
    this.codexEntries.set(c.id, { at: Date.now(), value });
    return value;
  }

  private async askVersion(runtime: RuntimeKind): Promise<RuntimeInstallation> {
    const label = RUNTIME_SPECS[runtime].label;
    const env = runtime === "claude" ? claudeEnv(this.d.config, neutralClaudeDir(this.d.config)) : runtime === "codex" ? codexEnv(this.d.config, this.d.config.data.home) : agyEnv(this.d.config, this.d.config.data.home);
    const r = await this.d.process.run(this.binaryOf(runtime), ["--version"], { cwd: this.d.config.data.home, env, timeoutMs: this.d.config.limits.commandTimeoutMs });
    const reading = readVersion(label, r);
    const value: RuntimeInstallation = { runtime, state: reading.state, version: reading.version, detail: reading.detail, checkedAt: new Date().toISOString() };
    await this.d.installations.set({ ...value, checkedAt: value.checkedAt as string }).catch(() => undefined);
    return value;
  }
}

// `codex debug models`' answer: each entry by its slug (null when it printed no catalog).
function rawEntriesOf(stdout: string): Map<string, Record<string, unknown>> | null {
  try {
    const json = JSON.parse(stdout) as { models?: unknown };
    if (!Array.isArray(json.models)) return null;
    const entries = json.models.filter((m): m is Record<string, unknown> => typeof m === "object" && m !== null && typeof (m as { slug?: unknown }).slug === "string");
    return new Map(entries.map((m) => [m.slug as string, m]));
  } catch {
    return null;
  }
}
