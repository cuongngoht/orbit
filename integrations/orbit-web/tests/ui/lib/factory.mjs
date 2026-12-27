// A SOFTWARE FACTORY AT WORK, in the UI tests (0.9.0, F8): the office of one the API's tests have (testing/factory-office.ts), in a
// company made here. Its engineer does what a flow tells it, through Orbit Web's own tools. Its repository is a real one, and
// so are its commits, the checks that run and the branches that are pushed; the provider is the tests' stand-in.
import { load } from "./boot.mjs";
import { ok, Org } from "./org.mjs";

// `place`: "github" (acme/tools), "azure" (Fabrikam/Fiber/Web), or the place of another company's, whose repository this one
// works in too (one company's joins before anything is proposed there: joining moves its default branch).
export async function factoryOf(ctx, org, place = "github") {
  const { FactoryOffice, InAzureRepos, OnGitHub } = await load("src/testing/factory-office.js");
  const office = new FactoryOffice();
  const placeOf = (kit) => {
    if (place === "github") return new OnGitHub(kit, ctx.git("acme/tools"));
    return place === "azure" ? new InAzureRepos(kit, ctx.git("fabrikam/web")) : place;
  };
  // Whose order it is only its office knows: the engineer stays at it until that office lets them go.
  ctx.factories ??= [];
  if (ctx.factories.length === 0) org.on((prompt) => prompt.includes("Software Work Order"), (t) => Promise.race(ctx.factories.map((f) => f.works(t))));
  ctx.factories.push(office);
  await office.joins({ h: ctx.h, b: org.b, sandbox: ctx.sandbox, fake: ctx.fake, github: ctx.github, azure: ctx.azure }, placeOf);
  return office;
}

// A change that adds one file to the project, with a test of what it does.
export const adds = (name, body) => ({
  [`${name}.mjs`]: body,
  [`${name}.test.mjs`]: `import assert from "node:assert/strict";\nimport { test } from "node:test";\nimport * as it from "./${name}.mjs";\n\ntest("${name} is there", () => assert.equal(Object.keys(it).length > 0, true));\n`,
});

// The checks that run at GitHub for each change of acme/tools: its tests, which the project came with, and its linter.
export function checksOf(place) {
  const path = ".github/workflows/lint.yml";
  place.git.commit(place.base, { [path]: "name: Lint\non: pull_request\njobs:\n  lint:\n    runs-on: ubuntu-latest\n    steps:\n      - run: npx eslint .\n" }, "Lint each change");
  return { ci: place.check("CI"), lint: place.check("Lint", path) };
}

// ---- for the captures ------------------------------------------------------------------------------------------------------------

const MINUTE = 60_000;

// Somebody's company, with a Factory of its own.
async function companyOf(ctx, username, fullName, name, place) {
  const b = await ctx.h.as(username, { fullName });
  const org = new Org(ctx, b);
  await org.start(name);
  return { b, org, office: await factoryOf(ctx, org, place) };
}

// A change of the engineer's on a branch of its own, verified, and proposed.
async function asks(office, project, { objective, branch, files, title, body, summary }) {
  const fae = await office.engineer({ project, objective });
  await fae.verified(branch, files);
  const answer = await fae.propose({ title, body, commitMessage: title });
  if (answer.isError) throw new Error(`${title}: ${answer.text}`);
  const [{ missionId }, { number }] = [await office.order(fae.orderId), await office.pull(fae.orderId)];
  const handsIn = async () => {
    const said = await fae.handsIn({ summary });
    if (said.isError) throw new Error(`${title}: ${said.text}`);
  };
  return { fae, missionId, number, handsIn };
}

// Its result, accepted by its owner: the engineer is free for the next.
async function accepts(ctx, org, id) {
  const waits = await ctx.eventually(() => org.missionDetail(id), (m) => m.assignments[0].state === "AWAITING_ACCEPTANCE", 30_000);
  const [a] = waits.assignments;
  ok(await org.b.send("POST", `/api/assignments/${a.id}/accept`, { handoffDigest: waits.handoffs[0].digest }, { "if-match": `"${a.version}"` }), "accept the result");
}

