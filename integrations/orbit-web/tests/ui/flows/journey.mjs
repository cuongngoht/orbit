// A DAY WITH ORBIT (0.9.0), from the evening somebody sets it up to the next afternoon, as they live it and by keyboard alone.
// They say who they are at GitHub and at Azure DevOps and what to watch there. At eight the next morning the page says what
// needs them, who waits for it, and that one of five sources could not be read, so nobody takes the list for all there is.
// One thing is put off until half past one, and merged ten minutes before: nothing is said of it, while of another one that
// was put off until the same minute they are told. An address opens the very thing. A repository that is no longer theirs to
// read is gone from the pages that are open. The server is started again under an open page, and the page goes on by itself.
// Somebody else on the same installation sees none of it. No AI is connected, and there is no company: nothing here needs one.
import assert from "node:assert/strict";
import { THEMES, VIEWPORTS } from "../lib/browser.mjs";
import { byKeyboard } from "../lib/keyboard.mjs";
import { controlProblemsOf, widerOf } from "../lib/layout.mjs";
import { ok } from "../lib/org.mjs";

const DAY = 86_400_000;
// Seven hours ahead of UTC on every day of the year.
const ZONE = "Asia/Ho_Chi_Minh";
const dayOf = (at) => new Intl.DateTimeFormat("en-CA", { timeZone: ZONE, year: "numeric", month: "2-digit", day: "2-digit" }).format(at);
const instant = (day, time) => Date.parse(`${day}T${time}:00+07:00`);
const weekend = (day) => [0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay());

function nextWorkDay() {
  let at = Date.now() + DAY;
  while (weekend(dayOf(at))) at += DAY;
  return dayOf(at);
}

