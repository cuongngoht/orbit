// THE INSTALLATION'S OWN TERMINAL for identity and governance: what a person who runs the control plane's container can
// do when no page can -- print the ONE-TIME CODE that sets up the first administrator (or another account, or a user's
// new password), end browser sessions, see what the database holds (the accounts, their users and sessions, each audit
// chain) and check the audit chains (each account's, and the deployment's own -- the system account's -- which no page
// shows). Every change is written as an audit record of the principal `system:installation-terminal`.
//
//   docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/governance.js status
//   docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/governance.js verify-audit [--account=<id> | --deployment]
//   docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/governance.js owner setup-code [--purpose=first_admin|new_account] [--minutes=30]
//   docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/governance.js owner reset-password --username=<name> [--minutes=30]
//   docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/governance.js owner revoke-sessions [--username=<name>]
//   docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/governance.js revoke-sessions --account=<id> | --all
//   docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/governance.js budget show [--account=<id>]
//   docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/governance.js budget set (--account=<id> | --all)
//       [--from-capacity] [--cpu=<vCPU>] [--memory=<GiB>] [--storage=<GiB>] [--max-concurrent=<n>]
//       [--employee-cpu=<vCPU>] [--employee-memory=<GiB>] [--employee-desk=<GiB>] [--employee-scratch=<GiB>] [--employee-cache=<GiB>]
//   docker compose exec orbit-web node /opt/orbit-web/apps/api/dist/cli/governance.js runtime-security status
//
// `runtime-security status` (ADR 0063) says what this host's runtime security proved and how its sensor stands, as
// Orbit Web last read them (the probe kept with the capacity, the feed's last pull), and how many attempts each
// protection state holds and how many incidents are open -- counts, never an account's evidence.
//
// `budget set` is the operator's AUTHORIZATION of an account: what its owner may raise the budget up to (Settings →
// Compute & storage). With numbers it is the operator's own, kept until the operator changes it; `--from-capacity`
// (alone) gives the account back to the host's usable capacity, which it then follows at every start. A budget value
// that stood at the old authorization moves with it; one the owner had lowered stays (never above the new one).
//
// A code is printed ONCE and kept only as its hash; it expires (30 minutes by default) and is used once. It reads
// ORBIT_WEB_DATABASE_URL like the API, refuses a database that is not at this build's schema, and changes no schema
// itself. It is a door for whoever can already run commands in the control plane's container -- the same person who can
// read its environment. In the governed deployment the agent's container has neither the variable nor a route to the
// database: run there, it reaches nothing.
//
// Exit codes: 0 done, 1 a usage error or refused (said why), 2 the database or configuration cannot be used (or an audit
// chain does not hold), 3 no such account or user.
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import { verifyAgainstCheckpoint, type AuditEventType } from "@orbit-web/governance-core";
import { normalizeUsername, type BudgetAuthorization, type InfrastructureCapacity, type SetupCodePurpose } from "@orbit-web/contracts";
import { ConfigError, loadConfig } from "../config/config.js";
import { authorizationFrom, ResourcesService, type BudgetLimits } from "../contexts/execution/application/resources.service.js";
import { SEARCH_PATH } from "../core/core.module.js";
import { AccountStore, BrowserSessionStore, SetupCodeStore, SYSTEM_ACCOUNT_ID, UserStore, type EndedSession } from "../infra/accounts/stores.js";
import { Db } from "../infra/db/db.js";
import type { RuntimeHostProbe, WireSensor } from "../contexts/execution/infrastructure/sandbox/runtime-security-wire.js";
import { verifySchema } from "../infra/db/migrate.js";
import { AuditStore, sha256 } from "../infra/governance/stores.js";
import { newSetupCode } from "../modules/auth/setup-codes.js";

const TERMINAL = "installation-terminal";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const opt = (name: string): string | null => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? null;
const flag = (name: string): boolean => process.argv.includes(`--${name}`);

