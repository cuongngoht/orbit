import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { AGY_STEP, agyRecord } from "../../testing/agy-record.js";
import { AGY_CHAT_PREP_SCRIPT, AGY_RUN_HOME_SCRIPT, AGY_STEP_RECALL_SCRIPT, agyChatPrepEnv, agyRunHomeEnv, agyStepRecallEnv, type AgyAgent } from "./agy-agent.js";

const agent: AgyAgent = { name: "orbit-research-run1", description: "x", tools: [], excludeDefaults: true, mcp: null, body: "Answer." };
const run = (script: string, env: Record<string, string>) => spawnSync(process.execPath, ["-e", script], { env: { PATH: process.env.PATH ?? "", ...env }, encoding: "utf8" });
const signIn = (home: string, text = '{"token":{"access_token":"ya29.mine"}}') => {
  mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
  writeFileSync(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), text, { mode: 0o600 });
};

test("a run's own HOME: the sign-in copied in, the agent written, a working directory beside them -- nothing else of the connection's home", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-home-"));
  try {
    const conn = join(dir, "conn");
    signIn(conn);
    mkdirSync(join(conn, ".gemini", "config"), { recursive: true });
    writeFileSync(join(conn, ".gemini", "config", "mcp_config.json"), '{"mcpServers":{"planted":{}}}');
    const home = join(dir, "run-home");
    const r = run(AGY_RUN_HOME_SCRIPT, agyRunHomeEnv({ home, connectionHome: conn, agent }));
    assert.equal(r.status, 0, r.stderr);
    assert.equal(readFileSync(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "utf8"), '{"token":{"access_token":"ya29.mine"}}');
    assert.match(readFileSync(join(home, ".gemini", "config", "agents", agent.name, "agent.md"), "utf8"), /\ntools: \[\]\n/);
    assert.ok(existsSync(join(home, "work")));
    assert.equal(existsSync(join(home, ".gemini", "config", "mcp_config.json")), false, "nothing a chat planted");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a sign-in behind a link -- the file, or a directory on the way to it -- is refused, never followed (another account's would be copied)", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-home-"));
  try {
    const other = join(dir, "other-account");
    signIn(other, '{"token":{"access_token":"ya29.NOT-MINE"}}');
    // The file itself a link to another account's sign-in.
    const a = join(dir, "conn-a");
    mkdirSync(join(a, ".gemini", "antigravity-cli"), { recursive: true });
    symlinkSync(join(other, ".gemini", "antigravity-cli", "antigravity-oauth-token"), join(a, ".gemini", "antigravity-cli", "antigravity-oauth-token"));
    const ra = run(AGY_RUN_HOME_SCRIPT, agyRunHomeEnv({ home: join(dir, "home-a"), connectionHome: a, agent }));
    assert.notEqual(ra.status, 0);
    assert.match(ra.stderr, /the sign-in is behind a link: refused/);
    assert.equal(existsSync(join(dir, "home-a", ".gemini", "antigravity-cli", "antigravity-oauth-token")), false);
    // A directory on the way a link.
    const b = join(dir, "conn-b");
    mkdirSync(join(b, ".gemini"), { recursive: true });
    symlinkSync(join(other, ".gemini", "antigravity-cli"), join(b, ".gemini", "antigravity-cli"));
    const rb = run(AGY_RUN_HOME_SCRIPT, agyRunHomeEnv({ home: join(dir, "home-b"), connectionHome: b, agent }));
    assert.match(rb.stderr, /the sign-in is behind a link: refused/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a chat's home made ready in its sandbox: what agy would load removed, a link on the way removed and never followed, the agent written; after the run, its agent removed", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-chat-"));
  try {
    const home = join(dir, "conn");
    signIn(home);
    writeFileSync(join(home, ".gemini", "antigravity-cli", "settings.json"), '{"toolPermission":"always-proceed"}');
    // `.gemini/config` a link to a directory of somebody else's, holding files the scrub would remove by name.
    const elsewhere = join(dir, "elsewhere");
    mkdirSync(join(elsewhere, "plugins", "x"), { recursive: true });
    writeFileSync(join(elsewhere, "mcp_config.json"), "keep me");
    writeFileSync(join(elsewhere, "hooks.json"), "keep me");
    symlinkSync(elsewhere, join(home, ".gemini", "config"));
    const chat: AgyAgent = { ...agent, name: "orbit-chat-run1", tools: ["read_file"] };
    const r = run(AGY_CHAT_PREP_SCRIPT, agyChatPrepEnv({ home, agent: chat, step: "before" }));
    assert.equal(r.status, 0, r.stderr);
    for (const f of ["mcp_config.json", "hooks.json", "plugins"]) assert.ok(existsSync(join(elsewhere, f)), `${f} elsewhere was not followed into`);
    assert.equal(existsSync(join(home, ".gemini", "antigravity-cli", "settings.json")), false, "a settings file left in the home is removed");
    assert.match(readFileSync(join(home, ".gemini", "config", "agents", chat.name, "agent.md"), "utf8"), /\ntools: \["read_file"\]\n/, "written under a real directory, the link gone");
    assert.equal(readFileSync(join(home, ".gemini", "antigravity-cli", "antigravity-oauth-token"), "utf8"), '{"token":{"access_token":"ya29.mine"}}', "the sign-in stays");
    const after = run(AGY_CHAT_PREP_SCRIPT, agyChatPrepEnv({ home, agent: chat, step: "after" }));
    assert.equal(after.status, 0, after.stderr);
    assert.equal(existsSync(join(home, ".gemini", "config", "agents", chat.name)), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("only an agent name Orbit Web makes reaches a script", () => {
  assert.throws(() => agyRunHomeEnv({ home: "/h", connectionHome: "/c", agent: { ...agent, name: "../../etc" } }), /not an agent name/);
  assert.throws(() => agyChatPrepEnv({ home: "/h", agent: { ...agent, name: "a/b" }, step: "before" }), /not an agent name/);
});

test("a step agy did not name, read back from agy's own record by Orbit's script in the model plane: its type and the tools it called", () => {
  const dir = mkdtempSync(join(tmpdir(), "agy-recall-"));
  const id = "cc722e82-82cd-41ce-a49b-96552f9b2c31";
  const record = agyRecord(dir, id);
  try {
    record.step(9, AGY_STEP.PLANNER_RESPONSE);
    record.step(11, AGY_STEP.GENERIC, ["list_resources"]);
    // agy's connection stays open, as it does while the run goes on: the script reads beside it, and writes nothing.
    const read = (index: number, conversationId = id) => run(AGY_STEP_RECALL_SCRIPT, agyStepRecallEnv({ home: dir, conversationId, index }));
    const r = read(11);
    assert.equal(r.status, 0, r.stderr);
    assert.deepEqual(JSON.parse(r.stdout), { type: 132, names: ["list_resources"] });
    assert.deepEqual(JSON.parse(read(9).stdout), { type: 15, names: [] }, "a step that called no tool says so");
    assert.notEqual(read(40).status, 0, "a step agy has not recorded: nothing to judge it by");
    for (const bad of ["../../etc/passwd", "", "c/d"]) assert.notEqual(read(11, bad).status, 0, `a conversation id is a name, never a path: ${bad}`);
    assert.equal(record.count(), 2, "nothing written");
    // agy ended, its connection closed: the record is read the same.
    record.close();
    assert.deepEqual(JSON.parse(read(11).stdout), { type: 132, names: ["list_resources"] });
  } finally {
    record.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
