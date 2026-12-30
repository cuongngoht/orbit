// Mocked-process integration of a whole chat: a real workspace (git runs for real on a generated repository, Orbit's
// own CLIs seat and read it for real), with Claude Code scripted: it streams what a real run streams and really edits
// the file. This proves Orbit Web's plumbing -- the real Claude CLI is exercised only by the acceptance run.
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { ChangesReport, FileDiff, OrbitPanel, SessionDetail, SessionSummary } from "@orbit-web/contracts";
import { FakeProcessPort, program, type Call, type FakeChild } from "../../src/testing/fake-process.js";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { RunGovernanceService } from "../../src/modules/governance/run-governance.service.js";
import { AUTO_MODE_DEFAULTS, claudeRun, eventually, REPOSITORY, signedIn, startHarness, type Harness, type Reply } from "../../src/testing/harness.js";

const after1 = (args: string[], flag: string): string | null => (args.includes(flag) ? (args[args.indexOf(flag) + 1] ?? null) : null);

// What a real run streams (shapes from Claude Code 2.1.x), while the Edit really changes the file.
function fixingRun(c: FakeChild, call: Call): void {
  c.onInputClosed(() => {
    const sid = after1(call.args, "--session-id") ?? after1(call.args, "--resume");
    c.line({ type: "system", subtype: "hook_started", hook_name: "SessionStart" });
    c.line({ type: "system", subtype: "init", cwd: call.cwd, session_id: sid, model: "claude-sonnet-5-5", permissionMode: "dontAsk", claude_code_version: "2.1.328", plugins: [{ name: "orbit", path: "/opt/orbit/plugin", source: "orbit@inline", version: "0.6.0" }] });
    c.line({ type: "stream_event", event: { type: "message_start", message: { id: "msg_a" } }, parent_tool_use_id: null });
    c.line({ type: "stream_event", event: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }, parent_tool_use_id: null });
    c.line({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "The addition " } }, parent_tool_use_id: null });
    c.line({ type: "stream_event", event: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "subtracts; fixing it.\n" } }, parent_tool_use_id: null });
    c.line({ type: "assistant", message: { id: "msg_a", content: [{ type: "text", text: "The addition subtracts; fixing it.\n" }] }, parent_tool_use_id: null });
    c.line({ type: "assistant", message: { id: "msg_a", content: [{ type: "tool_use", id: "toolu_e", name: "Edit", input: { file_path: join(call.cwd, "sum.mjs"), old_string: "a - b", new_string: "a + b" } }] }, parent_tool_use_id: null });
    writeFileSync(join(call.cwd, "sum.mjs"), "export const sum = (a, b) => a + b;\n");
    c.line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_e", content: "The file sum.mjs has been updated." }] }, parent_tool_use_id: null, tool_use_result: {} });
    c.line({ type: "assistant", message: { id: "msg_b", content: [{ type: "tool_use", id: "toolu_t", name: "Bash", input: { command: "node --test" } }] }, parent_tool_use_id: null });
    c.line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "toolu_t", content: "✔ adds (0.5ms)\nℹ tests 1\nℹ pass 1\nℹ fail 0" }] }, parent_tool_use_id: null, tool_use_result: { interrupted: false } });
    c.line({ type: "result", subtype: "success", is_error: false, result: "Fixed sum.mjs; the test passes.", total_cost_usd: 0.05, num_turns: 3, duration_ms: 4000, permission_denials: [{ tool_name: "Bash", tool_use_id: "toolu_p", tool_input: { command: "git push" } }] });
    c.exit(0);
  });
}

// A run that keeps working until it is signalled.
function longRun(c: FakeChild, call: Call): void {
  c.onInputClosed(() => {
    c.line({ type: "system", subtype: "init", cwd: call.cwd, session_id: after1(call.args, "--resume") ?? after1(call.args, "--session-id"), model: "claude-sonnet-5-5", claude_code_version: "2.1.328", plugins: [{ name: "orbit", version: "0.6.0" }] });
    c.line({ type: "assistant", message: { id: "msg_l", content: [{ type: "tool_use", id: "toolu_l", name: "Bash", input: { command: "sleep 600" } }] }, parent_tool_use_id: null });
  });
  c.onSignal((s) => {
    if (s === "SIGINT") c.exit(null, "SIGINT");
  });
}

