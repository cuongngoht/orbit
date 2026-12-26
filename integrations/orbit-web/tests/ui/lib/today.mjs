// THE OWNER'S OWN DAY, for the UI evidence (0.9.0): the acceptance organization's owner signs in at both providers through
// the pages' own routes, and chooses what is watched -- one repository paused, one project they can no longer read, and
// one repository whose last reading got no answer. What is theirs there: an issue with a milestone, a review asked of them,
// a work item with its due date, and a review in Azure Repos.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const ok = (r) => {
  assert.ok(r.status < 300, `${r.status} ${JSON.stringify(r.body)}`);
  return r.body;
};

async function signIn(ctx, provider, enter) {
  const at = `/api/today/connections/${provider}/sign-in`;
  const { owner } = ctx.h;
  ok(await owner.send("POST", at, {}));
  const read = async () => ok(await owner.get(at));
  enter((await ctx.eventually(read, (v) => v.flow.code !== null, 10_000)).flow.code);
  await ctx.eventually(read, (v) => v.flow.state === "connected", 10_000);
  return ok(await owner.get("/api/today/connections")).providers.find((p) => p.provider === provider).connection;
}

export async function seedToday(ctx) {
  const { github, azure } = ctx;
  const { owner } = ctx.h;
  const ann = github.person("ann-codes", { name: "Ann Nguyen" });
  const binh = github.person("binh-codes", { name: "Binh Tran" });
  const [storefront, pricing] = ["northwind/storefront", "northwind/pricing-service", "northwind/warehouse-sync", "ann-codes/notes"].map((name) => github.repository(name, { writers: [ann], private: !name.startsWith("ann-codes/") }));
  const inDays = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
  github.work.issue(storefront, "Checkout loses the discount when the cart changes", { by: binh, assignees: [ann], milestone: { title: "December release", dueOn: `${inDays(1)}T08:00:00Z` }, type: "Bug" });
  github.work.pullRequest(storefront, "Keep the discount with the cart", { by: binh, reviewers: [ann] });
  github.work.pullRequest(pricing, "Round prices the way the invoice does", { by: binh, reviewers: [ann] });
  const tenant = randomUUID();
  const annAtWork = azure.person("ann@northwind.example", "Ann Nguyen", { tenant });
  const org = azure.organization("northwind", { tenant, members: [annAtWork] });
  const orders = azure.project(org, "Order platform", { repositories: ["order-api", "order-worker"] });
  const cuong = azure.person("cuong@northwind.example", "Cuong Le", { tenant });
  azure.work.item(org, orders, "Reconcile yesterday's payments", { by: cuong, assignedTo: annAtWork, dates: { "Microsoft.VSTS.Scheduling.DueDate": `${inDays(0)}T00:00:00Z` } });
  azure.work.pullRequest(org, orders, "order-api", "Retry a payment once, and only once", { by: cuong, reviewers: [annAtWork] });
  const hr = azure.project(org, "People portal", { readers: [annAtWork], repositories: ["portal"] });

  const choose = async (connectionId, scopes) => ok(await owner.send("POST", "/api/today/sources", { connectionId, scopes })).sources;
  const hub = await signIn(ctx, "github", (code) => github.approve(code, ann));
  const repository = (name) => ({ kind: "github_repository", organization: "northwind", project: null, name, scopeKey: null });
  const watched = await choose(hub.id, ["storefront", "pricing-service", "warehouse-sync"].map(repository));
  const paused = watched.find((s) => s.name === "warehouse-sync");
  ok(await owner.send("POST", `/api/today/sources/${paused.id}/pause`, undefined, { "if-match": `"${paused.version}"` }));

  const ops = await signIn(ctx, "azure_devops", (code) => azure.approve(code, annAtWork));
  await choose(ops.id, [
    { kind: "azure_project", organization: "northwind", project: null, name: "Order platform", scopeKey: null },
    { kind: "azure_repository", organization: "northwind", project: "Order platform", name: "order-api", scopeKey: null },
    { kind: "azure_project", organization: "northwind", project: null, name: "People portal", scopeKey: null },
  ]);
  hr.readers = new Set();
  ok(await owner.send("POST", `/api/today/connections/${ops.id}/check`));

  // The readings that choosing them began are over, and one more at GitHub ends with no answer about one repository.
  const over = () => ctx.eventually(async () => ok(await owner.get("/api/today/sync-runs")).runs, (runs) => runs.length > 0 && runs.every((r) => !["queued", "running"].includes(r.state)), 30_000);
  await over();
  github.fault(/repos\/northwind\/pricing-service\/pulls/, "drop", 1);
  ok(await owner.send("POST", "/api/today/sync", { connectionId: hub.id }));
  await over();
}
