#!/usr/bin/env node
// WHAT ORBIT TODAY COSTS, MEASURED: for each number of repositories, a fresh Orbit Web (the real application on a real
// PostgreSQL) whose GitHub and Azure DevOps are the tests' own, with a thousand things that wait for one person spread over
// them and other people's things between. It says how long a reading takes and how many requests it makes -- the first, one
// that finds nothing new, one that finds ten changes --, what a whole working day does on which nothing changes, how long a
// page waits for what it shows, and whether the reading keeps a lead's review waiting.
//
//   node tests/perf/today-perf.mjs --out=tests/perf/results/<label> [--sizes=10,50,100] [--things=1000] [--requests=200]
//                                  [--rules=20] [--github-ms=0] [--azure-ms=0]
//
// The providers answer at once unless they are told how long they take: a real answer comes from a CLI that starts, signs in
// and crosses a network, and that is most of what a real reading waits for (`--github-ms`, `--azure-ms`: for each request).
// Nothing here measures GitHub or Azure DevOps themselves.
//
// It needs the API's compiled tests (`npm run test:compile -w @orbit-web/api`) and ORBIT_WEB_TEST_DATABASE_URL.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { cpus, totalmem } from "node:os";
import { dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath, pathToFileURL } from "node:url";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const SPEC = join(ROOT, "apps", "api", ".spec-dist");
const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const number = (name, fallback) => {
  const n = Number(arg(name, String(fallback)));
  if (!Number.isInteger(n) || n < 0) throw new Error(`--${name} takes a whole number`);
  return n;
};
const out = resolve(arg("out", "tests/perf/results/latest"));
const sizes = arg("sizes", "10,50,100").split(",").map(Number).filter((n) => Number.isInteger(n) && n >= 10);
const things = number("things", 1000);
const requests = number("requests", 200);
const rules = number("rules", 20);
const takes = { github: number("github-ms", 0), azure: number("azure-ms", 0) };

if (!existsSync(join(SPEC, "src", "testing", "teams-office.js"))) throw new Error("The API's tests are not compiled: npm run test:compile -w @orbit-web/api");
if (!process.env.ORBIT_WEB_TEST_DATABASE_URL) throw new Error("Set ORBIT_WEB_TEST_DATABASE_URL (node scripts/test-db.mjs starts a server in Docker).");
// What goes on by the clock goes on here when it is asked to: each round is one that is counted.
process.env.ORBIT_WEB_DISABLE_TIMERS = "1";
const load = (rel) => import(pathToFileURL(join(SPEC, rel)).href);
const { TeamsOffice, employee } = await load("src/testing/teams-office.js");
const { eventually } = await load("src/testing/harness.js");
const { TodaySyncRunner } = await load("src/contexts/today/application/sync-runner.js");
const { JobQueue } = await load("src/contexts/shared/infrastructure/jobs.js");

const pct = (xs, p) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.ceil((p / 100) * s.length) - 1)] * 10) / 10;
};
// What an employee does whose work has these words in it, to the end of that attempt: a lead leaves without a result while
// their team is at it.
class Office extends TeamsOffice {
  does = new Map();
  works(t) {
    const own = [...this.does].find(([words]) => t.prompt.includes(words))?.[1];
    return own === undefined ? super.works(t) : own(t);
  }
}
const good = (r, status = 200) => {
  if (r.status !== status) throw new Error(`answered ${r.status}: ${JSON.stringify(r.body)}`);
  return r.body;
};

// ---- one installation, and what waits for its person -------------------------------------------------------------------------

// A thousand things in the shares somebody has them who works at both: four issues, two reviews at GitHub, three work items
// and one review in Azure Repos of every ten; and in each repository five more pull requests that wait for somebody else.
const SHARES = ["issue", "work", "issue", "pull", "work", "issue", "azurePull", "work", "issue", "pull"];