function say(line: string): void {
  process.stdout.write(`${line}\n`);
}

class Refusal extends Error {
  constructor(
    message: string,
    readonly code: number,
  ) {
    super(message);
  }
}

const chainName = (accountId: string | null): string => (accountId === null ? "deployment" : `account ${accountId}`);

interface Opened {
  db: Db;
  audit: AuditStore;
  accounts: AccountStore;
  users: UserStore;
  codes: SetupCodeStore;
  sessions: BrowserSessionStore;
  resources: ResourcesService;
  // Whether the installation has a standing setup code (ORBIT_WEB_SETUP_CODE): the setup page fills it in.
  standingSetupCode: boolean;
}

async function open(): Promise<Opened> {
  let config;
  try {
    config = loadConfig(process.env);
  } catch (err) {
    throw new Refusal(err instanceof ConfigError ? err.message : String(err), 2);
  }
  const db = new Db({ url: config.database.url, poolMax: 2, connectTimeoutMs: config.database.connectTimeoutMs, statementTimeoutMs: config.database.statementTimeoutMs, searchPath: SEARCH_PATH, applicationName: "orbit-web-terminal" });
  try {
    await verifySchema(db);
  } catch (err) {
    await db.close();
    throw new Refusal(`the database cannot be used: ${err instanceof Error ? err.message : String(err)}`, 2);
  }
  // No sandbox provider here: the terminal reads the capacity Orbit Web last read (at its start), and never measures this
  // process's own host in its place.
  return { db, audit: new AuditStore(db), accounts: new AccountStore(db), users: new UserStore(db), codes: new SetupCodeStore(db), sessions: new BrowserSessionStore(db), resources: new ResourcesService(config, db, null), standingSetupCode: config.identity.setupCode !== null };
}

// `accountId` null: the deployment's own chain (the system account's).
async function record(s: Opened, accountId: string | null, type: AuditEventType, outcome: string, data: Record<string, unknown>): Promise<void> {
  if (accountId !== null && (await s.audit.head(accountId)) === null) await s.audit.openChain(accountId);
  await s.audit.append({
    eventId: `evt-${randomUUID()}`,
    eventType: type,
    occurredAt: new Date().toISOString(),
    accountId,
    principalId: TERMINAL,
    principalType: "system",
    agentId: null,
    workspaceId: null,
    runId: null,
    correlationId: randomUUID(),
    causationId: null,
    policyRevision: null,
    decisionId: null,
    outcome,
    reasonCodes: [],
    evidenceRefs: [],
    data: data as never,
  });
}

async function checkChain(s: Opened, accountId: string | null): Promise<{ ok: boolean; line: string }> {
  // From the first record, and to the checkpoint Orbit Web keeps (0.8.2): a chain re-sealed after a check held still breaks there.
  const check = verifyAgainstCheckpoint(await s.audit.all(accountId), sha256, await s.audit.checkpoint(accountId));
  if (check.ok) return { ok: true, line: `audit, ${chainName(accountId)}: ${check.count} record(s), the chain holds, head ${check.head ?? "none"}` };
  return { ok: false, line: `audit, ${chainName(accountId)}: the chain does NOT hold at record ${check.brokenAt} (${check.problem}${check.eventId === null ? ", the record is gone" : `, ${check.eventId}`})` };
}

async function status(s: Opened): Promise<number> {
  const accounts = await s.accounts.customers();
  const how = s.standingSetupCode ? "the setup page fills in the standing code (ORBIT_WEB_SETUP_CODE)" : "governance.js owner setup-code";
  say(accounts.length === 0 ? `accounts: none yet -- set up the first administrator: ${how}` : `accounts: ${accounts.length}`);
  for (const a of accounts) {
    const users = await s.users.ofAccount(a.id);
    const open = await s.sessions.openOfAccount(a.id, new Date().toISOString());
    const who = users.map((u) => `${u.username} (${u.fullName}${u.disabledAt !== null ? ", disabled" : ""}${u.trialWaiver ? ", trial password" : ""})`).join(", ");
    say(`account ${a.id} "${a.displayName}": ${who || "no user"}; ${open.length} open browser session(s)`);
  }
  let broken = false;
  for (const accountId of await s.audit.chains()) {
    const c = await checkChain(s, accountId);
    broken ||= !c.ok;
    say(c.line);
  }
  return broken ? 2 : 0;
}

