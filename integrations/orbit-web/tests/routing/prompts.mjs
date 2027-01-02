#!/usr/bin/env node
// WHAT A CEO IS TOLD BEFORE THEY CHOOSE WHO DOES A PIECE OF WORK (0.9.1): each company of companies.json is set up on a real
// Orbit Web, as a person would, each case of cases.json is given to its CEO, and what Orbit Web sends the CEO's AI for it is
// written to a file: the system prompt, the message and the tools, word for word. Nobody answers here. Somebody else does,
// and score.mjs says how often the work went to the right place (README.md).
//
//   node tests/routing/prompts.mjs --out=<folder> [--companies=sen-vang,…] [--root=<another checkout's integrations/orbit-web>]
//
// It needs what the browser tests need (tests/ui/lib/boot.mjs): the API's compiled tests, the web app's build and
// ORBIT_WEB_TEST_DATABASE_URL. With --root an older Orbit Web is asked, which is compiled and built at that place.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = dirname(fileURLToPath(import.meta.url));
const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const json = (name) => JSON.parse(readFileSync(join(HERE, name), "utf8"));
const root = resolve(arg("root", join(HERE, "..", "..")));
const out = resolve(arg("out", join(HERE, "told")));
const companies = json("companies.json");
const wanted = arg("companies", Object.keys(companies).join(",")).split(",");
const { cases } = json("cases.json");

const { boot } = await import(pathToFileURL(join(root, "tests", "ui", "lib", "boot.mjs")).href);
const { ok, Org } = await import(pathToFileURL(join(root, "tests", "ui", "lib", "org.mjs")).href);

const ctx = await boot({ host: { cpuMillis: 64_000, memoryMiB: 262_144, storageMiB: 4_000_000 } });
// The case whose CEO is at work, and what it was told.
let asked = null;

async function toolsOf(t) {
  const r = await fetch(`${t.bridge.url}/list`, { method: "POST", headers: { "x-orbit-run-token": t.bridge.token, "x-orbit-web": "1" } });
  return (await r.json()).tools;
}

async function setUp(id) {
  const c = companies[id];
  const org = new Org(ctx, await ctx.h.as(id, { fullName: "The owner" }));
  await org.start(c.name);
  for (const d of c.departments) {
    await org.department(d.name);
    if (d.purpose === "") continue;
    const now = ok(await org.b.get("/api/office/roster"), "the roster").departments.find((x) => x.id === org.dept[d.name]);
    ok(await org.b.send("PATCH", `/api/office/departments/${now.id}`, { responsibilities: d.purpose }, { "if-match": `"${now.version}"` }), `what ${d.name} is for`);
  }
  await org.hire(c.ceo.name, { title: c.ceo.title, duties: c.ceo.duties });
  for (const d of c.departments) for (const p of d.people) await org.hire(p.name, { department: d.name, title: p.title, duties: p.duties });
  await org.ready(Object.keys(org.ids), 120_000);
  await org.appoint("ceo", c.ceo.name);
  for (const d of c.departments) for (const p of d.people.filter((x) => x.lead === true)) await org.appoint("manager", p.name, d.name);
  return org;
}

const text = (told) => [`# SYSTEM PROMPT\n\n${told.system}`, `# MESSAGE\n\n${told.message}`, `# TOOLS\n\n${told.tools.map((t) => `## ${t.name}\n\n${t.description}\n\nInput: ${JSON.stringify(t.inputSchema)}`).join("\n\n")}`].join("\n\n");

try {
  for (const id of wanted) {
    const org = await setUp(id);
    org.on(() => asked !== null && asked.told === null, async (t) => {
      const system = t.args[t.args.indexOf("--append-system-prompt") + 1];
      asked.told = { system, message: t.prompt, tools: await toolsOf(t) };
    });
    for (const c of cases.filter((x) => x.company === id)) {
      asked = { id: c.id, told: null };
      const mission = ok(
        await org.b.send("POST", "/api/missions", { title: c.title, goal: c.goal, target: { kind: "ceo" }, whenBusy: "enqueue", deliverables: c.deliverables.map((name) => ({ name, required: true })), acceptanceCriteria: [] }, { "idempotency-key": `routing-${c.id}-${Date.now()}` }),
        c.id,
      ).missionId;
      await ctx.eventually(async () => asked.told, (told) => told !== null, 60_000);
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, `${c.id}.md`), `${text(asked.told)}\n`);
      process.stdout.write(`${c.id}: ${asked.told.message.length} characters\n`);
      // (The CEO has one piece of work at a time: this one is called off once its attempt is over.)
      const rootOf = (m) => m.assignments.find((a) => a.parentId === null);
      const over = await ctx.eventually(() => org.missionDetail(mission), (m) => rootOf(m).state === "BLOCKED", 60_000);
      ok(await org.b.send("POST", `/api/assignments/${rootOf(over).id}/cancel`, { reason: "it was only asked about" }, { "if-match": `"${rootOf(over).version}"` }), "call it off");
      await ctx.eventually(() => org.missionDetail(mission), (m) => rootOf(m).state === "CANCELLED", 60_000);
    }
  }
} finally {
  await ctx.h.close();
}
