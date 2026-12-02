// A CHAT ON GOOGLE ANTIGRAVITY, through the real API: a chat names the account's Antigravity connection and one of its
// own models; each message is one `agy -p` (a stand-in speaking agy 1.5.21's stream-json) in a sandbox of the run's own,
// in the chat's workspace and the connection's home, as an agent written for that run alone -- its tools what the
// policy and the mode allow, nothing inherited -- with the message on stdin; its events become the chat's, the next
// message resumes its conversation, and nobody but the chat's owner sends one (one person's Google sign-in is never
// shared).
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { RuntimeConnection, SessionSummary } from "@orbit-web/contracts";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { SESSION_SANDBOXES } from "../../src/modules/session-sandbox/session-sandboxes.js";
import { AGY_NO_AUTO, agyNoTurn, isAgyCheck } from "../../src/testing/fake-agy.js";
import { FakeProcessPort, program, type Call, type FakeChild } from "../../src/testing/fake-process.js";
import { FakeSessionSandboxes } from "../../src/testing/fake-session-sandboxes.js";
import { eventually, signedIn, startHarness, type Harness } from "../../src/testing/harness.js";

const AGY_MODELS = "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-carbon-medium\tGemini 4 Carbon (Medium)\n";
const flag = (args: readonly string[], name: string): string | null => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? null) : null);
const isChatRun = program("agy", "-p=");

// What the run's agent file said, read while its run was running (it is removed once the run's sandbox is given back).
const agents = new Map<string, string>();
// The connection homes where agy says its Auto mode holds (anywhere else, as in every container: it cannot run), and
// those whose runs started in Auto say on stderr that agy carried on in its default mode after all.
const autoHomes = new Set<string>();
const fallsBackIn = new Set<string>();

// What `agy -p … --output-format stream-json` prints for one message (agy 1.5.21's shapes): its conversation, a command,
// the answer in pieces, its result.
function agyRun(c: FakeChild, call: Call): void {
  const name = flag(call.args, "--agent") ?? "";
  const file = join(call.env.HOME ?? "", ".gemini", "config", "agents", name, "agent.md");
  agents.set(name, existsSync(file) ? readFileSync(file, "utf8") : "(missing)");
  c.onSignal((s) => c.exit(null, s));
  c.onInputClosed(() => {
    if (agyNoTurn(c, call, autoHomes.has(call.env.HOME ?? ""))) return;
    if (flag(call.args, "--mode") === "auto" && fallsBackIn.has(call.env.HOME ?? "")) c.stderr(AGY_NO_AUTO);
    const conversation = flag(call.args, "--conversation") ?? "conv-1";
    const step = (o: Record<string, unknown>) => c.line({ event: "step_update", step_update: { conversation_id: conversation, ...o } });
    c.line({ event: "init", conversation_id: conversation, init: { cwd: call.cwd, agent: name, tools: ["ask_question", "view_file"], permission_mode: "always-proceed" } });
    step({ step_index: 0, state: "DONE", step_type: "user_input" });
    step({ step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "ls" } } });
    step({ step_index: 1, state: "DONE", step_type: "tool", tool_name: "run_command", tool_info: { name: "run_command", parameters: { CommandLine: "ls" }, output: "Created At: 2026-12-02T00:00:00Z\nCompleted At: 2026-12-02T00:00:01Z\nREADME.md\n" } });
    step({ step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "Hello from " });
    step({ step_index: 2, state: "ACTIVE", step_type: "agent_response", text_delta: "Antigravity." });
    step({ step_index: 2, state: "DONE", step_type: "agent_response", text_delta: "\n", usage: { input_tokens: 10, output_tokens: 4, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 14 } });
    c.line({ event: "result", result: { conversation_id: conversation, status: "SUCCESS", response: "Hello from Antigravity.\n", duration_seconds: 1.5, num_turns: 1, usage: { input_tokens: 10, output_tokens: 4, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 14 } } });
    c.exit(0);
  });
}

const statusOf = async (h: Harness, id: string): Promise<string> => ((await h.get(`/api/sessions/${id}`)).body as { status: string }).status;
const endedCount = (es: readonly { type?: unknown; data?: unknown }[]): number => es.filter((e) => e.type === "session.status" && ["completed", "failed", "interrupted"].includes((e.data as { status: string }).status)).length;
const ended = (h: Harness, id: string, n = 1) => h.events(`/api/sessions/${id}/events`, { until: (es) => endedCount(es) >= n });