async function verifyAudit(s: Opened): Promise<number> {
  const account = opt("account");
  if (account !== null && !UUID.test(account)) throw new Refusal("--account must be an account's id", 1);
  const chains = account !== null ? [account] : flag("deployment") ? [null] : await s.audit.chains();
  let broken = false;
  for (const accountId of chains) {
    const c = await checkChain(s, accountId);
    if (c.ok) say(c.line);
    else process.stderr.write(`governance: ${c.line}\n`);
    broken ||= !c.ok;
  }
  return broken ? 2 : 0;
}

// Sessions ended from here: recorded on each account's chain, once per account.
async function ended(s: Opened, list: EndedSession[], reason: string): Promise<void> {
  const byAccount = new Map<string, number>();
  for (const e of list) byAccount.set(e.accountId, (byAccount.get(e.accountId) ?? 0) + 1);
  for (const [accountId, n] of byAccount) await record(s, accountId, "auth.sessions.revoked", "revoked", { sessions: n, reason });
}

async function revokeSessions(s: Opened): Promise<number> {
  const account = opt("account");
  const at = new Date().toISOString();
  if (account !== null) {
    if (!UUID.test(account) || account === SYSTEM_ACCOUNT_ID) throw new Refusal("--account must be an account's id", 1);
    if ((await s.accounts.get(account)) === null) throw new Refusal(`no account ${account}`, 3);
    const n = await s.db.tx(async () => {
      const list = await s.sessions.revokeAccount(account, at, "revoked_by_terminal");
      await ended(s, list, "revoked_by_terminal");
      return list.length;
    });
    say(`governance: ${n} browser session(s) of account ${account} ended; its users sign in again.`);
    return 0;
  }
  if (!flag("all")) throw new Refusal("revoke-sessions needs --account=<id> or --all", 1);
  const n = await s.db.tx(async () => {
    const list = await s.sessions.revokeAll(at, "revoked_by_terminal");
    await ended(s, list, "revoked_by_terminal");
    return list.length;
  });
  say(`governance: ${n} browser session(s) ended; every user signs in again.`);
  return 0;
}

// ---- owner: the setup code, a password reset, sessions by user ------------------------------------------------------

function minutesOf(): number {
  const raw = opt("minutes");
  if (raw === null) return 30;
  const n = Number(raw);
  if (!Number.isInteger(n) || n < 1 || n > 24 * 60) throw new Refusal("--minutes must be a whole number of minutes from 1 to 1440", 1);
  return n;
}

async function issue(s: Opened, purpose: SetupCodePurpose, minutes: number, user: { id: string; accountId: string } | null): Promise<{ code: string; expiresAt: string }> {
  const { code, hash } = newSetupCode();
  const at = new Date();
  const expiresAt = new Date(at.getTime() + minutes * 60_000).toISOString();
  await s.db.tx(async () => {
    await s.codes.insert({ id: randomUUID(), accountId: user?.accountId ?? SYSTEM_ACCOUNT_ID, purpose, userId: user?.id ?? null, codeHash: hash, createdAt: at.toISOString(), expiresAt });
    await record(s, user?.accountId ?? null, "settings.privileged.changed", "issued", { setting: `identity.setup_code.${purpose}`, value: `issued, valid until ${expiresAt}` });
  });
  return { code, expiresAt };
}

