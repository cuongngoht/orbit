#!/usr/bin/env node
// THE UI EVIDENCE: boots Orbit Web on a real PostgreSQL with the test fakes, seeds the acceptance organization through
// the real engine (lib/scenario.mjs), signs a real Chromium in through the login page, and takes every listed screen at
// desktop, tablet and phone sizes in light and dark -- with the browser's console errors and, when axe-core is
// installed, its automated accessibility findings (an evaluation aid, never a certification).
//
//   node tests/ui/capture.mjs --out=tests/ui/results/<label> [--screens=office,work,…] [--viewports=desktop,…] [--themes=light,dark] [--no-axe] [--keep]
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join, resolve } from "node:path";
import { boot } from "./lib/boot.mjs";
import { chromium, signedInPage, THEMES, VIEWPORTS, visit } from "./lib/browser.mjs";
import { seedAcceptance } from "./lib/scenario.mjs";

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const flag = (name) => process.argv.includes(`--${name}`);
const list = (name, all) => (arg(name, null) ?? all.join(",")).split(",").filter((x) => all.includes(x));

// Every screen of the release's acceptance, by the hash it opens (`since`: the release that first has it).
const SCREENS = [
  { id: "office", hash: () => "#/office" },
  { id: "workforce", hash: () => "#/office/workforce", since: "0.8.2" },
  { id: "work", hash: () => "#/office/work" },
  { id: "needs-me", hash: () => "#/office/inbox" },
  { id: "mission", hash: (s) => `#/office/mission/${s.missions.research}` },
  { id: "employee-manager", hash: (s) => `#/office/employee/${s.org.ids.Minh}` },
  { id: "employee-part", hash: (s) => `#/office/employee/${s.org.ids.Oanh}` },
  { id: "automation", hash: () => "#/office/automation", since: "0.8.2" },
  { id: "schedules", hash: () => "#/office/schedule" },
  { id: "objectives", hash: () => "#/objectives", since: "0.8.2" },
  // The operational hardening's pages (0.8.2): the reviews waiting, the CEO Desk, the company's and a department's
  // settings, an employee's repositories and its effective access.
  { id: "reviews", hash: () => "#/office/work/reviews", since: "0.8.2" },
  { id: "ceo-desk", hash: () => "#/ceo/desk", since: "0.8.2" },
  { id: "company-settings", hash: () => "#/office/company", since: "0.8.2" },
  { id: "department-settings", hash: (s) => `#/office/department/${s.org.dept.Research}`, since: "0.8.2" },
  { id: "employee-repositories", hash: (s) => `#/office/employee/${s.org.ids.Minh}/repositories`, since: "0.8.2" },
  { id: "employee-access", hash: (s) => `#/office/employee/${s.org.ids.Oanh}/access`, since: "0.8.2" },
  { id: "governance", hash: () => "#/governance/overview" },
  { id: "settings", hash: () => "?settings=account#/" },
];

const out = resolve(arg("out", "tests/ui/results/latest"));
const release = arg("release", "0.8.2");
const older = (since) => since !== undefined && since > release;
const screens = list("screens", SCREENS.map((s) => s.id)).map((id) => SCREENS.find((s) => s.id === id)).filter((s) => !older(s.since));
const viewports = list("viewports", Object.keys(VIEWPORTS));
const themes = list("themes", THEMES);

function axeSource() {
  if (flag("no-axe")) return null;
  try {
    return readFileSync(createRequire(import.meta.url).resolve("axe-core/axe.min.js"), "utf8");
  } catch {
    return null;
  }
}

