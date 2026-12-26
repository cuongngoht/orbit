// THE OWNER'S OWN DAY, for the UI evidence (0.9.0): the acceptance organization's owner signs in at both providers through
// the pages' own routes, and chooses what is watched -- one repository paused, one project they can no longer read.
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
  for (const name of ["northwind/storefront", "northwind/pricing-service", "northwind/warehouse-sync", "ann-codes/notes"]) github.repository(name, { writers: [ann], private: !name.startsWith("ann-codes/") });
  const tenant = randomUUID();
  const annAtWork = azure.person("ann@northwind.example", "Ann Nguyen", { tenant });
  const org = azure.organization("northwind", { tenant, members: [annAtWork] });
  azure.project(org, "Order platform", { repositories: ["order-api", "order-worker"] });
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
}
