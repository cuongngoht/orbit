#!/usr/bin/env node
// THE FLOOR'S COST, MEASURED: for each office size, a fresh Orbit Web (real PostgreSQL, the test fakes) is seeded with
// that many employees through the real engine -- a third of them with a run executing, some with queued work -- and the
// page that shows the floor (0.8.1: the Office overview; 0.8.2: the Workforce) is opened in a real Chromium at 1440×900
// for a fixed window, recording the main thread's busy time (Chrome's own Performance metrics), long tasks (over 50 ms),
// the time between animation frames and the DOM size.
//
//   node tests/ui/floor-perf.mjs --out=tests/ui/results/<label> [--sizes=10,50,100,200] [--seconds=10] [--release=<v>] [--illustrative]
//
// From 0.8.2 the floor is operational by default (figures move only when their records change; desk and figure loops
// stand still); `--illustrative` measures the illustrated floor a person may turn on instead, into FLOOR-illustrative.md.
/* global window, document, requestAnimationFrame -- the probe and its reads run in the page, not in Node */
import { mkdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { boot } from "./lib/boot.mjs";
import { chromium, signedInPage, VIEWPORTS, visit } from "./lib/browser.mjs";
import { seedFloor } from "./lib/scenario.mjs";

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const out = resolve(arg("out", "tests/ui/results/latest"));
const sizes = arg("sizes", "10,50,100,200").split(",").map(Number).filter((n) => n > 0);
const seconds = Number(arg("seconds", "10"));
const release = arg("release", "0.8.2");
const illustrative = process.argv.includes("--illustrative");
const mode = illustrative ? "-illustrative" : "";
// Where the floor is: the Office overview until 0.8.1, the Workforce from 0.8.2 (the overview no longer draws it).
const older = (v) => v.split(".").map(Number).reduce((acc, n, i) => acc + n * 1000 ** (2 - i), 0) < 8002;
const FLOOR_HASH = arg("hash", older(release) ? "#/office" : "#/office/workforce");
// A host large enough for 200 employees' sandboxes and a third of them running at once.
const HOST = { cpuMillis: 512_000, memoryMiB: 2_097_152, storageMiB: 40_000_000 };

// Installed before the page's own scripts: long tasks and the gaps between animation frames, kept on the window.
const PROBE = (illustrated) => {
  if (illustrated) window.localStorage.setItem("orbit.office.floorPrefs.v1", JSON.stringify({ illustrative: true }));
  const ux = { longTasks: [], frames: [], recording: false };
  window.__ux = ux;
  try {
    new PerformanceObserver((list) => {
      if (ux.recording) for (const e of list.getEntries()) ux.longTasks.push(e.duration);
    }).observe({ type: "longtask", buffered: false });
  } catch {
    // no long-task timing in this browser
  }
  let last = 0;
  const tick = (t) => {
    if (ux.recording && last > 0) ux.frames.push(t - last);
    last = t;
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
};

const pct = (xs, p) => {
  if (xs.length === 0) return null;
  const s = [...xs].sort((a, b) => a - b);
  return Math.round(s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))] * 10) / 10;
};
const metric = (m, name) => m.metrics.find((x) => x.name === name)?.value ?? 0;

async function measure(size) {
  const ctx = await boot({ host: HOST });
  let browser = null;
  let stop = () => undefined;
  try {
    const seeded = await seedFloor(ctx, size);
    stop = seeded.stop;
    browser = await chromium.launch();
    const { context, page, problems } = await signedInPage(browser, ctx.h, { viewport: VIEWPORTS.desktop, init: [PROBE, illustrative] });
    await visit(page, `${ctx.h.url}/${FLOOR_HASH}`, null, 3000);
    const cdp = await context.newCDPSession(page);
    await cdp.send("Performance.enable");
    const m0 = await cdp.send("Performance.getMetrics");
    await page.evaluate(() => {
      window.__ux.recording = true;
    });
    await page.waitForTimeout(seconds * 1000);
    const probe = await page.evaluate(() => {
      window.__ux.recording = false;
      return { longTasks: window.__ux.longTasks, frames: window.__ux.frames, nodes: document.getElementsByTagName("*").length };
    });
    const m1 = await cdp.send("Performance.getMetrics");
    await page.screenshot({ path: join(out, `floor${mode}-${size}.png`) });
    await context.close();
    const busy = (name) => Math.round(((metric(m1, name) - metric(m0, name)) / seconds) * 1000);
    return {
      size,
      seconds,
      scriptMsPerSecond: busy("ScriptDuration"),
      taskMsPerSecond: busy("TaskDuration"),
      layoutMsPerSecond: busy("LayoutDuration"),
      styleMsPerSecond: busy("RecalcStyleDuration"),
      longTasks: probe.longTasks.length,
      longestTaskMs: probe.longTasks.length === 0 ? 0 : Math.round(Math.max(...probe.longTasks)),
      frames: probe.frames.length,
      frameP50Ms: pct(probe.frames, 50),
      frameP95Ms: pct(probe.frames, 95),
      framesOver50Ms: probe.frames.filter((f) => f > 50).length,
      domNodes: probe.nodes,
      consoleErrors: problems.length,
    };
  } finally {
    stop();
    await browser?.close();
    await ctx.h.close();
  }
}

mkdirSync(out, { recursive: true });
const results = [];
for (const size of sizes) {
  const r = await measure(size);
  results.push(r);
  process.stdout.write(`${JSON.stringify(r)}\n`);
}
const head = ["Employees", "Script ms/s", "Task ms/s", "Layout ms/s", "Style ms/s", "Long tasks", "Longest (ms)", "Frames", "Frame p50 (ms)", "Frame p95 (ms)", "Frames > 50 ms", "DOM nodes", "Console errors"];
const keys = ["size", "scriptMsPerSecond", "taskMsPerSecond", "layoutMsPerSecond", "styleMsPerSecond", "longTasks", "longestTaskMs", "frames", "frameP50Ms", "frameP95Ms", "framesOver50Ms", "domNodes", "consoleErrors"];
const which = illustrative ? "the illustrated floor (a person's choice)" : "the floor as it opens";
const lines = [`# Floor performance: ${release}${illustrative ? ", illustrated" : ""}`, "", `The floor (${FLOOR_HASH}), ${which}, at 1440×900, light, ${seconds} s per size, headless Chromium on this host (${new Date().toISOString()}). A third of the employees have a run executing.`, "", `| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`];
for (const r of results) lines.push(`| ${keys.map((k) => r[k] ?? "—").join(" | ")} |`);
writeFileSync(join(out, `FLOOR${mode}.md`), `${lines.join("\n")}\n`);
writeFileSync(join(out, `floor${mode}.json`), `${JSON.stringify({ release, illustrative, results }, null, 2)}\n`);
