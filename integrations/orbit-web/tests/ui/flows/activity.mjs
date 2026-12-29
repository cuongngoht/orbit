// WHAT ORBIT DOES BY ITSELF, AND WHAT KEEPS IT FROM IT (0.9.0), as somebody finds out who comes to look: Settings › Activity.
// To somebody new it says that nothing goes on yet, and where each thing begins. Of Ann's day it says first which project she
// may not read any more, and leads to where that is put right; what Orbit goes on with by itself is said apart, and is gone
// from the open page once it did. What Orbit gave up on is tried again right there. What ran is read by what it was about and
// how it ended, and each line leads to everything that was recorded with it. What she switches off keeps what it did, asks
// nobody anything meanwhile, and goes on when it is on again.
import assert from "node:assert/strict";
import { THEMES, VIEWPORTS } from "../lib/browser.mjs";
import { byKeyboard } from "../lib/keyboard.mjs";
import { controlProblemsOf, widerOf } from "../lib/layout.mjs";
import { seedToday } from "../lib/today.mjs";

const FEATURES = ["GitHub and Azure DevOps", "Teams conversations", "Briefing", "Reminders", "Your CEO's plan", "Automation rules", "Review drafts", "Software Factory", "Outgoing"];
const [READING] = FEATURES;
const AWAY = "kite-commerce/People portal";
const WELL = "Nothing needs you. Everything that is on goes on.";

