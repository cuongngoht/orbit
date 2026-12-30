// THE OWNER'S DAY WITH THEIR CEO (0.9.0, F6), as they live it. An, their CEO, is given nothing until they allow it, in
// Settings, by the name of the AI that would be given it. The next morning, with no page open, An writes one plan of the day
// from its briefing. It is advice: they leave a thing out, move a time, hand one to the department An names -- seeing what
// would be given before it is -- and only then set the rest aside in their own day. They ask An about their day in words, and
// a question makes no mission. The runs of An's AI are theirs to limit. And what An wrote goes with the right to see what it
// was written from.
import assert from "node:assert/strict";
import { dayPlan, decision, departmentIn, workIn } from "../lib/ceo.mjs";
import { handIn, ok, Org, without } from "../lib/org.mjs";
import { signInAt } from "../lib/today.mjs";

const LOST = "The export drops the last row";
const SLOW = "The export is slow";
const REVIEW = "Keep the last row of an export";

export default async function ceoDay({ ctx, open, step }) {
  const { h, github, ceo } = ctx;
  const b = h.owner;
  const at = (instant) => (ctx.clock.ahead = Date.parse(instant) - Date.now());
  // A Monday, an hour after its day began: the first briefing is Tuesday's.
  at("2038-01-04T09:00:00Z");
  const ann = github.person("ann-codes", { name: "Ann Nguyen" });
  const binh = github.person("binh-codes", { name: "Binh Tran" });
  const tools = github.repository("acme/tools", { readers: [ann, binh], defaultBranch: "trunk" });
  github.work.issue(tools, LOST, { by: binh, assignees: [ann], milestone: { title: "Release 4", dueOn: "2038-01-05T08:00:00Z" } });
  github.work.issue(tools, SLOW, { by: binh, assignees: [ann] });
  github.work.pullRequest(tools, REVIEW, { by: binh, reviewers: [ann] });

  const org = new Org(ctx, b);
  await org.start("Kite Commerce");
  await org.department("Engineering");
  await org.hire("Mai", { department: "Engineering", title: "Engineer" });
  await org.hire("An", { title: "Chief executive" });
  await org.ready();
  await org.appoint("manager", "Mai", "Engineering");
  await org.appoint("ceo", "An");
  org.on("[speed]", (t) => handIn(t, "analysis.md", "Where the export spends its time"));
  ok(await b.send("POST", "/api/company/repositories", { source: "github", id: "acme/tools" }), "the company's repository");
  const day = ok(await b.get("/api/today/preferences"), "how their day runs");
  ok(await b.send("PUT", "/api/today/preferences", without(day, "saved", "nextBriefing", "updatedAt", "version"), { "if-match": `"${day.version}"` }), "a briefing at 08:00, on working days");
  const connection = await signInAt(ctx, b, "github", (code) => github.approve(code, ann));
  ok(await b.send("POST", "/api/today/sources", { connectionId: connection.id, scopes: [{ kind: "github_repository", organization: "acme", project: null, name: "tools", scopeKey: null }] }), "watch acme/tools");
  await ctx.eventually(async () => ok(await b.get("/api/today"), "today"), ({ counts }) => counts.today === 3, 30_000);

  const missions = async () => ok(await b.get("/api/missions?state=open"), "missions").missions.length;
  const conversations = async () => ok(await b.get("/api/executive/conversations"), "conversations").conversations;
  const planned = async () => ok(await b.get("/api/executive/day"), "the day with An");
  const said = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");
  const allSaid = async (locator) => {
    await locator.first().waitFor();
    return Promise.all((await locator.all()).map(said));
  };

  // Nobody's page is open in between: each part of the day has one of its own.
  let page;
  let close = async () => undefined;
  const comeBack = async () => {
    const p = await open({ user: h.user });
    [page, close] = [p.page, () => p.context.close()];
  };
  const region = (name) => page.getByRole("region", { name, exact: true });
  const dialog = () => page.getByRole("dialog");
  const today = () => page.goto(`${h.url}/#/office/today`);
  const line = (title) => region("In this order (3)").or(region("In this order")).first().getByRole("listitem").filter({ has: page.getByRole("link", { name: title }) });

  await step("Today offers what their CEO could do; it is allowed in Settings, where the AI that would be given it is named", async () => {
    await comeBack();
    await today();
    const offer = region("Let An plan your day with you");
    await offer.getByText(/Nothing is given until you allow it/).waitFor();
    await offer.getByRole("link", { name: "Choose what An is given" }).click();
    await dialog().getByRole("heading", { name: "What An is given" }).waitFor();
    await dialog().getByText(/^It is sent to Claude Code, which An runs on, through the connection “.+”: .+Descriptions, comments and code never go\.$/).waitFor();
    assert.equal(await dialog().getByRole("switch", { name: "Let An read what waits for me on Orbit Today" }).isChecked(), false);
  });

  await step("they allow it, and a plan by itself on working days; nothing has gone to the AI yet", async () => {
    await dialog().getByRole("switch", { name: "Let An read what waits for me on Orbit Today" }).click();
    assert.equal(await dialog().getByRole("checkbox", { name: "GitHub" }).isChecked(), true);
    await dialog().getByRole("switch", { name: "Prepare one by itself" }).click();
    await dialog().getByRole("radio", { name: "With the briefing, at 08:00" }).waitFor();
    await dialog().getByRole("button", { name: "Save" }).click();
    await dialog().getByText("Saved", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "detached" });
    await region("Your day with An").getByText(/^An writes your next plan: tomorrow, 8:00\sAM\.$/).waitFor();
    assert.equal(ceo.asked.length, 0);
    await close();
  });

  await step("the next morning, with no page open, An writes one plan from the day's briefing: no message, no mission, nothing at GitHub", async () => {
    ceo.answer = (prompt) => {
      const [lost, slow, review] = [LOST, SLOW, REVIEW].map((title) => workIn(prompt, title));
      const items = [
        { work: lost, why: `It is due today, and ${review} mends it.`, minutes: 45, evidence: [review] },
        { work: review, why: "Binh waits for it.", minutes: 30 },
        { work: slow, why: "Nobody waits for it today.", minutes: 60, department: departmentIn(prompt, "Engineering") },
      ];
      return `${dayPlan({ summary: "The lost row first: Binh waits, and it is due today.", items, unclear: ["Whether Release 4 still goes out today."] })}\n\n${decision()}`;
    };
    at("2038-01-05T08:00:10Z");
    for (let i = 0; i < 2; i += 1) await ctx.minute();
    const { plan } = await ctx.eventually(planned, (d) => d.plan !== null && d.preparing === null, 30_000);
    assert.equal(plan.lines.length, 3);
    assert.equal(ceo.asked.length, 1);
    assert.deepEqual([await missions(), (await conversations()).length, github.writes().length], [0, 0, 0]);
  });

  await step("it is there when they come: An's words, and the free times Orbit found for them", async () => {
    await comeBack();
    await today();
    const card = region("An's plan for today");
    await card.getByText("The lost row first: Binh waits, and it is due today.").waitFor();
    const lines = await allSaid(card.getByRole("listitem"));
    assert.deepEqual(lines.map((l) => l.replace(/^.*?M–.*?M ?/, "")), [`#1 ${LOST}`, `#3 ${REVIEW}`, `#2 ${SLOW}`]);
    for (const l of lines) assert.match(l, /^8:\d\d\sAM–|^9:\d\d\sAM–/);
    await card.getByText("Advice: nothing is set aside until you take it.").waitFor();
    await card.getByRole("button", { name: "Set 3 times aside" }).waitFor();
    // The briefing it was made from stands beside it, and needs no AI.
    await region("Your briefing of Tuesday, January 5 is ready").waitFor();
  });

  await step("they look closer: why, what it stands on, and what An does not know", async () => {
    await region("An's plan for today").getByRole("button", { name: "Change it first" }).click();
    await page.getByRole("heading", { name: "An's plan for Tuesday, January 5" }).waitFor();
    await line(LOST).first().getByText(`An: It is due today, and “${REVIEW}” mends it.`.replaceAll("“", '"').replaceAll("”", '"')).waitFor();
    await line(LOST).first().getByText(/^Stands on:/).waitFor();
    await region("What An does not know").getByText("Whether Release 4 still goes out today.").waitFor();
    await region("What An was given").getByText("All 3 things that waited for you.").waitFor();
  });

  await step("one of them goes to the department An named, after the same look at what would be given as anywhere", async () => {
    await line(SLOW).last().getByRole("button", { name: `Give it to Engineering: “${SLOW}”` }).click();
    await dialog().getByRole("heading", { name: "Give it to somebody" }).waitFor();
    assert.equal(await dialog().getByRole("radio", { name: "Engineering" }).isChecked(), true);
    await dialog().getByRole("textbox", { name: /^What should be done/ }).fill("[speed] Find out where the export spends its time.");
    await dialog().getByRole("button", { name: "See what is given" }).click();
    assert.equal(await missions(), 0);
    await dialog().getByRole("button", { name: "Give it to Mai" }).click();
    await dialog().waitFor({ state: "detached" });
    await line(SLOW).last().getByRole("link", { name: /^Mission: Look into acme\/tools #2/ }).waitFor();
    assert.equal(await missions(), 1);
  });

  await step("they leave that one out and move a time into the other, which is said; what they take is what they set aside", async () => {
    const take = page.getByRole("button", { name: /aside$/ });
    const slow = page.getByRole("checkbox", { name: `Set a time aside for “${SLOW}”` });
    if ((await slow.count()) > 0 && (await slow.isChecked())) await slow.click();
    const time = (title) => page.getByRole("group", { name: `Time for “${title}”` });
    await time(LOST).getByLabel("From").fill("10:00");
    assert.equal(await time(LOST).getByLabel("Until").inputValue(), "10:45");
    await time(REVIEW).getByLabel("From").fill("10:30");
    await time(REVIEW).getByText(`Runs into “${LOST}”`).waitFor();
    await time(REVIEW).getByLabel("From").fill("11:00");
    await time(REVIEW).getByText(/^Runs into/).waitFor({ state: "detached" });
    assert.equal(await take.innerText(), "Set 2 times aside");
    await take.click();
    await page.getByText(/^You took this plan: 8:\d\d\sAM\.$/).waitFor();
    await page.getByRole("button", { name: "Back to Today" }).click();
    assert.deepEqual(await allSaid(region("Time you set aside").getByRole("listitem")), [`10:00 AM–10:45 AM #1 ${LOST}`, `11:00 AM–11:30 AM #3 ${REVIEW}`]);
    await region("An's plan for today").getByText(/^You took this plan/).waitFor();
  });

  await step("a question about the day is begun from Today and sent by the person; the answer names the work as Orbit has it, and makes no mission", async () => {
    let goOn = () => undefined;
    ceo.waits = () => new Promise((resolve) => (goOn = resolve));
    ceo.answer = (prompt) => `Only one: Engineering looks into it since this morning.\n\n${decision({ work: [workIn(prompt, SLOW)], note: "x".repeat(400) })}`;
    await region("An's plan for today").getByRole("button", { name: "Ask An" }).click();
    await page.getByRole("menuitem", { name: "Which of my work already has a mission?" }).click();
    const box = page.getByRole("textbox", { name: /CEO|message/i }).first();
    await box.waitFor();
    assert.equal(await box.inputValue(), "Which of my work already has a mission?");
    assert.equal((await conversations()).length, 0);
    await box.press("Enter");
    // As it is written, what An writes for Orbit is not on the page.
    await page.getByText("Only one: Engineering looks into it since this morning.").waitFor();
    assert.equal(await page.getByText(/orbit-intent|DIRECT_ANSWER/).count(), 0);
    ceo.waits = async () => undefined;
    goOn();
    const named = page.getByRole("list", { name: "What waits for you that it speaks of" });
    await named.getByRole("link", { name: SLOW }).waitFor();
    assert.equal(await missions(), 1);
  });

  await step("a plan asked for in words stands in the conversation, and is put away there", async () => {
    ceo.answer = (prompt) => `Your afternoon.\n\n${dayPlan({ summary: "One thing after lunch.", from: "13:00", until: "17:00", items: [{ work: workIn(prompt, REVIEW), why: "Binh asks for it again.", minutes: 30 }] })}\n\n${decision()}`;
    const box = page.getByRole("textbox", { name: /CEO|message/i }).first();
    await box.fill("Plan my afternoon");
    await box.press("Enter");
    const card = region("An's plan for Tuesday, January 5");
    await card.getByText("One thing after lunch.").waitFor();
    // They set a time aside for it this morning: theirs stands.
    await card.getByText(/^You set aside 11:00\sAM–11:30\sAM$/).waitFor();
    await card.getByRole("button", { name: "Put it away" }).click();
    await card.getByText(/^You put this plan away: 8:\d\d\sAM\.$/).waitFor();
  });

  await step("the runs of An's AI are theirs to limit: with the last one used, that is said, and the day stands without it", async () => {
    const { runs } = await planned();
    assert.deepEqual(runs, { used: 1, allowed: 2 });
    await page.goto(`${h.url}/#/office/today?settings=ceo`);
    await dialog().getByRole("spinbutton", { name: /^Runs of its AI, at most/ }).fill("1");
    await dialog().getByRole("button", { name: "Save" }).click();
    await dialog().getByText("Saved", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "detached" });
    // The one they took this morning is the day's again: the afternoon's was put away.
    const card = region("An's plan for today");
    await card.getByText(/^You took this plan/).waitFor();
    await card.getByText(/^Your CEO's AI ran once for plans of today, which is all you allow a day\./).waitFor();
    await card.getByRole("link", { name: "Open Your CEO" }).waitFor();
    assert.equal(await card.getByRole("button", { name: "Write another plan" }).count(), 0);
    for (const title of [LOST, REVIEW]) await region("Today").getByRole("link", { name: title }).first().waitFor();
  });

  await step("GitHub is disconnected: what An wrote from it is gone from the conversation and the plan, and what they asked stays", async () => {
    const [{ id }] = await conversations();
    const { connection: now } = ok(await b.get("/api/today/connections"), "connections").providers.find((p) => p.provider === "github");
    ok(await b.send("POST", `/api/today/connections/${now.id}/disconnect`, undefined, { "if-match": `"${now.version}"` }), "disconnect GitHub");
    await page.goto(`${h.url}/#/ceo/${id}`);
    await page.getByText("This answer was written from work that may not be shown now, so it is not shown either.").first().waitFor();
    assert.equal(await page.getByText("Only one: Engineering looks into it since this morning.").count(), 0);
    await page.getByText("Which of my work already has a mission?").first().waitFor();
    assert.equal(await page.getByText("One thing after lunch.").count(), 0);
  });

  await step("taken back, An is given nothing, and Today says no more of it", async () => {
    await page.goto(`${h.url}/#/office/today?settings=ceo`);
    await dialog().getByRole("switch", { name: "Let An read what waits for me on Orbit Today" }).click();
    await dialog().getByRole("button", { name: "Save" }).click();
    await dialog().getByText("Saved", { exact: true }).waitFor();
    await page.keyboard.press("Escape");
    await dialog().waitFor({ state: "detached" });
    await page.getByRole("region", { name: /with An$|^An's plan/ }).waitFor({ state: "detached" });
    assert.equal(ceo.asked.length, 3);
  });
}
