// RESEARCH ON GOOGLE ANTIGRAVITY, through the real API: a research session names the account's Antigravity connection
// and one of its own models; a question is one `agy -p` (a stand-in speaking agy 1.5.21's stream-json) as Orbit
// Research's own agent with no tool at all -- seen offering its model nothing that acts before the first question -- in
// an empty directory of the connection's home, the passages on stdin; its answer is cited from them; a step that is a
// tool stops the run; and only the session's own account asks it (one person's Google sign-in is never shared).
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { after, before, describe, test } from "node:test";
import type { ResearchSessionDetail, ResearchSourceSummary, RuntimeConnection } from "@orbit-web/contracts";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { AGY_RESEARCH_AGENT } from "../../src/modules/research/runner/research-runner.service.js";
import { FakeProcessPort, program, type Call, type FakeChild } from "../../src/testing/fake-process.js";
import { signedIn, startHarness, type Harness } from "../../src/testing/harness.js";
import { answered, errorCode, newWorkspace, settledSource } from "../../src/testing/research-client.js";
import { passagesOf } from "../../src/testing/research-fixtures.js";

const AGY_MODELS = "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\n";
const flag = (args: readonly string[], name: string): string | null => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? null) : null);
const isRun = program("agy", "-p=");
// The observation runs agy too, against Orbit's own stand-in (GOOGLE_GEMINI_BASE_URL): told apart by its environment.
const isObservation = (call: Call): boolean => call.env.GOOGLE_GEMINI_BASE_URL !== undefined;

// What an agy run was given: its stdin line, and its agent file read while it ran.
const agentText = new Map<string, string>();
let mode: "answer" | "tool" = "answer";

function agyRun(c: FakeChild, call: Call): void {
  c.onSignal((s) => c.exit(null, s));
  let input = "";
  c.onInput((t) => (input += t));
  c.onInputClosed(() => {
    const agent = flag(call.args, "--agent") ?? "";
    const file = join(call.env.HOME ?? "", ".gemini", "config", "agents", agent, "agent.md");
    agentText.set(call.cwd, existsSync(file) ? readFileSync(file, "utf8") : "(missing)");
    const step = (o: Record<string, unknown>) => c.line({ event: "step_update", step_update: { conversation_id: "rc-1", ...o } });
    c.line({ event: "init", conversation_id: "rc-1", init: { cwd: call.cwd, agent, tools: ["view_file"], permission_mode: "request-review" } });
    if (mode === "tool") {
      step({ step_index: 1, state: "ACTIVE", step_type: "tool", tool_name: "manage_task", tool_info: { name: "manage_task", parameters: { Action: "list" } } });
      return;
    }
    const text = (JSON.parse(input) as { message: { content: string } }).message.content;
    const cited = passagesOf(text).map((p) => `${p.text} [${p.label}]`).join("\n\n");
    step({ step_index: 1, state: "ACTIVE", step_type: "agent_response", text_delta: cited.slice(0, 10) });
    step({ step_index: 1, state: "DONE", step_type: "agent_response", text_delta: cited.slice(10) });
    c.line({ event: "result", result: { conversation_id: "rc-1", status: "SUCCESS", response: cited, duration_seconds: 2, num_turns: 1, usage: { input_tokens: 120, output_tokens: 30, thinking_tokens: 0, cache_read_tokens: 0, total_tokens: 150 } } });
    c.exit(0);
  });
}

