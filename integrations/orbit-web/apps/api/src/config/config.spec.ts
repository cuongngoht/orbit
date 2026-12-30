import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { ConfigError, loadConfig as load } from "./config.js";

// Orbit Web keeps its records in PostgreSQL: every configuration names it.
const DATABASE = "postgres://orbit:secret@postgres:5432/orbit";
const loadConfig = (env: Readonly<Record<string, string | undefined>>) => load({ ORBIT_WEB_DATABASE_URL: DATABASE, ...env });

test("defaults: loopback only, port 3000, /data, the bundled plugin", () => {
  const c = loadConfig({});
  assert.equal(c.port, 3000);
  assert.equal(c.bind, "127.0.0.1");
  assert.equal(c.data.github, "/data/github");
  assert.equal(c.pluginDir, "/opt/orbit/plugin");
  assert.deepEqual(c.allowedHosts, ["localhost", "127.0.0.1", "::1"]);
  assert.equal(c.accessToken, null);
});

test("another host name is answered with Orbit's own accounts as the gate; an access token, when set, is a perimeter of 16 characters at least", () => {
  const open = loadConfig({ ORBIT_WEB_ALLOWED_HOSTS: "orbit.example.com" });
  assert.ok(open.allowedHosts.includes("orbit.example.com"));
  assert.equal(open.accessToken, null, "no token: the sign-in page asks for a username and a password alone");
  assert.throws(() => loadConfig({ ORBIT_WEB_ALLOWED_HOSTS: "orbit.example.com", ORBIT_WEB_ACCESS_TOKEN: "short" }), ConfigError);
  const c = loadConfig({ ORBIT_WEB_ALLOWED_HOSTS: "orbit.example.com", ORBIT_WEB_ACCESS_TOKEN: "a-long-enough-token-value" });
  assert.equal(c.accessToken, "a-long-enough-token-value");
  assert.throws(() => loadConfig({ ORBIT_WEB_ALLOWED_HOSTS: "orbit.example.com", ORBIT_WEB_TRIAL: "1" }), ConfigError, "the trial (a public login) still answers loopback names alone");
});

test("a budget cap is a positive number; paths are absolute", () => {
  assert.equal(loadConfig({ ORBIT_WEB_MAX_BUDGET_USD: "2.5" }).maxBudgetUsd, 2.5);
  assert.throws(() => loadConfig({ ORBIT_WEB_MAX_BUDGET_USD: "-1" }), ConfigError);
  assert.throws(() => loadConfig({ ORBIT_WEB_DATA_DIR: "relative/data" }), ConfigError);
});

test("research keeps its files in /data/research, within bounds a person may set and nothing else", () => {
  const c = loadConfig({});
  assert.equal(c.data.research, "/data/research");
  assert.deepEqual([c.research.maxUploadBytes, c.research.maxUrlBytes, c.research.urlImport, c.research.ingestConcurrency, c.research.contextChars], [25 * 1024 * 1024, 10 * 1024 * 1024, true, 2, 24_000]);
  const set = loadConfig({ ORBIT_WEB_RESEARCH_MAX_UPLOAD_MB: "50", ORBIT_WEB_RESEARCH_MAX_URL_MB: "5", ORBIT_WEB_RESEARCH_URL_IMPORT: "off", ORBIT_WEB_RESEARCH_INGEST_CONCURRENCY: "4", ORBIT_WEB_RESEARCH_CONTEXT_CHARS: "40000" });
  assert.deepEqual([set.research.maxUploadBytes, set.research.maxUrlBytes, set.research.urlImport, set.research.ingestConcurrency, set.research.contextChars], [50 * 1024 * 1024, 5 * 1024 * 1024, false, 4, 40_000]);
  for (const env of [{ ORBIT_WEB_RESEARCH_MAX_UPLOAD_MB: "0" }, { ORBIT_WEB_RESEARCH_MAX_UPLOAD_MB: "1e3" }, { ORBIT_WEB_RESEARCH_URL_IMPORT: "yes" }, { ORBIT_WEB_RESEARCH_INGEST_CONCURRENCY: "64" }, { ORBIT_WEB_RESEARCH_CONTEXT_CHARS: "12.5" }]) assert.throws(() => loadConfig(env), ConfigError, JSON.stringify(env));
});

