import assert from "node:assert/strict";
import { test } from "node:test";
import { agyCapabilities } from "./runtimes.js";
import { agySplitVerdict, agyToollessVerdict, offeredAgyTools, systemOfRequest } from "./agy-split.js";

// A Gemini request as agy 1.5.21 sent it (shortened): the tools it offers, and its system prompt.
const request = (names: string[], system = "orbit-observation: you answer with words only.") => ({ contents: [], systemInstruction: { parts: [{ text: `<System Prompt>\n${system}\n</System Prompt>` }] }, tools: [{ functionDeclarations: names.map((name) => ({ name })) }] });

test("what a request offers is read from the request itself, never from agy's own init line", () => {
  assert.deepEqual(offeredAgyTools(request(["manage_task", "read_file"])), ["manage_task", "read_file"]);
  assert.deepEqual(offeredAgyTools({ tools: [{ googleSearch: {} }] }), ["<googleSearch>"], "a built-in of the API is a tool too");
  assert.deepEqual(offeredAgyTools(null), []);
  assert.equal(systemOfRequest(request([])), "<System Prompt>\norbit-observation: you answer with words only.\n</System Prompt>");
});

test("a tool-less answer: nothing offered but this conversation's background tasks, and Orbit's fixed prompt reached the model", () => {
  const prompt = "orbit-observation: you answer with words only.";
  assert.deepEqual(agyToollessVerdict({ offered: ["manage_task"], system: systemOfRequest(request([])), prompt }), { split: "yes", reason: null });
  assert.deepEqual(agyToollessVerdict({ offered: ["manage_task", "read_file", "run_command"], system: prompt, prompt }), { split: "no", reason: "it offers the model tools: read_file, run_command" });
  assert.equal(agyToollessVerdict({ offered: [], system: "another prompt", prompt }).split, "no");
});

test("an employee's model plane: the bridge's tools, the MCP readers and the background tasks only -- and Orbit's hand-in among them", () => {
  assert.deepEqual(agySplitVerdict({ offered: ["mcp_orbit_tools_submit_handoff", "list_resources", "read_resource", "manage_task"], server: "orbit_tools" }), { split: "yes", reason: null });
  assert.equal(agySplitVerdict({ offered: ["mcp_orbit_tools_submit_handoff", "run_command"], server: "orbit_tools" }).reason, "it offers the model tools of its own: run_command");
  assert.equal(agySplitVerdict({ offered: ["mcp_other_x", "mcp_orbit_tools_submit_handoff"], server: "orbit_tools" }).split, "no", "another server's tool is not Orbit's");
  assert.equal(agySplitVerdict({ offered: ["manage_task"], server: "orbit_tools" }).reason, "Orbit's tools did not reach the model");
});

test("an employee's model plane that may search: the same, and agy's web search -- which must reach the model, and is never offered unasked", () => {
  const offered = ["search_web", "mcp_orbit_tools_submit_handoff", "list_resources", "read_resource", "manage_task"];
  assert.deepEqual(agySplitVerdict({ offered, server: "orbit_tools", search: true }), { split: "yes", reason: null });
  assert.equal(agySplitVerdict({ offered, server: "orbit_tools" }).reason, "it offers the model tools of its own: search_web");
  assert.equal(agySplitVerdict({ offered: offered.slice(1), server: "orbit_tools", search: true }).reason, "its web search did not reach the model");
  assert.equal(agySplitVerdict({ offered: [...offered, "run_command"], server: "orbit_tools", search: true }).reason, "it offers the model tools of its own: run_command");
});

test("agy's capabilities, from its help: print mode, its stream, a conversation by id; its search and the split OBSERVED, never read from help", () => {
  const help = "Usage of antigravity:\n  --conversation  Resume a previous conversation by ID\n  --output-format  Output format\n  --print  Run a single prompt non-interactively\n";
  assert.deepEqual(agyCapabilities(help), { start: "yes", stream: "yes", cancel: "yes", resume: "yes", usage: "yes", webSearch: "unknown", toolPlaneSplit: "unknown", pluginObservation: "no" });
  assert.equal(agyCapabilities(null).start, "unknown");
});
