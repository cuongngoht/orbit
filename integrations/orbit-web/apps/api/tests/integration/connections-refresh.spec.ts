// AFTER AN UPGRADE, what a connection shows is still what its CLI says to THIS Orbit Web. Orbit Web 0.8.1-rc02 saved an
// Antigravity connection's models as Plan only and never observed its model plane, and nothing read them again: the
// chat offered Plan alone and no employee could run on it. Now a signed-in connection whose facts another Orbit Web (or
// another version of its CLI) read is read again when Orbit Web starts, as a Re-check reads it; one this Orbit Web read
// already is not asked again, and a signed-out one keeps what its owner's disconnect said.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import type { RuntimeConnection } from "@orbit-web/contracts";
import { NodeProcessPort } from "../../src/infra/process/node-process.js";
import { AGY_AGENTS_DIR } from "../../src/modules/connections/agy-agent.js";
import { ConnectionsService } from "../../src/modules/connections/connections.service.js";
import { FakeProcessPort, program } from "../../src/testing/fake-process.js";
import { signedIn, startHarness, type Harness } from "../../src/testing/harness.js";

const AGY_HELP = "Usage of antigravity:\n  --agent  Agent for the current CLI session\n  --conversation  Resume a previous conversation by ID\n  --output-format  Output format for print mode\n  --print  Run a single prompt non-interactively\n";
const flag = (args: readonly string[], name: string): string | null => (args.includes(name) ? (args[args.indexOf(name) + 1] ?? null) : null);

// agy 1.5.21 as the control plane asks it: its version, help and models -- and the observation, which answers Orbit's
// stand-in model with what an employee's agent is offered: what it names, and Orbit's tools.
function agyAnswers(fake: FakeProcessPort): FakeProcessPort {
  return fake
    .on(program("agy"), { run: { code: null, spawnError: "ENOENT" } })
    .on(program("agy", "--version"), { run: { stdout: "1.5.21\n" } })
    .on(program("agy", "--help"), { run: { stdout: AGY_HELP } })
    .on(program("agy", "models"), { run: { stdout: "Fetching available models...\ngemini-4-neon-high\tGemini 4 Neon (High)\ngemini-4-flash\tGemini 4 Flash\n" } })
    .on(program("agy", "-p="), {
      run: async (call) => {
        const base = call.env.GOOGLE_GEMINI_BASE_URL;
        if (base === undefined) return { code: 1, stderr: "not an observation" };
        const agent = flag(call.args, "--agent");
        const own = agent === null ? [] : namedTools(call.env.HOME as string, agent);
        const offered = [...own, "mcp_orbit_tools_submit_handoff", "list_resources", "read_resource", "manage_task"];
        await (await fetch(`${base}/v1beta/models/x:streamGenerateContent?alt=sse`, { method: "POST", body: JSON.stringify({ systemInstruction: { parts: [{ text: "x" }] }, tools: [{ functionDeclarations: offered.map((name) => ({ name })) }] }) })).text();
        return { code: 0 };
      },
    });
}

// The tools an observed agent names (its agent.md's `tools:` line).
function namedTools(home: string, agent: string): string[] {
  const file = readFileSync(join(home, ...AGY_AGENTS_DIR, agent, "agent.md"), "utf8");
  return JSON.parse(/\ntools: (.*)\n/.exec(file)?.[1] ?? "[]") as string[];
}

const fresh = (): FakeProcessPort => agyAnswers(signedIn(new FakeProcessPort(new NodeProcessPort())));
const restart = (h: Harness, fake = fresh()): Promise<Harness> => startHarness({ dataDir: h.dataDir, database: h.database, fake });
const connectionsOf = async (h: Harness): Promise<RuntimeConnection[]> => ((await h.get("/api/connections")).body as { connections: RuntimeConnection[] }).connections;
const rowOf = async (h: Harness, id: string) => (await h.sql("SELECT checked_at::text AS checked_at, version, read_by, reason FROM ai_connections WHERE id = $1", [id]))[0] as { checked_at: string; version: number; read_by: string | null; reason: string | null };

