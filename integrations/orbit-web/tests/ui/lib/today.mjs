// A PERSON'S OWN DAY, for the UI evidence (0.9.0): Ann, who runs a small company of her own on the same installation, and
// whose work is in three repositories, two projects and Orbit itself. She signs in at both providers through the pages'
// own routes and chooses what is watched -- one repository paused, one project she can no longer read, one repository whose
// last readings got no answer -- so her day is never quite complete, and the page has to say so.
//
// What is hers: an overdue issue that changed since she looked at it, an issue with a milestone, two reviews asked of her
// at GitHub and one in Azure Repos, a work item due today, a question an employee stopped at, and two results that wait for
// her. One of them came of an issue she gave to Engineering, which stands among what she handed over. What ended: an issue
// that was closed, and a review she gave.
//
// What she planned with it: the payments first, an hour tomorrow for one review and half an hour that runs into it for
// another, one put off until ten minutes ago, one that waits for somebody. Her briefing is made each day at the hour it is
// now where she is: yesterday's was her first, today's says what happened since. The clock she lives by is set back for
// what was before, and is this machine's again at the end.
//
// An, her CEO, may read it: he wrote a plan of the day from its briefing, which she has not taken yet, and answered a
// question of hers about it.
//
// Nothing here writes a row: the work is made in the providers' fakes and by the scripted employees, and Orbit finds it by
// its own readings, and tells what is due by its own rounds.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { dayPlan, decision, departmentIn, workIn } from "./ceo.mjs";
import { handIn, ok, Org, without } from "./org.mjs";

const MINUTE = 60_000;
const DAY = 1_440 * MINUTE;
// She lives where it is morning now, whenever this runs: a day has to have some of it left to be planned.
const hourIn = (timeZone) => Number(new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", hourCycle: "h23" }).format(Date.now()));
const ZONE = ["Asia/Ho_Chi_Minh", "Europe/Berlin", "America/New_York", "America/Los_Angeles", "Pacific/Auckland"].find((z) => hourIn(z) >= 6 && hourIn(z) < 14) ?? "UTC";

// The day and the hour it is where she is, at an instant.
const inHers = (at) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(at).map((x) => [x.type, x.value]));
  return { day: `${p.year}-${p.month}-${p.day}`, time: `${p.hour}:${p.minute}` };
};
const inDays = (n) => inHers(Date.now() + n * DAY).day;
// The midnight her day began at, as Azure Boards keeps a date somebody picked there.
const midnight = () => {
  const [h, m] = inHers(Date.now()).time.split(":").map(Number);
  return new Date((Math.floor(Date.now() / MINUTE) - (h * 60 + m)) * MINUTE).toISOString();
};
const milestone = (title, days) => ({ title, dueOn: `${inDays(days)}T08:00:00Z` });

// Signs in at a provider as its page does it: `enter` is handed the code, for the person to allow it there. The connection.
export async function signInAt(ctx, b, provider, enter) {
  const at = `/api/today/connections/${provider}/sign-in`;
  ok(await b.send("POST", at, {}), `sign in at ${provider}`);
  const read = async () => ok(await b.get(at), `the sign-in at ${provider}`);
  enter((await ctx.eventually(read, (v) => v.flow.code !== null, 10_000)).flow.code);
  await ctx.eventually(read, (v) => v.flow.state === "connected", 10_000);
  return ok(await b.get("/api/today/connections"), "connections").providers.find((p) => p.provider === provider).connection;
}