function seed(kit, size) {
  const { github, azure } = kit;
  const me = github.person("an-codes", { name: "An Nguyen" });
  const other = github.person("cara", { name: "Cara Diaz" });
  const entra = randomUUID();
  const mine = azure.person("an@fabrikam.example", "An Nguyen", { tenant: entra });
  const theirs = azure.person("cara@fabrikam.example", "Cara Diaz", { tenant: entra });
  const org = azure.organization("Fabrikam", { tenant: entra, members: [mine, theirs] });
  // Three repositories of five are GitHub's; the others are Azure's, four to a project, whose board is watched too.
  const atGitHub = Math.round(size * 0.6);
  const inAzure = size - atGitHub;
  const repositories = Array.from({ length: atGitHub }, (_, i) => github.repository(`acme/service-${i + 1}`, { readers: [me, other] }));
  const projects = Array.from({ length: Math.ceil(inAzure / 4) }, (_, i) => {
    const names = Array.from({ length: Math.min(4, inAzure - i * 4) }, (__, k) => `App-${i * 4 + k + 1}`);
    return { names, project: azure.project(org, `Team ${i + 1}`, { readers: [mine, theirs], repositories: names }) };
  });
  const places = projects.flatMap(({ project, names }) => names.map((name) => ({ project, name })));
  const nth = { issue: 0, pull: 0, work: 0, azurePull: 0 };
  const made = { issues: [], pulls: [], items: [], azurePulls: [] };
  for (let i = 0; i < things; i += 1) {
    const kind = SHARES[i % SHARES.length];
    const at = nth[kind]++;
    if (kind === "issue") made.issues.push(github.work.issue(repositories[at % repositories.length], `Issue ${at + 1}`, { by: other, assignees: [me] }));
    if (kind === "pull") made.pulls.push(github.work.pullRequest(repositories[at % repositories.length], `Change ${at + 1}`, { by: other, reviewers: [me] }));
    if (kind === "work") made.items.push(azure.work.item(org, projects[at % projects.length].project, `Task ${at + 1}`, { by: theirs, assignedTo: mine }));
    if (kind === "azurePull") {
      const place = places[at % places.length];
      made.azurePulls.push(azure.work.pullRequest(org, place.project, place.name, `Change ${at + 1}`, { by: theirs, reviewers: [mine] }));
    }
  }
  for (const r of repositories) for (let i = 0; i < 5; i += 1) github.work.pullRequest(r, `Somebody else's ${i + 1}`, { by: me, reviewers: [other] });
  for (const p of places) for (let i = 0; i < 5; i += 1) azure.work.pullRequest(org, p.project, p.name, `Somebody else's ${i + 1}`, { by: mine, reviewers: [theirs] });
  return { me, mine, org, repositories, projects, places, made };
}

// Everything is chosen as a page chooses it: fifty places at a time.
async function watch(kit, there) {
  const { b } = kit;
  await kit.prefer(b, { timezone: "Asia/Ho_Chi_Minh", discoveryOn: false, syncMinutes: 30, briefingOn: true, briefingAt: "08:00" });
  const hub = await kit.connect(b, there.me);
  const dev = await kit.connect(b, there.mine);
  const some = async (connection, scopes) => {
    const chosen = [];
    for (let i = 0; i < scopes.length; i += 50) chosen.push(...(await kit.watch(b, connection, ...scopes.slice(i, i + 50))));
    return chosen;
  };
  const github = await some(hub, there.repositories.map((r) => kit.repo(r)));
  const azure = await some(dev, [...there.projects.map(({ project }) => kit.project(there.org, project)), ...there.places.map((p) => kit.azureRepo(there.org, p.project, p.name))]);
  return { github, azure };
}

// ---- what is counted -----------------------------------------------------------------------------------------------------------