describe("research on Google Antigravity", () => {
  let h: Harness;
  let fake: FakeProcessPort;
  let agy: RuntimeConnection;
  let session: ResearchSessionDetail;

  before(async () => {
    fake = signedIn(new FakeProcessPort(new NodeProcessPort()));
    h = await startHarness({ fake });
    fake
      // Never the agy of the machine running the test: a command not faked here is "not installed".
      .on(program("agy"), { run: { code: null, spawnError: "ENOENT" } })
      .on(program("agy", "--version"), { run: { stdout: "1.5.21\n" } })
      .on(program("agy", "models"), { run: { stdout: AGY_MODELS } })
      .on(isRun, { spawn: agyRun });
    // The observation: agy as Orbit Research's agent asks the stand-in model, which records what it offers.
    fake.on((file, args) => isRun(file, args) && args.includes(AGY_RESEARCH_AGENT.name), {
      run: async (call) => {
        if (!isObservation(call)) return { code: 1, stderr: "not an observation" };
        const r = await fetch(`${call.env.GOOGLE_GEMINI_BASE_URL}/v1beta/models/x:streamGenerateContent?alt=sse`, { method: "POST", body: JSON.stringify({ systemInstruction: { parts: [{ text: AGY_RESEARCH_AGENT.body }] }, tools: [{ functionDeclarations: [{ name: "manage_task" }] }] }) });
        return { code: 0, stdout: await r.text() };
      },
    });
    agy = (await h.send("POST", "/api/connections", { runtime: "agy", method: "subscription" })).body as RuntimeConnection;
  });
  after(() => h.close());

  test("a session names its Antigravity connection and one of its models; Claude's model is refused there", async () => {
    const workspace = await newWorkspace(h, "Agy research");
    const made = await h.send("POST", `/api/research/workspaces/${workspace.id}/sources/text`, { title: "Notes", text: "Antigravity answers research questions from the passages it is given." });
    await settledSource(h, (made.body as ResearchSourceSummary).id);
    assert.equal((await h.send("POST", `/api/research/workspaces/${workspace.id}/sessions`, { connectionId: agy.id, model: "sonnet" })).status, 400);
    const created = await h.send("POST", `/api/research/workspaces/${workspace.id}/sessions`, { connectionId: agy.id, model: "gemini-4-neon-high" });
    assert.equal(created.status, 201, JSON.stringify(created.body));
    session = created.body as ResearchSessionDetail;
    assert.deepEqual([session.runtime, session.connectionId, session.model], ["agy", agy.id, "gemini-4-neon-high"]);
  });

  test("a question runs as Orbit Research's agent with no tool, in an empty directory of the connection's home; its answer is cited", async () => {
    const asked = await h.send("POST", `/api/research/sessions/${session.id}/messages`, { text: "What does Antigravity answer from?" });
    assert.equal(asked.status, 202, JSON.stringify(asked.body));
    const done = await answered(h, session.id);
    assert.equal(done.status, "completed", JSON.stringify(done.lastRun));
    const answer = done.messages.find((m) => m.role === "assistant");
    assert.match(answer?.text ?? "", /\[S1\]/);
    assert.equal(answer?.citations.length, 1, "the passage it cited is a citation");
    assert.deepEqual([done.lastRun?.inputTokens, done.lastRun?.outputTokens], [120, 30], "agy's own usage");
    const run = fake.children.find((c) => isRun(c.call.file, c.call.args) && !isObservation(c.call)) as { call: Call; child: FakeChild };
    const home = join(h.config.data.connections, h.accountId as string, agy.id, "agy");
    assert.equal(flag(run.call.args, "--agent"), AGY_RESEARCH_AGENT.name);
    assert.equal(flag(run.call.args, "--model"), "gemini-4-neon-high");
    assert.deepEqual(JSON.parse(flag(run.call.args, "--settings") ?? "{}"), { toolPermission: "request-review", permissions: { allow: [], deny: [] } }, "nothing to approve, nothing approved");
    assert.equal(run.call.env.HOME, home);
    assert.ok(run.call.cwd.startsWith(join(home, "research-runs")), run.call.cwd);
    assert.equal(existsSync(run.call.cwd), false, "its directory is removed once it ended");
    const agent = agentText.get(run.call.cwd) ?? "";
    assert.match(agent, /\ntools: \[\]\n/);
    assert.match(agent, /\nexcludeDefaultComponents: true\n/);
    assert.match(agent, /You are Orbit Research/);
    assert.match(run.child.written.join(""), /^\{"event":"user","message":\{"content":".*<passage-/s, "the passages are its one stdin line");
    assert.ok(fake.calls.some((c) => isRun(c.file, c.args) && isObservation(c)), "seen offering nothing that acts, first");
  });

  test("a step that is a tool stops the run, and nothing it said is kept", async () => {
    mode = "tool";
    try {
      assert.equal((await h.send("POST", `/api/research/sessions/${session.id}/messages`, { text: "Try a tool." })).status, 202);
      const done = await answered(h, session.id);
      assert.equal(done.status, "failed");
      assert.match(done.lastRun?.error ?? "", /Google Antigravity tried to use a tool \(manage_task\)/);
    } finally {
      mode = "answer";
    }
  });

  test("another account's person, shared the workspace, cannot ask it: one person's Google sign-in is never shared", async () => {
    const bob = await h.as("bob", { connect: false });
    assert.equal((await h.send("PUT", `/api/research/workspaces/${session.workspaceId}/access`, { people: ["bob"] })).status, 200);
    const runs = fake.children.filter((c) => isRun(c.call.file, c.call.args) && !isObservation(c.call)).length;
    const refused = await bob.send("POST", `/api/research/sessions/${session.id}/messages`, { text: "May I?" });
    assert.equal(refused.status, 403, JSON.stringify(refused.body));
    assert.equal(errorCode(refused), "entitlement_not_shared");
    assert.equal(fake.children.filter((c) => isRun(c.call.file, c.call.args) && !isObservation(c.call)).length, runs, "nothing ran");
  });
});
