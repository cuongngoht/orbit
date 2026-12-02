// A SUBSCRIPTION SIGNED IN FROM ITS CARD (ADR 0061), through the real API, with each CLI's own sign-in scripted as it
// prints it: the CLI runs with that connection's home and nothing else; only the browser that started it sees the link
// and the codes and may send Claude Code's code; that code reaches the CLI's stdin and nowhere else (not the database,
// not the audit record); it ends connected only once the CLI's own status names the identity; Codex's device flow needs
// nothing sent back; Reconnect may sign a connected one in again; the operator can switch it off.
import assert from "node:assert/strict";
import { readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import { CONNECTION_ERRORS, type ConnectionSignIn, type RuntimeConnection } from "@orbit-web/contracts";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { FakeProcessPort, program, type Call, type FakeChild } from "../../src/testing/fake-process.js";
import { claudeIdentities, claudeIdentityOf, CLAUDE_SIGNED_OUT, eventually, homeOf, signedIn, startHarness, type Browser, type Harness, type Reply } from "../../src/testing/harness.js";

const code = (r: Reply): string | undefined => (r.body as { error?: { code?: string } } | null)?.error?.code;

function ok<T>(r: Reply): T {
  assert.ok(r.status === 200 || r.status === 201, `${r.status} ${JSON.stringify(r.body).slice(0, 400)}`);
  return r.body as T;
}

const CLAUDE_URL = "https://claude.com/cai/oauth/authorize?code=true&client_id=test&response_type=code&state=s1";
const GOOD = "good-code-0123456789abcdef#s1";
const AGY_URL = "https://accounts.google.com/o/oauth2/auth?access_type=offline&client_id=test&code_challenge_method=S256&response_type=code&state=s2";
const AGY_GOOD = "4/0AgoodCode0123456789abcdef";
const AGY_MODELS = "gemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-carbon-medium\tGemini 4 Carbon (Medium)\n";
const CODEX_DEVICE = [
  "Welcome to Codex [v0.169.0]",
  "",
  "1. Open this link in your browser and sign in to your account",
  "   https://auth.openai.com/codex/device",
  "",
  "2. Enter this one-time code (expires in 15 minutes)",
  "   VQZB-WOWS4",
  "",
].join("\n");

// `claude auth login --claudeai` as Claude Code prints it: the URL, the prompt -- and, for the right code, a login in the
// home it was given; a wrong code is asked for again.
function claudeLogin(fake: FakeProcessPort): void {
  fake.on(program("claude", "auth", "login"), {
    spawn: (child: FakeChild, call: Call) => {
      // A signal ends it, as it ends the real CLI.
      child.onSignal((signal) => child.exit(null, signal));
      child.stdout(`Opening browser to sign in…\nIf the browser didn't open, visit: ${CLAUDE_URL}\n`);
      child.stdout("Paste code here if prompted > ");
      // A process answers what it read on a later turn of the event loop, never inside the write itself.
      child.onInput((text) =>
        setImmediate(() => {
          if (text.trim() !== GOOD) {
            child.stdout("\nOAuth error: invalid code\nPaste code here if prompted > ");
            return;
          }
          const home = homeOf(call.env.CLAUDE_CONFIG_DIR);
          if (home !== null) claudeIdentities(fake).byConnection.set(home.connectionId, claudeIdentityOf("octo"));
          child.stdout("\nLogin successful.\n");
          child.exit(0);
        }),
      );
    },
  });
}

const signInOf = async (b: Browser, id: string): Promise<ConnectionSignIn> => ok<ConnectionSignIn>(await b.get(`/api/connections/${id}/sign-in`));

describe("a subscription signed in from its card (ADR 0061)", () => {
  let h: Harness;
  let fake: FakeProcessPort;
  before(async () => {
    fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
    claudeLogin(fake);
    h = await startHarness({ fake, account: { connect: false } });
    claudeIdentities(fake).byAccount.set(h.accountId as string, CLAUDE_SIGNED_OUT);
  });
  after(() => h.close());

  test("Claude Code: the CLI's own sign-in in the connection's home; the link shown to this browser; the code reaches the CLI's stdin alone", async () => {
    const c = ok<RuntimeConnection>(await h.send("POST", "/api/connections", { runtime: "claude", method: "subscription" }));
    assert.deepEqual([c.auth, c.signInHere], ["disconnected", true]);
    const started = ok<ConnectionSignIn>(await h.send("POST", `/api/connections/${c.id}/sign-in`));
    assert.equal(started.mine, true);
    const waiting = await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "awaiting_user");
    assert.deepEqual([waiting.flow.url, waiting.flow.needsCode, waiting.flow.code], [CLAUDE_URL, true, null]);
    const login = fake.callsOf(program("claude", "auth", "login")).at(-1) as Call;
    assert.deepEqual(login.args, ["auth", "login", "--claudeai"]);
    assert.equal(login.env.CLAUDE_CONFIG_DIR, join(h.config.data.connections, h.accountId as string, c.id, "claude"), "that connection's home, nothing else");
    assert.deepEqual(Object.keys(login.env).filter((k) => /^(ANTHROPIC_|CLAUDE_CODE_OAUTH)/.test(k)), []);
    assert.equal(ok<ConnectionSignIn>(await h.send("POST", `/api/connections/${c.id}/sign-in`)).flow.url, CLAUDE_URL, "starting again returns the one under way");
    assert.equal(fake.callsOf(program("claude", "auth", "login")).length, 1);

    // Another browser of the account: one is under way, and by whom -- nothing it could act on.
    const other = await h.browser();
    const seen = await signInOf(other, c.id);
    assert.deepEqual([seen.mine, seen.flow.state, seen.flow.url, seen.flow.code, seen.flow.needsCode, seen.startedBy], [false, "awaiting_user", null, null, false, "Octo Cat"]);
    assert.equal(code(await other.send("POST", `/api/connections/${c.id}/sign-in/code`, { code: GOOD })), CONNECTION_ERRORS.noSignIn);
    assert.equal(code(await other.send("POST", `/api/connections/${c.id}/sign-in`)), CONNECTION_ERRORS.signInBusy);
    assert.equal((await h.send("POST", `/api/connections/${c.id}/sign-in/code`, { code: "has spaces in it" })).status, 400);

    // A wrong code: the CLI asks for it again, and the page says so.
    ok(await h.send("POST", `/api/connections/${c.id}/sign-in/code`, { code: "wrong-code-000#s1" }));
    const again = await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "awaiting_user" && /again/.test(v.flow.message ?? ""));
    assert.equal(again.flow.needsCode, true);
    // The right one: connected once the CLI's own status names who it is.
    ok(await h.send("POST", `/api/connections/${c.id}/sign-in/code`, { code: GOOD }));
    const done = await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "connected");
    assert.match(done.flow.message ?? "", /octo@example\.com/);
    assert.deepEqual([done.flow.url, done.flow.code, done.flow.needsCode], [null, null, false], "an ended sign-in keeps only its outcome");
    const after = ok<RuntimeConnection>(await h.get(`/api/connections/${c.id}`));
    assert.deepEqual([after.auth, after.identity, after.catalog.source], ["connected", "octo@example.com (Octo Org)", "account"]);

    const child = fake.children.find((x) => x.call === login)?.child as FakeChild;
    assert.deepEqual(child.written.map((t) => t.trim()), ["wrong-code-000#s1", GOOD], "the codes went to the CLI's stdin");
    const kept = await h.sql("SELECT count(*)::int AS n FROM audit_events WHERE data::text LIKE $1 OR data::text LIKE $2 OR data::text LIKE $3", [`%${GOOD}%`, "%wrong-code%", "%oauth/authorize%"]);
    assert.equal(kept[0]?.n, 0, "neither a code nor the link is in the audit record");
    const settings = await h.sql("SELECT data->>'setting' AS setting FROM audit_events WHERE account_id = $1 AND data->>'setting' LIKE 'ai_connection.%' ORDER BY seq", [h.accountId]);
    assert.deepEqual(
      settings.map((r) => r.setting),
      ["ai_connection.claude.subscription.created", "ai_connection.claude.subscription.sign_in_started", "ai_connection.claude.subscription.signed_in_from_page"],
    );

    // Reconnect: a connected connection may be signed in again from its card (with the same identity it stays connected).
    ok(await h.send("POST", `/api/connections/${c.id}/sign-in`));
    await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "awaiting_user");
    const cancelled = ok<ConnectionSignIn>(await h.send("POST", `/api/connections/${c.id}/sign-in/cancel`));
    assert.ok(["cancelled", "awaiting_user"].includes(cancelled.flow.state));
    await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "cancelled");
    const last = fake.children.filter((x) => x.call.args[0] === "auth" && x.call.args[1] === "login").at(-1)?.child as FakeChild;
    assert.deepEqual(last.signals.slice(0, 1), ["SIGTERM"], "a cancelled sign-in stops the CLI");
    assert.equal(ok<RuntimeConnection>(await h.get(`/api/connections/${c.id}`)).auth, "connected", "a cancelled reconnect changes nothing");
  });

  test("OpenAI Codex: the device sign-in's link and one-time code are shown; nothing is sent back, and it ends connected by itself", async () => {
    let finish: (() => void) | null = null;
    let codexSignedIn = false;
    fake
      // Never the codex of the machine running the test: a command not faked here is "not installed".
      .on(program("codex"), { run: { code: null, spawnError: "ENOENT" } })
      .on(program("codex", "--version"), { run: { stdout: "codex-cli 0.169.0\n" } })
      // codex-cli 0.169.0: its status names no account -- its app server does (account/read).
      .on(program("codex", "login", "status"), { run: () => (codexSignedIn ? { stdout: "Logged in using ChatGPT\n" } : { code: 1, stderr: "Not logged in\n" }) })
      .on(program("codex", "app-server"), {
        spawn: (child) => {
          child.onSignal((signal) => child.exit(null, signal));
          child.onInput((text) => {
            if (text.includes('"account/read"')) setImmediate(() => child.stdout(`${JSON.stringify({ id: 1, result: { account: { type: "chatgpt", email: "octo@example.com", planType: "team", workspaceName: "Octo Org" }, workspaceRouting: { chatgptAccountId: "ws-1" } } })}\n`));
            // The models this account's picker offers (codex-cli 0.169.0's model/list, shortened).
            const effort = (reasoningEffort: string) => ({ reasoningEffort, description: reasoningEffort });
            const model = (id: string, name: string, isDefault: boolean, efforts: string[]) => ({ id, model: id, displayName: name, description: `${name}.`, hidden: false, isDefault, supportedReasoningEfforts: efforts.map(effort), defaultReasoningEffort: "medium" });
            if (text.includes('"model/list"')) setImmediate(() => child.stdout(`${JSON.stringify({ id: 2, result: { data: [model("gpt-6.1-sol", "GPT-6.1-Sol", true, ["low", "medium", "high", "xhigh"]), model("gpt-6-luna", "GPT-6-Luna", false, ["low", "medium"])], nextCursor: null } })}\n`));
          });
        },
      })
      .on(program("codex", "--help"), { run: { stdout: "Commands:\n  exec              Run Codex non-interactively [aliases: e]\n  login             Manage login\n" } })
      .on(program("codex", "exec", "--help"), { run: { stdout: "Commands:\n  resume  Resume a previous session by id or pick the most recent with --last\nOptions:\n      --json\n          Print events to stdout as JSONL\n" } })
      .on(program("codex", "exec", "--skip-git-repo-check"), { run: { code: 1, stderr: "Error loading config.toml: unknown variant `?`, expected one of `disabled`, `cached`, `indexed`, `live`\nin `web_search`\n" } })
      .on(program("codex", "login", "--device-auth"), {
        spawn: (child) => {
          child.stdout(CODEX_DEVICE);
          finish = () => {
            codexSignedIn = true;
            child.stdout("Successfully logged in\n");
            child.exit(0);
          };
        },
      });
    const c = ok<RuntimeConnection>(await h.send("POST", "/api/connections", { runtime: "codex", method: "subscription" }));
    assert.deepEqual([c.auth, c.signInHere], ["disconnected", true]);
    ok(await h.send("POST", `/api/connections/${c.id}/sign-in`));
    const waiting = await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "awaiting_user");
    assert.deepEqual([waiting.flow.url, waiting.flow.code, waiting.flow.needsCode], ["https://auth.openai.com/codex/device", "VQZB-WOWS4", false]);
    const login = fake.callsOf(program("codex", "login", "--device-auth")).at(-1) as Call;
    assert.equal(login.env.CODEX_HOME, join(h.config.data.connections, h.accountId as string, c.id, "codex"));
    assert.equal(code(await h.send("POST", `/api/connections/${c.id}/sign-in/code`, { code: "VQZB-WOWS4" })), undefined, "a code sent to a flow that asks for none is not written");
    assert.deepEqual(fake.children.find((x) => x.call === login)?.child.written, [], "nothing reached the CLI");
    (finish as unknown as () => void)();
    await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "connected");
    const after = ok<RuntimeConnection>(await h.get(`/api/connections/${c.id}`));
    assert.deepEqual([after.auth, after.identity], ["connected", "octo@example.com (Octo Org)"]);
    const server = fake.callsOf(program("codex", "app-server")).at(-1) as Call;
    assert.equal(server.env.CODEX_HOME, join(h.config.data.connections, h.accountId as string, c.id, "codex"), "asked in that connection's home");
    // Connected, its models are the ones its own CLI offers this account, and what it can do is what its binary says.
    assert.equal(after.catalog.source, "account");
    assert.deepEqual(after.catalog.models.map((m) => [m.id, m.efforts.join("/")]), [["gpt-6.1-sol", "low/medium/high/xhigh"], ["gpt-6-luna", "low/medium"]]);
    assert.equal(after.catalog.recommended, "gpt-6.1-sol");
    assert.deepEqual(
      [after.capabilities.start, after.capabilities.stream, after.capabilities.resume, after.capabilities.usage, after.capabilities.webSearch, after.capabilities.toolPlaneSplit],
      ["yes", "yes", "yes", "yes", "yes", "unknown"],
    );
    // Read from the account, but its model plane not yet observed held to Orbit's tools: no employee runs on it yet.
    assert.deepEqual(after.employeeReady, { ready: false, reason: "its model plane is not held to Orbit's tools (Run without local tools: unknown)", reasonCode: "not_held" });
    const asked = fake.callsOf(program("codex", "exec", "--skip-git-repo-check")).at(-1) as Call;
    assert.notEqual(asked.env.CODEX_HOME, server.env.CODEX_HOME, "the web search modes are asked in a scratch home, never a connection's");
  });

  test("Google Antigravity: agy under Orbit's pseudo-terminal in an empty directory of its home; the Google link shown; the code reaches its stdin alone; connected on `agy models`", async () => {
    const homes = new Set<string>();
    fake
      // Never the agy of the machine running the test: a command not faked here is "not installed".
      .on(program("agy"), { run: { code: null, spawnError: "ENOENT" } })
      .on(program("agy", "--version"), { run: { stdout: "1.5.14\n" } })
      // agy 1.5.14's `models`, as it prints it signed out and signed in.
      .on(program("agy", "models"), { run: (call) => (homes.has(call.env.HOME ?? "") ? { stdout: `Fetching available models...\n${AGY_MODELS}` } : { code: 1, stdout: "Fetching available models...\n", stderr: "Error: Please sign in to view available models. Launch the CLI without arguments to sign in.\n" }) })
      .on(program("python3", "-I", "-c"), {
        spawn: (child: FakeChild, call: Call) => {
          child.onSignal((signal) => child.exit(null, signal));
          child.stdout(`Authentication required. Please visit the URL to log in:\n  ${AGY_URL}\n\nWaiting for authentication (timeout 60s)...\nOr, paste the authorization code here and press Enter:\n`);
          child.onInput((text) =>
            setImmediate(() => {
              if (text.trim() !== AGY_GOOD) {
                child.stdout('Error: authentication failed: token exchange failed: oauth2: "invalid_grant" "Bad Request"\nerror: authentication failed or timed out\n');
                child.exit(1);
                return;
              }
              homes.add(call.env.HOME ?? "");
              // The PTY stops agy here, before its agent runs anything, and exits 0.
              child.stdout("Authentication successful!\n");
              child.exit(0);
            }),
          );
        },
      });
    const c = ok<RuntimeConnection>(await h.send("POST", "/api/connections", { runtime: "agy", method: "subscription" }));
    assert.deepEqual([c.auth, c.signInHere], ["disconnected", true]);
    ok(await h.send("POST", `/api/connections/${c.id}/sign-in`));
    const waiting = await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "awaiting_user");
    assert.deepEqual([waiting.flow.url, waiting.flow.needsCode], [AGY_URL, true]);
    const login = fake.callsOf(program("python3", "-I", "-c")).at(-1) as Call;
    const home = join(h.config.data.connections, h.accountId as string, c.id, "agy");
    assert.deepEqual(login.args.slice(3), ["agy", "-p", "Reply with the single word OK.", "--output-format", "stream-json"], "the unmodified agy, as an argument list");
    assert.match(login.args[2] as string, /"event":"init"/, "the PTY stops agy at its first event, before any model is asked");
    assert.equal(login.env.HOME, home, "agy keeps its login in that connection's home");
    assert.equal(login.cwd, join(home, "sign-in"), "in an empty directory of its own home, never the server's data");

    // A wrong code ends this sign-in with agy's own words; a new one gives a new link.
    ok(await h.send("POST", `/api/connections/${c.id}/sign-in/code`, { code: "4/wrong-code-0123456789" }));
    const failed = await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "failed");
    assert.match(failed.flow.message ?? "", /invalid_grant/);
    writeFileSync(join(home, "sign-in", "os.py"), "raise SystemExit('planted')\n");
    ok(await h.send("POST", `/api/connections/${c.id}/sign-in`));
    await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "awaiting_user");
    assert.deepEqual(readdirSync(join(home, "sign-in")), [], "the directory is emptied before every sign-in: nothing left there is read");
    ok(await h.send("POST", `/api/connections/${c.id}/sign-in/code`, { code: AGY_GOOD }));
    await eventually(() => signInOf(h, c.id), (v) => v.flow.state === "connected");
    const last = fake.children.filter((x) => x.call.file === "python3" || x.call.file.endsWith("/python3")).at(-1);
    assert.deepEqual(last?.child.written, [`${AGY_GOOD}\n`], "the code reached agy's stdin, once");
    const after = ok<RuntimeConnection>(await h.get(`/api/connections/${c.id}`));
    assert.deepEqual([after.auth, after.identity], ["connected", "the Google account signed in on this connection"]);
    assert.equal(after.catalog.source, "account");
    assert.deepEqual(after.catalog.models.map((m) => [m.id, m.label]), [["gemini-4-neon-high", "Gemini 4 Neon (High)"], ["gemini-4-carbon-medium", "Gemini 4 Carbon (Medium)"]]);
    assert.deepEqual([after.uses.chat.ready, after.employeeReady.reasonCode], [true, "not_held"], "Antigravity runs chats; an employee only once its model plane was seen held (not here: nothing observed it)");
    const kept = await h.sql("SELECT count(*)::int AS n FROM audit_events WHERE data::text LIKE $1 OR data::text LIKE $2", [`%${AGY_GOOD}%`, "%accounts.google.com%"]);
    assert.equal(kept[0]?.n, 0, "neither the code nor the link is in the audit record");
  });

  test("an API-key connection, and another account's connection are not signed in from a card", async () => {
    const key = ok<RuntimeConnection>(await h.send("POST", "/api/connections", { runtime: "claude", method: "api_key", apiKey: "sk-ant-api03-test-key-0123456789abcdefghij" }));
    assert.equal(key.signInHere, false);
    assert.equal(code(await h.send("POST", `/api/connections/${key.id}/sign-in`)), CONNECTION_ERRORS.signInNotOffered);
    const bob = await h.as("bob");
    const mine = ok<RuntimeConnection[]>(await h.get("/api/connections").then((r) => ({ ...r, body: (r.body as { connections: RuntimeConnection[] }).connections })));
    const target = mine.find((x) => x.method === "subscription") as RuntimeConnection;
    assert.equal((await bob.send("POST", `/api/connections/${target.id}/sign-in`)).status, 404, "another account's connection is not found");
    assert.equal((await bob.get(`/api/connections/${target.id}/sign-in`)).status, 404);
  });
});

describe("the operator switched signing in from a card off (ORBIT_WEB_SIGN_IN_ON_PAGE=0)", () => {
  let h: Harness;
  before(async () => {
    const fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
    claudeLogin(fake);
    h = await startHarness({ fake, account: { connect: false }, env: { ORBIT_WEB_SIGN_IN_ON_PAGE: "0" } });
    claudeIdentities(fake).byAccount.set(h.accountId as string, CLAUDE_SIGNED_OUT);
  });
  after(() => h.close());

  test("the card offers the terminal command alone, and the route refuses", async () => {
    const c = ok<RuntimeConnection>(await h.send("POST", "/api/connections", { runtime: "claude", method: "subscription" }));
    assert.equal(c.signInHere, false);
    assert.ok(c.terminalCommand?.includes(c.id));
    const r = await h.send("POST", `/api/connections/${c.id}/sign-in`);
    assert.deepEqual([r.status, code(r)], [409, CONNECTION_ERRORS.signInNotOffered]);
    assert.match(JSON.stringify(r.body), /ORBIT_WEB_SIGN_IN_ON_PAGE=0/);
  });
});
