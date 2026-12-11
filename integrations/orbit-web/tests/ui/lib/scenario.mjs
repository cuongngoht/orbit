// The organizations the UI evidence is taken on, each made through the real engine (routes, admission, worker, the
// scripted CLIs) -- never by writing rows.
import { DEFAULT_PRESETS } from "@orbit-web/contracts";
import { handIn, Org } from "./org.mjs";

const LIVE = ["starting", "running", "unknown"];

// Runs executing now, of one account (or of the whole deployment): attempts and CEO conversation runs alike.
export async function liveRuns(h, accountId = null) {
  const runs = await h.sql(`SELECT count(*)::int AS n FROM workforce.runs WHERE state = ANY($1) AND ($2::uuid IS NULL OR account_id = $2)`, [LIVE, accountId]);
  const talks = await h.sql(`SELECT count(*)::int AS n FROM workforce.conversation_runs WHERE state IN ('starting', 'running') AND ($1::uuid IS NULL OR account_id = $1)`, [accountId]);
  return runs[0].n + talks[0].n;
}

const unit = (m, key) => m.assignments.find((a) => (key === null ? a.parentId === null : a.unitKey === key));
const gate = () => {
  let open;
  const opened = new Promise((r) => (open = r));
  return { opened, open };
};

// THE ACCEPTANCE SCENARIO (the release's UX acceptance): one CEO, two departments with their managers, nine employees.
// Research's manager Minh has handed a part to Oanh, who has handed it in: the part waits for Minh's review. Finance's
// manager Hoa has a new mission she has not started. Neither can start: the host the account shares is held by another
// company's long run (Contoso's), so Minh's review waits for resources, and review-first scheduling (0.8.2) keeps the
// capacity that review needs for it, so Hoa's new work waits behind it (`reserved_for_reviews`) -- even though her
// small attempt would fit on the host. Both are waits the engine keeps without an owner decision. So NOTHING of
// Northwind executes and no owner decision is open: the Office must say who each occupied employee waits for, and must
// not call anybody "working". (Minh's profile asks more CPU than the host has left; Hoa's asks less.)
export async function seedAcceptance(ctx) {
  const org = new Org(ctx);
  await org.start("Northwind Trading");
  for (const d of ["Research", "Finance"]) await org.department(d);
  const developer = DEFAULT_PRESETS.find((p) => p.id === "developer");
  await org.hire("An", { title: "Chief executive", lead: true, duties: "Runs the company." });
  await org.hire("Minh", { department: "Research", title: "Research manager", lead: true, preset: developer });
  for (const name of ["Oanh", "Lan", "Tuan"]) await org.hire(name, { department: "Research", title: "Research analyst" });
  await org.hire("Hoa", { department: "Finance", title: "Finance manager", lead: true });
  await org.hire("Binh", { department: "Finance", title: "Accountant", preset: developer });
  for (const name of ["Chi", "Dung"]) await org.hire(name, { department: "Finance", title: "Accountant" });
  await org.ready();
  await org.appoint("ceo", "An");
  await org.appoint("manager", "Minh", "Research");
  await org.appoint("manager", "Hoa", "Finance");
  await org.grant("Minh", "Oanh");
  await org.grant("Hoa", "Binh");
  await org.budget({ maxConcurrent: 1 });

  // The host's employee CPU left for others once Contoso's run holds it: less than Minh's attempt needs (his profile +
  // the model plane), more than Hoa's -- so what holds Hoa back is the capacity kept for Minh's review, never the host.
  const res = await org.resources();
  const plane = res.modelPlane.find((m) => m.runtime === "claude") ?? { cpuMillis: 500, memoryMiB: 1024 };
  const usable = res.capacity.usable.cpuMillis;
  const big = developer.profile.cpuMillis + plane.cpuMillis;
  const small = DEFAULT_PRESETS[0].profile.cpuMillis + plane.cpuMillis;
  const hogCpu = usable - Math.floor((big + small) / 2) - plane.cpuMillis;
  if (hogCpu < 250) throw new Error(`the host is too small for the scenario (usable ${usable} millicores)`);

  const oanh = gate();
  const hog = gate();
  const reviewed = (p) => p.includes("The parts you gave your team");
  org.on((p) => p.includes("[ux-research]") && !reviewed(p), async (t) => {
    await t.call("delegate", { parts: [{ key: "draft", employee: "Oanh", title: "Market draft", goal: "[ux-part:draft] Draft the market summary.", deliverables: ["draft.md"], criteria: ["Names three markets"] }] });
  });
  org.on("[ux-part:draft]", async (t) => {
    await oanh.opened;
    await handIn(t, "draft.md", "Market draft");
  });
  // Hoa delegates once she runs: after `release()` (Contoso's run ends and Minh's review has run), never in the seed.
  org.on((p) => p.includes("[ux-finance]") && !reviewed(p), async (t) => {
    await t.call("delegate", { parts: [{ key: "ledger", employee: "Binh", title: "Ledger check", goal: "[ux-part:ledger] Reconcile the quarter's ledger.", deliverables: ["ledger.md"], criteria: ["Totals reconcile"] }] });
  });
  org.on("[ux-hog]", async (t) => {
    await hog.opened;
    await handIn(t, "report.md", "Load test");
  });

  // 1. Research: Minh gives Oanh the draft (delegating ends his attempt); Oanh's attempt runs and holds the account's
  //    one slot.
  const research = await org.mission("Market summary", "[ux-research] Summarize the three markets we could enter next.", { kind: "department", name: "Research" });
  await ctx.eventually(() => org.missionDetail(research), (m) => unit(m, "draft")?.state === "RUNNING", 30_000);
  // 2. Another company on the same host starts a long run that holds most of its CPU.
  const contoso = new Org(ctx, await ctx.h.as("contoso"));
  await contoso.start("Contoso Labs");
  await contoso.hire("Quinn", { title: "Load tester", profile: { ...DEFAULT_PRESETS[0].profile, presetId: null, cpuMillis: hogCpu } });
  await contoso.ready();
  const load = await contoso.mission("Load test", "[ux-hog] Run the long load test.", { kind: "employee", name: "Quinn" });
  await ctx.eventually(() => contoso.missionDetail(load), (m) => unit(m, null)?.state === "RUNNING", 30_000);
  // 3. Finance: Hoa's mission waits for the account's slot. Oanh hands in, and the review comes first: Minh's review
  //    needs more CPU than the host has left, so it waits for resources, and Hoa's new work waits behind the capacity
  //    held for it (her small attempt would fit on the host).
  const finance = await org.mission("Quarter close", "[ux-finance] Close the quarter's books.", { kind: "department", name: "Finance" });
  oanh.open();
  const accountId = ctx.h.owner.accountId;
  await ctx.eventually(async () => [await org.missionDetail(research), await org.missionDetail(finance)], ([r, f]) => unit(r, null)?.state === "REVIEWING" && unit(r, "draft")?.state === "AWAITING_ACCEPTANCE" && unit(f, null)?.state === "ASSIGNED", 30_000);
  const waiting = () => ctx.h.sql(`SELECT purpose, waiting_code FROM workforce.runs WHERE account_id = $1 AND state = 'waiting_for_resources' ORDER BY purpose`, [accountId]);
  const held = await ctx.eventually(waiting, (w) => w.length === 2 && w[0].purpose === "review" && w[1].purpose === "work" && w[1].waiting_code === "reserved_for_reviews", 30_000).catch(() => null);
  if (held === null) throw new Error(`the scenario expected Minh's review waiting for resources and Hoa's work held for it, found ${JSON.stringify(await waiting())}`);
  await ctx.eventually(() => liveRuns(ctx.h, accountId), (n) => n === 0, 30_000);
  const open = await ctx.h.sql(`SELECT count(*)::int AS n FROM workforce.decisions WHERE account_id = $1 AND state = 'open'`, [accountId]);
  if (open[0].n !== 0) throw new Error(`the scenario expected no open owner decision, found ${open[0].n}`);
  return { org, missions: { research, finance }, release: () => hog.open() };
}

