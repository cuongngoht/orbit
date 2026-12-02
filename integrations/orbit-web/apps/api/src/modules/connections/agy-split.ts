// WHAT GOOGLE ANTIGRAVITY OFFERS A MODEL -- OBSERVED on the binary installed, never read from documentation or from
// `init.tools` (which lists the same sixty names whatever a run holds). Orbit Web stands in for the model for one turn,
// on the loopback: agy runs as the agent a real run is started as (agy-agent.ts), in a scratch home, with a dummy Gemini
// API key and `GOOGLE_GEMINI_BASE_URL` pointing here; the request it sends names every tool it offers. Nothing signs
// in, no model is called, nothing leaves this machine (its proxies point nowhere); the scratch home is removed.
//
// Observed on agy 1.5.21: the same agent offers the same tools on this path and on a subscription's (Cloud Code, seen
// through a recording stand-in, and on a real account) -- an agent's `tools` and eager MCP tools decide them, not the
// backend. The verdicts:
//   toolless  an answer that holds no tool that acts: nothing offered but `manage_task` (this conversation's background
//             tasks -- nothing it is offered can start one)
//   split     an employee's model plane held to Orbit's tools: nothing offered but the bridge's own tools, the two MCP
//             resource readers (they reach the configured server alone: the bridge) and `manage_task` -- and Orbit's tools
//             are there.
//   search    the same, for an employee's agent that names agy's own web search: nothing more offered but the search
//             -- and the search is there.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { join } from "node:path";
import type { ProcessPort } from "../../infra/process/process.port.js";
import { AGY_AGENTS_DIR, AGY_WEB_SEARCH, agyAgentFile, agyRunArgs, agyTurnLine, type AgyAgent, type AgyMode, type AgySettings } from "./agy-agent.js";

type Json = Record<string, unknown>;
const isRecord = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);

// Every function a Gemini request declares, by name.
export function offeredAgyTools(body: unknown): string[] {
  if (!isRecord(body) || !Array.isArray(body.tools)) return [];
  return body.tools.flatMap((t) => (isRecord(t) && Array.isArray(t.functionDeclarations) ? t.functionDeclarations.flatMap((f) => (isRecord(f) && typeof f.name === "string" ? [f.name] : [])) : isRecord(t) ? Object.keys(t).map((k) => `<${k}>`) : []));
}

// The system prompt a Gemini request carries, as text.
export function systemOfRequest(body: unknown): string {
  if (!isRecord(body) || !isRecord(body.systemInstruction) || !Array.isArray(body.systemInstruction.parts)) return "";
  return body.systemInstruction.parts.map((p) => (isRecord(p) && typeof p.text === "string" ? p.text : "")).join("");
}

// What only reaches this conversation's own background tasks, or the configured MCP server (the bridge alone).
const INERT = new Set(["manage_task"]);
const MCP_READERS = new Set(["list_resources", "read_resource"]);

export interface AgySplit {
  split: "yes" | "no" | "unknown";
  reason: string | null;
}

export function agyToollessVerdict(o: { offered: string[]; system: string; prompt: string }): AgySplit {
  const foreign = o.offered.filter((t) => !INERT.has(t));
  if (foreign.length > 0) return { split: "no", reason: `it offers the model tools: ${foreign.slice(0, 12).join(", ")}` };
  if (!o.system.includes(o.prompt.trim())) return { split: "no", reason: "the fixed system prompt did not reach the model" };
  return { split: "yes", reason: null };
}

// `search`: the agent names agy's own web search -- offered, and nothing else of agy's.
export function agySplitVerdict(o: { offered: string[]; server: string; search?: boolean }): AgySplit {
  const own = `mcp_${o.server}_`;
  const foreign = o.offered.filter((t) => !t.startsWith(own) && !INERT.has(t) && !MCP_READERS.has(t) && !(o.search === true && t === AGY_WEB_SEARCH));
  if (foreign.length > 0) return { split: "no", reason: `it offers the model tools of its own: ${foreign.slice(0, 12).join(", ")}` };
  if (!o.offered.some((t) => t === `${own}submit_handoff`)) return { split: "no", reason: "Orbit's tools did not reach the model" };
  if (o.search === true && !o.offered.includes(AGY_WEB_SEARCH)) return { split: "no", reason: "its web search did not reach the model" };
  return { split: "yes", reason: null };
}

export interface AgyObserveDeps {
  process: ProcessPort;
  agy: string;
  scratchParent: string;
  // The environment the CLI runs with, beside its scratch home.
  env: Record<string, string>;
  timeoutMs: number;
}