test("the database is required, a postgres:// URL naming a database -- or a file holding one -- and never a fallback", () => {
  assert.throws(() => load({}), (err: unknown) => err instanceof ConfigError && /ORBIT_WEB_DATABASE_URL is required/.test(err.message));
  assert.throws(() => load({ ORBIT_WEB_DATABASE_URL: "sqlite:///data/app/orbit-web.db" }), /postgres:\/\/ URL/);
  assert.throws(() => load({ ORBIT_WEB_DATABASE_URL: "postgres://orbit@postgres:5432" }), /name a database/);
  assert.throws(() => load({ ORBIT_WEB_DATABASE_URL: "not a url" }), ConfigError);
  const c = loadConfig({});
  assert.equal(c.database.url, DATABASE);
  assert.equal(c.database.poolMax, 10);
  assert.equal(loadConfig({ ORBIT_WEB_DATABASE_POOL_MAX: "25" }).database.poolMax, 25);
  assert.throws(() => loadConfig({ ORBIT_WEB_DATABASE_POOL_MAX: "0" }), ConfigError);
  const dir = mkdtempSync(join(tmpdir(), "orbit-web-config-"));
  try {
    const file = join(dir, "database-url");
    writeFileSync(file, `${DATABASE}\n`);
    assert.equal(load({ ORBIT_WEB_DATABASE_URL_FILE: file }).database.url, DATABASE);
    assert.throws(() => load({ ORBIT_WEB_DATABASE_URL_FILE: file, ORBIT_WEB_DATABASE_URL: DATABASE }), /not both/);
    assert.throws(() => load({ ORBIT_WEB_DATABASE_URL_FILE: join(dir, "missing") }), /cannot be read/);
    assert.throws(() => load({ ORBIT_WEB_DATABASE_URL_FILE: "relative/file" }), /absolute path/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the secret box's key is 32 bytes in base64 -- set, or in a file -- the keys it replaced are listed one per line, and no message repeats what an operator typed", () => {
  assert.deepEqual(loadConfig({}).secrets, { key: null, previous: [] }, "none set: Orbit Web generates one");
  const key = randomBytes(32);
  assert.deepEqual(loadConfig({ ORBIT_WEB_SECRETS_KEY: key.toString("base64") }).secrets.key, key);
  assert.deepEqual(loadConfig({ ORBIT_WEB_SECRETS_KEY: key.toString("base64url") }).secrets.key, key);
  for (const typo of [`${key.toString("base64").slice(0, 40)}`, randomBytes(16).toString("base64"), randomBytes(33).toString("base64")]) {
    assert.throws(() => loadConfig({ ORBIT_WEB_SECRETS_KEY: typo }), (err: unknown) => err instanceof ConfigError && /ORBIT_WEB_SECRETS_KEY must hold 32 random bytes in base64/.test(err.message) && !err.message.includes(typo), typo);
  }
  const dir = mkdtempSync(join(tmpdir(), "orbit-web-secrets-"));
  try {
    const file = join(dir, "secrets-key");
    writeFileSync(file, `${key.toString("base64")}\n`);
    assert.deepEqual(loadConfig({ ORBIT_WEB_SECRETS_KEY_FILE: file }).secrets.key, key);
    assert.throws(() => loadConfig({ ORBIT_WEB_SECRETS_KEY_FILE: file, ORBIT_WEB_SECRETS_KEY: key.toString("base64") }), /Set ORBIT_WEB_SECRETS_KEY or ORBIT_WEB_SECRETS_KEY_FILE, not both/);
    assert.throws(() => loadConfig({ ORBIT_WEB_SECRETS_KEY_FILE: join(dir, "missing") }), /ORBIT_WEB_SECRETS_KEY_FILE names a file that cannot be read/);
    assert.throws(() => loadConfig({ ORBIT_WEB_SECRETS_KEY_FILE: "relative/key" }), /absolute path/);
    const halfKey = key.toString("base64").slice(0, 30);
    writeFileSync(file, halfKey);
    assert.throws(() => loadConfig({ ORBIT_WEB_SECRETS_KEY_FILE: file }), (err: unknown) => err instanceof ConfigError && /The file ORBIT_WEB_SECRETS_KEY_FILE names must hold/.test(err.message) && !err.message.includes(halfKey));

    const [older, oldest] = [randomBytes(32), randomBytes(32)];
    const previous = join(dir, "previous-keys");
    writeFileSync(previous, `# replaced 2026-12-03\n\n${older.toString("base64")}\r\n  ${oldest.toString("base64url")}  \n`);
    assert.deepEqual(loadConfig({ ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE: previous }).secrets, { key: null, previous: [older, oldest] });
    const typo = `${older.toString("base64").slice(0, 20)}!`;
    writeFileSync(previous, `# replaced\n\n${typo}\n`);
    assert.throws(() => loadConfig({ ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE: previous }), (err: unknown) => err instanceof ConfigError && /ORBIT_WEB_SECRETS_PREVIOUS_KEYS_FILE: line 3 is not a key/.test(err.message) && !err.message.includes(typo));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a browser session lasts a week and ends after a day idle unless a person sets otherwise, within bounds", () => {
  const c = loadConfig({});
  assert.deepEqual([c.session.lifetimeMs, c.session.idleMs], [7 * 24 * 3_600_000, 24 * 3_600_000]);
  const set = loadConfig({ ORBIT_WEB_SESSION_HOURS: "12", ORBIT_WEB_SESSION_IDLE_HOURS: "2" });
  assert.deepEqual([set.session.lifetimeMs, set.session.idleMs], [12 * 3_600_000, 2 * 3_600_000]);
  assert.throws(() => loadConfig({ ORBIT_WEB_SESSION_HOURS: "2", ORBIT_WEB_SESSION_IDLE_HOURS: "3" }), /not be longer/);
  assert.throws(() => loadConfig({ ORBIT_WEB_SESSION_HOURS: "0" }), ConfigError);
});

test("there is no governance directory: governance's records are in the database", () => {
  assert.equal("governance" in loadConfig({}).data, false);
});

test("the password hash's cost is production's, read from no variable; a connection's home and keys have rooms of their own", () => {
  const c = loadConfig({ ORBIT_WEB_KDF_N: "2", ORBIT_WEB_SCRYPT_N: "2" });
  assert.deepEqual([c.identity.kdf.N, c.identity.kdf.r, c.identity.kdf.p], [2 ** 17, 8, 1]);
  assert.equal(c.data.connections, "/data/connections");
  assert.equal("claude" in c.data, false, "no Claude sign-in of the installation's own");
  assert.equal(c.identity.trial, false);
});

test("a trial starts only where nobody else can reach it -- and says which condition failed", () => {
  const trial = (env: Record<string, string>) => () => loadConfig({ ORBIT_WEB_TRIAL: "1", ...env });
  assert.equal(trial({})().identity.trial, true, "loopback, no token, single, nothing public: a trial");
  assert.equal(loadConfig({ ORBIT_WEB_TRIAL: "0" }).identity.trial, false);
  assert.throws(() => loadConfig({ ORBIT_WEB_TRIAL: "yes" }), /ORBIT_WEB_TRIAL must be 1/);
  const refused: [Record<string, string>, RegExp][] = [
    [{ ORBIT_WEB_ALLOWED_HOSTS: "orbit.example.com", ORBIT_WEB_ACCESS_TOKEN: "a-long-and-random-access-token" }, /ORBIT_WEB_ALLOWED_HOSTS names orbit\.example\.com: a trial answers loopback host names only/],
    [{ ORBIT_WEB_ACCESS_TOKEN: "a-long-and-random-access-token" }, /ORBIT_WEB_ACCESS_TOKEN is set: a trial has no access token/],
    [{ ORBIT_WEB_DEPLOYMENT: "governed", ORBIT_WEB_RUNNER: "orbit-agent:7070", ORBIT_WEB_AGENT_NETWORKS: "172.30.0.0/24", ORBIT_WEB_AGENT_CONTROL_HOST: "orbit-web" }, /ORBIT_WEB_DEPLOYMENT is governed: a trial is the single deployment only/],
    [{ ORBIT_WEB_PUBLIC_ORIGIN: "https://orbit.example.com" }, /ORBIT_WEB_PUBLIC_ORIGIN is set: a trial has no public origin/],
    [{ ORBIT_WEB_COOKIE_SECURE: "1" }, /ORBIT_WEB_COOKIE_SECURE is set/],
  ];
  for (const [env, why] of refused) {
    assert.throws(trial(env), (err: unknown) => err instanceof ConfigError && why.test(err.message) && /ORBIT_WEB_TRIAL=1 refused/.test(err.message), JSON.stringify(env));
  }
  assert.equal(trial({ ORBIT_WEB_ALLOWED_HOSTS: "localhost,127.0.0.1" })().identity.trial, true, "naming loopback names again widens nothing");
});

test("a standing setup code is the operator's: off unless set, held to a printed code's length, kept as typed", () => {
  assert.equal(loadConfig({}).identity.setupCode, null);
  assert.equal(loadConfig({ ORBIT_WEB_SETUP_CODE: "" }).identity.setupCode, null, "an empty variable is no code");
  assert.equal(loadConfig({ ORBIT_WEB_SETUP_CODE: "  ORBIT-TEST-SETUP-2026 " }).identity.setupCode, "ORBIT-TEST-SETUP-2026");
  assert.throws(() => loadConfig({ ORBIT_WEB_SETUP_CODE: "short" }), ConfigError);
  assert.throws(() => loadConfig({ ORBIT_WEB_SETUP_CODE: "x".repeat(65) }), ConfigError);
});

test("the Enterprise API is on unless an operator turns it off -- never in a trial -- and its rates are bounded", () => {
  assert.deepEqual(loadConfig({}).enterpriseApi, { enabled: true, perKeyPerMinute: 120, perAccountPerMinute: 600, failuresPerMinute: 30, hooksPerSourcePerMinute: 300 });
  assert.equal(loadConfig({ ORBIT_WEB_ENTERPRISE_API: "0" }).enterpriseApi.enabled, false);
  assert.equal(loadConfig({ ORBIT_WEB_ENTERPRISE_API: "1" }).enterpriseApi.enabled, true);
  assert.equal(loadConfig({ ORBIT_WEB_TRIAL: "1" }).enterpriseApi.enabled, false, "a trial's login is public: no external system calls it");
  assert.equal(loadConfig({ ORBIT_WEB_TRIAL: "1", ORBIT_WEB_ENTERPRISE_API: "1" }).enterpriseApi.enabled, false);
  assert.throws(() => loadConfig({ ORBIT_WEB_ENTERPRISE_API: "yes" }), /ORBIT_WEB_ENTERPRISE_API must be 1/);
  const set = loadConfig({ ORBIT_WEB_API_RATE_PER_KEY: "30", ORBIT_WEB_API_RATE_PER_ACCOUNT: "90", ORBIT_WEB_API_FAILURES_PER_MINUTE: "5", ORBIT_WEB_HOOK_RATE_PER_SOURCE: "12" }).enterpriseApi;
  assert.deepEqual([set.perKeyPerMinute, set.perAccountPerMinute, set.failuresPerMinute, set.hooksPerSourcePerMinute], [30, 90, 5, 12]);
  for (const name of ["ORBIT_WEB_API_RATE_PER_KEY", "ORBIT_WEB_API_RATE_PER_ACCOUNT", "ORBIT_WEB_API_FAILURES_PER_MINUTE", "ORBIT_WEB_HOOK_RATE_PER_SOURCE"]) {
    assert.throws(() => loadConfig({ [name]: "0" }), ConfigError, name);
    assert.throws(() => loadConfig({ [name]: "many" }), ConfigError, name);
  }
});

test("the public origin is an origin alone, https -- http on a loopback name only -- and a host this Orbit Web answers to", () => {
  assert.equal(loadConfig({}).publicOrigin, null, "none unless set: no mailbox can be connected");
  const hosts = { ORBIT_WEB_ALLOWED_HOSTS: "orbit.example.com" };
  assert.equal(loadConfig({ ...hosts, ORBIT_WEB_PUBLIC_ORIGIN: "https://orbit.example.com" }).publicOrigin, "https://orbit.example.com");
  assert.equal(loadConfig({ ...hosts, ORBIT_WEB_PUBLIC_ORIGIN: "https://Orbit.Example.com:8443/" }).publicOrigin, "https://orbit.example.com:8443");
  assert.equal(loadConfig({ ORBIT_WEB_PUBLIC_ORIGIN: "http://localhost:3000" }).publicOrigin, "http://localhost:3000");
  assert.equal(loadConfig({ ORBIT_WEB_PUBLIC_ORIGIN: "http://[::1]:3000" }).publicOrigin, "http://[::1]:3000");
  for (const [origin, why] of [
    ["http://orbit.example.com", /must be https/],
    ["ftp://orbit.example.com", /must be https/],
    ["https://orbit.example.com/orbit", /an origin alone/],
    ["https://orbit.example.com/?next=x", /an origin alone/],
    ["https://orbit.example.com#x", /an origin alone/],
    ["https://admin@orbit.example.com", /an origin alone/],
    ["https://other.example.com", /does not answer to: add it to ORBIT_WEB_ALLOWED_HOSTS/],
    ["orbit.example.com", /must be an origin such as/],
  ] as const) {
    assert.throws(() => loadConfig({ ...hosts, ORBIT_WEB_PUBLIC_ORIGIN: origin }), (err: Error) => err instanceof ConfigError && why.test(err.message), origin);
  }
});

test("a mailbox provider is registered by both its client id and its secret -- or a file holding it -- and needs the public origin", () => {
  const origin = { ORBIT_WEB_PUBLIC_ORIGIN: "http://localhost:3000" };
  assert.deepEqual(loadConfig(origin).email, { microsoft: null, google: null });
  const ms = { ORBIT_WEB_EMAIL_MICROSOFT_CLIENT_ID: "11111111-2222-3333-4444-555555555555", ORBIT_WEB_EMAIL_MICROSOFT_CLIENT_SECRET: "a~secret.value_1" };
  assert.deepEqual(loadConfig({ ...origin, ...ms }).email.microsoft, { clientId: ms.ORBIT_WEB_EMAIL_MICROSOFT_CLIENT_ID, clientSecret: "a~secret.value_1", tenant: "common" });
  assert.equal(loadConfig({ ...origin, ...ms, ORBIT_WEB_EMAIL_MICROSOFT_TENANT: "organizations" }).email.microsoft?.tenant, "organizations");
  assert.equal(loadConfig({ ...origin, ...ms, ORBIT_WEB_EMAIL_MICROSOFT_TENANT: "contoso.onmicrosoft.com" }).email.microsoft?.tenant, "contoso.onmicrosoft.com");
  assert.throws(() => loadConfig({ ...origin, ...ms, ORBIT_WEB_EMAIL_MICROSOFT_TENANT: "common/../x" }), /ORBIT_WEB_EMAIL_MICROSOFT_TENANT must be/);
  const dir = mkdtempSync(join(tmpdir(), "orbit-email-config-"));
  try {
    const file = join(dir, "google-secret");
    writeFileSync(file, "GOCSPX-file-held-secret\n");
    const google = loadConfig({ ...origin, ORBIT_WEB_EMAIL_GOOGLE_CLIENT_ID: "123-abc.apps.googleusercontent.com", ORBIT_WEB_EMAIL_GOOGLE_CLIENT_SECRET_FILE: file }).email.google;
    assert.deepEqual(google, { clientId: "123-abc.apps.googleusercontent.com", clientSecret: "GOCSPX-file-held-secret" });
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
  assert.throws(() => loadConfig({ ...origin, ORBIT_WEB_EMAIL_GOOGLE_CLIENT_ID: "123-abc.apps.googleusercontent.com" }), /Set both ORBIT_WEB_EMAIL_GOOGLE_CLIENT_ID and ORBIT_WEB_EMAIL_GOOGLE_CLIENT_SECRET/);
  assert.throws(() => loadConfig({ ...origin, ORBIT_WEB_EMAIL_GOOGLE_CLIENT_SECRET: "only-a-secret" }), /Set both/);
  assert.throws(() => loadConfig({ ...origin, ORBIT_WEB_EMAIL_GOOGLE_CLIENT_ID: "bad id", ORBIT_WEB_EMAIL_GOOGLE_CLIENT_SECRET: "s3cret-value" }), /must be the client id/);
  // No message repeats the secret an operator typed.
  assert.throws(
    () => loadConfig({ ...origin, ORBIT_WEB_EMAIL_GOOGLE_CLIENT_ID: "123-abc.apps.googleusercontent.com", ORBIT_WEB_EMAIL_GOOGLE_CLIENT_SECRET: "has a space" }),
    (err: Error) => /must be the client secret/.test(err.message) && !err.message.includes("has a space"),
  );
  assert.throws(() => loadConfig(ms), /set ORBIT_WEB_PUBLIC_ORIGIN/, "a provider sends a person back to the public origin");
});

test("a delivery reaches inside the installation's network only where an operator listed the range, as IPv4 CIDR", () => {
  assert.deepEqual(loadConfig({}).delivery, { privateAllow: [] }, "none unless set: no destination may be internal");
  assert.deepEqual(loadConfig({ ORBIT_WEB_DELIVERY_PRIVATE_ALLOW: " 10.20.0.0/16, 192.168.5.0/24 " }).delivery.privateAllow, ["10.20.0.0/16", "192.168.5.0/24"]);
  for (const bad of ["10.0.0.0", "10.0.0.0/33", "fd00::/8", "intranet.example.com", "300.1.1.1/8"]) {
    assert.throws(() => loadConfig({ ORBIT_WEB_DELIVERY_PRIVATE_ALLOW: bad }), (err: Error) => err instanceof ConfigError && /ORBIT_WEB_DELIVERY_PRIVATE_ALLOW must be IPv4 CIDR ranges/.test(err.message), bad);
  }
});

test("the Factory opens no pull request by itself unless the operator turned that on: a setting nobody made is no permission", () => {
  assert.deepEqual(loadConfig({}).factory, { autoApproveShippedPlugin: true, fullOrbitPluginAccess: true, automaticPullRequests: false });
  assert.equal(loadConfig({ ORBIT_WEB_FACTORY_AUTO_PR: "" }).factory.automaticPullRequests, false, "what a compose file passes on where nothing was written");
  assert.equal(loadConfig({ ORBIT_WEB_FACTORY_AUTO_PR: "1" }).factory.automaticPullRequests, true);
  assert.equal(loadConfig({ ORBIT_WEB_FACTORY_AUTO_PR: "true" }).factory.automaticPullRequests, true);
  assert.equal(loadConfig({ ORBIT_WEB_FACTORY_AUTO_PR: "0" }).factory.automaticPullRequests, false);
  assert.throws(() => loadConfig({ ORBIT_WEB_FACTORY_AUTO_PR: "yes" }), /ORBIT_WEB_FACTORY_AUTO_PR must be 1 \(on\) or 0 \(off, the default\)/);
  assert.throws(() => loadConfig({ ORBIT_WEB_FACTORY_FULL_PLUGIN: "yes" }), /ORBIT_WEB_FACTORY_FULL_PLUGIN must be 1 \(on, the default\) or 0/);
  assert.equal(loadConfig({ ORBIT_WEB_FACTORY_FULL_PLUGIN: "0" }).factory.fullOrbitPluginAccess, false);
});