test("a connection another Orbit Web read is read again when Orbit Web starts -- and only that one", async () => {
  let h = await startHarness({ fake: fresh() });
  try {
    const agy = (await h.send("POST", "/api/connections", { runtime: "agy", method: "subscription" })).body as RuntimeConnection;
    assert.deepEqual([agy.auth, agy.capabilities.toolPlaneSplit, agy.uses.employee.ready], ["connected", "yes", true], JSON.stringify(agy));
    const gone = (await h.send("POST", "/api/connections", { runtime: "agy", method: "subscription", label: "Signed out" })).body as RuntimeConnection;
    assert.equal((await h.send("POST", `/api/connections/${gone.id}/disconnect`)).status, 200);
    const claude = (await connectionsOf(h)).find((c) => c.runtime === "claude") as RuntimeConnection;
    assert.match((await rowOf(h, agy.id)).read_by ?? "", /^orbit-web \S+ · agy 1\.5\.21$/, "a check says who read it");
    assert.equal((await rowOf(h, gone.id)).read_by, null, "a disconnect's facts are Orbit's own");

    // What Orbit Web 0.8.1-rc02 left: the models Plan only, the model plane never observed, and no word of who read it.
    const planOnly = { ...agy.catalog, models: agy.catalog.models.map((m) => ({ ...m, autoMode: false })) };
    await h.sql("UPDATE ai_connections SET read_by = NULL, catalog = $2::jsonb, capabilities = $3::jsonb WHERE id = $1", [agy.id, JSON.stringify(planOnly), JSON.stringify({ ...agy.capabilities, toolPlaneSplit: "unknown", webSearch: "unknown" })]);
    const claudeBefore = await rowOf(h, claude.id);
    const goneBefore = await rowOf(h, gone.id);
    await h.close(true);

    h = await restart(h);
    await h.app.get(ConnectionsService).refreshed();
    const after = (await connectionsOf(h)).find((c) => c.id === agy.id) as RuntimeConnection;
    assert.deepEqual(after.catalog.models.map((m) => [m.id, m.autoMode]), [["gemini-4-neon-high", true], ["gemini-4-flash", true]], "Autonomous on every model again");
    assert.deepEqual([after.capabilities.toolPlaneSplit, after.capabilities.webSearch], ["yes", "yes"], "its model plane observed again");
    assert.deepEqual([after.uses.chat.ready, after.uses.employee.ready], [true, true]);
    assert.match((await rowOf(h, agy.id)).read_by ?? "", /^orbit-web \S+ · agy 1\.5\.21$/);
    const changed = await h.sql("SELECT payload FROM workforce.events WHERE type = 'ConnectionChanged' AND aggregate_id = $1 ORDER BY aggregate_version DESC LIMIT 1", [agy.id]);
    assert.equal((changed[0]?.payload as { toolPlaneSplit?: string } | undefined)?.toolPlaneSplit, "yes", "the office heard its employees may run on it");

    assert.deepEqual(await rowOf(h, claude.id), claudeBefore, "a connection this Orbit Web read already is not asked again");
    assert.deepEqual(await rowOf(h, gone.id), goneBefore, "a signed-out one keeps what its disconnect said");
    assert.match(goneBefore.reason ?? "", /^Disconnected by /);

    // Read by this Orbit Web now: the next start asks nothing again.
    const read = await rowOf(h, agy.id);
    await h.close(true);
    h = await restart(h);
    await h.app.get(ConnectionsService).refreshed();
    assert.deepEqual(await rowOf(h, agy.id), read);
  } finally {
    await h.close();
  }
});

test("a new version of a connection's CLI is another reader: its connection is read again at the next start", async () => {
  let h = await startHarness({ fake: fresh() });
  try {
    const agy = (await h.send("POST", "/api/connections", { runtime: "agy", method: "subscription" })).body as RuntimeConnection;
    const before = await rowOf(h, agy.id);
    await h.close(true);
    h = await restart(h, fresh().on(program("agy", "--version"), { run: { stdout: "1.5.22\n" } }));
    await h.app.get(ConnectionsService).refreshed();
    const after = await rowOf(h, agy.id);
    assert.match(after.read_by ?? "", / · agy 1\.5\.22$/);
    assert.ok(after.version > before.version, "checked again");
  } finally {
    await h.close();
  }
});