const count = async (kit, sql) => Number((await kit.h.sql(`SELECT count(*) AS n FROM ${sql}`))[0].n);
const asked = (kit) => ({ github: kit.github.exchanges.length, unchanged: kit.github.unchanged, azure: kit.azure.exchanges.length });
const kept = async (kit) => ({
  jobs: await count(kit, "workforce.jobs"),
  readings: await count(kit, "today.sync_runs"),
  briefings: await count(kit, "today.briefings"),
  items: await count(kit, "today.items"),
  // Things that are not as they were found: another title, state or commit, or no longer the person's.
  changed: await count(kit, "(SELECT DISTINCT item_id FROM today.item_events WHERE type NOT IN ('found', 'round_started')) x"),
  // One thing kept twice, or told twice that it is there.
  twice: (await count(kit, "(SELECT 1 FROM today.items GROUP BY account_id, object_key HAVING count(*) > 1) x")) + (await count(kit, "(SELECT 1 FROM today.item_events WHERE type = 'found' GROUP BY item_id, round HAVING count(*) > 1) x")),
  missions: await count(kit, "workforce.missions"),
  // Whatever would have an AI do something: an employee's attempt, the CEO's, a chat with the CEO.
  ai: (await count(kit, "workforce.runs")) + (await count(kit, "workforce.conversation_runs")) + (await count(kit, "executive.turns")),
  writes: kit.github.writes().length + kit.azure.writes().length,
});
const since = (now, before) => Object.fromEntries(Object.entries(now).map(([k, v]) => [k, v - before[k]]));

// One reading of everything, as somebody asks for it: how long it took, and what it asked the providers.
async function reading(kit, sources) {
  const before = { ...asked(kit), ...(await kept(kit)) };
  const started = performance.now();
  const runs = [];
  for (const of of [sources.github, sources.azure]) for (let i = 0; i < of.length; i += 50) runs.push(await kit.ask(kit.b, ...of.slice(i, i + 50)));
  const over = await Promise.all(runs.map((r) => eventually(() => kit.run(kit.b, r.id), (x) => x.finishedAt !== null, 3_600_000)));
  const ms = performance.now() - started;
  if (over.some((r) => r.state !== "completed")) throw new Error(`a reading did not complete: ${JSON.stringify(over)}`);
  return { ms: Math.round(ms), ...since({ ...asked(kit), ...(await kept(kit)) }, before) };
}

// ---- a day on which nothing changes ---------------------------------------------------------------------------------------------

async function stillDay(kit) {
  const { b } = kit;
  await kit.prefer(b, { discoveryOn: true });
  kit.goTo("2038-01-05T00:59:00Z");
  const app = kit.h.app;
  const round = async () => {
    await app.get(TodaySyncRunner).tick();
    await app.get(TodaySyncRunner).tick();
    await app.get(JobQueue).drained(3_600_000);
    await kit.minute();
  };
  await round();
  const before = { ...asked(kit), ...(await kept(kit)) };
  const started = performance.now();
  // From 08:00 to 18:00 in Ho Chi Minh City, looked at every five minutes.
  for (let i = 0; i < 120; i += 1) {
    kit.later(5);
    await round();
  }
  return { ms: Math.round(performance.now() - started), ...since({ ...asked(kit), ...(await kept(kit)) }, before) };
}

// ---- what a page waits for --------------------------------------------------------------------------------------------------------

async function timed(read) {
  const times = [];
  for (let i = 0; i < requests; i += 1) {
    const started = performance.now();
    good(await read(i));
    times.push(performance.now() - started);
  }
  return { p50: pct(times, 50), p95: pct(times, 95), most: pct(times, 100) };
}

async function pages(kit) {
  const { b } = kit;
  const board = good(await b.get("/api/today"));
  const { today } = board.groups;
  const keys = today.items.map((i) => i.key);
  const next = today.nextCursor;
  return {
    "Today": await timed(() => b.get("/api/today")),
    "its next page": await timed(() => b.get(`/api/today/items?group=today&cursor=${encodeURIComponent(next)}`)),
    "one thing": await timed((i) => b.get(`/api/today/items/${keys[i % keys.length]}`)),
    "the briefing": await timed(() => b.get(`/api/today/briefings/${board.briefing.period}`)),
    "Activity": await timed(() => b.get("/api/activity")),
    "Activity, what ran": await timed(() => b.get("/api/activity/log")),
  };
}