async function axeOf(page, source) {
  await page.evaluate(source);
  return page.evaluate(async () => {
    // eslint-disable-next-line no-undef -- axe is what the evaluated source defines on the page
    const r = await axe.run(document, { runOnly: { type: "tag", values: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa", "wcag22aa"] } });
    // Each rule with every node's target, a bounded piece of its HTML and axe's own summary (for contrast: the colours and
    // ratio found), so a finding can be traced to the element that caused it.
    const nodeOf = (n) => ({ target: n.target.join(" "), html: n.html.slice(0, 240), summary: (n.failureSummary ?? "").slice(0, 400) });
    return r.violations.map((v) => ({ id: v.id, impact: v.impact, help: v.help, nodes: v.nodes.length, targets: v.nodes.slice(0, 5).map((n) => n.target.join(" ")), details: v.nodes.slice(0, 40).map(nodeOf) }));
  });
}

// The page header's own controls -- its buttons outside the navigation, and its title -- that a person cannot use: on
// screen, but a hit test at the centre lands on something drawn over it ("covered"), or a title with words squeezed to
// no width ("squeezed"). Either is a defect of the page, never a finding to weigh, so a capture that finds one fails
// (0.8.2: the Office's navigation pills covered the Back button and squeezed the title at tablet widths).
function coveredOf(page) {
  return page.evaluate(() => {
    /* global document, window -- this function runs in the page (page.evaluate), where both are defined */
    const onScreen = (r) => r.width > 0 && r.height > 0 && r.bottom > 0 && r.right > 0 && r.top < window.innerHeight && r.left < window.innerWidth;
    const reached = (el, r) => {
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
      return hit !== null && el.contains(hit);
    };
    const name = (el) => (el.getAttribute("aria-label") ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || el.tagName.toLowerCase();
    const controls = [...document.querySelectorAll("header button, header h1")].filter((el) => el.closest("nav") === null);
    const squeezed = (el) => el.tagName === "H1" && (el.textContent ?? "").trim() !== "" && el.getBoundingClientRect().width < 1;
    const covered = (el) => onScreen(el.getBoundingClientRect()) && !reached(el, el.getBoundingClientRect());
    return [...controls.filter(covered).map((el) => `${name(el)} (covered)`), ...controls.filter(squeezed).map((el) => `${name(el)} (squeezed)`)];
  });
}

mkdirSync(join(out, "screens"), { recursive: true });
mkdirSync(join(out, "axe"), { recursive: true });
const ctx = await boot();
const rows = [];
let browser = null;
try {
  const seeded = await seedAcceptance(ctx);
  browser = await chromium.launch();
  const axe = axeSource();
  for (const theme of themes) {
    for (const vp of viewports) {
      const { context, page, problems } = await signedInPage(browser, ctx.h, { viewport: VIEWPORTS[vp], theme });
      for (const s of screens) {
        const name = `${s.id}-${vp}-${theme}`;
        const before = problems.length;
        await visit(page, `${ctx.h.url}/${s.hash(seeded)}`);
        const covered = await coveredOf(page);
        await page.screenshot({ path: join(out, "screens", `${name}.png`), fullPage: vp === "desktop" });
        const violations = axe === null ? null : await axeOf(page, axe);
        if (violations !== null) writeFileSync(join(out, "axe", `${name}.json`), `${JSON.stringify(violations, null, 2)}\n`);
        rows.push({ screen: s.id, viewport: vp, theme, errors: problems.slice(before), axe: violations, covered });
        process.stdout.write(`${name}: ${violations === null ? "no axe" : `${violations.length} axe rule(s)`}, ${problems.length - before} console error(s), ${covered.length} covered header control(s)\n`);
      }
      await context.close();
    }
  }
  const lines = [`# UI evidence: ${release}`, "", `Taken ${new Date().toISOString()} on the acceptance organization (tests/ui/lib/scenario.mjs).`, "", "| Screen | Viewport | Theme | axe rules violated (nodes) | Console errors | Covered header controls |", "|---|---|---|---|---|---|"];
  const cell = (items) => (items.length === 0 ? "0" : items.map((e) => e.replaceAll("|", "\\|").slice(0, 160)).join("<br>"));
  for (const r of rows) lines.push(`| ${r.screen} | ${r.viewport} | ${r.theme} | ${r.axe === null ? "not run" : r.axe.length === 0 ? "0" : r.axe.map((v) => `${v.id} (${v.nodes})`).join(", ")} | ${cell(r.errors)} | ${cell(r.covered)} |`);
  writeFileSync(join(out, "REPORT.md"), `${lines.join("\n")}\n`);
  writeFileSync(join(out, "evidence.json"), `${JSON.stringify({ release, rows }, null, 2)}\n`);
  const coveredShots = rows.filter((r) => r.covered.length > 0);
  if (coveredShots.length > 0) {
    process.stderr.write(`header controls covered on ${coveredShots.length} shot(s): ${coveredShots.map((r) => `${r.screen}-${r.viewport}-${r.theme} (${r.covered.join(", ")})`).join("; ")}\n`);
    process.exitCode = 1;
  }
} finally {
  await browser?.close();
  await ctx.h.close(flag("keep"));
}