async function setupCode(s: Opened): Promise<number> {
  const purpose = (opt("purpose") ?? "first_admin") as SetupCodePurpose;
  if (purpose !== "first_admin" && purpose !== "new_account") throw new Refusal("--purpose must be first_admin or new_account (a password reset is `owner reset-password --username=<name>`)", 1);
  const minutes = minutesOf();
  if (purpose === "first_admin" && (await s.accounts.anyCustomer())) {
    throw new Refusal("an administrator is set up already: sign in -- or print a code for another account (--purpose=new_account), or a password reset (owner reset-password --username=<name>)", 1);
  }
  const { code, expiresAt } = await issue(s, purpose, minutes, null);
  say(purpose === "first_admin" ? "One-time code to set up Orbit Web's first administrator:" : "One-time code to set up a new account (its first user):");
  say("");
  say(`    ${code}`);
  say("");
  say(`Open Orbit Web, choose "Set up", and enter it with the username (admin by default) and a password. It works once, until ${expiresAt} (${minutes} minutes). It is not shown again.`);
  return 0;
}

async function resetPassword(s: Opened): Promise<number> {
  const username = normalizeUsername(opt("username"));
  if (username === null) throw new Refusal("owner reset-password needs --username=<the user's username>", 1);
  const user = await s.users.byUsername(username);
  if (user === null) throw new Refusal(`no user ${username}`, 3);
  const minutes = minutesOf();
  const { code, expiresAt } = await issue(s, "reset_password", minutes, user);
  say(`One-time code to set a new password for ${username}:`);
  say("");
  say(`    ${code}`);
  say("");
  say(`Open Orbit Web, choose "Set up", and enter it with the username ${username} and the new password. It works once, until ${expiresAt} (${minutes} minutes); using it ends every session of ${username}.`);
  return 0;
}

async function revokeUserSessions(s: Opened): Promise<number> {
  const at = new Date().toISOString();
  const raw = opt("username");
  if (raw === null) {
    const n = await s.db.tx(async () => {
      const list = await s.sessions.revokeAll(at, "revoked_by_terminal");
      await ended(s, list, "revoked_by_terminal");
      return list.length;
    });
    say(`governance: ${n} browser session(s) ended; every user signs in again.`);
    return 0;
  }
  const username = normalizeUsername(raw);
  const user = username === null ? null : await s.users.byUsername(username);
  if (user === null) throw new Refusal(`no user ${raw}`, 3);
  const n = await s.db.tx(async () => {
    const list = await s.sessions.revokeUser(user.id, at, "revoked_by_terminal");
    await ended(s, list, "revoked_by_terminal");
    return list.length;
  });
  say(`governance: ${n} browser session(s) of ${user.username} ended; ${user.username} signs in again.`);
  return 0;
}

const OWNER: Record<string, (s: Opened) => Promise<number>> = { "setup-code": setupCode, "reset-password": resetPassword, "revoke-sessions": revokeUserSessions };

// ---- budget: what the operator authorizes an account's employees to use ---------------------------------------------

const vcpu = (millis: number): string => `${Math.round(millis) / 1000} vCPU`;
const gib = (mib: number): string => `${(mib / 1024).toFixed(2).replace(/\.?0+$/, "")} GiB`;
const limitsLine = (l: BudgetLimits): string =>
  `CPU ${vcpu(l.cpuMillis)}, memory ${gib(l.memoryMiB)}, storage ${gib(l.storageMiB)}, ${l.maxConcurrent} at a time; per employee CPU ${vcpu(l.perEmployee.cpuMillis)}, memory ${gib(l.perEmployee.memoryMiB)}, desk ${gib(l.perEmployee.deskStorageMiB)}, scratch ${gib(l.perEmployee.scratchStorageMiB)}, cache ${gib(l.perEmployee.cacheStorageMiB)}`;
const amountsLine = (a: InfrastructureCapacity["usable"]): string => `CPU ${vcpu(a.cpuMillis)}, memory ${gib(a.memoryMiB)}, storage ${gib(a.storageMiB)}`;