export default async function activity({ ctx, open, step }) {
  const day = await seedToday(ctx);
  // The page of one person: its settings, and the parts of what they look at.
  const on = (page) => {
    const dialog = page.getByRole("dialog");
    const region = (name) => dialog.getByRole("region", { name, exact: true });
    const keys = byKeyboard(page);
    return {
      page,
      dialog,
      region,
      keys,
      says: (text) => dialog.getByText(text, { exact: typeof text === "string" }).first().waitFor(),
      feature: (name) => region("What goes on by itself").getByRole("listitem", { name, exact: true }),
      log: dialog.getByRole("list", { name: "What ran" }),
      section: async (name) => {
        await keys.press(dialog.getByRole("button", { name, exact: true }));
        await dialog.getByRole("heading", { name, exact: true }).first().waitFor();
      },
    };
  };

  await step("to somebody new nothing goes on yet, and each thing says where it begins", async () => {
    const newcomer = await open({ user: await ctx.h.account("cuong", { fullName: "Cuong Le" }) });
    const { page, keys, section, says, feature } = on(newcomer.page);
    await page.goto(`${ctx.h.url}/#/office/today`);
    await keys.press(page.getByRole("button", { name: "Settings", exact: true }));
    await section("Activity");
    await says("Nothing goes on by itself yet. Each of these begins where you set it up.");
    for (const name of FEATURES) {
      await feature(name).getByText("Not set up", { exact: true }).waitFor();
      await feature(name).getByRole("link", { name: new RegExp(`^Open .*: ${name}$`) }).waitFor();
    }
    await says("Nothing ran yet.");
    await newcomer.context.close();
  });

  const { page } = await open({ user: await ctx.h.account(day.username) });
  const { dialog, region, keys, says, feature, log, section } = on(page);

  await step("Ann comes with the keyboard: one thing needs her, and what Orbit goes on with by itself is said apart", async () => {
    await page.goto(`${ctx.h.url}/#/office/today`);
    await keys.press(page.getByRole("button", { name: "Settings", exact: true }));
    await section("Activity");
    await says("1 thing needs you.");
    const hers = region("Needs you").getByRole("listitem");
    assert.equal(await hers.count(), 1);
    await region("Needs you").getByRole("listitem", { name: AWAY }).getByText("Have your access there given back, or stop watching it.").waitFor();
    await region("Orbit goes on with these by itself").getByRole("listitem", { name: "kite-commerce/pricing-service" }).getByText(/ · Goes on /).waitFor();
    await feature(READING).getByText("On", { exact: true }).waitFor();
  });

  await step("the line leads to where it is put right: her access is given back there, and it is tried again", async () => {
    await keys.press(region("Needs you").getByRole("link", { name: `Open Settings › Connections: ${AWAY}` }));
    await dialog.getByRole("heading", { name: "Connections", exact: true }).first().waitFor();
    day.givesBack();
    await keys.press(dialog.getByRole("button", { name: `Try again: ${AWAY}` }));
    await dialog.getByRole("button", { name: `Try again: ${AWAY}` }).waitFor({ state: "detached" });
    await page.goBack();
    await says("Nothing needs you. Orbit goes on with 1 thing by itself.");
    assert.equal(await region("Needs you").count(), 0);
  });

  await step("GitHub answers again: Orbit reads what it could not, and the open page says that all goes on", async () => {
    ctx.github.clearFaults();
    await ctx.later(31);
    await says(WELL);
    assert.equal(await region("Orbit goes on with these by itself").count(), 0);
  });

  await step("what Orbit gave up on says why, and is tried again right here", async () => {
    const b = await ctx.h.signIn(day.username);
    // As a disk that was full for eight tries leaves it. (To look for work that waits is done as often as one likes.)
    const last = "SELECT account_id, consumer_id, event_id FROM workforce.consumer_inbox WHERE account_id = $1 AND consumer_id = 'work.scheduler' AND outcome = 'done' ORDER BY processed_at DESC LIMIT 1";
    const left = await ctx.h.sql(`UPDATE workforce.consumer_inbox SET outcome = 'dead', attempts = 8, error = 'the disk was full' WHERE (account_id, consumer_id, event_id) = (${last}) RETURNING event_id`, [b.accountId]);
    assert.equal(left.length, 1);
    await page.reload();
    await says("1 thing needs you.");
    // It goes by the mission it was about.
    const one = region("Needs you").getByRole("listitem");
    const name = await one.getAttribute("aria-label");
    await one.getByText("Orbit gave up on what follows from something that happened in your office.").waitFor();
    await one.getByText("The last error: the disk was full").waitFor();
    await one.getByText(/Tried 8 times/).waitFor();
    await keys.press(one.getByRole("button", { name: `Try again: ${name}`, exact: true }));
    await says(`Taken up again: ${name}`);
    await says(WELL);
    await keys.goesOn();
  });

  const [about, ended] = [dialog.getByRole("combobox", { name: "What", exact: true }), dialog.getByRole("combobox", { name: "How it ended" })];
  await step("what ran is read by what it was about and how it ended; a line leads to what was recorded with it, and Back returns", async () => {
    await about.selectOption({ label: READING });
    await ended.selectOption({ label: "In part" });
    await log.getByRole("listitem").first().getByText("In part", { exact: true }).waitFor();
    const lines = await log.getByRole("listitem").allInnerTexts();
    // Each says what it was, when and why; what went wrong; how much of it was done, how long it took and what it asked.
    for (const line of lines) assert.match(line, /^GitHub, ann-codes\n.* · Read .*\nGitHub gave no answer: .*\n1 of 2 read · Took .* · \d+ requests\b.*\nIn part\n/);
    await keys.press(log.getByRole("link", { name: /^What was recorded with it: GitHub, ann-codes$/ }).first());
    await page.getByText("Everything that was recorded together as").waitFor();
    assert.match(page.url(), /#\/governance\/audit\/together%3A/);
    // What was asked for and what let it: these two and nothing else of the day.
    await page.getByText(/^2 records /).waitFor();
    await page.getByText(/^Today sync ask: 2 source\(s\)/).waitFor();
    await page.getByText(/^Allowed: Read the sources a person chose to watch/).waitFor();
    await page.goBack();
    await says(WELL);
  });

  await step("reading by itself is switched off where it is set up: nobody is asked anything, and what it did stays", async () => {
    await section("Today");
    await keys.press(dialog.getByRole("switch", { name: "Read what I watch on a schedule" }), "Space");
    await keys.press(dialog.getByRole("button", { name: "Save", exact: true }));
    await says("Saved");
    await section("Activity");
    await feature(READING).getByText("Off", { exact: true }).waitFor();
    await feature(READING).getByRole("link", { name: `Open Settings › Today: ${READING}` }).waitFor();
    const asked = [ctx.github, ctx.azure].map((p) => p.exchanges.length);
    await ctx.later(120);
    assert.deepEqual([ctx.github, ctx.azure].map((p) => p.exchanges.length), asked);
    await about.selectOption({ label: READING });
    await log.getByRole("listitem", { name: "GitHub, ann-codes" }).nth(2).waitFor();
  });

  await step("switched on again it goes on, and nothing leaves Orbit for it", async () => {
    await section("Today");
    await keys.press(dialog.getByRole("switch", { name: "Read what I watch on a schedule" }), "Space");
    await keys.press(dialog.getByRole("button", { name: "Save", exact: true }));
    await says("Saved");
    await section("Activity");
    await feature(READING).getByText("On", { exact: true }).waitFor();
    await ctx.later(31);
    await says(WELL);
    assert.deepEqual([...ctx.github.writes(), ...ctx.azure.writes()].map((x) => `${x.method} ${x.url}`), []);
  });

  await step("the same on a tablet and on a phone, in the light and in the dark", async () => {
    for (const theme of THEMES)
      for (const [size, viewport] of Object.entries(VIEWPORTS)) {
        const small = await open({ user: await ctx.h.account(day.username), viewport, theme });
        await small.page.goto(`${ctx.h.url}/#/?settings=activity`);
        await on(small.page).log.waitFor();
        assert.deepEqual([await controlProblemsOf(small.page), await widerOf(small.page)], [[], []], `${size}, ${theme}`);
        await small.context.close();
      }
  });
}