// Her company: a CEO; one employee stopped at a question, one handed in a result; and Engineering, which may read the
// company's repository, and whose lead says of what she is given what she found.
async function seedCompany(ctx, b) {
  const org = new Org(ctx, b);
  await org.start("Kite Commerce");
  await org.department("Engineering");
  await org.hire("Lan", { title: "Pricing analyst" });
  await org.hire("Khoa", { title: "Operations analyst" });
  await org.hire("Mai", { department: "Engineering", title: "Storefront engineer" });
  await org.hire("An", { title: "Chief executive" });
  await org.ready();
  await org.appoint("manager", "Mai", "Engineering");
  await org.appoint("ceo", "An");
  ctx.installationLists("kite-commerce/storefront");
  ok(await b.send("POST", "/api/company/repositories", { source: "github", id: "kite-commerce/storefront" }), "the company's repository");
  org.on("[day-receipt]", (t) => handIn(t, "analysis.md", "The receipt takes the currency of the shop, not of the order. One line in the receipt's template says which."));
  org.on("[day-pricing]", (t) => t.call("ask_question", { question: "The market summary names two price points, 19 and 29 a month. Which one do we enter with?" }));
  org.on("[day-vendors]", (t) => handIn(t, "vendors.md", "Three payment providers compared"));
  const pricing = await org.mission("Price the starter plan", "[day-pricing] Propose a price for the starter plan.", { kind: "employee", name: "Lan" });
  const vendors = await org.mission("Compare the payment providers", "[day-vendors] Compare the three payment providers we could use.", { kind: "employee", name: "Khoa" }, "vendors.md", new Date(Date.now() + DAY).toISOString());
  const state = (id) => async () => (await org.missionDetail(id)).assignments[0].state;
  await ctx.eventually(state(pricing), (s) => s === "BLOCKED", 30_000);
  await ctx.eventually(state(vendors), (s) => s === "AWAITING_ACCEPTANCE", 30_000);
  return org;
}

// What is hers at each provider, before Orbit has read any of it.
function seedGitHub(github) {
  const ann = github.person("ann-codes", { name: "Ann Nguyen" });
  const binh = github.person("binh-codes", { name: "Binh Tran" });
  const [storefront, pricing] = ["kite-commerce/storefront", "kite-commerce/pricing-service", "kite-commerce/warehouse-sync", "ann-codes/notes"].map((name) => github.repository(name, { writers: [ann], private: !name.startsWith("ann-codes/") }));
  const { work } = github;
  const address = work.issue(storefront, "The invoice cuts a long address", { by: binh, assignees: [ann], milestone: milestone("November release", -3) });
  const banner = work.issue(storefront, "Remove the old banner", { by: binh, assignees: [ann] });
  const cache = work.pullRequest(pricing, "Cache the price list", { by: binh, reviewers: [ann] });
  work.issue(storefront, "Checkout loses the discount when the cart changes", { by: binh, assignees: [ann], milestone: milestone("December release", 1), type: "Bug" });
  work.issue(storefront, "The receipt shows the wrong currency", { by: binh, assignees: [ann], type: "Bug" });
  work.pullRequest(storefront, "Keep the discount with the cart", { by: binh, reviewers: [ann] });
  work.pullRequest(pricing, "Round prices the way the invoice does", { by: binh, reviewers: [ann] });
  return { ann, address, banner, cache };
}

function seedAzure(azure) {
  const tenant = randomUUID();
  const ann = azure.person("ann@kite-commerce.example", "Ann Nguyen", { tenant });
  const cuong = azure.person("cuong@kite-commerce.example", "Cuong Le", { tenant });
  const org = azure.organization("kite-commerce", { tenant, members: [ann] });
  const orders = azure.project(org, "Order platform", { repositories: ["order-api", "order-worker"] });
  azure.work.item(org, orders, "Reconcile yesterday's payments", { by: cuong, assignedTo: ann, dates: { "Microsoft.VSTS.Scheduling.DueDate": midnight() } });
  azure.work.pullRequest(org, orders, "order-api", "Retry a payment once, and only once", { by: cuong, reviewers: [ann] });
  const people = azure.project(org, "People portal", { readers: [ann], repositories: ["portal"] });
  return { ann, people };
}

// Her side of it, as the pages do it.
class HerDay {
  constructor(ctx, b) {
    Object.assign(this, { ctx, b });
  }

  // It is this many minutes before now, for her.
  before(minutes) {
    this.ctx.clock.ahead = -minutes * MINUTE;
  }

  board = async () => ok(await this.b.get("/api/today"), "today");
  over = () => this.ctx.eventually(async () => ok(await this.b.get("/api/today/sync-runs"), "readings").runs, (runs) => runs.length > 0 && runs.every((r) => !["queued", "running"].includes(r.state)), 30_000);

  async choose(connectionId, scopes) {
    const { sources } = ok(await this.b.send("POST", "/api/today/sources", { connectionId, scopes }), "choose sources");
    await this.over();
    return sources;
  }

  async read(asked = {}) {
    ok(await this.b.send("POST", "/api/today/sync", asked), "read now");
    await this.over();
  }

  async prefer(change) {
    const now = ok(await this.b.get("/api/today/preferences"), "preferences");
    ok(await this.b.send("PUT", "/api/today/preferences", { ...without(now, "saved", "nextBriefing", "updatedAt", "version"), ...change }, { "if-match": `"${now.version}"` }), "how her day runs");
  }