// Each number a person may give, in the unit the page shows it in, and where it lands.
const LIMIT_FLAGS: { flag: string; whole: boolean; apply: (l: BudgetLimits, v: number) => void }[] = [
  { flag: "cpu", whole: false, apply: (l, v) => (l.cpuMillis = Math.round(v * 1000)) },
  { flag: "memory", whole: false, apply: (l, v) => (l.memoryMiB = Math.round(v * 1024)) },
  { flag: "storage", whole: false, apply: (l, v) => (l.storageMiB = Math.round(v * 1024)) },
  { flag: "max-concurrent", whole: true, apply: (l, v) => (l.maxConcurrent = v) },
  { flag: "employee-cpu", whole: false, apply: (l, v) => (l.perEmployee.cpuMillis = Math.round(v * 1000)) },
  { flag: "employee-memory", whole: false, apply: (l, v) => (l.perEmployee.memoryMiB = Math.round(v * 1024)) },
  { flag: "employee-desk", whole: false, apply: (l, v) => (l.perEmployee.deskStorageMiB = Math.round(v * 1024)) },
  { flag: "employee-scratch", whole: false, apply: (l, v) => (l.perEmployee.scratchStorageMiB = Math.round(v * 1024)) },
  { flag: "employee-cache", whole: false, apply: (l, v) => (l.perEmployee.cacheStorageMiB = Math.round(v * 1024)) },
];

const BUDGET_USAGE = "usage: governance.js budget set (--account=<id> | --all) [--from-capacity] [--cpu=<vCPU>] [--memory=<GiB>] [--storage=<GiB>] [--max-concurrent=<n>] [--employee-cpu=<vCPU>] [--employee-memory=<GiB>] [--employee-desk=<GiB>] [--employee-scratch=<GiB>] [--employee-cache=<GiB>]";

function numberOf(flagName: string, whole: boolean): number {
  const raw = opt(flagName) as string;
  const n = Number(raw);
  const ok = raw.trim() !== "" && Number.isFinite(n) && n > 0 && (!whole || Number.isInteger(n));
  if (!ok) throw new Refusal(`--${flagName} must be ${whole ? "a whole number of at least 1" : "a number above 0"} (it was "${raw}")`, 1);
  return n;
}

// The accounts a budget command is about: --account=<id>, --all (set), or every account (show).
async function budgetAccounts(s: Opened, all: boolean): Promise<{ id: string; displayName: string }[]> {
  const account = opt("account");
  if (account !== null) {
    if (!UUID.test(account) || account === SYSTEM_ACCOUNT_ID) throw new Refusal("--account must be an account's id (governance.js status lists them)", 1);
    const a = await s.accounts.get(account);
    if (a === null) throw new Refusal(`no account ${account}`, 3);
    return [a];
  }
  if (!all) throw new Refusal(BUDGET_USAGE, 1);
  return s.accounts.customers();
}

async function hasBudget(s: Opened, accountId: string): Promise<boolean> {
  return (await s.db.one("SELECT 1 AS x FROM workforce.budgets WHERE account_id = $1", [accountId])) !== null;
}

async function budgetShow(s: Opened): Promise<number> {
  const capacity = await s.resources.storedCapacity();
  if (capacity === null) say("capacity: not read yet -- Orbit Web reads it at the first look at the Office or Settings → Compute & storage, and again at every start");
  else say(`capacity (${capacity.source}, read ${capacity.checkedAt ?? "at an unknown time"}): total ${amountsLine(capacity.total)}; kept back ${amountsLine(capacity.headroom)}; employees may use ${amountsLine(capacity.usable)}`);
  for (const a of await budgetAccounts(s, true)) {
    if (!(await hasBudget(s, a.id))) {
      say(`account ${a.id} "${a.displayName}": no budget yet (made from the capacity at its first look)`);
      continue;
    }
    const b = await s.resources.budget(a.id);
    say(`account ${a.id} "${a.displayName}":`);
    say(`  authorized (${b.authorized.source === "operator" ? "the operator's own numbers" : "follows the host's capacity"}): ${limitsLine(b.authorized)}`);
    say(`  budget: ${limitsLine(b)}`);
  }
  return 0;
}