describe("a chat, end to end through the API", () => {
  let h: Harness;
  let fake: FakeProcessPort;
  let session: SessionSummary;

  before(async () => {
    fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
    fake.on(claudeRun, { spawn: fixingRun });
    h = await startHarness({ fake, env: { GH_TOKEN: "gho_000000000000000000000000000000000000", ANTHROPIC_API_KEY: "sk-ant-api03-never-reaches-claude-code-00000000", CLAUDE_CODE_OAUTH_TOKEN: "sk-ant-oat01-never-reaches-claude-code-00000000" } });
  });
  after(() => h.close());

  test("repositories and branches come from gh, and only a listed repository opens", async () => {
    const list = (await h.get("/api/repositories?source=github")).body as { source: string; repositories: { fullName: string; source: string; id: string }[] };
    assert.equal(list.source, "github");
    assert.deepEqual(list.repositories.map((r) => [r.source, r.id]), [["github", "octo/sum-fixture"], ["github", "acme/tools"]]);
    const branches = (await h.get(`/api/repositories/branches?source=github&id=${REPOSITORY}`)).body as { branches: { name: string; isDefault: boolean }[] };
    assert.deepEqual(branches.branches.map((b) => [b.name, b.isDefault]), [["main", true], ["dev", false]]);
    assert.equal((await h.get("/api/repositories/branches?source=github&id=someone/else")).status, 403);
    assert.equal((await h.get("/api/repositories?source=gitlab")).status, 400);
    assert.equal((await h.send("POST", "/api/sessions", { repository: { source: "github", id: "someone/else" }, branch: "main", model: "sonnet" })).status, 403);
    assert.equal((await h.send("POST", "/api/sessions", { repository: { source: "github", id: REPOSITORY }, branch: "nope", model: "sonnet" })).status, 400);
  });

  test("a new chat prepares its workspace, sends the first prompt, and streams the real run's events in order", async () => {
    const created = await h.send("POST", "/api/sessions", { repository: { source: "github", id: REPOSITORY }, branch: "main", model: "sonnet", prompt: "Fix the incorrect addition in sum.mjs so the existing test passes. Do not modify the test." });
    assert.equal(created.status, 201);
    session = created.body as SessionSummary;
    assert.equal(session.status, "preparing");
    const { frames, events } = await h.events(`/api/sessions/${session.id}/events`, { until: (es) => es.some((e) => e.type === "session.status" && (e.data as { status: string }).status === "completed") });
    const types = events.map((e) => e.type);
    const order = ["workspace.preparing", "workspace.ready", "message.completed", "session.started", "message.started", "message.delta", "message.completed", "tool.started", "tool.completed", "tool.started", "tool.completed", "permission.denied", "session.completed"];
    let at = -1;
    for (const t of order) {
      const next = types.indexOf(t, at + 1);
      assert.ok(next > at, `${t} after position ${at} in ${types.join(",")}`);
      at = next;
    }
    const durable = frames.filter((f) => f.data.seq !== null);
    assert.deepEqual(durable.map((f) => Number(f.id)), durable.map((f) => f.data.seq), "each durable event carries its seq as the SSE id");
    assert.deepEqual(durable.map((f) => f.data.seq), durable.map((_, i) => i + 1), "sequence numbers have no gaps");
    assert.ok(frames.filter((f) => f.data.type === "message.delta").every((f) => f.id === null), "a delta is transient: no SSE id");
    const started = events.find((e) => e.type === "session.started")?.data as { orbitLoaded: boolean; claudeCodeVersion: string };
    assert.equal(started.orbitLoaded, true);
    assert.equal(started.claudeCodeVersion, "2.1.328");
  });

  test("Claude Code ran headless in the workspace, with the Orbit plugin, the prompt on stdin, as the signed-in Claude account and with no other credential", () => {
    const { call, child } = fake.children.find((c) => claudeRun(c.call.file, c.call.args)) as { call: Call; child: FakeChild };
    const detail = call.args;
    assert.equal(after1(detail, "--plugin-dir"), h.config.pluginDir);
    assert.equal(after1(detail, "--model"), "sonnet");
    assert.equal(after1(detail, "--effort"), "medium", "Settings' default effort");
    assert.equal(after1(detail, "--permission-mode"), "auto", "Autonomous is Claude Code's auto mode");
    assert.ok(after1(detail, "--session-id"));
    assert.equal(call.cwd, join(h.config.data.workspaces, session.id, "repository"));
    // The account's own Claude Code connection: its config home, and nobody else's.
    assert.match(call.env.CLAUDE_CONFIG_DIR ?? "", new RegExp(`^${h.config.data.connections}/${h.accountId}/[0-9a-f-]{36}/claude$`));
    assert.equal(call.env.ORBIT_STORE_DIR, join(h.config.data.orbit, "accounts", h.accountId as string), "the account's own Orbit store");
    assert.deepEqual(Object.keys(call.env).filter((k) => /^(GH_|GITHUB_)/.test(k)), []);
    // The container's own Claude credential variables would take the place of the account signed in here.
    assert.deepEqual(Object.keys(call.env).filter((k) => /^(ANTHROPIC_|CLAUDE_CODE_OAUTH)/.test(k)), []);
    // The account's claude.ai connectors (Claude Docs among them): neither the flag nor the variable switches them off.
    assert.equal(detail.includes("--strict-mcp-config"), false);
    assert.equal(call.env.ENABLE_CLAUDEAI_MCP_SERVERS, undefined);
    assert.deepEqual(child.written, ["Fix the incorrect addition in sum.mjs so the existing test passes. Do not modify the test."]);
    assert.equal(child.inputClosed, true);
  });

  test("in Autonomous, auto mode's classifier is told this container has open internet -- the CLI's other rules unchanged", () => {
    const { call } = fake.children.find((c) => claudeRun(c.call.file, c.call.args)) as { call: Call };
    const environment = (JSON.parse(after1(call.args, "--settings") ?? "{}") as { autoMode?: { environment: string[] } }).autoMode?.environment ?? [];
    assert.match(environment.find((e) => e.startsWith("**Network posture**")) ?? "", /Open internet egress/);
    assert.match(environment.find((e) => e.startsWith("**Host containment**")) ?? "", /never read, printed or sent/);
    const untouched = (e: string) => !/^\*\*(Network posture|Host containment)\*\*/.test(e);
    assert.deepEqual(environment.filter(untouched), AUTO_MODE_DEFAULTS.environment.filter(untouched));
    assert.equal(after1(call.args, "--allowedTools")?.includes("curl"), false, "no rule lets a network command past the classifier");
    assert.equal(call.args.includes("WebFetch") || call.args.includes("WebSearch"), false, "the web tools are on until a person turns them off -- and, like curl, reviewed by the classifier");
  });

  test("the session keeps its history and outcome; the workspace is on its own branch with a commit identity", async () => {
    const detail = (await h.get(`/api/sessions/${session.id}`)).body as SessionDetail;
    assert.equal(detail.status, "completed");
    assert.equal(detail.turns, 1);
    assert.equal(detail.workBranch, `orbit-web/${session.id.slice(0, 8)}`);
    assert.deepEqual(detail.messages.map((m) => m.role), ["user", "assistant"]);
    const config = readFileSync(join(h.config.data.workspaces, session.id, "repository", ".git", "config"), "utf8");
    assert.match(config, /email = 42\+octo@users\.noreply\.github\.com/);
    assert.doesNotMatch(config, /helper|token|oauth/i, "no credential helper or token is written to the repository");
  });

  test("the changes come from git in the workspace: the file, the counts, and the diff", async () => {
    const report = (await h.get(`/api/sessions/${session.id}/changes`)).body as ChangesReport;
    assert.equal(report.baseBranch, "main");
    assert.equal(report.currentBranch, `orbit-web/${session.id.slice(0, 8)}`);
    assert.deepEqual(report.files.map((f) => [f.path, f.kind, f.additions, f.deletions]), [["sum.mjs", "modified", 1, 1]]);
    const diff = (await h.get(`/api/sessions/${session.id}/changes/file?path=sum.mjs`)).body as FileDiff;
    assert.match(diff.diff ?? "", /^-export const sum = \(a, b\) => a - b;$/m);
    assert.match(diff.diff ?? "", /^\+export const sum = \(a, b\) => a \+ b;$/m);
    assert.equal(diff.language, "javascript");
    assert.equal((await h.get(`/api/sessions/${session.id}/changes/file?path=../../../etc/passwd`)).status, 404);
    assert.equal((await h.get(`/api/sessions/${session.id}/changes/file?path=sum.test.mjs`)).status, 404, "an unchanged file is not readable through the diff route");
  });

  test("the Orbit panel is read from Orbit itself and gives no verdict Orbit did not give", async () => {
    const panel = (await h.get(`/api/sessions/${session.id}/verification`)).body as OrbitPanel;
    assert.equal(panel.state, "available");
    assert.equal(panel.verdict.word, "unknown");
  });

  test("a reconnect with Last-Event-ID gets only what came after it", async () => {
    const detail = (await h.get(`/api/sessions/${session.id}`)).body as SessionDetail;
    const { events } = await h.events(`/api/sessions/${session.id}/events`, { lastEventId: detail.lastSeq - 2, until: (es) => es.length >= 2, timeoutMs: 2000 });
    assert.deepEqual(events.map((e) => e.seq), [detail.lastSeq - 1, detail.lastSeq]);
  });

  test("the next message continues the same Claude conversation, with the model, effort and mode the session now prefers", async () => {
    const before = fake.children.length;
    assert.equal((await h.send("PATCH", `/api/sessions/${session.id}`, { model: "opus", effort: "xhigh", mode: "plan", title: "Fix sum" })).status, 200);
    assert.equal((await h.send("POST", `/api/sessions/${session.id}/messages`, { text: "Also explain the fix." })).status, 202);
    await eventually(async () => ((await h.get(`/api/sessions/${session.id}`)).body as SessionDetail).status, (s) => s === "completed");
    const call = fake.children.slice(before).find((c) => claudeRun(c.call.file, c.call.args))?.call as Call;
    const first = fake.children.find((c) => claudeRun(c.call.file, c.call.args))?.call as Call;
    assert.equal(after1(call.args, "--resume"), after1(first.args, "--session-id"));
    assert.equal(after1(call.args, "--model"), "opus");
    assert.equal(after1(call.args, "--effort"), "xhigh");
    assert.equal(after1(call.args, "--permission-mode"), "plan");
    const detail = (await h.get(`/api/sessions/${session.id}`)).body as SessionDetail;
    assert.equal(detail.title, "Fix sum");
    assert.equal(detail.turns, 2);
  });

  test("with GitHub given to Claude Code, its next run may push and open pull requests through gh -- and only then", async () => {
    const before = fake.children.length;
    assert.equal((await h.send("PATCH", "/api/settings", { githubForClaude: true })).status, 200);
    assert.equal(((await h.get("/api/github/status")).body as { availableToClaude: boolean }).availableToClaude, true);
    assert.equal((await h.send("POST", `/api/sessions/${session.id}/messages`, { text: "Push it and open a pull request." })).status, 202);
    await eventually(async () => ((await h.get(`/api/sessions/${session.id}`)).body as SessionDetail).status, (s) => s === "completed");
    const call = fake.children.slice(before).find((c) => claudeRun(c.call.file, c.call.args))?.call as Call;
    assert.equal(call.env.GH_CONFIG_DIR, h.config.data.github, "gh finds its own sign-in");
    assert.equal(call.env.GIT_CONFIG_KEY_0, "credential.https://github.com.helper", "git asks gh, for github.com alone");
    assert.match(call.env.GIT_CONFIG_VALUE_0 ?? "", /auth git-credential$/);
    assert.deepEqual(Object.keys(call.env).filter((k) => k === "GH_TOKEN" || k === "GITHUB_TOKEN"), [], "never a token variable");
    assert.equal(call.args.includes("Bash(git push:*)"), false);
    assert.equal(call.args.includes("Bash(gh:*)"), false);
    for (const rule of ["Bash(gh auth:*)", "Bash(git credential:*)", `Read(/${h.config.data.github}/**)`]) assert.ok(call.args.includes(rule), rule);
    assert.match(after1(call.args, "--append-system-prompt") ?? "", /open a pull request with gh/);
    assert.equal((await h.send("PATCH", "/api/settings", { githubForClaude: false })).status, 200);
    assert.equal(((await h.get("/api/github/status")).body as { availableToClaude: boolean }).availableToClaude, false);
  });

  test("stop interrupts the run's process group; an interrupted run is never completed", async () => {
    const before = fake.children.length;
    fake.on(claudeRun, { spawn: longRun });
    await h.send("POST", `/api/sessions/${session.id}/messages`, { text: "Run something long." });
    await eventually(async () => ((await h.get(`/api/sessions/${session.id}`)).body as SessionDetail).status, (s) => s === "running");
    assert.equal((await h.send("POST", `/api/sessions/${session.id}/messages`, { text: "again" })).status, 409, "one run per session");
    assert.equal((await h.send("DELETE", `/api/sessions/${session.id}`)).status, 409, "a running chat is not deleted");
    assert.deepEqual(fake.callsOf(program("claude", "auth", "logout")), [], "nothing signs the account's Claude Code connection out under a run");
    // THIS run's process, once it has the prompt (the session is "running" before its connection is checked and the
    // process started; an earlier run's process is not this one).
    const run = await eventually(() => fake.children.slice(before).find((c) => claudeRun(c.call.file, c.call.args))?.child, (c) => (c?.written.length ?? 0) > 0);
    assert.equal((await h.send("POST", `/api/sessions/${session.id}/stop`)).status, 202);
    const detail = await eventually(async () => (await h.get(`/api/sessions/${session.id}`)).body as SessionDetail, (d) => d.status === "interrupted");
    assert.equal(detail.statusReason, "user_stop");
    assert.deepEqual(run?.signals, ["SIGINT"]);
    const { events } = await h.events(`/api/sessions/${session.id}/events`, { lastEventId: detail.lastSeq - 6, until: (es) => es.some((e) => e.type === "session.interrupted"), timeoutMs: 2000 });
    assert.ok(events.some((e) => e.type === "tool.failed" && (e.data as { interrupted: boolean }).interrupted), "the open tool is closed as interrupted");
    // (The last of its end is recorded a moment after its outcome is told: until then a Stop is taken, and stops nothing.)
    await eventually(() => h.send("POST", `/api/sessions/${session.id}/stop`), (r) => r.status === 409);
  });

  // A run's outcome is on the stream a moment before the last of its end is recorded. Here that moment lasts until the test
  // lets it pass.
  test("whoever heard a run's outcome and acts at once is waited with, not refused: the branch moves, and a chat is deleted", async () => {
    const governance = h.app.get(RunGovernanceService);
    const finished = governance.finished.bind(governance);
    fake.on(claudeRun, { spawn: fixingRun });
    const brief = (await h.send("POST", "/api/sessions", { repository: { source: "github", id: REPOSITORY }, branch: "main", model: "sonnet" })).body as SessionSummary;
    const status = async (): Promise<string> => ((await h.get(`/api/sessions/${brief.id}`)).body as SessionDetail).status;
    await eventually(status, (s) => s === "ready");
    const acts: [act: () => Promise<Reply>, answer: number][] = [
      [() => h.send("POST", `/api/sessions/${brief.id}/branch`, { branch: "docs/sum", create: true }), 200],
      [() => h.send("DELETE", `/api/sessions/${brief.id}`), 204],
    ];
    for (const [act, answer] of acts) {
      let pass = (): void => undefined;
      const passed = new Promise<void>((r) => (pass = r));
      governance.finished = (...end) => passed.then(() => finished(...end));
      try {
        assert.equal((await h.send("POST", `/api/sessions/${brief.id}/messages`, { text: "Fix the addition." })).status, 202);
        await eventually(status, (s) => s === "completed");
        const asked = act();
        const early = await Promise.race([asked, new Promise<null>((r) => setTimeout(() => r(null), 150))]);
        assert.equal(early, null, `answered before the run's end was recorded: ${early?.status} ${JSON.stringify(early?.body)}`);
        pass();
        assert.equal((await asked).status, answer);
      } finally {
        governance.finished = finished;
        pass();
      }
    }
    assert.equal((await h.get(`/api/sessions/${brief.id}`)).status, 404);
  });

  test("delete removes the chat and its workspace", async () => {
    const workspace = join(h.config.data.workspaces, session.id);
    assert.equal(existsSync(workspace), true);
    assert.equal((await h.send("DELETE", `/api/sessions/${session.id}`)).status, 204);
    assert.equal(existsSync(workspace), false);
    assert.equal((await h.get(`/api/sessions/${session.id}`)).status, 404);
  });
});