// Three companies whose Factory is at work. Kim's, on GitHub, lets a verified pull request go by itself: one passed its checks
// and its result was accepted; the next touches what the project holds apart, so it waits for them. Mia's works in the same
// repository: one was handed in, and then a check of it failed. Lee's, in Azure Repos, asks for each: they approved one, Azure
// DevOps never answered, and Orbit Web found nothing of it there. What happened before now happened in the minutes before it,
// by the server's clock.
export async function seedFactories(ctx) {
  ctx.clock.ahead = -20 * MINUTE;
  const kim = await companyOf(ctx, "kim", "Kim Tran", "Harbor Tools", "github");
  const mia = await companyOf(ctx, "mia", "Mia Vo", "Paper Boat", kim.office.place);
  kim.office.lets(true);
  const { place } = kim.office;
  const { ci, lint } = checksOf(place);
  const requires = (office) => [office.requires(ci, place.git.git("rev-parse", `${place.base}:${ci.path}`)), office.requires(lint)];
  const tools = await kim.office.binding({ branchPrefix: "orbit/", automaticPullRequests: true, protectedPaths: ["db/**"], allowSensitiveChanges: true, environments: ["staging"], requiredWorkflows: requires(kim.office) }, "Tools");
  const opened = await asks(kim.office, tools, {
    objective: "Totals must agree in every export",
    branch: "orbit/totals",
    files: adds("totals", "export const totals = (rows) => rows.reduce((sum, row) => sum + row, 0);\n"),
    title: "Sum the totals once",
    body: "Every export sums its totals the same way now.\n\nA test proves it for a file with no rows, too.",
    summary: "Every export sums its totals the same way now.",
  });
  for (const check of [ci, lint]) place.ran(check, { number: opened.number });
  await opened.handsIn();
  await accepts(ctx, kim.org, opened.missionId);
  const waiting = await asks(kim.office, tools, {
    objective: "An export names its currency",
    branch: "orbit/currency",
    files: { ...adds("currency", 'export const currencyOf = (row) => row.currency ?? "EUR";\n'), "db/0042_currency.sql": "ALTER TABLE exports ADD COLUMN currency text NOT NULL DEFAULT 'EUR';\n" },
    title: "Say the currency in an export",
    body: "Each row of an export names its currency. Rows written before this are in euro.",
    summary: "Each row of an export names its currency now.",
  });
  await waiting.handsIn();

  const failed = await asks(mia.office, await mia.office.binding({ branchPrefix: "orbit/", automaticPullRequests: true, requiredWorkflows: requires(mia.office) }, "Tools"), {
    objective: "Dates must be ISO dates",
    branch: "orbit/dates",
    files: adds("dates", "export const dateOf = (at) => at.toISOString().slice(0, 10);\n"),
    title: "Write dates as ISO dates",
    body: "Each export writes its dates as YYYY-MM-DD.",
    summary: "Each export writes its dates as YYYY-MM-DD now.",
  });
  const run = place.starts(ci, { number: failed.number });
  place.ran(lint, { number: failed.number });
  await failed.handsIn();
  place.ends(run, "failed");

  const lee = await companyOf(ctx, "lee", "Lee Dang", "Northside Web", "azure");
  const web = await lee.office.binding({ branchPrefix: "orbit/" }, "Web");
  const unsure = await asks(lee.office, web, {
    objective: "The page title must name the shop",
    branch: "orbit/title",
    files: adds("title", "export const titleOf = (shop) => `${shop} · Northside`;\n"),
    title: "Name the shop in the page title",
    body: "The title of each page begins with the name of the shop.",
    summary: "The title of each page begins with the name of the shop.",
  });
  lee.office.place.loses("push", "drop");
  ok(await lee.office.approve((await lee.office.pull(unsure.fae.orderId)).approvalId), "approved");
  await lee.office.pullWhen(unsure.fae.orderId, (p) => p.status === "unknown");
  await unsure.handsIn();
  for (let i = 0; i < 12; i += 1) {
    ctx.clock.ahead += MINUTE + 1000;
    await ctx.minute();
  }
  ctx.clock.ahead = 0;
  await ctx.minute();
  const stands = await lee.office.pull(unsure.fae.orderId);
  if (stands.status !== "needs_you") throw new Error(`Lee is not asked: ${JSON.stringify(stands)}`);
  const red = await mia.office.checks(failed.fae.orderId);
  if (red.status !== "failed") throw new Error(`Mia's check did not fail: ${JSON.stringify(red)}`);
  return {
    kim: { username: "kim", opened: opened.missionId, waiting: waiting.missionId, approval: (await kim.office.pull(waiting.fae.orderId)).approvalId },
    mia: { username: "mia", failed: failed.missionId },
    lee: { username: "lee", unsure: unsure.missionId },
  };
}