// AN OFFICE OF `size` EMPLOYEES for the floor's performance: departments of ten, about a third of the employees with a
// run that executes (held open until `stop()`), a few with queued work, the rest idle.
export async function seedFloor(ctx, size) {
  const org = new Org(ctx);
  await org.start(`Floor ${size}`);
  const departments = Math.max(1, Math.ceil(size / 10));
  for (let d = 0; d < departments; d += 1) await org.department(`Department ${d + 1}`);
  const names = [];
  for (let i = 0; i < size; i += 1) {
    const name = `Employee ${String(i + 1).padStart(3, "0")}`;
    names.push(name);
    await org.hire(name, { department: `Department ${(i % departments) + 1}`, preset: DEFAULT_PRESETS[0] });
  }
  await org.ready(names, 120_000);
  let stop;
  const stopped = new Promise((r) => (stop = r));
  org.on("[ux-busy]", async (t) => {
    await stopped;
    await handIn(t, "report.md", "Done");
  });
  const busy = names.filter((_, i) => i % 3 === 0);
  await org.budget({ maxConcurrent: busy.length });
  for (const name of busy) await org.mission(`Work of ${name}`, `[ux-busy] Work for ${name}.`, { kind: "employee", name });
  // A second piece of work for a few of them: queued behind the first.
  for (const name of busy.slice(0, Math.ceil(busy.length / 4))) await org.mission(`More work of ${name}`, `[ux-busy] More work for ${name}.`, { kind: "employee", name });
  await ctx.eventually(() => liveRuns(ctx.h), (n) => n >= busy.length, 60_000);
  return { org, stop };
}