// ---- reviews first -----------------------------------------------------------------------------------------------------------------

// A lead's review of what their team handed in, asked for `times` one after another: how long each waited for its turn.
async function reviews(kit, times) {
  const { b } = kit;
  const waited = [];
  for (let i = 0; i < times; i += 1) {
    const marker = `[part ${randomUUID()}]`;
    kit.does.set(marker, async (t) => {
      if (t.prompt.includes(`${marker} Lead it.`)) {
        if (!t.prompt.includes("The parts you gave your team")) return void (await t.call("delegate", { parts: [{ key: "a", employee: "Tam", title: "The part", goal: `${marker} Do the part.`, deliverables: ["summary.md"] }] }));
        await t.call("review_unit", { part: "a", decision: "accept" });
      }
      await t.call("write_file", { path: "/output/summary.md", content: "Done.\n" });
      await t.call("submit_handoff", { summary: "Done." });
    });
    const body = { title: `Work ${i + 1}`, goal: `${marker} Lead it.`, targetEmployeeId: kit.who.Mai, whenBusy: "enqueue", deliverables: [{ name: "summary.md", required: true }], acceptanceCriteria: [] };
    const { missionId } = good(await b.send("POST", "/api/missions", body, { "Idempotency-Key": randomUUID() }), 201);
    await kit.accept(missionId);
    kit.does.delete(marker);
    const [r] = await kit.h.sql("SELECT extract(epoch FROM r.started_at - r.created_at) * 1000 AS ms FROM workforce.runs r JOIN workforce.assignments a ON a.id = r.assignment_id WHERE a.mission_id = $1 AND r.purpose = 'review' ORDER BY r.created_at LIMIT 1", [missionId]);
    waited.push(Number(r.ms));
  }
  return { p50: pct(waited, 50), p95: pct(waited, 95), most: pct(waited, 100) };
}

async function reviewsFirst(kit, sources) {
  await kit.prefer(kit.b, { discoveryOn: false });
  const quiet = await reviews(kit, 20);
  let going = true;
  let read = 0;
  const readings = (async () => {
    while (going) {
      await reading(kit, sources);
      read += 1;
    }
  })();
  const busy = await reviews(kit, 20).finally(() => (going = false));
  await readings;
  return { quiet, busy, read };
}

// ---- one size, and the page it makes -------------------------------------------------------------------------------------------------

async function measure(size) {
  const kit = new Office("https://orbit.example.com");
  kit.goTo("2038-01-04T02:00:00Z");
  await kit.open("Acme");
  try {
    const there = seed(kit, size);
    const sources = await watch(kit, there);
    // A company as it is: a lead and one of their team, and the rules somebody made.
    await kit.department("Engineering");
    await kit.hire("Mai", "Engineering", { manages: true });
    await kit.hire("Tam", "Engineering");
    const { source } = good(await kit.b.send("POST", "/api/automation/sources", { name: "Orders", kind: "generic_webhook" }), 201);
    for (let i = 0; i < rules; i += 1) {
      const work = await kit.work(source, employee("Mai"), { department: "Engineering" });
      good(await kit.rule({ ...kit.ruleDocument(source, work), eventTypes: ["order.made"], input: { conversation: { value: "orders" } } }), 201);
    }
    kit.github.takes = takes.github;
    kit.azure.takes = takes.azure;
    const first = await reading(kit, sources);
    const again = await reading(kit, sources);
    for (let i = 0; i < 4; i += 1) kit.github.work.edit(there.made.issues[i * 7], { title: `Issue ${i * 7 + 1}, said better` });
    for (let i = 0; i < 2; i += 1) kit.github.work.push(there.made.pulls[i * 7]);
    for (let i = 0; i < 3; i += 1) kit.azure.work.change(there.made.items[i * 7], { state: "Active" });
    kit.azure.work.push(there.made.azurePulls[0]);
    kit.later(5);
    const changed = await reading(kit, sources);
    if (first.items !== things || again.items + again.changed !== 0 || changed.changed !== 10) throw new Error(`a reading missed something: ${JSON.stringify({ first, again, changed })}`);
    kit.github.takes = kit.azure.takes = 0;
    const day = await stillDay(kit);
    const page = await pages(kit);
    kit.github.takes = takes.github;
    kit.azure.takes = takes.azure;
    const led = await reviewsFirst(kit, sources);
    return { size, sources: sources.github.length + sources.azure.length, things, first, again, changed, day, page, reviews: led, now: await kept(kit) };
  } finally {
    await kit.h.close();
  }
}