  async named(title) {
    const { groups } = await this.board();
    const found = Object.values(groups).flatMap((g) => g.items).find((i) => i.title === title);
    assert.ok(found, `"${title}" is on her list`);
    return found;
  }

  async plan(title, change) {
    const { key, plan } = await this.named(title);
    ok(await this.b.send("PATCH", `/api/today/items/${encodeURIComponent(key)}/plan`, change, { "if-match": `"${plan.version}"` }), `plan "${title}"`);
  }

  // Gives it to a department, once she saw what would be given. Its key, and the mission's id.
  async give(title, departmentId, work) {
    const { key } = await this.named(title);
    const at = `/api/today/items/${encodeURIComponent(key)}`;
    const asked = { work: { departmentId, acceptanceCriteria: [], due: null, ...work } };
    const { basis } = ok(await this.b.send("POST", `${at}/delegation-preview`, asked), `what of "${title}" would be given`);
    const { mission } = ok(await this.b.send("POST", `${at}/delegate`, { ...asked, basis }, { "idempotency-key": `day-${randomUUID()}` }), `give "${title}" away`);
    return { key, mission: mission.missionId };
  }
}

// What An makes of her day, by the labels it was given: the order, a reason for each, and what Orbit cannot know.
const planOfHerDay = (prompt) => {
  const w = (title) => workIn(prompt, title);
  const items = [
    { work: w("Reconcile yesterday's payments"), why: "It is due today, and you pinned it.", minutes: 45 },
    { work: w("Keep the discount with the cart"), why: `Binh waits for it, and it mends ${w("Checkout loses the discount")}, which is due tomorrow.`, minutes: 30, evidence: [w("Checkout loses the discount")] },
    { work: w("The invoice cuts a long address"), why: "It is overdue. Nothing about it needs you in person.", minutes: 60, department: departmentIn(prompt, "Engineering") },
    { work: w("Retry a payment once, and only once"), why: "Cuong waits for it.", minutes: 45 },
  ];
  return `${dayPlan({ summary: "The payments first, then the review that holds the checkout. The invoice could go to Engineering.", items, unclear: ["Whether the payments provider has answered about the discount."] })}\n\n${decision()}`;
};

// She lets An read what waits for her, and have a plan of the day by itself; and once it is there, asks one thing.
async function seedCeo(ctx, b) {
  const now = ok(await b.get("/api/executive/day/settings"), "what An is given");
  const receiver = { runtime: now.runsOn.runtime, connectionId: now.runsOn.connectionId };
  const allowed = { ...without(now, "saved", "updatedAt", "version", "runsOn", "noneRuns", "connected", "briefing"), readsToday: true, receiver, plansDay: true, planDays: [1, 2, 3, 4, 5, 6, 7] };
  ok(await b.send("PUT", "/api/executive/day/settings", allowed, { "if-match": `"${now.version}"` }), "let An read it");
  ctx.ceo.answer = planOfHerDay;
  await ctx.minute();
  const { plan } = await ctx.eventually(async () => ok(await b.get("/api/executive/day"), "her day with An"), (d) => d.preparing === null && d.plan !== null, 30_000);
  ctx.ceo.answer = (prompt) => `One of them: Engineering looked into the receipt, and what it found waits for you.\n\n${decision({ work: [workIn(prompt, "The receipt shows the wrong currency")] })}`;
  const { conversationId } = ok(await b.send("POST", "/api/executive/conversations", { text: "Which of my work already has a mission?" }, { "idempotency-key": `day-${randomUUID()}` }), "ask An");
  await ctx.eventually(async () => ok(await b.get(`/api/executive/conversations/${conversationId}`), "what An said"), (c) => c.turns.every((t) => t.state === "completed"), 30_000);
  return { plan: `plan:${plan.id}`, conversation: conversationId };
}

