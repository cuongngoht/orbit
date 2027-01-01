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
import { chromium, openPage, signedInPage, THEMES, VIEWPORTS, visit } from "./lib/browser.mjs";
import { seedFactories } from "./lib/factory.mjs";
import { controlProblemsOf, widerOf } from "./lib/layout.mjs";
import { seedMicrosoft } from "./lib/microsoft.mjs";
import { seedAcceptance } from "./lib/scenario.mjs";
import { seedToday } from "./lib/today.mjs";

const arg = (name, fallback) => process.argv.find((a) => a.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback;
const flag = (name) => process.argv.includes(`--${name}`);
const list = (name, all) => (arg(name, null) ?? all.join(",")).split(",").filter((x) => all.includes(x));

// The card of Microsoft Teams, at the top of what is shown of the settings.
const teams = (page) => page.getByRole("region", { name: "Microsoft Teams", exact: true });
const toTeams = (page) => teams(page).evaluate((card) => card.scrollIntoView({ block: "start" }));
const toChannels = async (page) => {
  await teams(page).getByRole("button", { name: /^Watch channels/ }).first().click();
  const picker = teams(page).getByRole("region", { name: "Choose what to watch" });
  await picker.getByRole("group", { name: "Channels" }).waitFor();
  await picker.evaluate((el) => el.scrollIntoView({ block: "center" }));
};
// What she would give away, as she is shown it before she does: nothing is given by looking.
const toWhatIsGiven = async (page) => {
  await page.getByRole("button", { name: "Give it to a department" }).click();
  await page.getByRole("button", { name: "See what is given" }).click();
  await page.getByRole("heading", { name: "This is what is given" }).waitFor();
};
// A rule about reviews as she would write one more, and what it would do now: nothing is made by looking.
const reviewRule = (page) => page.getByRole("region", { name: "New rule about reviews" });
const toReviewRule = async (page) => {
  const form = reviewRule(page);
  if ((await form.count()) === 0) await page.getByRole("button", { name: "New rule about reviews" }).click();
  await form.getByRole("combobox", { name: "Department" }).selectOption({ label: "Code review" });
};
const toOutlook = async (page) => {
  await toReviewRule(page);
  await reviewRule(page).getByRole("button", { name: "See what it would do now" }).click();
  await page.getByRole("list", { name: "Reviews that wait for you" }).waitFor();
  await page.getByRole("region", { name: "What it would do now" }).evaluate((el) => el.scrollIntoView({ block: "end" }));
};
const toDraft = (page) => page.getByRole("region", { name: "Draft of the review" }).evaluate((el) => el.scrollIntoView({ block: "start" }));
// What a department may read of her Teams, with the list it is chosen from: nothing is chosen by looking.
const toConversations = async (page) => {
  const list = page.getByRole("button", { name: "Choose conversations" }).first();
  await list.waitFor();
  await list.click();
  await page.getByRole("group", { name: "Chats" }).waitFor();
};
const toTeamsSource = async (page) => {
  const form = page.getByRole("region", { name: "New event source" });
  if ((await form.count()) === 0) await page.getByRole("button", { name: "New source" }).click();
  await form.getByRole("combobox", { name: "Kind" }).selectOption({ label: "Teams conversation" });
  await form.getByRole("combobox", { name: "Teams account" }).selectOption({ index: 1 });
  await form.getByRole("option", { name: /\(Group chat/ }).first().waitFor({ state: "attached" });
};
const toProposed = async (page) => {
  const proposed = page.getByRole("region", { name: "Messages employees proposed" });
  await proposed.getByRole("listitem").first().waitFor();
  await proposed.evaluate((el) => el.scrollIntoView({ block: "start" }));
};
// A project of the Factory's, being changed: nothing is changed by looking.
const toProject = async (page) => {
  const projects = page.getByRole("region", { name: "Project bindings" });
  await projects.getByRole("listitem", { name: "Tools" }).waitFor();
  if ((await page.getByRole("form", { name: "Change Tools" }).count()) === 0) await projects.getByRole("button", { name: "Change Tools" }).click();
  await projects.evaluate((el) => el.scrollIntoView({ block: "start" }));
};
const toProjectChecks = async (page) => {
  await toProject(page);
  const checks = page.getByRole("form", { name: "Change Tools" }).getByRole("group", { name: "Checks in acme/tools" });
  await checks.getByRole("checkbox", { name: /^Lint/ }).waitFor();
  await checks.evaluate((el) => el.scrollIntoView({ block: "center" }));
};
// The company's name asked for before it is deleted, and typed: nothing is deleted by looking.
const toDeletion = async (page) => {
  const typed = page.getByRole("textbox", { name: /Company name/ });
  if ((await typed.count()) === 0) await page.getByRole("button", { name: /^Delete .*…$/ }).click();
  await typed.fill("Northwind Trading");
  await page.getByRole("button", { name: "Delete for good" }).scrollIntoViewIfNeeded();
};
// A part of what a delivery stands at.
const toPart = (name, block) => async (page) => {
  const part = page.getByRole("region", { name, exact: true }).first();
  await part.waitFor();
  await part.evaluate((el, at) => el.scrollIntoView({ block: at }), block);
};
const toPullRequest = toPart("Pull request", "center");
const toItsApp = async (page) => {
  await teams(page).getByRole("button", { name: "Manage the Microsoft app" }).click();
  await toTeams(page);
};

// Every screen of the release's acceptance, by the hash it opens (`since`: the release that first has it).
//
// `who`: whose page it is -- the acceptance organization's owner, who set this Orbit Web up (the default); Ann, whose own
// day lib/today.mjs is; Kim, Mia or Lee, whose companies have a Software Factory at work (lib/factory.mjs); or nobody's,
// before anybody signed in.
// `when`: at which moment it is taken, at every size, before the next -- "certificate" (the Microsoft app is entered and
// waits for its certificate), then most of them, then "opened" (opening it changes what Ann's list says: that was seen,
// this was read).
// `act`: what is done on the page before it is taken.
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
  // Where one begins, with nothing chosen; and the settings over it. (Up to 0.8.2 "settings" asked for an address the app
  // does not read, and what stands under that name in those captures is the page behind it.)
  { id: "new-session", hash: () => "#/" },
  { id: "settings", hash: () => "#/?settings=account" },
  // Orbit Today (0.9.0): the day, one thing at a provider, what would be given of it, one that was given away with the
  // mission that came of it, a review with the draft that was prepared of it, a question inside Orbit, the day's briefing, the
  // plan her CEO made of it; the person's own sign-ins with what is watched, how their day runs, and what their CEO is given;
  // CEO Chat, asked about the day; and the rule that has reviews prepared, written, tried and at work.
  { id: "today", hash: () => "#/office/today", since: "0.9.0", who: "ann" },
  { id: "today-item", hash: (_, d) => `#/office/today/${encodeURIComponent(d.item)}`, since: "0.9.0", who: "ann", when: "opened" },
  { id: "today-give", hash: (_, d) => `#/office/today/${encodeURIComponent(d.item)}`, since: "0.9.0", who: "ann", when: "opened", act: toWhatIsGiven },
  { id: "today-given", hash: (_, d) => `#/office/today/${encodeURIComponent(d.given.key)}`, since: "0.9.0", who: "ann", when: "opened" },
  { id: "today-mission", hash: (_, d) => `#/office/mission/${d.given.mission}`, since: "0.9.0", who: "ann", when: "opened" },
  { id: "today-review", hash: (_, d) => `#/office/today/${encodeURIComponent(d.review)}`, since: "0.9.0", who: "ann", when: "opened", act: toDraft },
  { id: "today-question", hash: (_, d) => `#/office/today/${encodeURIComponent(d.question)}`, since: "0.9.0", who: "ann", when: "opened" },
  { id: "today-conversation", hash: (_, d, m) => `#/office/today/${encodeURIComponent(m.conversation)}`, since: "0.9.0", who: "ann", when: "opened" },
  { id: "today-briefing", hash: (_, d) => `#/office/today/${encodeURIComponent(d.briefing)}`, since: "0.9.0", who: "ann", when: "opened" },
  { id: "today-plan", hash: (_, d) => `#/office/today/${encodeURIComponent(d.plan)}`, since: "0.9.0", who: "ann", when: "opened" },
  { id: "settings-connections", hash: () => "#/?settings=connections", since: "0.9.0", who: "ann" },
  { id: "settings-today", hash: () => "#/?settings=today", since: "0.9.0", who: "ann" },
  { id: "settings-ceo", hash: () => "#/?settings=ceo", since: "0.9.0", who: "ann" },
  { id: "settings-activity", hash: () => "#/?settings=activity", since: "0.9.0", who: "ann" },
  { id: "settings-activity-ran", hash: () => "#/?settings=activity", since: "0.9.0", who: "ann", act: toPart("What ran", "start") },
  { id: "audit-together", hash: (_, d) => `#/governance/audit/${encodeURIComponent(`together:${d.recorded}`)}`, since: "0.9.0", who: "ann" },
  { id: "automation-reviews", hash: () => "#/office/automation/rules", since: "0.9.0", who: "ann" },
  { id: "automation-review-rule", hash: () => "#/office/automation/rules", since: "0.9.0", who: "ann", act: toReviewRule },
  { id: "automation-review-outlook", hash: () => "#/office/automation/rules", since: "0.9.0", who: "ann", act: toOutlook },
  { id: "ceo-home", hash: () => "#/ceo", since: "0.9.0", who: "ann" },
  { id: "ceo-asked", hash: (_, d) => `#/ceo/${d.conversation}`, since: "0.9.0", who: "ann", when: "opened" },
  // Microsoft (0.9.0): the installation's app while its certificate waits, and once it works; a person's own accounts; and
  // the sign-in page, now that one of them signs its person in.
  { id: "settings-microsoft-certificate", hash: () => "#/?settings=connections", since: "0.9.0", when: "certificate", act: toTeams },
  { id: "settings-microsoft-app", hash: () => "#/?settings=connections", since: "0.9.0", act: toItsApp },
  { id: "settings-teams", hash: () => "#/?settings=connections", since: "0.9.0", who: "ann", act: toTeams },
  { id: "settings-teams-channels", hash: () => "#/?settings=connections", since: "0.9.0", who: "ann", act: toChannels },
  // Her company at work on two of her chats (lib/conversations.mjs): what a department may read, a conversation a rule
  // listens to and the form for one more, the message that waits for her, and what became of those before it.
  { id: "department-teams", hash: (_, d) => `#/office/department/${d.org.dept.Releases}/conversations`, since: "0.9.0", who: "ann", act: toConversations },
  { id: "automation-teams", hash: () => "#/office/automation/sources", since: "0.9.0", who: "ann", act: toTeamsSource },
  { id: "approval-teams", hash: (_, d, m) => `#/governance/approvals/${m.answering.approval}`, since: "0.9.0", who: "ann" },
  { id: "settings-teams-messages", hash: () => "#/?settings=connections", since: "0.9.0", who: "ann", act: toProposed },
  // The Factory's pull requests (0.9.0): what a project lets its work do and which checks have to pass, one that waits for its
  // owner and the approval that asks, one that passed its checks and was accepted, one a check of which failed after it was
  // handed in, and one nobody can tell the fate of, with where it is asked about.
  { id: "factory-projects", hash: () => "#/office/company/integrations", since: "0.9.0", who: "kim", act: toProject },
  { id: "factory-project-checks", hash: () => "#/office/company/integrations", since: "0.9.0", who: "kim", act: toProjectChecks },
  { id: "factory-waiting", hash: (_s, _d, _m, f) => `#/office/mission/${f.kim.waiting}/handoffs`, since: "0.9.0", who: "kim", act: toPullRequest },
  { id: "factory-opened", hash: (_s, _d, _m, f) => `#/office/mission/${f.kim.opened}`, since: "0.9.0", who: "kim", act: toPart("Where it stands", "start") },
  { id: "factory-checks", hash: (_s, _d, _m, f) => `#/office/mission/${f.mia.failed}/handoffs`, since: "0.9.0", who: "mia", act: toPart("Checks", "center") },
  { id: "approval-pull-request", hash: (_s, _d, _m, f) => `#/governance/approvals/${f.kim.approval}`, since: "0.9.0", who: "kim" },
  { id: "factory-unsure", hash: (_s, _d, _m, f) => `#/office/mission/${f.lee.unsure}`, since: "0.9.0", who: "lee", act: toPullRequest },
  { id: "needs-me-unsure", hash: () => "#/office/inbox", since: "0.9.0", who: "lee" },
  { id: "sign-in", hash: () => "#/", since: "0.9.0", who: "nobody" },
  // The company deleted whole (0.9.1, ADR 0068): what it holds and what goes with it, and its name asked for.
  { id: "settings-company", hash: () => "#/?settings=company", since: "0.9.1" },
  { id: "settings-company-ask", hash: () => "#/?settings=company", since: "0.9.1", act: toDeletion },
];
const MOMENTS = ["certificate", undefined, "opened"];
// The owners of the companies that have one.
const FACTORIES = ["kim", "mia", "lee"];

const out = resolve(arg("out", "tests/ui/results/latest"));
const release = arg("release", "0.9.1");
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

mkdirSync(join(out, "screens"), { recursive: true });
mkdirSync(join(out, "axe"), { recursive: true });
const ctx = await boot();
const rows = [];
let browser = null;
try {
  const of = (who) => screens.filter((s) => (s.who ?? "owner") === who);
  const microsoft = screens.some((s) => /microsoft|teams|sign-in|connections|^today(-conversation)?$/.test(s.id));
  // The Factories first: what happened there is over before Ann's day begins.
  const factories = FACTORIES.flatMap(of).length === 0 ? null : await seedFactories(ctx);
  // Ann's day then: her employees run before the acceptance organization's wait fills the host they share.
  const day = of("ann").length === 0 && !microsoft ? null : await seedToday(ctx);
  const its = microsoft ? await seedMicrosoft(ctx, day) : null;
  // And the acceptance organization last, once that first moment is over: Ann's company works on what was written to her.
  let rest = null;
  const seeds = () => (rest ??= (async () => ({ written: await its?.works(), seeded: of("owner").some((s) => s.when !== "certificate") ? await seedAcceptance(ctx) : null }))());
  browser = await chromium.launch();
  const axe = axeSource();
  const ann = day === null ? null : await ctx.h.account(day.username);
  const factoryOwners = [];
  if (factories !== null) for (const who of FACTORIES) factoryOwners.push({ user: await ctx.h.account(factories[who].username), screens: of(who) });
  const people = [
    { open: (o) => signedInPage(browser, ctx.h, o), screens: of("owner") },
    { open: (o) => signedInPage(browser, ctx.h, { ...o, user: ann }), screens: of("ann") },
    ...factoryOwners.map(({ user, screens: theirs }) => ({ open: (o) => signedInPage(browser, ctx.h, { ...o, user }), screens: theirs })),
    { open: (o) => openPage(browser, o), screens: of("nobody") },
  ];
  // Each moment at every size and theme before the next one comes.
  const passes = MOMENTS.flatMap((when) => {
    const now = people.map((p) => ({ ...p, when, screens: p.screens.filter((s) => s.when === when) })).filter((p) => p.screens.length > 0);
    return themes.flatMap((theme) => viewports.flatMap((vp) => now.map((p) => ({ theme, vp, ...p }))));
  });
  for (const { theme, vp, when, open, screens: theirs } of passes) {
    const { written, seeded } = when === "certificate" ? {} : await seeds();
    const { context, page, problems } = await open({ viewport: VIEWPORTS[vp], theme });
    for (const s of theirs) {
      const name = `${s.id}-${vp}-${theme}`;
      const before = problems.length;
      await visit(page, `${ctx.h.url}/${s.hash(seeded, day, written, factories)}`);
      if (s.act) {
        await s.act(page);
        await page.waitForTimeout(400);
      }
      const header = await controlProblemsOf(page);
      const wider = await widerOf(page);
      await page.screenshot({ path: join(out, "screens", `${name}.png`), fullPage: vp === "desktop" });
      const violations = axe === null ? null : await axeOf(page, axe);
      if (violations !== null) writeFileSync(join(out, "axe", `${name}.json`), `${JSON.stringify(violations, null, 2)}\n`);
      rows.push({ screen: s.id, viewport: vp, theme, errors: problems.slice(before), axe: violations, header, wider });
      process.stdout.write(`${name}: ${violations === null ? "no axe" : `${violations.length} axe rule(s)`}, ${problems.length - before} console error(s), ${header.length} control problem(s), ${wider.length} region(s) wider than shown\n`);
    }
    await context.close();
  }
  const lines = [`# UI evidence: ${release}`, "", `Taken ${new Date().toISOString()} on the acceptance organization (tests/ui/lib/scenario.mjs), on a person's own day (tests/ui/lib/today.mjs) and on three companies with a Software Factory (tests/ui/lib/factory.mjs).`, "", "| Screen | Viewport | Theme | axe rules violated (nodes) | Console errors | Controls out of use | Regions wider than shown |", "|---|---|---|---|---|---|---|"];
  const cell = (items) => (items.length === 0 ? "0" : items.map((e) => e.replaceAll("|", "\\|").slice(0, 160)).join("<br>"));
  for (const r of rows) lines.push(`| ${r.screen} | ${r.viewport} | ${r.theme} | ${r.axe === null ? "not run" : r.axe.length === 0 ? "0" : r.axe.map((v) => `${v.id} (${v.nodes})`).join(", ")} | ${cell(r.errors)} | ${cell(r.header)} | ${cell(r.wider)} |`);
  writeFileSync(join(out, "REPORT.md"), `${lines.join("\n")}\n`);
  writeFileSync(join(out, "evidence.json"), `${JSON.stringify({ release, rows }, null, 2)}\n`);
  const unusable = rows.filter((r) => r.header.length > 0 || r.wider.length > 0);
  if (unusable.length > 0) {
    process.stderr.write(`a layout a person cannot use on ${unusable.length} shot(s): ${unusable.map((r) => `${r.screen}-${r.viewport}-${r.theme} (${[...r.header, ...r.wider].join(", ")})`).join("; ")}\n`);
    process.exitCode = 1;
  }
} finally {
  await browser?.close();
  await ctx.h.close(flag("keep"));
}