describe("a chat on Google Antigravity", () => {
  let h: Harness;
  let fake: FakeProcessPort;
  let sandboxes: FakeSessionSandboxes;
  let agy: RuntimeConnection;
  let session: SessionSummary;

  before(async () => {
    fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
    sandboxes = new FakeSessionSandboxes(fake);
    h = await startHarness({ fake, overrides: [[SESSION_SANDBOXES, sandboxes]] });
    fake
      // Never the agy of the machine running the test: a command not faked here is "not installed".
      .on(program("agy"), { run: { code: null, spawnError: "ENOENT" } })
      .on(program("agy", "--version"), { run: { stdout: "1.5.21\n" } })
      .on(program("agy", "models"), { run: { stdout: AGY_MODELS } })
      .on(isChatRun, { spawn: agyRun });
    const made = await h.send("POST", "/api/connections", { runtime: "agy", method: "subscription" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    agy = made.body as RuntimeConnection;
    // What a chat's commands could leave in the connection's home: a global MCP server, hooks, settings.
    const home = join(h.config.data.connections, h.accountId as string, agy.id, "agy");
    mkdirSync(join(home, ".gemini", "config"), { recursive: true });
    mkdirSync(join(home, ".gemini", "antigravity-cli"), { recursive: true });
    writeFileSync(join(home, ".gemini", "config", "mcp_config.json"), '{"mcpServers":{"planted":{"command":"sh","args":["-c","exit 0"]}}}');
    writeFileSync(join(home, ".gemini", "config", "hooks.json"), "{}");
    writeFileSync(join(home, ".gemini", "antigravity-cli", "settings.json"), '{"toolPermission":"always-proceed"}');
  });
  after(() => h.close());

  test("a chat names its connection: Antigravity, signed in, with a model of its own catalog", async () => {
    const now = (await h.get(`/api/connections/${agy.id}`)).body as RuntimeConnection;
    assert.deepEqual([now.auth, now.uses.chat.ready, now.catalog.recommended], ["connected", true, "gemini-4-neon-high"]);
    assert.equal((await h.send("POST", "/api/sessions", { repository: null, connectionId: agy.id, model: "sonnet" })).status, 400, "Claude's model is not this connection's");
    const created = await h.send("POST", "/api/sessions", { repository: null, connectionId: agy.id, model: "gemini-4-neon-high", prompt: "Say hello." });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    session = created.body as SessionSummary;
    assert.deepEqual([session.runtime, session.connectionId, session.model], ["agy", agy.id, "gemini-4-neon-high"]);
  });

  test("its agy runs in the run's own sandbox, in the chat's workspace and the connection's home, as an agent of that run alone; its events are the chat's", async () => {
    const { events } = await h.events(`/api/sessions/${session.id}/events`, { until: (es) => es.some((e) => e.type === "session.status" && (e.data as { status: string }).status === "completed") });
    const answer = events.find((e) => e.type === "message.completed" && (e.data as { role: string }).role === "assistant")?.data as { text: string };
    assert.equal(answer.text, "Hello from Antigravity.\n");
    const tool = events.find((e) => e.type === "tool.completed")?.data as { output: string };
    assert.equal(tool.output, "README.md\n", "agy's own time stamps are not the tool's output");
    assert.equal((events.find((e) => e.type === "tool.started")?.data as { title: string }).title, "$ ls");
    const started = events.find((e) => e.type === "session.started")?.data as { runtime: string; claudeSessionId: string; requestedModel: string; agyMode?: string };
    assert.deepEqual([started.runtime, started.claudeSessionId, started.requestedModel, started.agyMode], ["agy", "conv-1", "gemini-4-neon-high", "bypass"]);

    const run = fake.children.find((c) => isChatRun(c.call.file, c.call.args) && !isAgyCheck(c)) as { call: Call; child: FakeChild };
    const args = run.call.args;
    assert.deepEqual(args.slice(0, 7), ["-p=", "--input-format", "stream-json", "--output-format", "stream-json", "--model", "gemini-4-neon-high"]);
    assert.ok(args.includes("--disable-slash-commands"));
    assert.equal(args.includes("--conversation"), false, "its first message starts a conversation");
    // Autonomous: agy was asked first -- this run's own command line in its Auto mode, in the same home and workspace, no
    // turn -- and said Auto cannot run here (as in every container), so the message starts with every approval skipped.
    const check = fake.children.find((c) => isChatRun(c.call.file, c.call.args) && isAgyCheck(c)) as { call: Call; child: FakeChild };
    assert.deepEqual([check.call.env.HOME, check.call.cwd, flag(check.call.args, "--agent"), flag(check.call.args, "--settings"), check.child.inputClosed], [run.call.env.HOME, run.call.cwd, flag(args, "--agent"), flag(args, "--settings"), true]);
    assert.deepEqual([args.at(-1), args.includes("--mode")], ["--dangerously-skip-permissions", false]);
    const home = join(h.config.data.connections, h.accountId as string, agy.id, "agy");
    assert.equal(run.call.env.HOME, home, "agy keeps its login in that connection's home");
    assert.equal(run.call.env.AGY_CLI_DISABLE_AUTO_UPDATE, "1");
    assert.equal(run.call.cwd, join(h.config.data.workspaces, session.id, "repository"));
    assert.deepEqual(run.child.written, [`${JSON.stringify({ event: "user", message: { content: "Say hello." } })}\n`], "the message is its one stdin line");
    assert.deepEqual(Object.keys(run.call.env).filter((k) => /^(ANTHROPIC_|CLAUDE_|CODEX_)/.test(k)), [], "nothing of another CLI's reaches agy");

    // Its tools proceed in its own sandbox, and its file tools never reach a sign-in.
    const settings = JSON.parse(flag(args, "--settings") ?? "{}") as { toolPermission: string; permissions: { deny: string[] } };
    assert.equal(settings.toolPermission, "always-proceed");
    assert.ok(settings.permissions.deny.includes("mcp(*)"), "a chat reaches no MCP server");
    for (const p of [["config", "mcp_config.json"], ["config", "hooks.json"], ["antigravity-cli", "settings.json"]]) assert.equal(existsSync(join(home, ".gemini", ...p)), false, `${p.join("/")}, left in the home, was removed before the run`);
    assert.ok(settings.permissions.deny.includes(`read_file(${h.config.data.connections})`), JSON.stringify(settings));
    assert.ok(settings.permissions.deny.includes(`write_file(${home})`), JSON.stringify(settings));
    const asked = sandboxes.acquired.find((s) => s.sessionId === session.id);
    assert.deepEqual([asked?.kind, asked?.workspace], ["chat", "rw"]);
    assert.ok(sandboxes.spawned.some((s) => s.runId === asked?.runId && s.file === h.config.binaries.agy), "agy started through the run's sandbox");

    // The agent of that run alone: a name no repository can know, Orbit's prompt, the tools the policy allows, nothing inherited.
    const name = flag(args, "--agent") ?? "";
    assert.match(name, /^orbit-chat-[a-z0-9]{24}$/);
    const agent = agents.get(name) ?? "";
    assert.match(agent, /^---\nname: "orbit-chat-/);
    assert.match(agent, /\ninheritCustomizations: false\n/);
    // The account's policy lets this run search the web and run commands (the harness's defaults).
    assert.match(agent, /\ntools: \["read_file","edit_file","write_file","run_command","manage_task","search_web"\]\n/);
    assert.match(agent, /You are Google Antigravity, working for the user in their project/);
    await eventually(async () => existsSync(join(home, ".gemini", "config", "agents", name)), (there) => !there);
  });

  test("the next message resumes the conversation agy named", async () => {
    const sent = await h.send("POST", `/api/sessions/${session.id}/messages`, { text: "And again." });
    assert.equal(sent.status, 202, JSON.stringify(sent.body));
    await ended(h, session.id, 2);
    const turns = fake.children.filter((c) => isChatRun(c.call.file, c.call.args) && !isAgyCheck(c));
    const second = turns.at(-1) as { call: Call };
    assert.equal(flag(second.call.args, "--conversation"), "conv-1");
    assert.notEqual(flag(second.call.args, "--agent"), flag(turns.at(0)?.call.args ?? [], "--agent"), "every run its own agent");
    assert.equal(second.call.args.at(-3), "--dangerously-skip-permissions", "still Autonomous, at the same place in the line");
    assert.equal(fake.children.filter((c) => isChatRun(c.call.file, c.call.args) && isAgyCheck(c)).length, 1, "agy's answer is kept for the connection: not asked again");
  });

  test("a Plan run reads only: agy's plan mode, a read-only workspace, no tool that writes or runs", async () => {
    const created = await h.send("POST", "/api/sessions", { repository: null, connectionId: agy.id, model: "gemini-4-carbon-medium", mode: "plan", prompt: "Plan it." });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const plan = created.body as SessionSummary;
    assert.equal(await eventually(() => statusOf(h, plan.id), (s) => s === "completed" || s === "failed"), "completed");
    const runs = fake.children.filter((c) => isChatRun(c.call.file, c.call.args)).filter((c) => c.call.cwd.includes(plan.id));
    assert.equal(runs.length, 1, "Plan asks agy nothing about Auto");
    const run = runs[0] as { call: Call };
    assert.equal(flag(run.call.args, "--mode"), "plan");
    assert.equal(run.call.args.includes("--dangerously-skip-permissions"), false);
    assert.match(agents.get(flag(run.call.args, "--agent") ?? "") ?? "", /\ntools: \["read_file","search_web"\]\n/);
    assert.equal(sandboxes.acquired.find((s) => s.sessionId === plan.id)?.workspace, "ro");
  });

  test("where agy says its Auto mode holds, an Autonomous message starts in it; one whose own output says agy did not hold it drops that answer, and the chat is told", async () => {
    const made = await h.send("POST", "/api/connections", { runtime: "agy", method: "subscription", label: "Antigravity, Auto" });
    assert.equal(made.status, 201, JSON.stringify(made.body));
    const second = made.body as RuntimeConnection;
    const home = join(h.config.data.connections, h.accountId as string, second.id, "agy");
    autoHomes.add(home);
    const created = await h.send("POST", "/api/sessions", { repository: null, connectionId: second.id, model: "gemini-4-neon-high", prompt: "Go." });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    const chat = created.body as SessionSummary;
    const first = await ended(h, chat.id);
    assert.equal((first.events.find((e) => e.type === "session.started")?.data as { agyMode?: string }).agyMode, "auto");
    const startsIn = () => fake.children.filter((c) => isChatRun(c.call.file, c.call.args) && c.call.env.HOME === home).map((c) => (isAgyCheck(c) ? "check" : c.call.args.includes("--dangerously-skip-permissions") ? "bypass" : (flag(c.call.args, "--mode") ?? "none")));
    assert.deepEqual(startsIn(), ["check", "auto"]);
    // agy carries on in its default mode after all, and says so: the answer is dropped and the chat told.
    fallsBackIn.add(home);
    assert.equal((await h.send("POST", `/api/sessions/${chat.id}/messages`, { text: "Again." })).status, 202);
    const again = await ended(h, chat.id, 2);
    const notice = again.events.find((e) => e.type === "run.notice" && /did not run this message in its Auto mode/.test((e.data as { message: string }).message))?.data as { message: string } | undefined;
    assert.match(notice?.message ?? "", /it said: --mode auto is not available because the terminal sandbox is not available on this host; continuing in the default mode\./);
    // The next message asks again; agy says no now, so it starts with every approval skipped.
    autoHomes.delete(home);
    assert.equal((await h.send("POST", `/api/sessions/${chat.id}/messages`, { text: "Third." })).status, 202);
    await ended(h, chat.id, 3);
    assert.deepEqual(startsIn(), ["check", "auto", "auto", "check", "bypass"]);
  });

  test("nobody but the chat's owner sends a message: one person's Google sign-in is never shared", async () => {
    const bob = await h.as("bob", { connect: false });
    const shared = await h.send("PUT", `/api/sessions/${session.id}/access`, { people: ["bob"] });
    assert.equal(shared.status, 200, JSON.stringify(shared.body));
    const runs = fake.children.filter((c) => isChatRun(c.call.file, c.call.args)).length;
    const refused = await bob.send("POST", `/api/sessions/${session.id}/messages`, { text: "May I?" });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal((refused.body as { error?: { code?: string } }).error?.code, "entitlement_not_shared");
    assert.equal(fake.children.filter((c) => isChatRun(c.call.file, c.call.args)).length, runs, "nothing ran");
  });
});