export async function seedToday(ctx) {
  const { github, azure } = ctx;
  const now = Date.now();
  const b = await ctx.h.as("ann", { fullName: "Ann Nguyen" });
  const her = new HerDay(ctx, b);
  // Three days ago it was given to her.
  her.before(4_320);
  const hers = seedGitHub(github);
  const atWork = seedAzure(azure);

  // Yesterday, half an hour before her first briefing: what is watched at GitHub, one repository of it paused.
  her.before(1_470);
  await her.prefer({ timezone: ZONE, workDays: [1, 2, 3, 4, 5, 6, 7], briefingAt: inHers(now).time, quietHours: null });
  const hub = await signInAt(ctx, b, "github", (code) => github.approve(code, hers.ann));
  const repository = (name) => ({ kind: "github_repository", organization: "kite-commerce", project: null, name, scopeKey: null });
  const watched = await her.choose(hub.id, ["storefront", "pricing-service", "warehouse-sync"].map(repository));
  const paused = ok(await b.get("/api/today/sources"), "sources").find((s) => s.id === watched.find((w) => w.name === "warehouse-sync").id);
  ok(await b.send("POST", `/api/today/sources/${paused.id}/pause`, undefined, { "if-match": `"${paused.version}"` }), "pause");
  her.before(1_439);
  await ctx.minute();

  // She looked at the overdue issue, and then its date moved; the banner was closed, and she gave her review.
  const late = await her.named("The invoice cuts a long address");
  const at = `/api/today/items/${encodeURIComponent(late.key)}`;
  ok(await b.send("POST", `${at}/seen`, { upTo: ok(await b.get(at), "one thing").upTo }), "seen");
  her.before(60);
  github.work.edit(hers.address, { title: "The invoice cuts a long address on every template", milestone: milestone("December release", -1) });
  github.work.close(hers.banner);
  github.work.review(hers.cache, hers.ann);
  await her.read({ connectionId: hub.id });
  const back = inHers(now - 10 * MINUTE);
  await her.plan("Keep the discount with the cart", { snooze: { day: back.day, time: back.time } });
  await her.plan("Checkout loses the discount when the cart changes", { waitingOn: "the payments provider" });

  const ops = await signInAt(ctx, b, "azure_devops", (code) => azure.approve(code, atWork.ann));
  await her.choose(ops.id, [
    { kind: "azure_project", organization: "kite-commerce", project: null, name: "Order platform", scopeKey: null },
    { kind: "azure_repository", organization: "kite-commerce", project: "Order platform", name: "order-api", scopeKey: null },
    { kind: "azure_project", organization: "kite-commerce", project: null, name: "People portal", scopeKey: null },
  ]);
  await her.plan("Reconcile yesterday's payments", { pinned: true });
  await her.plan("Retry a payment once, and only once", { slot: { day: inDays(1), from: "09:00", until: "10:00" } });
  await her.plan("Round prices the way the invoice does", { slot: { day: inDays(1), from: "09:30", until: "10:00" } });

  // Now: her company's work, one more reading, and what is due at this minute -- what she put off is hers again, and the
  // day's briefing is made.
  her.before(0);
  const org = await seedCompany(ctx, b);
  await her.read();
  const given = await her.give("The receipt shows the wrong currency", org.dept.Engineering, { title: "Look into kite-commerce/storefront #4", goal: "[day-receipt] Find out why the receipt shows another currency than the order.", deliverables: [{ name: "analysis.md", required: true }] });
  await ctx.eventually(async () => (await org.missionDetail(given.mission)).assignments[0].state, (s) => s === "AWAITING_ACCEPTANCE", 30_000);
  const withAn = await seedCeo(ctx, b);

  // And since: a project that is no longer hers to read, and a repository about which GitHub gives no answer any more.
  atWork.people.readers = new Set();
  ok(await b.send("POST", `/api/today/connections/${ops.id}/check`), "check");
  await her.over();
  github.fault(/repos\/kite-commerce\/pricing-service\/pulls/, "drop", 1_000);
  await her.read({ connectionId: hub.id });

  const board = await her.board();
  const count = (g) => board.counts[g];
  assert.deepEqual([count("decide"), count("today"), count("waiting"), count("delegated"), count("done")], [3, 5, 1, 1, 2], "her day is what the evidence says it is");
  assert.equal(board.coverage.complete, false);
  const { reminders, briefing } = ok(await b.get("/api/today/reminders"), "reminders");
  assert.ok(reminders.some((r) => r.kind === "snooze"), "she is told that what she put off is hers again");
  const { briefings } = ok(await b.get("/api/today/briefings"), "briefings");
  assert.deepEqual([briefings.length, briefings.map((x) => x.first), briefing.period], [2, [false, true], briefings[0].period], "one briefing a day, and today's is not read yet");
  return { username: "ann", item: late.key, given, question: board.groups.decide.items.find((i) => i.type === "information").key, briefing: `briefing:${briefing.period}`, ...withAn };
}