async function budgetSet(s: Opened): Promise<number> {
  const accounts = await budgetAccounts(s, flag("all"));
  const fromCapacity = flag("from-capacity");
  const given = LIMIT_FLAGS.filter((f) => opt(f.flag) !== null).map((f) => ({ ...f, value: numberOf(f.flag, f.whole) }));
  if (!fromCapacity && given.length === 0) throw new Refusal(`${BUDGET_USAGE} -- name at least one number, or --from-capacity`, 1);
  const capacity = await s.resources.storedCapacity();
  if (capacity === null) throw new Refusal("the host's capacity was not read yet: open the Office (or Settings → Compute & storage) once, or restart Orbit Web, then run this again", 1);
  for (const a of accounts) {
    const { before, after, next } = await s.db.tx(async () => {
      // The account's chain before its budget, as Orbit Web's admission pass takes them: this runs beside a live server.
      await s.audit.holdChain(a.id);
      const current = await s.resources.budget(a.id, true);
      const { source: _source, ...base } = structuredClone(fromCapacity ? authorizationFrom(capacity) : current.authorized);
      for (const g of given) g.apply(base, g.value);
      const authorization: BudgetAuthorization = { ...base, source: given.length > 0 ? "operator" : "capacity" };
      const moved = await s.resources.reauthorize(a.id, authorization);
      await record(s, a.id, "settings.privileged.changed", "authorized", { setting: "workforce.budget.authorization", value: `${authorization.source}: ${limitsLine(authorization)}` });
      return { ...moved, next: authorization };
    });
    say(`account ${a.id} "${a.displayName}": authorized ${next.source === "operator" ? "(the operator's own numbers)" : "(follows the host's capacity)"} ${limitsLine(next)}`);
    say(`  budget before: ${limitsLine(before)}`);
    say(`  budget now:    ${limitsLine(after)}`);
  }
  const u = capacity.usable;
  const probe = given.length > 0 ? structuredClone(authorizationFrom(capacity)) : null;
  if (probe !== null) for (const g of given) g.apply(probe, g.value);
  const above = probe !== null && (probe.cpuMillis > u.cpuMillis || probe.memoryMiB > u.memoryMiB || probe.storageMiB > u.storageMiB || probe.perEmployee.cpuMillis > u.cpuMillis || probe.perEmployee.memoryMiB > u.memoryMiB);
  if (above) say(`note: this host gives employees ${amountsLine(u)} now; an attempt that needs more than the host has waits for resources, whatever is authorized (more of the host: ORBIT_WEB_CAPACITY_* or a larger host, then a restart).`);
  return 0;
}

const BUDGET: Record<string, (s: Opened) => Promise<number>> = { show: budgetShow, set: budgetSet };