export default async function journey({ ctx, open, step }) {
  const { github, azure } = ctx;
  const morning = nextWorkDay();
  const evening = dayOf(instant(morning, "12:00") - DAY);
  // It is this time for the server and for the providers.
  const itIs = (day, time) => {
    ctx.clock.ahead = instant(day, time) - Date.now();
  };
  // What is due at this time has been done: the readings, then what Today does by the clock, twice, since it reads a thing
  // once more before it says anything of it.
  const due = async () => {
    await ctx.later(0);
    await ctx.minute();
    await ctx.minute();
  };
  itIs(evening, "17:30");

  const [ann, binh] = [github.person("ann-codes", { name: "Ann Nguyen" }), github.person("binh-codes", { name: "Binh Tran" })];
  const [storefront, pricing, warehouse] = ["storefront", "pricing-service", "warehouse-sync"].map((name) => github.repository(`kite-commerce/${name}`, { readers: [ann, binh], private: true }));
  github.work.pullRequest(storefront, "Keep the discount with the cart", { by: binh, reviewers: [ann] });
  const cache = github.work.pullRequest(pricing, "Cache the price list", { by: binh, reviewers: [ann] });
  github.work.issue(warehouse, "Stock counts drift overnight", { by: binh, assignees: [ann] });
  const tenant = "7a0c9b1e-2f4d-4c1a-9a57-1d2f3e4a5b6c";
  const [annThere, cuong] = [azure.person("ann@kite-commerce.example", "Ann Nguyen", { tenant }), azure.person("cuong@kite-commerce.example", "Cuong Le", { tenant })];
  const boards = azure.organization("kite-commerce", { tenant, members: [annThere, cuong] });
  const orders = azure.project(boards, "Order platform", { readers: [annThere, cuong], repositories: ["order-api"] });
  azure.work.item(boards, orders, "Reconcile yesterday's payments", { by: cuong, assignedTo: annThere, dates: { "Microsoft.VSTS.Scheduling.DueDate": new Date(instant(morning, "00:00")).toISOString() } });
  azure.work.pullRequest(boards, orders, "order-api", "Retry a payment once, and only once", { by: cuong, reviewers: [annThere] });

  const user = await ctx.h.account("ann", { fullName: "Ann Nguyen" });
  const { context, page, problems } = await open({ user: null, timezone: ZONE });
  const keys = byKeyboard(page);
  const region = (name, on = page) => on.getByRole("region", { name, exact: true });
  const button = (name, on = page) => on.getByRole("button", { name, exact: true });
  const link = (name, on = page) => on.getByRole("link", { name });
  // The thing's own page; the link after it leads to where the thing is.
  const thing = (group, title) => region(group).getByRole("link", { name: title }).first();
  const row = (group, title, on = page) => region(group, on).getByRole("listitem").filter({ has: on.getByRole("link", { name: title }) });
  const says = (text, on = page) => on.getByText(text, { exact: typeof text === "string" }).first().waitFor();

  await step("the day is empty, and says so: connect where your work is", async () => {
    await page.goto(`${ctx.h.url}/#/office/today`);
    await keys.write(page.getByRole("textbox", { name: "Username" }), user.username);
    await keys.write(page.getByLabel(/^Password\W*$/), user.password);
    await page.keyboard.press("Enter");
    await says("Connect where your work is");
    await keys.press(link("Open Connections"));
    await region("GitHub").waitFor();
  });

  // Signs in as `person` with the code the page shows.
  const connect = async (provider, there, person) => {
    const card = region(provider);
    await keys.press(button(`Connect ${provider}`, card));
    there.approve(await card.getByLabel("One-time code").innerText(), person);
    await card.getByText("Connected", { exact: true }).waitFor();
    return card;
  };
  const watch = async (card, opener, names) => {
    await keys.press(button(opener, card));
    for (const name of names) await keys.press(card.getByRole("checkbox", { name, exact: true }), "Space");
    await keys.press(button(`Watch ${names.length}`, card));
    await card.getByRole("region", { name: "Choose what to watch" }).waitFor({ state: "detached" });
    await keys.rests(button(opener, card));
  };
  await step("GitHub knows them by the code the page shows, and three repositories are watched", async () => {
    const card = await connect("GitHub", github, ann);
    await says("Ann Nguyen (ann-codes)", card);
    await watch(card, "Choose repositories", ["kite-commerce/storefront", "kite-commerce/pricing-service", "kite-commerce/warehouse-sync"]);
  });

  await step("so does Azure DevOps, where a project and a repository of it are", async () => {
    const card = await connect("Azure DevOps", azure, annThere);
    await says("Ann Nguyen (ann@kite-commerce.example)", card);
    await watch(card, "Choose projects and repositories", ["Order platform", "Order platform/order-api"]);
  });

  await step("what is theirs has been found, and each working day is to begin with a briefing", async () => {
    await page.keyboard.press("Escape");
    await says("5 things need you");
    await says(/^All 5 sources are up to date\./);
    await keys.press(button("Turn on at 08:00, in Asia/Ho_Chi_Minh"));
    await button("Turn on at 08:00, in Asia/Ho_Chi_Minh").waitFor({ state: "detached" });
    const { nextBriefing } = ok(await (await ctx.h.signIn("ann")).get("/api/today/preferences"), "how the day runs");
    assert.equal(nextBriefing.at, new Date(instant(morning, "08:00")).toISOString());
  });

  // Overnight something more is given to them; and since the small hours GitHub gives no answer about one repository.
  itIs(morning, "07:40");
  github.work.issue(storefront, "Checkout loses the discount when the cart changes", { by: binh, assignees: [ann] });
  github.fault(/repos\/kite-commerce\/warehouse-sync/, { status: 502 }, 10_000);
  await due();
  itIs(morning, "08:00");
  await due();

  await step("at eight: what needs them, who waits for it, and that one of five sources could not be read", async () => {
    await page.reload();
    await says("6 things need you");
    await says(/^4 of 5 sources are up to date\./);
    await page.getByRole("list", { name: "Sources that are behind" }).getByText(/^kite-commerce\/warehouse-sync: could not be read\./).waitFor();
    // (GitHub names a person in its lists by their login alone.)
    await says("Waiting for you: binh-codes (2), Cuong Le");
    const today = region("Today");
    await today.getByText("6", { exact: true }).waitFor();
    // What is due today comes before the reviews, and those before what was only given to them.
    const titles = await today.getByRole("listitem").locator("a:not([target])").allInnerTexts();
    assert.match(titles[0], /Reconcile yesterday's payments/);
  });

  await step("the briefing of the day says the same of the morning, and what could not be read then", async () => {
    await keys.press(button("Read it"));
    await page.getByRole("heading", { name: /^Briefing of / }).waitFor();
    await says("6 things needed you.");
    await says(/^4 of 5 sources were up to date\. *kite-commerce\/warehouse-sync: could not be read\./);
    await page.goBack();
    await region("Today").waitFor();
  });

  const putOff = async (title, time) => {
    await keys.press(row("Today", title).getByRole("button", { name: `Plan: ${title}` }));
    await keys.choose(page.getByRole("menuitem", { name: "Until a time…" }));
    const dialog = page.getByRole("dialog");
    await dialog.getByLabel(/^Day/).fill(morning);
    await dialog.getByLabel(/^Time/).fill(time);
    await keys.press(button("Put off", dialog));
    await dialog.waitFor({ state: "detached" });
    await row("Waiting", title).getByText(/^Put off until 1:30 PM/).waitFor();
    await keys.goesOn();
  };
  await step("two things are put off until half past one", async () => {
    await putOff("Cache the price list", "13:30");
    await putOff("Reconcile yesterday's payments", "13:30");
  });

  const back = async () => ok(await (await ctx.h.signIn("ann")).get("/api/today/reminders"), "reminders").reminders.filter((r) => r.kind === "snooze").map((r) => r.title);
  await step("one of them is merged at 13:20: at 13:30 they are told of the other, and not of that one", async () => {
    itIs(morning, "13:20");
    github.work.close(cache, true, binh);
    itIs(morning, "13:30");
    await due();
    await region("Reminders").getByRole("listitem").filter({ hasText: "Reconcile yesterday's payments" }).getByText(/you put it off until 1:30 PM/).waitFor();
    assert.deepEqual(await back(), ["Reconcile yesterday's payments"]);
    assert.equal(await region("Reminders").getByText("Cache the price list").count(), 0);
    await row("Handled", "Cache the price list").getByText(/ · Pull request · merged · /).waitFor();
  });

  let address = "";
  const title = "Keep the discount with the cart";
  await step("one thing has an address of its own: Back comes to the list, and the address opens it anywhere", async () => {
    await keys.press(thing("Today", title));
    await page.getByRole("heading", { name: title }).waitFor();
    address = page.url();
    await page.goBack();
    await region("Today").waitFor();
    await page.goForward();
    await page.getByRole("heading", { name: title }).waitFor();
    await page.goBack();
    await region("Today").waitFor();
  });

  const other = await context.newPage();
  await step("a repository is no longer theirs to read: it is gone from every page that is open", async () => {
    await other.goto(address);
    await other.getByRole("heading", { name: title }).waitFor();
    storefront.readers.delete(ann.id);
    await ctx.later(31);
    await other.getByText("This is not on your list any more").waitFor();
    await region("Today").getByText(title).waitFor({ state: "detached" });
    await page.getByRole("list", { name: "Sources that are behind" }).getByText(/^kite-commerce\/storefront: no longer readable with your account\./).waitFor();
    await other.close();
  });

  await step("the server is started again under the open page, which goes on by itself and finds what was new meanwhile", async () => {
    /* global window -- run in the page (evaluate), where it is defined */
    await page.evaluate(() => (window.neverReloaded = true));
    await ctx.restart(async () => {
      github.work.issue(pricing, "Prices are rounded twice", { by: binh, assignees: [ann] });
    });
    await ctx.later(31);
    await thing("Today", "Prices are rounded twice").waitFor({ timeout: 45_000 });
    assert.equal(await page.evaluate(() => window.neverReloaded), true);
    // All a browser had to say of it is that for a moment nobody answered.
    assert.deepEqual(problems.filter((x) => !x.includes("net::ERR_")), []);
    problems.length = 0;
  });

  await step("somebody else on this installation: the address opens nothing, and nothing of it is theirs", async () => {
    const theirs = await open({ user: await ctx.h.account("binh", { fullName: "Binh Tran" }), timezone: ZONE });
    await theirs.page.goto(address);
    await theirs.page.getByText("This is not on your list any more").waitFor();
    await theirs.page.goto(`${ctx.h.url}/#/office/today`);
    await theirs.page.getByText("Connect where your work is").waitFor();
    const b = await ctx.h.signIn("binh");
    const [hers, nobodys] = [address.split("/today/")[1], "item%3A00000000-0000-4000-8000-000000000009"];
    const answers = await Promise.all([hers, nobodys].map((key) => b.get(`/api/today/items/${key}`)));
    assert.deepEqual(answers[0], answers[1]);
    assert.equal(answers[0].status, 404);
    await theirs.context.close();
  });

  await step("the same on a tablet and on a phone, in the light and in the dark", async () => {
    for (const theme of THEMES)
      for (const [size, viewport] of Object.entries(VIEWPORTS)) {
        const small = await open({ user, viewport, theme, timezone: ZONE });
        for (const at of ["office/today", "office/today?settings=connections", "office/today?settings=activity"]) {
          await small.page.goto(`${ctx.h.url}/#/${at}`);
          await (at.includes("settings") ? small.page.getByRole("dialog").getByRole("region").first() : region("Today", small.page)).waitFor();
          await small.page.waitForTimeout(300);
          assert.deepEqual([await controlProblemsOf(small.page), await widerOf(small.page)], [[], []], `${at}, ${size}, ${theme}`);
        }
        await small.context.close();
      }
  });

  await step("nothing was written at a provider, and no AI was asked anything", () => {
    assert.deepEqual([...github.writes(), ...azure.writes()].map((x) => `${x.method} ${x.url}`), []);
    assert.deepEqual(ctx.ceo.asked, []);
  });
}
