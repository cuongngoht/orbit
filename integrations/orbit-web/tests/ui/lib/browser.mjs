// A real Chromium pointed at a booted Orbit Web, at the viewports and colour schemes the release is accepted at: a browser
// nobody signed in with yet, or one signed in through the login page, as the harness's owner or as `o.user`. `o.timezone`:
// where the clock of its person stands (this machine's, when nothing is said).
import { createRequire } from "node:module";

// Playwright is installed beside this machine's Chromium, not in Orbit Web's dependencies (it is not one of them).
export const { chromium } = createRequire(import.meta.url)("playwright");

export const VIEWPORTS = {
  desktop: { width: 1440, height: 900 },
  tablet: { width: 834, height: 1112 },
  mobile: { width: 390, height: 844 },
};

export const THEMES = ["light", "dark"];

export async function openPage(browser, o = {}) {
  const context = await browser.newContext({ viewport: o.viewport ?? VIEWPORTS.desktop, colorScheme: o.theme ?? "light", deviceScaleFactor: o.scale ?? 1, reducedMotion: o.reducedMotion ?? "no-preference", ...(o.timezone ? { timezoneId: o.timezone } : {}) });
  const page = await context.newPage();
  const problems = [];
  page.on("pageerror", (e) => problems.push(`pageerror: ${e.message}`));
  page.on("console", (m) => {
    if (m.type() === "error") problems.push(`console: ${m.text()}`);
  });
  // A script run before the page's own: a function, or [function, its argument].
  if (o.init) await page.addInitScript(...(Array.isArray(o.init) ? o.init : [o.init]));
  return { context, page, problems };
}

export async function signedInPage(browser, h, o = {}) {
  const user = o.user ?? h.user;
  const { context, page, problems } = await openPage(browser, o);
  await page.goto(`${h.url}/#/`);
  await page.getByRole("textbox", { name: "Username" }).fill(user.username);
  await page.getByLabel(/^Password\W*$/).fill(user.password);
  await page.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("heading", { name: "What should Orbit work on?" }).waitFor({ timeout: 15_000 });
  return { context, page, problems };
}

// Goes to a hash route and waits for it to have drawn: its own ready condition, then a beat for late reads.
export async function visit(page, url, ready, settleMs = 1200) {
  await page.goto(url);
  if (ready) await ready(page);
  await page.waitForTimeout(settleMs);
}
