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
  { id: "settings", hash: () => "?settings=account#/" },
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
];
const MOMENTS = ["certificate", undefined, "opened"];
// The owners of the companies that have one.
const FACTORIES = ["kim", "mia", "lee"];

const out = resolve(arg("out", "tests/ui/results/latest"));
const release = arg("release", "0.9.0");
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

// What a person cannot use on the page, by its layout alone. Each is a defect of the page, never a finding to weigh, so
// a capture that finds one fails.
//
// The page header's controls -- its buttons, links and tabs -- and its title; or, with a dialog open over the page, which
// waits behind it, the dialog's own:
//   covered       on screen, but a hit test at the centre of what shows lands on something drawn over it;
//   out of reach  partly or wholly outside the window, inside no strip that scrolls it into view (a page scrolling
//                 sideways does not count: a page is never wider than its window);
//   squeezed      a title with words, given no width.
// 0.8.2: the Office's navigation pills covered the Back button and squeezed the title at tablet widths, and the CEO
// Desk's page tabs ran past a phone's edge, where nothing could scroll them into view.
function controlProblemsOf(page) {
  return page.evaluate(() => {
    /* global document, window -- the layout checks run in the page (page.evaluate), where both are defined */
    const view ={ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight };
    const cut = (a, b) => ({ left: Math.max(a.left, b.left), top: Math.max(a.top, b.top), right: Math.min(a.right, b.right), bottom: Math.min(a.bottom, b.bottom) });
    const empty = (r) => r.right - r.left < 1 || r.bottom - r.top < 1;
    const within = (r, box) => r.left >= box.left - 1 && r.right <= box.right + 1 && r.top >= box.top - 1 && r.bottom <= box.bottom + 1;
    const scrolls = (value) => value === "auto" || value === "scroll";
    // The elements around `el` that scroll (the page's own root and body excluded), nearest first.
    const scrollers = (el) => {
      const found = [];
      for (let a = el.parentElement; a !== null && a !== document.body && a !== document.documentElement; a = a.parentElement) {
        const st = window.getComputedStyle(a);
        if (scrolls(st.overflowX) || scrolls(st.overflowY)) found.push({ box: a.getBoundingClientRect(), x: scrolls(st.overflowX), y: scrolls(st.overflowY) });
      }
      return found;
    };
    // Every way the control leaves the window has a scrolling strip that is itself inside the window.
    const reachable = (r, around) => {
      const sideways = r.left < -1 || r.right > view.right + 1;
      const upDown = r.top < -1 || r.bottom > view.bottom + 1;
      const strip = (axis) => around.some((s) => s[axis] && within(s.box, view));
      return (!sideways || strip("x")) && (!upDown || strip("y"));
    };
    // The words a person sees (innerText leaves out text drawn invisibly, as a tab's reserved bold copy).
    const name = (el) => (el.getAttribute("aria-label") ?? el.innerText ?? el.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40) || el.tagName.toLowerCase();
    const problemOf = (el) => {
      const r = el.getBoundingClientRect();
      if (r.width < 1 || r.height < 1) return el.tagName === "H1" && (el.textContent ?? "").trim() !== "" ? "squeezed" : null;
      const around = scrollers(el);
      if (!reachable(r, around)) return "out of reach";
      const shown = around.reduce((v, s) => cut(v, s.box), cut(r, view));
      if (empty(shown)) return null; // scrolled out of its strip: the person scrolls to it
      const hit = document.elementFromPoint((shown.left + shown.right) / 2, (shown.top + shown.bottom) / 2);
      return hit !== null && el.contains(hit) ? null : "covered";
    };
    const dialog = [...document.querySelectorAll("[role='dialog'][aria-modal='true']")].filter((d) => d.getBoundingClientRect().height > 0).at(-1);
    const controls = dialog === undefined ? [...document.querySelectorAll("header button, header a[href], header [role='tab'], header h1")] : [...dialog.querySelectorAll("button, a[href], [role='tab'], h1, h2")];
    return controls.flatMap((el) => {
      const problem = problemOf(el);
      return problem === null ? [] : [`${name(el)} (${problem})`];
    });
  });
}

// The page, and its regions that scroll up and down, when they are wider than they show: what does not fit is either
// cut off or needs scrolling in two directions to read (WCAG 1.4.10, Reflow). A region scrolls up and down when it was
// made to scroll only that way (it hides what is wider), or when it scrolls both ways and holds more than its height. A
// strip that scrolls only sideways -- tabs, pills -- is what it is meant to be, and is never counted, though CSS gives it
// a vertical `auto` too.
function widerOf(page) {
  return page.evaluate(() => {
    const scrolls = (value) => value === "auto" || value === "scroll";
    const upDown = (el) => {
      const st = window.getComputedStyle(el);
      if (!scrolls(st.overflowY) || el.clientHeight < 1) return false;
      return !scrolls(st.overflowX) || el.scrollHeight > el.clientHeight + 1;
    };
    const regions = [document.scrollingElement, ...[...document.querySelectorAll("body *")].filter(upDown)].filter((el) => el !== null);
    const heading = (el) => (el.querySelector("h1, h2, h3")?.textContent ?? "").replace(/\s+/g, " ").trim().slice(0, 40);
    const name = (el) => {
      if (el === document.scrollingElement) return "the page";
      const label = el.getAttribute("aria-label") ?? el.getAttribute("role");
      if (label !== null) return label;
      const h = heading(el);
      return h === "" ? el.tagName.toLowerCase() : `${el.tagName.toLowerCase()} holding "${h}"`;
    };
    return regions.filter((el) => el.scrollWidth > el.clientWidth + 1).map((el) => `${name(el)} (${el.clientWidth} px shows ${el.scrollWidth} px)`);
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
  const lines = [`# UI evidence: ${release}`, "", `Taken ${new Date().toISOString()} on the acceptance organization (tests/ui/lib/scenario.mjs) , on a person's own day (tests/ui/lib/today.mjs) and on three companies with a Software Factory (tests/ui/lib/factory.mjs).`, "", "| Screen | Viewport | Theme | axe rules violated (nodes) | Console errors | Controls out of use | Regions wider than shown |", "|---|---|---|---|---|---|---|"];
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
