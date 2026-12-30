// WORK MADE OF WHAT WAITS FOR A PERSON (0.9.0, F5), as they do it: an issue of theirs at GitHub, and a company that has the
// repository. They see that nobody is on it, look at who could be, and give it away once they saw exactly what would be
// given -- which is another than they saw when the ticket changed meanwhile, so nothing is given until they looked again.
// The mission says where it came from. A change of the ticket comes back to them, and changes nothing of the work. What was
// accepted, what the company keeps of it and the ticket are three facts. A mission somebody made in the office is tied to a
// ticket and untied; the CEO is asked in the person's own words; and what is to be built becomes a requirement they accept,
// which sets nobody to work.
import assert from "node:assert/strict";
import { handIn, ok, Org } from "../lib/org.mjs";
import { signInAt } from "../lib/today.mjs";

export default async function delegation({ ctx, open, step }) {
  const { h, github } = ctx;
  const b = h.owner;
  const ann = github.person("ann-codes", { name: "Ann Nguyen" });
  const binh = github.person("binh-codes", { name: "Binh Tran" });
  const tools = github.repository("acme/tools", { readers: [ann, binh], defaultBranch: "trunk" });
  const lost = github.work.issue(tools, "The export drops the last row", { by: binh, assignees: [ann] });
  github.work.issue(tools, "The export is slow", { by: binh, assignees: [ann] });

  const org = new Org(ctx, b);
  await org.start("Kite Commerce");
  for (const name of ["Engineering", "Finance"]) await org.department(name);
  await org.hire("Mai", { department: "Engineering", title: "Engineer" });
  await org.hire("Lan", { department: "Finance", title: "Finance analyst" });
  await org.hire("An", { title: "Chief executive" });
  await org.ready();
  await org.appoint("manager", "Mai", "Engineering");
  await org.appoint("manager", "Lan", "Finance");
  await org.appoint("ceo", "An");
  org.on("[export]", (t) => handIn(t, "analysis.md", "The export stops one row early when the file ends without a line break."));
  org.on("[speed]", (t) => handIn(t, "report.md", "Where the export spends its time"));
  const { id: repository } = ok(await b.send("POST", "/api/company/repositories", { source: "github", id: "acme/tools" }), "the company's repository");
  ok(await b.send("PUT", `/api/departments/${org.dept.Finance}/access`, { rules: [{ kind: "repository", resourceId: repository, mode: "NO_ACCESS" }] }), "Finance reads no code");

  const connection = await signInAt(ctx, b, "github", (code) => github.approve(code, ann));
  ok(await b.send("POST", "/api/today/sources", { connectionId: connection.id, scopes: [{ kind: "github_repository", organization: "acme", project: null, name: "tools", scopeKey: null }] }), "watch acme/tools");
  const board = async () => ok(await b.get("/api/today"), "today");
  await ctx.eventually(board, ({ counts }) => counts.today === 2, 30_000);
  const missions = async () => ok(await b.get("/api/missions?state=open"), "missions").missions;

  const { page } = await open({ user: h.user });
  const region = (name) => page.getByRole("region", { name, exact: true });
  const row = (group, title) => region(group).getByRole("listitem").filter({ has: page.getByRole("link", { name: title }) });
  const dialog = page.getByRole("dialog");
  const work = region("Work in Orbit");
  const card = work.getByRole("list", { name: "What was made of it" }).locator("> li");
  const said = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");
  const today = () => page.goto(`${h.url}/#/office/today`);
  const thing = async (title) => {
    await today();
    await page.getByRole("main").getByRole("link", { name: title }).first().click();
    await page.getByRole("heading", { name: title }).waitFor();
  };

  await step("an issue of theirs says that nobody in Orbit is on it, and what they could do with it", async () => {
    await thing("The export drops the last row");
    await work.getByText("Nothing in Orbit is at work on it.").waitFor();
    for (const name of ["Give it to a department", "Link a mission", "Draft a software requirement"]) await work.getByRole("button", { name }).waitFor();
    await work.getByRole("link", { name: "Ask the CEO" }).waitFor();
  });

  await step("who could take it, with what speaks for them; to who may not read the place the words name nothing of it", async () => {
    await work.getByRole("button", { name: "Give it to a department" }).click();
    await dialog.getByRole("heading", { name: "Give it to somebody" }).waitFor();
    assert.equal(await dialog.getByRole("radio", { name: "Engineering" }).isChecked(), true);
    await dialog.getByText("May read acme/tools.").waitFor();
    assert.equal(await dialog.getByRole("textbox", { name: "Title" }).inputValue(), "Look into acme/tools #1");
    await dialog.getByRole("radio", { name: "Finance" }).click();
    await dialog.getByText(/^Finance may not read acme\/tools, so nothing of it goes along/).waitFor();
    assert.equal(await dialog.getByRole("textbox", { name: "Title" }).inputValue(), "Look into an issue");
    await dialog.getByRole("radio", { name: "Engineering" }).click();
    await dialog.getByRole("textbox", { name: /^What should be done/ }).fill("[export] Find out why the last row is missing.");
    await dialog.getByRole("button", { name: "See what is given" }).click();
  });

  await step("exactly what would be given: who and why, the words, each field of the issue that goes along, and nothing made yet", async () => {
    await dialog.getByRole("heading", { name: "This is what is given" }).waitFor();
    const part = async (name) => said(dialog.getByRole("region", { name, exact: true }));
    assert.match(await part("Who gets it"), /Mai, who leads Engineering.*May read acme\/tools\..*at once/);
    assert.match(await part("What is wanted"), /\[export\] Find out why the last row is missing\..*analysis\.md/);
    assert.match(await part("What goes along"), /Mai reads this as it is here\..*title The export drops the last row/);
    assert.match(await part("What it runs with"), /Up to \d+ minutes at a time/);
    assert.equal((await missions()).length, 0);
  });

  await step("the ticket changes before they press: nothing is given, they are shown what changed, and give it as it is now", async () => {
    github.work.edit(lost, { title: "The export drops the last two rows" });
    ctx.clock.ahead += 60_000;
    const give = dialog.getByRole("button", { name: "Give it to Mai" });
    await give.click();
    await dialog.getByText("Something changed since you looked, so nothing was given. Look at it again: the thing itself, what goes along.").waitFor();
    assert.match(await said(dialog.getByRole("region", { name: "What goes along" })), /title The export drops the last two rows/);
    assert.equal((await missions()).length, 0);
    await give.click();
    // A toast is shown, and said to who does not see it.
    await page.getByText("“Look into acme/tools #1” is with Mai now.").first().waitFor();
    await dialog.waitFor({ state: "detached" });
    assert.match(await said(card), /^Given away.*Look into acme\/tools #1 Who has it Mai, Engineering/);
    assert.equal((await missions()).length, 1);
    // It is with somebody: it is not offered to be given a second time.
    assert.equal(await work.getByRole("button", { name: "Give it to a department" }).count(), 0);
  });

  await step("it stands among what was handed over; its mission says where it came from, and what went with it", async () => {
    await today();
    const handed = row("Handed over", "The export drops the last two rows");
    await handed.getByRole("link", { name: /^Mission: Look into acme\/tools #1/ }).click();
    const from = region("Where it came from");
    await from.getByText(/given from Orbit Today/).waitFor();
    await from.getByRole("button", { name: "What went along" }).click();
    assert.match(await said(from), /title The export drops the last two rows/);
    await from.getByRole("link", { name: /The export drops the last two rows/ }).click();
    await page.getByRole("heading", { name: "The export drops the last two rows" }).waitFor();
  });

  await step("the ticket changes again: it comes back to its person, who says that the work goes on as it is", async () => {
    github.work.edit(lost, { title: "The export drops rows at the end" });
    await ctx.later(31);
    await today();
    const back = row("Needs your decision", "See what changed: The export drops rows at the end");
    await back.getByText("It changed since. Does the work go on as it is?").waitFor();
    await back.getByRole("link", { name: "See what changed: The export drops rows at the end" }).click();
    await work.getByText("Renamed; was “The export drops the last two rows”").waitFor();
    await work.getByRole("button", { name: "It goes on as it is" }).click();
    await work.getByText("It changed since", { exact: true }).waitFor({ state: "detached" });
    await today();
    await row("Handed over", "The export drops rows at the end").waitFor();
  });

  await step("the result is accepted on the mission's page: here it is one of three facts, and the ticket is still open", async () => {
    const [{ id }] = await missions();
    await ctx.eventually(async () => (await org.missionDetail(id)).assignments[0].state, (state) => state === "AWAITING_ACCEPTANCE", 30_000);
    await page.goto(`${h.url}/#/office/mission/${id}/handoffs`);
    await page.getByRole("button", { name: "Accept…" }).click();
    await dialog.getByRole("button", { name: "Accept revision 1" }).click();
    await dialog.waitFor({ state: "detached" });
    await thing("The export drops rows at the end");
    await card.getByText(/^published/).waitFor({ timeout: 30_000 });
    const facts = await said(card);
    // Work goes by this machine's clock, and the person's day by one that was moved on.
    assert.match(facts, /handed in .+ ago, accepted .+ ago Company record published .+ ago: Look into acme\/tools #1/);
    for (const part of ["The export stops one row early when the file ends without a line break.", "The mission is done. At GitHub this is still open: close it there when you are done with it."]) assert.ok(facts.includes(part), `${part}: ${facts}`);
    assert.equal(lost.open, true);
  });

  await step("a mission somebody made in the office is tied to a ticket it is about, and untied", async () => {
    await org.mission("Measure the exports", "[speed] Measure where the export spends its time.", { kind: "employee", name: "Lan" });
    await thing("The export is slow");
    await work.getByRole("button", { name: "Link a mission" }).click();
    await dialog.getByRole("radio", { name: /^Measure the exports/ }).click();
    await dialog.getByRole("button", { name: "Link", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
    assert.match(await said(card), /^Linked.*Measure the exports/);
    await work.getByRole("button", { name: "Unlink: Measure the exports" }).click();
    await work.getByText("Nothing in Orbit is at work on it.").waitFor();
  });

  await step("the CEO is asked in the person's own words: the ticket is named in them, and nothing is sent by coming there", async () => {
    await work.getByRole("link", { name: "Ask the CEO" }).click();
    const box = page.getByRole("textbox", { name: /CEO|message/i }).first();
    await box.waitFor();
    assert.equal(await box.inputValue(), "About acme/tools #2, “The export is slow”: ");
    assert.equal(ok(await b.get("/api/executive/conversations"), "conversations").conversations.length, 0);
    await page.goBack();
    await work.waitFor();
  });

  await step("what is to be built becomes a requirement: a draft, gone on with, accepted -- and nobody was set to work", async () => {
    const before = (await missions()).length;
    await work.getByRole("button", { name: "Draft a software requirement" }).click();
    await dialog.getByRole("textbox", { name: /^What should be done/ }).fill("The export takes less than a second for ten thousand rows.");
    // It says nothing its owner did not: what it is held to is theirs to say, and without it nothing is kept.
    await dialog.getByRole("button", { name: "Save as a draft" }).click();
    await dialog.getByText("Say at least one thing it is held to: its result is checked against exactly these.").waitFor();
    await dialog.getByRole("textbox", { name: /^What makes it good enough/ }).fill("Ten thousand rows are written in less than a second.");
    await dialog.getByRole("button", { name: "Save as a draft" }).click();
    await dialog.waitFor({ state: "detached" });
    await card.getByText("A draft, revision 1. Nobody works on it.").waitFor();
    await work.getByRole("button", { name: "Go on with it" }).click();
    await dialog.getByRole("button", { name: "Accept it" }).click();
    await dialog.getByRole("heading", { name: "Give it to the Software Factory" }).waitFor();
    await dialog.getByRole("button", { name: "Not now" }).click();
    await card.getByText("Accepted, revision 1. The Software Factory was not given it yet.").waitFor();
    assert.equal((await missions()).length, before);
    assert.equal(ok(await b.get("/api/factory/orders"), "orders").length, 0);
  });
}