mkdirSync(out, { recursive: true });
const results = [];
for (const size of sizes) {
  const r = await measure(size);
  results.push(r);
  process.stdout.write(`${JSON.stringify(r)}\n`);
}

const seconds = (ms) => `${(ms / 1000).toFixed(1)} s`;
const table = (head, rows) => [`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`, ...rows.map((r) => `| ${r.join(" | ")} |`)];
const of = (t) => `${t.p50} / ${t.p95}`;
const slow = takes.github + takes.azure > 0;
const lines = [
  "# What Orbit Today costs",
  "",
  `Orbit Web 0.9.0 on ${cpus().length} CPUs (${cpus()[0]?.model.trim() ?? "unknown"}) with ${Math.round(totalmem() / 1024 ** 3)} GiB, Node ${process.versions.node}, PostgreSQL beside it; ${new Date().toISOString()}. The providers are the tests' own and ${slow ? `take ${takes.github} ms (GitHub) and ${takes.azure} ms (Azure DevOps) for each request while something is read` : "answer at once"}.`,
  "",
  "## A reading of everything",
  "",
  ...table(
    ["Repositories", "Places watched", "Things that wait", "Reading", "Took", "Requests to GitHub", "of them unchanged", "Requests to Azure DevOps", "Jobs", "New things", "Seen to have changed", "Kept or told twice"],
    results.flatMap((r) => [["the first", r.first], ["nothing changed", r.again], ["ten changed", r.changed]].map(([name, x]) => [r.size, r.sources, r.things, name, seconds(x.ms), x.github, x.unchanged, x.azure, x.jobs, x.items, x.changed, x.twice])),
  ),
  "",
  "## A working day on which nothing changes",
  "",
  "08:00 to 18:00, each place read every 30 minutes, looked at every five.",
  "",
  ...table(
    ["Repositories", "Requests to GitHub", "of them unchanged", "Requests to Azure DevOps", "Readings", "Jobs", "Briefings", "New things", "Changed", "Kept or told twice", "Missions", "Turns of an AI", "Writes to a provider"],
    results.map((r) => [r.size, r.day.github, r.day.unchanged, r.day.azure, r.day.readings, r.day.jobs, r.day.briefings, r.day.items, r.day.changed, r.day.twice, r.day.missions, r.day.ai, r.day.writes]),
  ),
  "",
  "## What a page waits for",
  "",
  `${requests} requests one after another, in milliseconds: p50 / p95. Rules enabled: ${rules}.`,
  "",
  ...table(["Repositories", ...Object.keys(results[0]?.page ?? {})], results.map((r) => [r.size, ...Object.values(r.page).map(of)])),
  "",
  "## A lead's review",
  "",
  "How long the attempt that reviews what a team handed in waited to begin, in milliseconds: p50 / p95 of twenty, one after another, with nothing being read and while everything is read over and over.",
  "",
  ...table(["Repositories", "Nothing is read", "Everything is read", "Readings meanwhile"], results.map((r) => [r.size, of(r.reviews.quiet), of(r.reviews.busy), r.reviews.read])),
  "",
];
writeFileSync(join(out, "TODAY.md"), lines.join("\n"));
writeFileSync(join(out, "today.json"), `${JSON.stringify({ things, requests, rules, takes, results }, null, 2)}\n`);
