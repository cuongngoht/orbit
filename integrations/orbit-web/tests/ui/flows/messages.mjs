// WHAT IS WRITTEN TO THE PERSON IN MICROSOFT TEAMS (0.9.0, F9), as it comes to them: they have two accounts, of two
// organizations. Somebody writes, and the page that is open has it, with a notice that says who and never what. The
// conversation is read as it is in Teams. It leaves when they answered there; when they only read it there, which nobody
// tells Orbit Web, it leaves as they come back; and when they say here that they are done with it. A channel is watched
// once Microsoft lets it be read, and brings what names them. And with an account goes all that was written to it.
import assert from "node:assert/strict";
import { addAccount, Installation, microsoftPages } from "../lib/microsoft.mjs";

export default async function messages({ ctx, open, step }) {
  const { h, microsoft } = ctx;
  const [contoso, fabrikam] = [microsoft.directory("Contoso"), microsoft.directory("Fabrikam")];
  const ann = microsoft.person(contoso, "ann@contoso.example", "Ann Nguyen");
  const annThere = microsoft.person(fabrikam, "ann@fabrikam.example", "Ann Nguyen");
  const lan = microsoft.person(contoso, "lan@contoso.example", "Lan Pham");
  const binh = microsoft.person(fabrikam, "binh@fabrikam.example", "Binh Tran");
  const team = microsoft.team(contoso, "Platform", [ann, lan]);
  const [, support] = ["General", "Support"].map((name) => microsoft.channel(team, name));

  const its = new Installation(ctx);
  await its.entered(contoso);
  await its.works();
  for (const person of [ann, annThere]) await addAccount(ctx, h.owner, person);
  const withLan = microsoft.chat("oneOnOne", [lan, ann]);
  const release = microsoft.chat("group", [binh, annThere], { topic: "Release 4" });

  const { context, page } = await open({ user: h.user });
  await microsoftPages(context, ctx, (address) => microsoft.signIn(address, ann));
  const go = (hash) => page.goto(`${h.url}/${hash}`);
  const today = () => go("#/office/today");
  const settings = () => go("#/settings/connections");
  const account = (login) => page.getByRole("region", { name: "Microsoft Teams" }).getByRole("listitem", { name: login });
  // A conversation's own row among what is theirs to do (what they are reminded of is another), or what became of it.
  const rowIn = (group, title) => page.getByRole("region", { name: group, exact: true }).getByRole("listitem").filter({ has: page.getByRole("link", { name: title, exact: true }) });
  const row = (title) => rowIn("Today", title);
  const over = async (title, how) => {
    await rowIn("Handled", title).getByText(how).waitFor();
    assert.equal(await row(title).count(), 0);
  };
  const said = async (locator) => (await locator.innerText()).replace(/\s+/g, " ");

  await step("each account says that Microsoft tells of what is written to it; nothing is, and nothing waits", async () => {
    await settings();
    for (const login of ["ann@contoso.example", "ann@fabrikam.example"]) await account(login).getByText(/Microsoft says so as soon as somebody writes to you/).waitFor();
    assert.equal(microsoft.standing().length, 2);
    await today();
    await page.getByRole("heading", { name: "Nothing needs you" }).waitFor();
  });

  await step("somebody writes: the page that is open has it, with who, to which account and how it begins; the notice says no word of it", async () => {
    microsoft.say(withLan, lan, "Can you look at the quote before ten?");
    await row("Lan Pham").waitFor();
    const lans = await said(row("Lan Pham"));
    for (const part of ["Message", "to ann@contoso.example", "“Can you look at the quote before ten?”", "written just now"]) assert.ok(lans.includes(part), `${part}: ${lans}`);
    await page.getByText("Message: Lan Pham", { exact: true }).waitFor();
    await page.getByText("Lan Pham wrote to you", { exact: true }).first().waitFor();
    await page.getByRole("heading", { name: "1 thing needs you" }).waitFor();
  });

  await step("in the other organization somebody names them: that is said, and that it went to the other account", async () => {
    microsoft.say(release, binh, "we ship at noon, agreed?", { mentions: [annThere] });
    await row("Release 4").waitFor();
    const group = await said(row("Release 4"));
    for (const part of ["Mentions you", "to ann@fabrikam.example", "Binh Tran waits for this"]) assert.ok(group.includes(part), `${part}: ${group}`);
    await page.getByText("Binh Tran mentioned you", { exact: true }).first().waitFor();
  });

  await step("the conversation is read as it stands in Teams, and answered there", async () => {
    await row("Lan Pham").getByRole("link", { name: "Lan Pham", exact: true }).click();
    const written = page.getByRole("region", { name: "What was written" });
    await written.getByText("Can you look at the quote before ten?").waitFor();
    await written.getByText("Waiting for you from here on").waitFor();
    const out = page.getByRole("link", { name: "Open in Teams: Lan Pham" });
    assert.equal(new URL(await out.getAttribute("href")).origin, "https://teams.microsoft.com");
    await page.getByRole("button", { name: "Back" }).first().click();
    await row("Lan Pham").waitFor();
    microsoft.say(withLan, ann, "Looks right. Send it.");
    // So soon after it was read, it rests a little.
    await ctx.later(1);
    await over("Lan Pham", /^you answered/);
    await page.getByRole("heading", { name: "1 thing needs you" }).waitFor();
  });

  await step("what they only read in Teams, nobody tells of: it is found when they come back to the page", async () => {
    microsoft.read(release, annThere);
    ctx.clock.ahead += 3 * 60_000;
    await go("#/office");
    await today();
    await page.getByRole("heading", { name: "Nothing needs you" }).waitFor();
    assert.equal(await rowIn("Handled", "Release 4").count(), 0, "what was only read is no work done");
  });

  await step("what needs no answer, they say here that they are done with", async () => {
    microsoft.say(release, binh, "Shipped. Thanks all.");
    await ctx.later(1);
    await row("Release 4").waitFor();
    await row("Release 4").getByRole("button", { name: "Done: Release 4" }).click();
    await page.getByRole("heading", { name: "Nothing needs you" }).waitFor();
    await over("Release 4", /^you said you are done with it/);
    assert.deepEqual(microsoft.writes().map((a) => a.url.pathname), [], "nothing was written at Microsoft");
  });

  await step("channels are read once Microsoft lets them be, and one of them is watched", async () => {
    await settings();
    const theirs = account("ann@contoso.example");
    await theirs.getByRole("button", { name: /^Watch channels/ }).click();
    await theirs.getByRole("button", { name: "Sign in for channels" }).click();
    await page.getByText("Ann Nguyen (ann@contoso.example) is connected.").waitFor();
    await theirs.getByRole("button", { name: /^Watch channels/ }).click();
    const picker = theirs.getByRole("region", { name: "Choose what to watch" });
    await picker.getByRole("checkbox", { name: "Support" }).click();
    await picker.getByRole("button", { name: "Watch 1" }).click();
    await theirs.getByRole("link", { name: "Platform/Support" }).waitFor();
    await ctx.eventually(async () => microsoft.standing().length, (n) => n === 3, 15_000);
  });

  await step("what is said there without them stays there; what names them comes", async () => {
    await today();
    microsoft.post(support, lan, "Lunch at noon?", { subject: "Lunch" });
    microsoft.post(support, lan, "can you take the refund?", { subject: "Case 1042", mentions: [ann] });
    await row("Case 1042").waitFor();
    assert.ok((await said(row("Case 1042"))).includes("Platform/Support"));
    assert.equal(await page.getByRole("link", { name: "Lunch" }).count(), 0);
  });

  await step("with the account goes all that was written to it, here and at once", async () => {
    await settings();
    await account("ann@contoso.example").getByRole("button", { name: "More for ann@contoso.example" }).click();
    await page.getByRole("menuitem", { name: "Remove…" }).click();
    await page.getByRole("alertdialog", { name: "Remove ann@contoso.example?" }).getByRole("button", { name: "Remove the account" }).click();
    await account("ann@contoso.example").waitFor({ state: "detached" });
    await ctx.eventually(async () => microsoft.standing().length, (n) => n === 1, 15_000);
    await today();
    await page.getByRole("heading", { name: "Nothing needs you" }).waitFor();
    await page.getByRole("region", { name: "Reminders" }).waitFor({ state: "detached" });
    assert.equal(await page.getByRole("link", { name: "Case 1042" }).count(), 0);
  });
}