async function runtimeStatus(s: Opened): Promise<number> {
  const probe = (await s.db.one("SELECT runtime_security FROM workforce.capacity WHERE account_id = $1", [SYSTEM_ACCOUNT_ID]))?.runtime_security as RuntimeHostProbe | null | undefined;
  if (probe === null || probe === undefined) say("runtime security: no probe recorded -- it is off here (ORBIT_WEB_RUNTIME_SECURITY), or Orbit Web has not read the host since it started");
  else {
    say(`runtime security: ${probe.backend} ${probe.backendVersion ?? "?"} · floor ${probe.floor} · ${probe.hostKind} · kernel ${probe.kernel ?? "?"} (${probe.arch ?? "?"}) · probed ${probe.probedAt}`);
    for (const c of probe.capabilities) say(`  ${c.capability} ${c.state} -- ${c.detail}`);
  }
  const feed = await s.db.one("SELECT * FROM security.feed WHERE id = 1");
  if (feed === null) say("sensor: never pulled -- Orbit Web pulls the allocator's reports only while runtime security is on");
  else {
    const sensor = feed.sensor as WireSensor | null;
    say(`sensor: ${sensor?.state ?? "unknown"} · generation ${sensor?.generation ?? "none"} · ${sensor?.detail ?? ""} (as last pulled, ${String(feed.updated_at)})`);
    say(`telemetry: lost ${String(feed.lost)} · unattributed ${String(feed.unattributed)} · gaps ${String(feed.gaps)} · last event ${feed.last_event_at === null ? "none" : String(feed.last_event_at)} · canary proven ${feed.canary_proven_at === null ? "never" : String(feed.canary_proven_at)}`);
  }
  const held = await s.db.query(
    `SELECT COALESCE(p.state, r.sandbox->'protection'->>'state', 'no evidence') AS state, count(*)::int AS n FROM workforce.runs r
       LEFT JOIN security.protections p ON p.account_id = r.account_id AND p.run_id = r.id WHERE r.state IN ('starting', 'running') GROUP BY 1 ORDER BY 1`,
  );
  const running = held.reduce((sum, r) => sum + Number(r.n), 0);
  say(`attempts running: ${running}${held.length > 0 ? ` (${held.map((r) => `${String(r.state)} ${String(r.n)}`).join(", ")})` : ""}`);
  const incidents = await s.db.one("SELECT count(*) FILTER (WHERE state <> 'RESOLVED')::int AS open, count(*) FILTER (WHERE blocks_retry)::int AS holding FROM security.incidents");
  say(`incidents open: ${String(incidents?.open ?? 0)} · holding a retry: ${String(incidents?.holding ?? 0)}`);
  return 0;
}

const RUNTIME: Record<string, (s: Opened) => Promise<number>> = { status: runtimeStatus };

async function runtimeSecurity(s: Opened): Promise<number> {
  const command = RUNTIME[process.argv[3] ?? ""];
  if (command === undefined) throw new Refusal(`usage: governance.js runtime-security ${Object.keys(RUNTIME).join(" | ")}`, 1);
  return command(s);
}

async function budget(s: Opened): Promise<number> {
  const command = BUDGET[process.argv[3] ?? ""];
  if (command === undefined) throw new Refusal(`usage: governance.js budget ${Object.keys(BUDGET).join(" | ")}`, 1);
  return command(s);
}

async function owner(s: Opened): Promise<number> {
  const command = OWNER[process.argv[3] ?? ""];
  if (command === undefined) throw new Refusal(`usage: governance.js owner ${Object.keys(OWNER).join(" | ")}`, 1);
  return command(s);
}

const COMMANDS: Record<string, (s: Opened) => Promise<number>> = { status, "verify-audit": verifyAudit, "revoke-sessions": revokeSessions, owner, budget, "runtime-security": runtimeSecurity };

async function main(): Promise<number> {
  const command = COMMANDS[process.argv[2] ?? ""];
  if (command === undefined) throw new Refusal(`usage: governance.js ${Object.keys(COMMANDS).join(" | ")}`, 1);
  if (command === owner && OWNER[process.argv[3] ?? ""] === undefined) throw new Refusal(`usage: governance.js owner ${Object.keys(OWNER).join(" | ")}`, 1);
  if (command === budget && BUDGET[process.argv[3] ?? ""] === undefined) throw new Refusal(`usage: governance.js budget ${Object.keys(BUDGET).join(" | ")}`, 1);
  if (command === runtimeSecurity && RUNTIME[process.argv[3] ?? ""] === undefined) throw new Refusal(`usage: governance.js runtime-security ${Object.keys(RUNTIME).join(" | ")}`, 1);
  const s = await open();
  try {
    return await command(s);
  } finally {
    await s.db.close();
  }
}

main().then(
  (code) => process.exit(code),
  (err: unknown) => {
    process.stderr.write(`governance: ${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(err instanceof Refusal ? err.code : 1);
  },
);
