// A PERSON'S OWN DAY, for the UI evidence (0.9.0): Ann, who runs a small company of her own on the same installation, and
// whose work is in three repositories, two projects and Orbit itself. She signs in at both providers through the pages'
// own routes and chooses what is watched -- one repository paused, one project she can no longer read, one repository whose
// last reading got no answer -- so her day is never quite complete, and the page has to say so.
//
// What is hers: an overdue issue that changed since she looked at it, an issue with a milestone, two reviews asked of her
// at GitHub and one in Azure Repos, a work item due today, a question an employee stopped at, and a result that waits for
// her. What ended: an issue that was closed, and a review she gave. Nothing here writes a row: the work is made in the
// providers' fakes and by the scripted employees, and Orbit finds it by its own readings.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { handIn, ok, Org } from "./org.mjs";

const DAY_MS = 86_400_000;
const inDays = (n) => new Date(Date.now() + n * DAY_MS).toISOString().slice(0, 10);
const milestone = (title, days) => ({ title, dueOn: `${inDays(days)}T08:00:00Z` });

async function signIn(ctx, b, provider, enter) {
  const at = `/api/today/connections/${provider}/sign-in`;
  ok(await b.send("POST", at, {}), `sign in at ${provider}`);
  const read = async () => ok(await b.get(at), `the sign-in at ${provider}`);
  enter((await ctx.eventually(read, (v) => v.flow.code !== null, 10_000)).flow.code);
  await ctx.eventually(read, (v) => v.flow.state === "connected", 10_000);
  return ok(await b.get("/api/today/connections"), "connections").providers.find((p) => p.provider === provider).connection;
}

// Her company: one employee stopped at a question, one handed in a result.
async function seedCompany(ctx, b) {
  const org = new Org(ctx, b);
  await org.start("Kite Commerce");
  await org.hire("Lan", { title: "Pricing analyst" });
  await org.hire("Khoa", { title: "Operations analyst" });
  await org.ready();
  org.on("[day-pricing]", (t) => t.call("ask_question", { question: "The market summary names two price points, 19 and 29 a month. Which one do we enter with?" }));
  org.on("[day-vendors]", (t) => handIn(t, "vendors.md", "Three payment providers compared"));
  const pricing = await org.mission("Price the starter plan", "[day-pricing] Propose a price for the starter plan.", { kind: "employee", name: "Lan" });
  const vendors = await org.mission("Compare the payment providers", "[day-vendors] Compare the three payment providers we could use.", { kind: "employee", name: "Khoa" }, "vendors.md", new Date(Date.now() + DAY_MS).toISOString());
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
  azure.work.item(org, orders, "Reconcile yesterday's payments", { by: cuong, assignedTo: ann, dates: { "Microsoft.VSTS.Scheduling.DueDate": `${inDays(0)}T00:00:00Z` } });
  azure.work.pullRequest(org, orders, "order-api", "Retry a payment once, and only once", { by: cuong, reviewers: [ann] });
  const people = azure.project(org, "People portal", { readers: [ann], repositories: ["portal"] });
  return { ann, people };
}

export async function seedToday(ctx) {
  const { github, azure } = ctx;
  const b = await ctx.h.as("ann", { fullName: "Ann Nguyen" });
  await seedCompany(ctx, b);
  const hers = seedGitHub(github);
  const atWork = seedAzure(azure);

  const choose = async (connectionId, scopes) => ok(await b.send("POST", "/api/today/sources", { connectionId, scopes }), "choose sources").sources;
  const over = () => ctx.eventually(async () => ok(await b.get("/api/today/sync-runs"), "readings").runs, (runs) => runs.length > 0 && runs.every((r) => !["queued", "running"].includes(r.state)), 30_000);
  const read = async (asked = {}) => {
    ok(await b.send("POST", "/api/today/sync", asked), "read now");
    await over();
  };
  const hub = await signIn(ctx, b, "github", (code) => github.approve(code, hers.ann));
  const repository = (name) => ({ kind: "github_repository", organization: "kite-commerce", project: null, name, scopeKey: null });
  const watched = await choose(hub.id, ["storefront", "pricing-service", "warehouse-sync"].map(repository));
  await over();
  const paused = watched.find((s) => s.name === "warehouse-sync");
  const now = ok(await b.get("/api/today/sources"), "sources").find((s) => s.id === paused.id);
  ok(await b.send("POST", `/api/today/sources/${now.id}/pause`, undefined, { "if-match": `"${now.version}"` }), "pause");

  // She looked at the overdue issue, and then its date moved; the banner was closed, and she gave her review.
  const items = ok(await b.get("/api/today"), "today").groups.today.items;
  const late = items.find((i) => i.title === "The invoice cuts a long address");
  const at = `/api/today/items/${encodeURIComponent(late.key)}`;
  ok(await b.send("POST", `${at}/seen`, { upTo: ok(await b.get(at), "one thing").upTo }), "seen");
  github.work.edit(hers.address, { title: "The invoice cuts a long address on every template", milestone: milestone("December release", -1) });
  github.work.close(hers.banner);
  github.work.review(hers.cache, hers.ann);
  await read({ connectionId: hub.id });

  const ops = await signIn(ctx, b, "azure_devops", (code) => azure.approve(code, atWork.ann));
  await choose(ops.id, [
    { kind: "azure_project", organization: "kite-commerce", project: null, name: "Order platform", scopeKey: null },
    { kind: "azure_repository", organization: "kite-commerce", project: "Order platform", name: "order-api", scopeKey: null },
    { kind: "azure_project", organization: "kite-commerce", project: null, name: "People portal", scopeKey: null },
  ]);
  await over();
  atWork.people.readers = new Set();
  ok(await b.send("POST", `/api/today/connections/${ops.id}/check`), "check");

  // One more reading at GitHub ends with no answer about one repository.
  await over();
  github.fault(/repos\/kite-commerce\/pricing-service\/pulls/, "drop", 1);
  await read({ connectionId: hub.id });

  const board = ok(await b.get("/api/today"), "today");
  const count = (g) => board.counts[g];
  assert.deepEqual([count("decide"), count("today"), count("done")], [2, 6, 2], "her day is what the evidence says it is");
  assert.equal(board.coverage.complete, false);
  return { username: "ann", item: late.key, question: board.groups.decide.items.find((i) => i.type === "information").key };
}