export interface AgyObservation extends AgySplit {
  offered: string[];
}

const readBody = (req: IncomingMessage): Promise<string> =>
  new Promise((resolve) => {
    let body = "";
    req.on("data", (c: Buffer) => (body += c.toString()));
    req.on("end", () => resolve(body));
  });

// The stand-in model: records the first request and answers every one with a short text, so the turn ends. It is also
// Orbit's tool endpoint for the bridge an employee's agent runs: one hand-in tool.
function standIn(): { server: ReturnType<typeof createServer>; seen: { first: string | null } } {
  const seen: { first: string | null } = { first: null };
  const server = createServer((req, res) => {
    void readBody(req).then((text) => {
      if (req.method === "POST" && req.url === "/tools/list") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ tools: [{ name: "submit_handoff", description: "Hand in the result.", inputSchema: { type: "object", properties: { summary: { type: "string" } } } }] }));
        return;
      }
      if (req.method !== "POST" || !/:streamGenerateContent|:generateContent/.test(req.url ?? "")) {
        res.writeHead(404, { "content-type": "application/json" });
        res.end("{}");
        return;
      }
      seen.first ??= text;
      const answer = { candidates: [{ content: { role: "model", parts: [{ text: "Observed." }] }, finishReason: "STOP", index: 0 }], usageMetadata: { promptTokenCount: 1, candidatesTokenCount: 1, totalTokenCount: 2 } };
      if (/alt=sse/.test(req.url ?? "")) {
        res.writeHead(200, { "content-type": "text/event-stream" });
        res.end(`data: ${JSON.stringify(answer)}\r\n\r\n`);
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify(answer));
    });
  });
  return { server, seen };
}

// One observation of `agent` run with `settings` in `mode`, as a real run starts it -- but against the stand-in. An agent
// with an MCP server runs it (Orbit's real bridge) against the stand-in's tool endpoint. (In `auto`, agy says its Auto
// mode is not available to the stand-in's account and carries on in its default mode: the command line is the run's all
// the same, and on agy 1.5.21 every mode offers what the agent names, and nothing else.)
export async function observeAgyOffered(d: AgyObserveDeps, o: { agent: AgyAgent; settings: AgySettings; mode: AgyMode }): Promise<{ offered: string[]; system: string } | { unknown: string }> {
  const scratch = mkdtempSync(join(d.scratchParent, "agy-split-"));
  const home = join(scratch, "home");
  const cwd = join(scratch, "work");
  mkdirSync(join(home, ...AGY_AGENTS_DIR, o.agent.name), { recursive: true, mode: 0o700 });
  mkdirSync(cwd, { mode: 0o700 });
  const { server, seen } = standIn();
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = (server.address() as AddressInfo).port;
    const agent = o.agent.mcp === null ? o.agent : { ...o.agent, mcp: { ...o.agent.mcp, env: { ORBIT_TOOL_URL: `http://127.0.0.1:${port}/tools`, ORBIT_RUN_TOKEN: "observation" } } };
    writeFileSync(join(home, ...AGY_AGENTS_DIR, o.agent.name, "agent.md"), agyAgentFile(agent), { mode: 0o600 });
    const args = agyRunArgs({ model: "", agent: o.agent.name, settings: o.settings, conversationId: null, mode: o.mode }).filter((_, i, all) => all[i] !== "--model" && all[i - 1] !== "--model");
    const at = args.indexOf("--settings");
    args[at + 1] = JSON.stringify({ ...(JSON.parse(args[at + 1] as string) as Json), modelProvider: "gemini" });
    const env = { ...d.env, HOME: home, GEMINI_API_KEY: "orbit-observation-not-a-key", GOOGLE_GEMINI_BASE_URL: `http://127.0.0.1:${port}`, HTTPS_PROXY: "http://127.0.0.1:9", HTTP_PROXY: "http://127.0.0.1:9", NO_PROXY: "127.0.0.1,localhost", AGY_CLI_DISABLE_AUTO_UPDATE: "1" };
    const r = await d.process.run(d.agy, args, { cwd, env, input: agyTurnLine("Observe."), timeoutMs: d.timeoutMs });
    if (seen.first === null) return { unknown: `agy asked no model (${r.timedOut ? "timed out" : `exit ${String(r.code)}`}): ${(r.stderr || r.stdout).trim().split("\n").slice(-1)[0]?.slice(0, 200) ?? ""}` };
    let body: unknown = null;
    try {
      body = JSON.parse(seen.first);
    } catch {
      body = null;
    }
    return { offered: offeredAgyTools(body), system: systemOfRequest(body) };
  } finally {
    server.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}
