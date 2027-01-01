#!/usr/bin/env node
// THE UI FLOWS (0.9.0): what a person does in a real Chromium, from the page they open to what comes of it, each on an Orbit
// Web booted for it alone (lib/boot.mjs) with the providers' stand-ins of the tests. A flow is a gate where a capture is
// evidence: one that does not come to its end, or a page that threw, broke its own content policy or got a 5xx on the way,
// ends this with 1 and leaves a picture of every page that was open.
//
//   node tests/ui/flows.mjs [--only=journey,activity,teams,messages,conversations,delegation,ceo-day,reviews,pull-requests,deliveries,starting-over] [--out=…]
import { mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { boot } from "./lib/boot.mjs";
import { chromium, openPage, signedInPage } from "./lib/browser.mjs";

const FLOWS = ["journey", "activity", "teams", "messages", "conversations", "delegation", "ceo-day", "reviews", "pull-requests", "deliveries", "starting-over"];

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const only = arg("only", FLOWS.join(",")).split(",");
const unknown = only.filter((x) => !FLOWS.includes(x));
if (unknown.length > 0) throw new Error(`No such flow: ${unknown.join(", ")}. There are: ${FLOWS.join(", ")}.`);
const out = resolve(arg("out", "tests/ui/results/flows"));
const say = (line) => process.stdout.write(`${line}\n`);

// A request a page made and was refused (4xx) is part of many a flow; the browser says so in its console.
const isTheirs = (problem) => /Failed to load resource: the server responded with a status of 4\d\d/.test(problem);

async function run(name) {
  const { default: flow } = await import(`./flows/${name}.mjs`);
  const ctx = await boot();
  const browser = await chromium.launch();
  const pages = [];
  // A person's browser: signed in as `user`, or (null) nobody's yet.
  const open = async ({ user, ...o }) => {
    const p = user === null ? await openPage(browser, o) : await signedInPage(browser, ctx.h, { user, ...o });
    pages.push(p);
    return p;
  };
  const step = async (what, work) => {
    await work();
    say(`  ok  ${what}`);
    const broke = pages.flatMap((p) => p.problems).filter((x) => !isTheirs(x));
    if (broke.length > 0) throw new Error(`a page broke: ${broke.join("; ")}`);
  };
  try {
    await flow({ ctx, open, step });
    say(`PASS ${name}`);
    return true;
  } catch (err) {
    mkdirSync(out, { recursive: true });
    for (const [i, p] of pages.entries()) if (!p.page.isClosed()) await p.page.screenshot({ path: join(out, `${name}-${i + 1}.png`) }).catch(() => undefined);
    say(`FAIL ${name}: ${err.stack}`);
    return false;
  } finally {
    await browser.close();
    await ctx.h.close();
  }
}

let failed = 0;
for (const name of only) {
  say(name);
  if (!(await run(name))) failed += 1;
}
process.exitCode = failed === 0 ? 0 : 1;
